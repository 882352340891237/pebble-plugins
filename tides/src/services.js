// SPDX-License-Identifier: GPL-3.0-only
// The tide services. Each fetcher resolves to {tides, name?, latitude, longitude}, or rejects.
//
// What leaves the phone: a station's id, for every service that has stations. Kartverket (Norway) and Open-Meteo
// (everywhere else) answer for positions, so they get the point on the shore nearest to you, rounded to a square of
// about 1 km.

var REQUEST_TIMEOUT_MS = 20 * 1000;
var DAYS_BACK = 1;       // for the last tide before now
var DAYS_AHEAD = 8;
var HOUR_MS = 3600000;
// Minutes ahead of UTC, in standard time, of LINZ's tables.
var LINZ_OFFSET = 720;
var LINZ_CHATHAM_OFFSET = 765;
var NEAREST_SEA = 'Nearest sea';   // the name of tides from the ocean model

var SERVICES = {
  chs: {
    short: 'CHS', name: 'Canadian Hydrographic Service', level: 'chart datum',
    // Asked for by the service's licence.
    notice: 'This product is not to be used for navigation. It was made by the author of this plugin and contains ' +
      'Canadian Hydrographic Service data, copyright of the Crown. It is not endorsed by the Canadian Hydrographic ' +
      'Service, Fisheries and Oceans Canada or the Crown.',
  },
  linz: { short: 'LINZ', name: 'Land Information New Zealand', level: 'chart datum' },
  marine: { short: 'Marine', name: 'Marine Institute, Ireland', level: 'Malin Head datum, about mean sea level' },
  kartverket: { short: 'Kartv.', name: 'Kartverket, Norway', level: 'chart datum' },
  noaa: { short: 'NOAA', name: 'NOAA', level: 'mean lower low water' },
  openmeteo: { short: 'O-Meteo', name: 'Open-Meteo ocean model', level: 'mean sea level' },
};

function getText(url) {
  return new Promise(function (resolve, reject) {
    var timer = setTimeout(function () { reject(new Error('no answer in time')); }, REQUEST_TIMEOUT_MS);
    fetch(url).then(function (response) {
      if (!response.ok) throw new Error('error ' + response.status);
      return response.text();
    }).then(function (text) {
      clearTimeout(timer);
      resolve(text);
    }, function (error) {
      clearTimeout(timer);
      reject(error);
    });
  });
}

function getJson(url) {
  return getText(url).then(JSON.parse);
}

// The stretch of time to ask for.
function requestSpan() {
  var now = Date.now();
  return { from: new Date(now - DAYS_BACK * 24 * HOUR_MS), to: new Date(now + DAYS_AHEAD * 24 * HOUR_MS) };
}

function isoMinutes(date) {
  return date.toISOString().slice(0, 16);
}

function isoSeconds(date) {
  return date.toISOString().slice(0, 19) + 'Z';
}

// ---- LINZ ----

// Reads a LINZ yearly table: day, weekday, month, year, then up to four pairs of local time and height.
function parseLinzTable(text, standardOffset) {
  var tides = [];
  text.replace(/^\uFEFF/, '').split(/\r?\n/).forEach(function (line) {
    var fields = line.split(',');
    if (!/^\d+$/.test(fields[0]) || !/^\d{4}$/.test(fields[3])) return;
    for (var i = 4; i + 1 < fields.length; i += 2) {
      var clock = /^(\d\d):(\d\d)$/.exec(fields[i].trim());
      var height = parseFloat(fields[i + 1]);
      if (!clock || isNaN(height)) continue;
      var local = Date.UTC(Number(fields[3]), Number(fields[2]) - 1, Number(fields[0]), Number(clock[1]), Number(clock[2]));
      tides.push({ instants: linzInstants(local, standardOffset), height: height });
    }
  });
  // In the hour that repeats, take the one that leaves the more usual gap to the tide before.
  var usualGap = 6.2 * 3600;
  return tides.filter(function (tide) { return tide.instants.length; }).map(function (tide, i, all) {
    var previous = i ? all[i - 1].instants[0] : tide.instants[0] - usualGap;
    var time = tide.instants.slice().sort(function (a, b) {
      return Math.abs(a - previous - usualGap) - Math.abs(b - previous - usualGap);
    })[0];
    return { time: time, height: tide.height };
  });
}

