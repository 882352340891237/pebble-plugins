// SPDX-License-Identifier: GPL-3.0-only
// The nearest sea to a position, worked out on the phone from the coastline in coast_data.js.
//
// Stands alone: it needs COAST_DATA and nothing else, so another app can take the two files as they are.
//   nearestSea(latitude, longitude)  the closest shore, or null when it's farther than SEA_REACH_KM.
//                                    Lakes don't count.
//   shoresBetween(from, to)          how many times a straight line crosses the coast

var SEA_REACH_KM = 100;
var OFFSHORE_KM = 0.7;
var KM_PER_DEGREE = 111.2;

var coastTiles = {};   // decoded so far, by "south,west"

// The lines of one square degree: [{station, ys, xs}], in degrees. station is an index, or -1 for none.
function coastTile(south, west) {
  var key = south + ',' + west;
  if (coastTiles[key]) return coastTiles[key];
  var lines = [];
  var text = COAST_DATA.tiles[key];
  if (text) {
    var bytes = atob(text);
    var place = 0;
    var next = function () {
      var number = 0;
      var shift = 0;
      var byte;
      do {
        byte = bytes.charCodeAt(place++);
        number |= (byte & 127) << shift;
        shift += 7;
      } while (byte & 128);
      return number;
    };
    var step = function () {
      var number = next();
      return number & 1 ? -(number + 1) / 2 : number / 2;
    };
    while (place < bytes.length) {
      var line = { station: next() - 1, ys: [], xs: [] };
      var count = next();
      var y = next();
      var x = next();
      for (var i = 0; i < count; i++) {
        if (i) {
          y += step();
          x += step();
        }
        line.ys.push(south + y / COAST_DATA.unitsPerDegree);
        line.xs.push(west + x / COAST_DATA.unitsPerDegree);
      }
      lines.push(line);
    }
  }
  coastTiles[key] = lines;
  return lines;
}

function wrapLongitude(longitude) {
  return ((longitude + 540) % 360 + 360) % 360 - 180;
}

// The square degrees with a coast within reachKm, nearest first: [{south, west, km}].
function tilesAround(latitude, longitude, kmPerLongitude, reachKm) {
  var tiles = [];
  var rows = reachKm / KM_PER_DEGREE;
  var columns = Math.min(180, reachKm / kmPerLongitude);
  for (var south = Math.floor(latitude - rows); south <= Math.floor(latitude + rows); south++) {
    for (var west = Math.floor(longitude - columns); west <= Math.floor(longitude + columns); west++) {
      var wrapped = wrapLongitude(west);
      if (!COAST_DATA.tiles[south + ',' + wrapped]) continue;
      var north = Math.max(south - latitude, 0, latitude - south - 1) * KM_PER_DEGREE;
      var east = Math.max(west - longitude, 0, longitude - west - 1) * kmPerLongitude;
      var km = Math.sqrt(north * north + east * east);
      if (km <= reachKm) tiles.push({ south: south, west: wrapped, km: km });
    }
  }
  return tiles.sort(function (a, b) { return a.km - b.km; });
}

// Returns {km, bearing, latitude, longitude, station, isAtSea, offshore}, or null. bearing is in degrees from north.
// offshore is a point in the water, OFFSHORE_KM straight out from the shore.
// station is the index in STATION_DATA's order of the station nearest to that shore
// by water, or -1.
function nearestSea(latitude, longitude) {
  var kmPerLongitude = KM_PER_DEGREE * Math.max(0.02, Math.cos(latitude * Math.PI / 180));
  var best = null;
  tilesAround(latitude, longitude, kmPerLongitude, SEA_REACH_KM).forEach(function (tile) {
    if (best && tile.km > best.km) return;
    coastTile(tile.south, tile.west).forEach(function (line) {
      // Everything in km from the position.
      var ax = wrapLongitude(line.xs[0] - longitude) * kmPerLongitude;
      var ay = (line.ys[0] - latitude) * KM_PER_DEGREE;
      for (var i = 1; i < line.xs.length; i++) {
        var bx = wrapLongitude(line.xs[i] - longitude) * kmPerLongitude;
        var by = (line.ys[i] - latitude) * KM_PER_DEGREE;
        var dx = bx - ax;
        var dy = by - ay;
        var length = dx * dx + dy * dy;
        var along = length ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / length)) : 0;
        var x = ax + along * dx;
        var y = ay + along * dy;
        var km = Math.sqrt(x * x + y * y);
        // How squarely the shore is seen, and from which side: land is on the left, so land is positive.
        var side = length && km ? (dy * x - dx * y) / (Math.sqrt(length) * km) : 0;
        // Two steps that share the nearest corner tie, and the one seen more squarely knows the side. When both see it
        // the same, as at the tip of a spit drawn as one line, land is the better guess.
        if (!best || km < best.km - 1e-6 ||
            (km < best.km + 1e-6 && Math.abs(side) + (side > 0 ? 0.05 : 0) > Math.abs(best.side) + (best.side > 0 ? 0.05 : 0))) {
          best = { km: km, x: x, y: y, side: side, outX: length ? dy / Math.sqrt(length) : 0, outY: length ? -dx / Math.sqrt(length) : 0, station: line.station };
        }
        ax = bx;
        ay = by;
      }
    });
  });
  if (!best || best.km > SEA_REACH_KM) return null;
  var at = function (x, y) {
    return { latitude: latitude + y / KM_PER_DEGREE, longitude: wrapLongitude(longitude + x / kmPerLongitude) };
  };
  var shore = at(best.x, best.y);
  return {
    km: best.km,
    bearing: (Math.atan2(best.x, best.y) * 180 / Math.PI + 360) % 360,
    latitude: shore.latitude,
    longitude: shore.longitude,
    station: best.station,
    isAtSea: best.side < 0,
    offshore: at(best.x + best.outX * OFFSHORE_KM, best.y + best.outY * OFFSHORE_KM),
  };
}

// from and to are {latitude, longitude}, no more than a degree or two apart.
function shoresBetween(from, to) {
  var width = wrapLongitude(to.longitude - from.longitude);
  var height = to.latitude - from.latitude;
  var count = 0;
  for (var south = Math.floor(Math.min(from.latitude, to.latitude)); south <= Math.max(from.latitude, to.latitude); south++) {
    for (var west = Math.floor(from.longitude + Math.min(0, width)); west <= from.longitude + Math.max(0, width); west++) {
      coastTile(south, wrapLongitude(west)).forEach(function (line) {
        var ax = wrapLongitude(line.xs[0] - from.longitude);
        var ay = line.ys[0] - from.latitude;
        for (var i = 1; i < line.xs.length; i++) {
          var bx = wrapLongitude(line.xs[i] - from.longitude);
          var by = line.ys[i] - from.latitude;
          var sideA = width * ay - height * ax;
          var sideB = width * by - height * bx;
          if (sideA < 0 !== sideB < 0) {
            // Where along the way the coast is met.
            var share = sideA / (sideA - sideB);
            var x = ax + share * (bx - ax);
            var y = ay + share * (by - ay);
            var along = (x * width + y * height) / (width * width + height * height);
            if (along >= 0 && along <= 1) count++;
          }
          ax = bx;
          ay = by;
        }
      });
    }
  }
  return count;
}
