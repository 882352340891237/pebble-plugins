// SPDX-License-Identifier: GPL-3.0-only
// Places, stations and tide arithmetic. Nothing in here talks to the phone or the internet, so tests/ can run
// it by itself. A tide is {time, height, high}: seconds since 1970, metres, and true for high water.

var EARTH_RADIUS_KM = 6371;
var STATION_REACH_KM = 25;      // farther than this, a station's tide says little about yours
var SEA_RINGS_DEGREES = [0.14, 0.28];
var MIN_RANGE_METRES = 0.05;
var MIN_GAP_SECONDS = 2 * 3600;

function distanceKm(latitudeA, longitudeA, latitudeB, longitudeB) {
  var radians = Math.PI / 180;
  var east = (((longitudeB - longitudeA + 540) % 360) - 180) * radians *
    Math.cos((latitudeA + latitudeB) / 2 * radians);
  var north = (latitudeB - latitudeA) * radians;
  return Math.sqrt(east * east + north * north) * EARTH_RADIUS_KM;
}

// The middle of a fixed grid square about 1 km wide. Every position sent off the phone goes through this. The
// grid never moves and nothing is random, so asking again from the same spot gives nothing more away.
function roundPosition(latitude, longitude) {
  var step = 0.01;
  var roundedLatitude = (Math.floor(latitude / step) + 0.5) * step;
  // Wider steps towards the poles keep the squares about 1 km wide, a whole number of them around the globe.
  var columns = Math.max(1, Math.round(360 * Math.max(0.05, Math.cos(roundedLatitude * Math.PI / 180)) / step));
  var column = Math.floor((((longitude + 180) % 360) + 360) % 360 / 360 * columns);
  return { latitude: roundedLatitude, longitude: (column + 0.5) * 360 / columns - 180 };
}

// The square at the shore, then two rings of eight around it, about 15 and 30 km out: the ocean model has no answer
// for a square on land, and this finds the nearest water it knows in one request.
function seaCandidates(latitude, longitude) {
  var points = [roundPosition(latitude, longitude)];
  var stretch = 1 / Math.max(0.2, Math.cos(latitude * Math.PI / 180));
  SEA_RINGS_DEGREES.forEach(function (radius) {
    for (var i = 0; i < 8; i++) {
      var angle = i * Math.PI / 4;
      points.push(roundPosition(
        Math.max(-89.9, Math.min(89.9, latitude + radius * Math.cos(angle))),
        ((longitude + radius * stretch * Math.sin(angle) + 540) % 360) - 180
      ));
    }
  });
  return points;
}

// ---- Stations ----

var allStations = null;

// Every official station: [{key, service, id, name, latitude, longitude}]. The key is what the settings save.
function stations() {
  if (allStations) return allStations;
  allStations = [];
  Object.keys(STATION_DATA).forEach(function (service) {
    STATION_DATA[service].forEach(function (row) {
      allStations.push({
        key: service + ':' + row[0], service: service, id: String(row[0]), name: row[1] || String(row[0]),
        latitude: row[2] / 1000, longitude: row[3] / 1000,
      });
    });
  });
  return allStations;
}

function stationByKey(key) {
  return stations().filter(function (station) { return station.key === key; })[0] || null;
}

// The stations within reachKm, nearest first, each with its distance.
function stationsNear(latitude, longitude, reachKm) {
  return stations().map(function (station) {
    return { station: station, km: distanceKm(latitude, longitude, station.latitude, station.longitude) };
  }).filter(function (entry) { return entry.km <= reachKm; })
    .sort(function (a, b) { return a.km - b.km; });
}

// Stations with no water near them on the map in coast_data.js.
function isRiverStation(station) {
  return COAST_DATA.riverStations.indexOf(stations().indexOf(station)) >= 0;
}