function isChatham(station) {
  return station.latitude < -40 && station.longitude < 0;
}

function fetchLinz(station) {
  var span = requestSpan();
  // The tables run by local year, half a day ahead of UTC.
  var years = [span.from, span.to].map(function (date) {
    return new Date(date.getTime() + 13 * HOUR_MS).getUTCFullYear();
  });
  if (years[0] === years[1]) years.pop();
  return Promise.all(years.map(function (year) {
    return getText('https://static.charts.linz.govt.nz/tide-tables/maj-ports/csv/' +
      encodeURIComponent(station.id + ' ' + year + '.csv')).then(function (text) {
      return parseLinzTable(text, isChatham(station) ? LINZ_CHATHAM_OFFSET : LINZ_OFFSET);
    }, function (error) {
      // One year is enough to go on with, while next year's table is missing.
      if (years.length > 1) return [];
      throw error;
    });
  })).then(function (tables) {
    return markHighs([].concat.apply([], tables)).filter(function (tide) {
      return tide.time * 1000 >= span.from.getTime() && tide.time * 1000 <= span.to.getTime();
    });
  });
}

// ---- NOAA, CHS, Marine Institute ----

function fetchNoaa(station) {
  var span = requestSpan();
  return getJson('https://api.tidesandcurrents.noaa.gov/api/prod/datagetter?product=predictions' +
    '&application=pebble-tides-plugin&begin_date=' + isoMinutes(span.from).slice(0, 10).replace(/-/g, '') +
    '&range=' + (DAYS_BACK + DAYS_AHEAD) * 24 + '&datum=MLLW&station=' + encodeURIComponent(station.id) +
    '&time_zone=gmt&units=metric&interval=hilo&format=json').then(function (reply) {
    return reply.predictions.map(function (row) {
      return { time: Date.parse(row.t.replace(' ', 'T') + ':00Z') / 1000, height: parseFloat(row.v), high: row.type.charAt(0) === 'H' };
    });
  });
}

function fetchChs(station) {
  var span = requestSpan();
  return getJson('https://api-iwls.dfo-mpo.gc.ca/api/v1/stations/' + encodeURIComponent(station.id) +
    '/data?time-series-code=wlp-hilo&from=' + isoSeconds(span.from) + '&to=' + isoSeconds(span.to)).then(function (rows) {
    return markHighs(rows.map(function (row) { return { time: Date.parse(row.eventDate) / 1000, height: row.value }; }));
  });
}

function fetchMarine(station) {
  var span = requestSpan();
  return getJson('https://erddap.marine.ie/erddap/tabledap/IMI_TidePrediction_HighLow.json?' +
    'time,tide_time_category,Water_Level_ODMalin&stationID=' + encodeURIComponent('"' + station.id + '"') +
    '&time' + encodeURIComponent('>=' + isoSeconds(span.from)) +
    '&time' + encodeURIComponent('<=' + isoSeconds(span.to))).then(function (reply) {
    return reply.table.rows.map(function (row) {
      return { time: Date.parse(row[0]) / 1000, height: row[2], high: row[1] === 'HIGH' };
    });
  });
}

var STATION_FETCHERS = { chs: fetchChs, linz: fetchLinz, marine: fetchMarine, noaa: fetchNoaa };

// Anything short of a couple of tides is no answer, whatever the service.
function checked(tides) {
  var good = tides.filter(function (tide) { return isFinite(tide.time) && isFinite(tide.height); });
  if (good.length < 2) throw new Error('no tides in the answer');
  return good.sort(function (a, b) { return a.time - b.time; });
}

function fetchStation(station) {
  return STATION_FETCHERS[station.service](station).then(function (tides) {
    return {
      tides: checked(tides), service: station.service, name: station.name,
      latitude: station.latitude, longitude: station.longitude,
    };
  });
}

