// SPDX-License-Identifier: GPL-3.0-only
// The plugin itself: answers apps that read tides/station, and the settings page.
// A plugin is started fresh for every request, so anything to remember goes in localStorage.

var SOURCE = 'tides/station';
var MINUTE_MS = 60 * 1000;
var ANSWER_MS = 10 * MINUTE_MS;           // how long an answer holds, or until the next tide
var LOCATION_MS = 30 * MINUTE_MS;         // between looks at where the phone is
var LOCATION_TIMEOUT_MS = 10 * 1000;
var REFETCH_MS = 24 * 60 * MINUTE_MS;
var STAND_IN_REFETCH_MS = 3 * 60 * MINUTE_MS;   // sooner, while the model stands in for a service that failed
var RETRY_MS = 15 * MINUTE_MS;
var MOVED_KM = 2;                         // between shores, for tides that don't come from a station
var STATION_SLACK_KM = 3;
var AT_SHORE_KM = 1;                      // closer than this, the map can't tell which way the water is
var SERIES_LENGTH = 8;
var NEARBY_KM = 100;
var RESULT_COUNT = 30;
var FEET_PER_METRE = 3.28084;

var CHOSEN_KEY = 'chosenStation';   // station key picked in the settings; missing means "where I am"
var UNIT_KEY = 'heightUnit';        // "m" (and km), "ft" (and miles), or missing for the Pebble app's own setting
var CACHE_KEY = 'tides';
var POSITION_KEY = 'position';      // last position, rounded to about 1 km, and when it was found
var FAILED_KEY = 'failed';
var NO_POSITION_KEY = 'noPosition'; // when a look for the position last failed

var MILES_PER_KM = 0.621371;
var DIRECTIONS = [['N', 'North'], ['NE', 'North-east'], ['E', 'East'], ['SE', 'South-east'], ['S', 'South'], ['SW', 'South-west'],
  ['W', 'West'], ['NW', 'North-west']];
var WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function load(key) {
  try {
    return JSON.parse(localStorage.getItem(key));
  } catch (error) {
    return null;
  }
}

function save(key, value) {
  if (value === null) localStorage.removeItem(key);
  else localStorage.setItem(key, JSON.stringify(value));
}

// ---- Where ----

// The sea nearest to an exact position, coarse enough to keep: {km, shoreKm, bearing, latitude, longitude, isAtSea,
// station}, or null. km is 0 out at sea. station is a key, for the station nearest to that shore by water.
function lookForSea(latitude, longitude) {
  var sea = nearestSea(latitude, longitude);
  if (!sea) return null;
  var station = COAST_DATA.stationCount === stations().length ? stations()[sea.station] : null;
  // Out at sea the water is where you are.
  var isOut = sea.isAtSea && sea.km > AT_SHORE_KM;
  var point = isOut ? roundPosition(latitude, longitude) : sea;
  return {
    km: isOut ? 0 : Math.round(sea.km * 10) / 10, shoreKm: Math.round(sea.km), bearing: Math.round(sea.bearing / 5) * 5 % 360, isAtSea: isOut,
    latitude: Math.round(point.latitude * 1000) / 1000, longitude: Math.round(point.longitude * 1000) / 1000,
    station: station ? station.key : null,
  };
}

// Resolves to {latitude, longitude, time, sea}, the position rounded. A failed look falls back on the last one found.
function findPosition(maxAgeMs) {
  var last = load(POSITION_KEY);
  if (last && last.sea === undefined) last = null;   // saved by version 1.0.0
  var age = last ? Date.now() - last.time : -1;
  if (last && age >= 0 && age < maxAgeMs) return Promise.resolve(last);
  return new Promise(function (resolve, reject) {
    navigator.geolocation.getCurrentPosition(function (position) {
      var found = roundPosition(position.coords.latitude, position.coords.longitude);
      found.time = Date.now();
      found.sea = lookForSea(position.coords.latitude, position.coords.longitude);
      save(POSITION_KEY, found);
      resolve(found);
    }, function (error) {
      if (last) resolve(last);
      else reject(new Error('No location (' + ((error && error.message) || 'unknown') + '). Allow it, or pick a station in the Tides settings.'));
    }, { enableHighAccuracy: false, timeout: LOCATION_TIMEOUT_MS, maximumAge: maxAgeMs });
  });
}