// Lower case without accents, so "trois rivieres" finds "Trois-Rivières".
function searchable(text) {
  return text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

function searchStations(text, limit) {
  var words = searchable(text).split(/[\s,]+/).filter(Boolean);
  if (!words.length) return [];
  return stations().map(function (station) {
    var name = searchable(station.name);
    var matches = words.every(function (word) { return name.indexOf(word) >= 0; });
    return { station: station, name: name, rank: !matches ? -1 : name.indexOf(words[0]) === 0 ? 0 : 1 };
  }).filter(function (entry) { return entry.rank >= 0; })
    .sort(function (a, b) { return a.rank - b.rank || (a.name < b.name ? -1 : 1); })
    .slice(0, limit).map(function (entry) { return entry.station; });
}

// Mainland Norway's coast. Kartverket answers for any point on it, and says so when a point is off it.
function isNearNorway(latitude, longitude) {
  return latitude > 57.8 && latitude < 71.5 && longitude > 4 && longitude < 31.5;
}

// ---- Tides ----

// Marks each entry of a list of {time, height} as high or low, by its neighbours.
function markHighs(list) {
  list.sort(function (a, b) { return a.time - b.time; });
  return list.map(function (tide, i) {
    var neighbours = [list[i - 1], list[i + 1]].filter(Boolean);
    var sum = neighbours.reduce(function (total, other) { return total + other.height; }, 0);
    return { time: tide.time, height: tide.height, high: neighbours.length > 0 && tide.height > sum / neighbours.length };
  });
}

// Highs and lows of a curve given as samples, each placed with a parabola through the samples around it.
function turningPoints(times, heights) {
  var found = [];
  for (var i = 1; i < heights.length - 1; i++) {
    var before = heights[i - 1];
    var here = heights[i];
    var after = heights[i + 1];
    if (before === null || here === null || after === null) continue;
    var high = here > before && here >= after;
    var low = here < before && here <= after;
    if (!high && !low) continue;
    var bend = before - 2 * here + after;
    var offset = bend ? Math.max(-0.5, Math.min(0.5, 0.5 * (before - after) / bend)) : 0;
    var tide = { time: Math.round(times[i] + offset * (times[i + 1] - times[i])), height: here, high: high };
    var previous = found[found.length - 1];
    if (previous && previous.high === high) {
      // A flat top split in two: keep the more extreme one.
      if (high ? here > previous.height : here < previous.height) found[found.length - 1] = tide;
    } else {
      found.push(tide);
    }
  }
  // Rounding makes tiny high and low pairs around slack water. Drop the smallest until none are left.
  for (;;) {
    var smallest = -1;
    var smallestRange = Infinity;
    for (var j = 0; j + 1 < found.length; j++) {
      var range = Math.abs(found[j + 1].height - found[j].height);
      var gap = found[j + 1].time - found[j].time;
      if ((range < MIN_RANGE_METRES || gap < MIN_GAP_SECONDS) && range < smallestRange) {
        smallest = j;
        smallestRange = range;
      }
    }
    if (smallest < 0) return found;
    found.splice(smallest, 2);
  }
}

// The last tide past and the ones to come.
function tidesAround(tides, now) {
  var ahead = tides.filter(function (tide) { return tide.time > now; });
  var past = tides.filter(function (tide) { return tide.time <= now; });
  return { last: past[past.length - 1] || null, ahead: ahead };
}

// The height now, on a half cosine between the last tide and the next: the usual rule of thumb. Null without both.
function heightNow(last, next, now) {
  if (!last || !next) return null;
  var progress = (now - last.time) / (next.time - last.time);
  return last.height + (next.height - last.height) * (1 - Math.cos(Math.PI * progress)) / 2;
}

// ---- Clock time in LINZ's tables ----

// The Sunday of a month, counted from its start (first = 1) or its end (last = -1), as a UTC midnight.
function sundayOf(year, month, position) {
  var date = new Date(Date.UTC(year, position > 0 ? month : month + 1, position > 0 ? 1 : 0));
  var shift = position > 0 ? (7 - date.getUTCDay()) % 7 : -date.getUTCDay();
  return date.getTime() + shift * 86400000;
}

// Whether daylight time is in force at an instant: from 2 am standard time on the last Sunday of September to
// 3 am daylight time on the first Sunday of April. Both are 14:00 UTC the day before.
function isLinzDaylightTime(milliseconds) {
  var year = new Date(milliseconds).getUTCFullYear();
  var change = 10 * 3600000;
  return milliseconds >= sundayOf(year, 8, -1) - change || milliseconds < sundayOf(year, 3, 1) - change;
}

// Instants, in seconds, that the clocks there show as this local time (given as if it were UTC). Usually one;
// two in the hour that repeats when daylight time ends. standardOffset is minutes ahead of UTC.
function linzInstants(localMilliseconds, standardOffset) {
  return [60, 0].map(function (daylight) {
    var instant = localMilliseconds - (standardOffset + daylight) * 60000;
    return isLinzDaylightTime(instant) === (daylight === 60) ? instant / 1000 : null;
  }).filter(function (instant) { return instant !== null; });
}
