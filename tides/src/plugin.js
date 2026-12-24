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
var MOVED_KM = 5;
var SERIES_LENGTH = 8;
var NEARBY_KM = 100;
var RESULT_COUNT = 30;
var FEET_PER_METRE = 3.28084;

var CHOSEN_KEY = 'chosenStation';   // station key picked in the settings; missing means "where I am"
var UNIT_KEY = 'heightUnit';        // "m", "ft", or missing for the Pebble app's own setting
var CACHE_KEY = 'tides';
var POSITION_KEY = 'position';      // last position, rounded to about 1 km, and when it was found
var FAILED_KEY = 'failed';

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

// Resolves to {latitude, longitude, time}, rounded. A failed look falls back on the last position found.
function findPosition(maxAgeMs) {
  var last = load(POSITION_KEY);
  var age = last ? Date.now() - last.time : -1;
  if (last && age >= 0 && age < maxAgeMs) return Promise.resolve(last);
  return new Promise(function (resolve, reject) {
    navigator.geolocation.getCurrentPosition(function (position) {
      var found = roundPosition(position.coords.latitude, position.coords.longitude);
      found.time = Date.now();
      save(POSITION_KEY, found);
      resolve(found);
    }, function (error) {
      if (last) resolve(last);
      else reject(new Error('No location (' + ((error && error.message) || 'unknown') + '). Allow it, or pick a station in the Tides settings.'));
    }, { enableHighAccuracy: false, timeout: LOCATION_TIMEOUT_MS, maximumAge: maxAgeMs });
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

// Resolves to the cached or fetched tides: {place, fetched, tides, service, name, latitude, longitude, isStandIn}.
function currentTides(isSettings) {
  var station = chosenStation();
  var where = station ? Promise.resolve({ station: station.key })
    : findPosition(isSettings ? 0 : LOCATION_MS).then(function (position) {
      return { station: null, latitude: position.latitude, longitude: position.longitude };
    });
  return where.then(function (place) {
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

function toProperties(cache, around, now, units) {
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
    var around = tidesAround(results[0].tides, now);
    if (!around.ahead.length) {
      // Far from any sea there is nothing to show, and that is a proper answer.
      if (!results[0].tides.length) respond.data({ validUntilMs: Date.now() + LOCATION_MS, instances: [] });
      else respond.error('PLUGIN_UNAVAILABLE', 'The saved tides have run out. Check the internet connection.');
      return;
    }
    respond.data({
      validUntilMs: Math.min(Date.now() + ANSWER_MS, around.ahead[0].time * 1000),
      instances: [{ instanceId: 'station', properties: toProperties(results[0], around, now, results[1]) }],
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
    var cache = results[0];
    var units = results[1];
    var service = SERVICES[cache.service];
    var now = Date.now() / 1000;
    var around = tidesAround(cache.tides, now);
    state.nearby = nearbyRows();
    if (!cache.tides.length) {
      state.problem = 'There is no sea within about 30 km of here. Pick a station if you need one.';
      return state;
    }
    state.place = {
      name: cache.name, service: service.name, level: service.level, notice: service.notice || null, isStandIn: !!cache.isStandIn,
      km: cache.place.station ? null : Math.round(distanceKm(cache.place.latitude, cache.place.longitude, cache.latitude, cache.longitude)),
    };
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