// Where the tides should come from: a station's key, or the point to ask a service about. null when there's no sea near.
function tidePlace(position) {
  var sea = position.sea;
  var near = stationsNear(position.latitude, position.longitude, STATION_REACH_KM)[0];
  // A station closer than any shore on the map is up a river or on an island too small for the map. Stations and
  // shores can be a few km out, so one on the map's own water needs a clear lead.
  var isOffMap = near && (!sea || near.km + STATION_SLACK_KM < sea.shoreKm ||
    (near.km < sea.shoreKm && (!sea.station || isRiverStation(near.station))));
  if (isOffMap) return { station: near.station.key };
  if (!sea) return null;
  return sea.station ? { station: sea.station } : { station: null, latitude: sea.latitude, longitude: sea.longitude };
}

// The nearest sea for someone who picked a station: nice to have, so no location is no problem.
function findSeaQuietly() {
  var failed = load(NO_POSITION_KEY);
  var age = failed ? Date.now() - failed : -1;
  if (age >= 0 && age < LOCATION_MS) return Promise.resolve(null);
  return findPosition(LOCATION_MS).then(function (position) {
    save(NO_POSITION_KEY, null);
    return position.sea;
  }, function () {
    save(NO_POSITION_KEY, Date.now());
    return null;
  });
}

function chosenStation() {
  var key = load(CHOSEN_KEY);
  return key ? stationByKey(key) : null;
}

// ---- The tides, from the phone's own copy when it will do ----

function isUsable(cache, place) {
  if (!cache || cache.place.station !== place.station) return false;
  return !!place.station || distanceKm(cache.place.latitude, cache.place.longitude, place.latitude, place.longitude) <= MOVED_KM;
}

function isFresh(cache) {
  var age = Date.now() - cache.fetched;
  return age >= 0 && age < (cache.isStandIn ? STAND_IN_REFETCH_MS : REFETCH_MS);
}

function fetchForPlace(place) {
  var station = place.station && stationByKey(place.station);
  if (!station) return fetchForPosition(place.latitude, place.longitude);
  return fetchStation(station).catch(function (error) {
    console.log('tides: ' + station.key + ' failed, ' + error.message);
    return fetchOpenMeteo(station.latitude, station.longitude).then(function (result) {
      result.name = station.name;
      result.isStandIn = true;
      return result;
    });
  });
}

// Resolves to {cache, sea}. cache: {place, fetched, tides, service, name, latitude, longitude, isStandIn}.
function currentTides(isSettings) {
  var station = chosenStation();
  if (station) {
    return Promise.all([tidesFor({ station: station.key }, isSettings), findSeaQuietly()]).then(function (results) {
      return { cache: results[0], sea: results[1] };
    });
  }
  return findPosition(isSettings ? 0 : LOCATION_MS).then(function (position) {
    var place = tidePlace(position);
    if (!place) return { cache: { tides: [] }, sea: null };
    return tidesFor(place, isSettings).then(function (cache) { return { cache: cache, sea: position.sea }; });
  });
}

function tidesFor(place, isSettings) {
  return Promise.resolve().then(function () {
    var cache = load(CACHE_KEY);
    var usable = isUsable(cache, place);
    if (usable && isFresh(cache)) return cache;
    var failed = load(FAILED_KEY);
    var sinceFailed = failed ? Date.now() - failed.time : -1;
    if (!isSettings && failed && failed.station === place.station && sinceFailed >= 0 && sinceFailed < RETRY_MS) {
      if (usable) return cache;
      throw new Error(failed.message);
    }
    return fetchForPlace(place).then(function (result) {
      result.place = place;
      result.fetched = Date.now();
      save(CACHE_KEY, result);
      save(FAILED_KEY, null);
      return result;
    }).catch(function (error) {
      // A week of tides is kept, so losing the internet for some days doesn't matter.
      var message = 'The tides could not be loaded (' + error.message + ').';
      save(FAILED_KEY, { station: place.station, time: Date.now(), message: message });
      if (usable) return cache;
      throw new Error(message);
    });
  });
}

// ---- Words ----

// The Pebble app's own units: {clock24, feet}. The settings page can overrule the heights.
function readUnits() {
  var chosenUnit = load(UNIT_KEY);
  function units(properties) {
    function text(name) {
      return properties && properties[name] && properties[name].shortText ? properties[name].shortText.text : '';
    }
    return { clock24: !/12/.test(text('clock')), feet: chosenUnit ? chosenUnit === 'ft' : /mi/.test(text('distance')) };
  }
  // The SDK's emulator has no readSource yet.
  if (!Pebble.readSource) return Promise.resolve(units(null));
  var request = { category: 'preferences', item: 'units' };
  return Pebble.readSource(request).then(function (envelope) {
    return units(envelope.instances[0].properties);
  }).catch(function () {
    return units(null);
  });
}

function twoDigits(number) {
  return (number < 10 ? '0' : '') + number;
}