// ---- By position: Norway, and everywhere else ----

function fetchKartverket(latitude, longitude) {
  var span = requestSpan();
  var point = roundPosition(latitude, longitude);
  return getText('https://vannstand.kartverket.no/tideapi.php?tide_request=locationdata&lat=' + point.latitude.toFixed(3) +
    '&lon=' + point.longitude.toFixed(3) + '&fromtime=' + isoMinutes(span.from) + '&totime=' + isoMinutes(span.to) +
    '&datatype=tab&refcode=cd&lang=en&interval=60&dst=0&tzone=0').then(function (text) {
    var tides = [];
    var pattern = /<waterlevel\s+value="([-\d.]+)"\s+time="([^"]+)"\s+flag="(high|low)"/g;
    for (var match = pattern.exec(text); match; match = pattern.exec(text)) {
      tides.push({ time: Date.parse(match[2]) / 1000, height: parseFloat(match[1]) / 100, high: match[3] === 'high' });
    }
    var name = /<location\s[^>]*name="([^"]+)"/.exec(text);
    return {
      tides: checked(tides), service: 'kartverket', name: name ? name[1] : 'Norway',
      latitude: point.latitude, longitude: point.longitude,
    };
  });
}

// The model's times run early. Its hourly values look like averages of the hour that follows, which is half an hour
// too soon, and that is what tides at stations on open coasts show: 30 to 35 minutes, on
// several continents (190 stations compared, December 2026).
var MODEL_LAG_SECONDS = 30 * 60;

// Water across a piece of land counts as this much farther for each shore in between, so a place on a neck of land gets
// its own side.
var LAND_PENALTY_KM = 10;

// Resolves with no tides when there's no sea within about 30 km.
function fetchOpenMeteo(latitude, longitude) {
  var points = seaCandidates(latitude, longitude);
  var shore = nearestSea(latitude, longitude);
  var water = shore ? shore.offshore : { latitude: latitude, longitude: longitude };
  function list(field) {
    return points.map(function (point) { return point[field].toFixed(3); }).join(',');
  }
  return getJson('https://marine-api.open-meteo.com/v1/marine?latitude=' + list('latitude') + '&longitude=' + list('longitude') +
    '&minutely_15=sea_level_height_msl&hourly=sea_level_height_msl&past_days=' + DAYS_BACK + '&forecast_days=' + DAYS_AHEAD +
    '&timeformat=unixtime&timezone=GMT&cell_selection=sea').then(function (reply) {
    var nearest = null;
    [].concat(reply).forEach(function (place, i) {
      var tides = [];
      ['minutely_15', 'hourly'].forEach(function (step) {
        var samples = place[step];
        if (tides.length < 4 && samples && samples.sea_level_height_msl) {
          tides = turningPoints(samples.time, samples.sea_level_height_msl).map(function (tide) {
            return { time: tide.time + MODEL_LAG_SECONDS, height: tide.height, high: tide.high };
          });
        }
      });
      if (tides.length < 2) return;
      // The shore's own square wins, unless its water is on the other side of land.
      var km = (i === 0 ? 0 : distanceKm(latitude, longitude, place.latitude, place.longitude)) +
        LAND_PENALTY_KM * shoresBetween(water, place);
      if (!nearest || km < nearest.km) nearest = { km: km, tides: tides, place: place };
    });
    return {
      tides: nearest ? nearest.tides : [], service: 'openmeteo', name: NEAREST_SEA,
      latitude: nearest ? nearest.place.latitude : latitude, longitude: nearest ? nearest.place.longitude : longitude,
    };
  });
}

// Tides for a point on the shore without a station: Norway's service, or else the ocean model.
function fetchForPosition(latitude, longitude) {
  if (!isNearNorway(latitude, longitude)) return fetchOpenMeteo(latitude, longitude);
  return fetchKartverket(latitude, longitude).catch(function (error) {
    // Sweden's coast ends up here every time, and that's no failure.
    console.log('tides: Kartverket failed, ' + error.message);
    return fetchOpenMeteo(latitude, longitude);
  });
}
