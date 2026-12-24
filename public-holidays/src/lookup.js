// SPDX-License-Identifier: GPL-3.0-only
// Finds places and their holidays in HOLIDAY_DATA and PLACE_DATA. Nothing in here talks to the phone, so
// tests/ can run it by itself.

var DAY_MS = 86400000;
// How far out from a coast, or a cell the map leaves blank, to look for the nearest land.
var MAX_SEARCH_DEGREES = 0.5;

var decodedCells = null;

// One index into PLACE_DATA.codes per cell, north to south, west to east.
function placeCells() {
  if (decodedCells) return decodedCells;
  var width = 360 * PLACE_DATA.cellsPerDegree;
  var height = 180 * PLACE_DATA.cellsPerDegree;
  var bytes = atob(PLACE_DATA.cells);
  var cells = new Uint16Array(width * height);
  var position = 0;

  function readVarint() {
    var number = 0;
    var shift = 0;
    var byte;
    do {
      byte = bytes.charCodeAt(position++);
      number |= (byte & 127) << shift;
      shift += 7;
    } while (byte & 128);
    return number;
  }

  for (var cell = 0; cell < cells.length;) {
    var runLength = readVarint();
    var codeIndex = readVarint();
    cells.fill(codeIndex, cell, cell + runLength);
    cell += runLength;
  }
  decodedCells = cells;
  return cells;
}

// The place code for a position, such as "GB-SCT" or "CL"; "" when it is far from any land.
function placeAt(latitude, longitude) {
  var perDegree = PLACE_DATA.cellsPerDegree;
  var width = 360 * perDegree;
  var height = 180 * perDegree;
  var cells = placeCells();
  var row = Math.min(height - 1, Math.max(0, Math.floor((90 - latitude) * perDegree)));
  var column = Math.floor((longitude + 180) * perDegree);

  function codeIndexAt(r, c) {
    return r < 0 || r >= height ? 0 : cells[r * width + ((c % width) + width) % width];
  }

  var here = codeIndexAt(row, column);
  if (here) return PLACE_DATA.codes[here];

  var reach = MAX_SEARCH_DEGREES * perDegree;
  var eastScale = Math.cos(latitude * Math.PI / 180);
  var nearest = 0;
  var nearestDistance = Infinity;
  for (var down = -reach; down <= reach; down++) {
    for (var across = -reach; across <= reach; across++) {
      var distance = down * down + across * across * eastScale * eastScale;
      if (distance >= nearestDistance || distance > reach * reach) continue;
      var index = codeIndexAt(row + down, column + across);
      if (index) {
        nearest = index;
        nearestDistance = distance;
      }
    }
  }
  return PLACE_DATA.codes[nearest];
}

function countryOf(code) {
  return code.split('-')[0];
}

// "United Kingdom, Scotland". Also names countries that have no holiday list.
function placeName(code) {
  var country = countryOf(code);
  var countryPlace = HOLIDAY_DATA.places[country];
  var name = countryPlace ? countryPlace.name : PLACE_DATA.missing[country] || country;
  var region = code !== country && HOLIDAY_DATA.places[code];
  return region ? name + ', ' + region.name : name;
}

// The code whose list to use: the place itself, else its country, else null when there is no list.
function listCode(code) {
  if (HOLIDAY_DATA.places[code]) return code;
  var country = countryOf(code);
  return HOLIDAY_DATA.places[country] ? country : null;
}

// Today as a day number: whole days since 1 January of the first year in the data, by the phone's own clock.
function dayNumber(date) {
  return Math.round((Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) -
    Date.UTC(HOLIDAY_DATA.firstYear, 0, 1)) / DAY_MS);
}

// Local midnight at the start of a day number.
function dateOfDay(day) {
  return new Date(HOLIDAY_DATA.firstYear, 0, 1 + day);
}

// The next holidays from a day number on, that day included: [{day, name, shortName}, ...], soonest first.
function holidaysFrom(code, firstDay, limit) {
  var listed = listCode(code);
  if (!listed) return [];
  var place = HOLIDAY_DATA.places[listed];
  var days = place.days !== undefined ? place.days : HOLIDAY_DATA.places[countryOf(listed)].days;
  var found = [];
  days.split(',').forEach(function (entry) {
    var parts = entry.split(':');
    var name = HOLIDAY_DATA.names[parts[0]];
    if (!name) return;
    for (var i = 0; i < parts[1].length; i += 3) {
      var day = parseInt(parts[1].substr(i, 3), 36);
      if (day >= firstDay) found.push({ day: day, name: name[0], shortName: name[1] });
    }
  });
  found.sort(function (a, b) { return a.day - b.day; });
  return found.slice(0, limit);
}