// "15:42", or "3:42p" to fit a small slot and "3:42 pm" where there's room.
function clockText(seconds, units, isLong) {
  var date = new Date(seconds * 1000);
  var hours = date.getHours();
  if (units.clock24) return twoDigits(hours) + ':' + twoDigits(date.getMinutes());
  var half = hours < 12 ? 'a' : 'p';
  return (hours % 12 || 12) + ':' + twoDigits(date.getMinutes()) + (isLong ? ' ' + half + 'm' : half);
}

function heightValue(metres, units) {
  // Adding 0 turns -0 into 0.
  return Math.round(metres * (units.feet ? FEET_PER_METRE : 1) * 10) / 10 + 0;
}

function heightText(metres, units, isLong) {
  var text = heightValue(metres, units).toFixed(1) + (units.feet ? ' ft' : ' m');
  // Small slots hold about 7 characters.
  return isLong || text.length <= 7 ? text : text.replace(' ', '');
}

// Up to 7 characters: the whole name, else its first word.
function shortName(name) {
  if (name === NEAREST_SEA) return 'Sea';
  if (name.length <= 7) return name;
  var first = name.split(/[\s,(-]+/)[0];
  return first.length <= 7 ? first : first.slice(0, 6) + '.';
}

// ---- What an app gets ----

function sameText(text) {
  return { shortText: { text: text }, longText: { text: text } };
}

function timeProperty(seconds, units) {
  return {
    timestamp: { value: seconds }, shortText: { text: clockText(seconds, units, false) },
    longText: { text: clockText(seconds, units, true) },
  };
}

function heightProperty(metres, units) {
  return {
    numericValue: { value: heightValue(metres, units), unit: units.feet ? 'ft' : 'm' },
    shortText: { text: heightText(metres, units, false) }, longText: { text: heightText(metres, units, true) },
  };
}

// How far and which way the nearest sea is. The map is good to about half a kilometre, so whole numbers will do.
function seaProperties(sea, units) {
  if (!sea) return {};
  var unit = units.feet ? 'mi' : 'km';
  var isHere = sea.isAtSea || sea.km < AT_SHORE_KM;
  var distance = Math.max(1, Math.round(sea.km * (units.feet ? MILES_PER_KM : 1)));
  var far = isHere ? '<1 ' + unit : distance + ' ' + unit;
  var properties = {
    sea_distance: { numericValue: { value: isHere ? 0 : distance, unit: unit }, shortText: { text: far }, longText: { text: sea.isAtSea ? 'At sea' : far } },
  };
  if (!isHere) {
    var direction = DIRECTIONS[Math.round(sea.bearing / 45) % 8];
    properties.sea_direction = {
      numericValue: { value: sea.bearing, unit: '°' }, shortText: { text: direction[0] }, longText: { text: direction[1] },
    };
  }
  return properties;
}

function toProperties(cache, sea, around, now, units) {
  var next = around.ahead[0];
  var last = around.last;
  var type = next.high ? 'High' : 'Low';
  var time = clockText(next.time, units, false);
  var brief = type.charAt(0) + ' ' + time;
  var service = SERVICES[cache.service];
  var properties = {
    name: { shortText: { text: shortName(cache.name) }, longText: { text: cache.name } },
    next_tide: timeProperty(next.time, units),
    next_tide_height: heightProperty(next.height, units),
    next_tide_type: sameText(type),
    rising: Object.assign({ boolean: { value: next.high } }, sameText(next.high ? 'Rising' : 'Falling')),
    summary: {
      shortText: { text: brief.length <= 7 ? brief : brief.replace(' ', '') },
      longText: { text: type + ' ' + clockText(next.time, units, true) + ', ' + heightText(next.height, units, true) },
    },
    source: { shortText: { text: service.short }, longText: { text: service.name } },
    updated: { timestamp: { value: Math.floor(cache.fetched / 1000) } },
  };
  [['next_high', true], ['next_low', false]].forEach(function (entry) {
    var tide = around.ahead.filter(function (candidate) { return candidate.high === entry[1]; })[0];
    if (!tide) return;
    properties[entry[0]] = timeProperty(tide.time, units);
    properties[entry[0] + '_height'] = heightProperty(tide.height, units);
  });
  Object.assign(properties, seaProperties(sea, units));
  if (last) {
    properties.last_tide = timeProperty(last.time, units);
    properties.last_tide_height = heightProperty(last.height, units);
    properties.last_tide_type = sameText(last.high ? 'High' : 'Low');
    properties.height_now = heightProperty(heightNow(last, next, now), units);
  }

  var series = around.ahead.slice(0, SERIES_LENGTH);
  function values(read) { return { values: series.map(read) }; }
  properties.tide_times = { series: {
    timestamp: values(function (tide) { return tide.time; }),
    shortText: values(function (tide) { return clockText(tide.time, units, false); }),
  } };
  properties.tide_heights = { series: {
    numericValue: Object.assign(values(function (tide) { return heightValue(tide.height, units); }), { unit: units.feet ? 'ft' : 'm' }),
    shortText: values(function (tide) { return heightText(tide.height, units, false); }),
  } };
  properties.tide_highs = { series: { boolean: values(function (tide) { return tide.high; }) } };
  return properties;
}

Pebble.registerSourceHandler(function (request, respond) {
  if (request.category + '/' + request.item !== SOURCE) {
    respond.error('PLUGIN_UNAVAILABLE');
    return undefined;
  }
  if (Pebble.subscribeSource) Pebble.subscribeSource({ category: 'preferences', item: 'units' });
  return Promise.all([currentTides(false), readUnits()]).then(function (results) {
    var now = Date.now() / 1000;
    var cache = results[0].cache;
    var around = tidesAround(cache.tides, now);
    if (!around.ahead.length) {
      // Far from any sea there is nothing to show, and that is a proper answer.
      if (!cache.tides.length) respond.data({ validUntilMs: Date.now() + LOCATION_MS, instances: [] });
      else respond.error('PLUGIN_UNAVAILABLE', 'The saved tides have run out. Check the internet connection.');
      return;
    }
    respond.data({
      validUntilMs: Math.min(Date.now() + ANSWER_MS, around.ahead[0].time * 1000),
      instances: [{ instanceId: 'station', properties: toProperties(cache, results[0].sea, around, now, results[1]) }],
    });
  }).catch(function (error) {
    respond.error(/^No location/.test(error.message) ? 'PERMISSION_DENIED' : 'PLUGIN_UNAVAILABLE', error.message);
  });
});

// ---- Settings page ----

function stationRow(station, km) {
  return { key: station.key, name: station.name, service: SERVICES[station.service].short, km: km === undefined ? null : Math.round(km) };
}

function dayText(seconds) {
  var date = new Date(seconds * 1000);
  return WEEKDAYS[date.getDay()] + ' ' + date.getDate();
}

function nearbyRows() {
  var position = load(POSITION_KEY);
  if (!position) return [];
  return stationsNear(position.latitude, position.longitude, NEARBY_KM).slice(0, RESULT_COUNT)
    .map(function (entry) { return stationRow(entry.station, entry.km); });
}

function settingsState() {
  var chosen = chosenStation();
  var state = { chosen: chosen ? stationRow(chosen) : null, unit: load(UNIT_KEY), tides: [] };
  return Promise.all([currentTides(true), readUnits()]).then(function (results) {
    var cache = results[0].cache;
    var sea = results[0].sea;
    var units = results[1];
    var service = SERVICES[cache.service];
    var now = Date.now() / 1000;
    var around = tidesAround(cache.tides, now);
    state.nearby = nearbyRows();
    if (!cache.tides.length) {
      state.problem = 'There is no sea with tides near here. Pick a station if you need one.';
      return state;
    }
    state.place = {
      name: cache.name, service: service.name, level: service.level, notice: service.notice || null, isStandIn: !!cache.isStandIn,
    };
    if (sea) {
      var words = seaProperties(sea, units);
      state.sea = { distance: words.sea_distance.longText.text, isAtSea: sea.isAtSea, direction: words.sea_direction ? words.sea_direction.longText.text : null, bearing: sea.bearing };
    }
    state.now = around.last && around.ahead[0] ? heightText(heightNow(around.last, around.ahead[0], now), units, true) : null;
    state.rising = !!around.ahead[0] && around.ahead[0].high;
    state.tides = around.ahead.slice(0, SERIES_LENGTH).map(function (tide) {
      return { type: tide.high ? 'High' : 'Low', day: dayText(tide.time), time: clockText(tide.time, units, true), height: heightText(tide.height, units, true) };
    });
    return state;
  }).catch(function (error) {
    state.problem = error.message;
    state.nearby = nearbyRows();
    return state;
  });
}

Pebble.registerConfigHandler(function (message, respond) {
  if (message.type === 'search') {
    return Promise.resolve({
      results: message.text.trim() ? searchStations(message.text, RESULT_COUNT).map(function (station) { return stationRow(station); }) : nearbyRows(),
    }).then(respond);
  }
  if (message.type === 'choose') save(CHOSEN_KEY, message.key && stationByKey(message.key) ? message.key : null);
  if (message.type === 'unit') save(UNIT_KEY, message.unit === 'm' || message.unit === 'ft' ? message.unit : null);
  return settingsState().then(function (state) {
    respond(state);
    // After the new tides are in, so watchfaces get them at once.
    if (message.type !== 'open') Pebble.refreshSources([SOURCE]);
  });
});
