// SPDX-License-Identifier: GPL-3.0-only
// Builds src/holiday_data.js: the public holidays of every country, and of each region that differs, for ten years.
//
// Run:  NODE_PATH=<folder>/node_modules node tools/build_holidays.js [first year]
//       (after `npm install date-holidays` in that folder)
//
// Source: date-holidays by commenthol, https://github.com/commenthol/date-holidays
//         (code ISC, holiday data CC BY-SA 4.0). The output is a changed version of that data, so it is
//         CC BY-SA 4.0 too.
//
// The output has these parts:
//   firstYear, lastYear
//   names    [[full name, short name], ...]
//   places   {"GB": {name, days}, "GB-SCT": {name, days}, "IT-25-MI": {name, days}, ...}
//            Countries, their regions, and the towns, islands and districts with a day of their own.
//            A region is listed even when its days match the country's; it then has no `days` of its own.
//   days     "nameIndex:dddddd..., ..." where each ddd is a day number in base 36, counted from 1 January of firstYear
'use strict';

const fs = require('fs');
const path = require('path');
const Holidays = require('date-holidays');
const { shortName } = require('./short_names');
const nameFixes = require('./name_fixes.json');   // plainer names for places, and for holidays in some places

const YEARS = 10;
const DAY_MS = 86400000;
const NOON_MS = DAY_MS / 2;
const PUBLIC_TYPES = new Set(['public', 'bank']);
const firstYear = Number(process.argv[2]) || new Date().getUTCFullYear();
const lastYear = firstYear + YEARS - 1;
const epoch = Date.UTC(firstYear, 0, 1);
const dayCount = (Date.UTC(lastYear + 1, 0, 1) - epoch) / DAY_MS;

const names = [];
const nameIndexes = new Map();

function indexOfName(fullName) {
  if (!nameIndexes.has(fullName)) {
    nameIndexes.set(fullName, names.length);
    names.push([fullName, shortName(fullName)]);
  }
  return nameIndexes.get(fullName);
}

function fullName(holiday, codes) {
  const code = codes.join('-');
  let name = holiday.name
    .replace(/[’′]/g, "'")
    .replace(/ \((substitute day|substitutes)\)$/, ' (observed)')
    .replace(/^End of Ramadan \((.*?)\)/, '$1')
    .replace(/^Feast of the Sacrifice \((.*?)\)/, '$1');
  for (const { places: fixedPlaces, names: fixes } of nameFixes.holidays) {
    if (!fixedPlaces.some(place => code === place || code.startsWith(`${place}-`))) continue;
    for (const [from, to] of Object.entries(fixes)) name = name.replace(from, to);
  }
  // Some days only become a holiday in the afternoon.
  const startTime = holiday.date.slice(11, 16);
  if (startTime >= '12:00') name += ` (from ${startTime})`;
  return name;
}

// Map of day number -> name index. When two holidays share a day, the first one listed is kept.
function daysOf(codes) {
  const calendar = new Holidays(...codes);
  const days = new Map();
  for (let year = firstYear - 1; year <= lastYear; year++) {
    for (const holiday of calendar.getHolidays(year, 'en') || []) {
      if (!PUBLIC_TYPES.has(holiday.type)) continue;
      const [y, m, d] = holiday.date.slice(0, 10).split('-').map(Number);
      const firstDay = (Date.UTC(y, m - 1, d) - epoch) / DAY_MS;
      // Eid, Lunar New Year and others last several days. Ignore the odd hour from daylight saving
      // and the part day before a holiday that starts at midday.
      const length = Math.max(1, Math.round((holiday.end - holiday.start - NOON_MS / 2) / DAY_MS));
      for (let day = firstDay; day < firstDay + length; day++) {
        if (day >= 0 && day < dayCount && !days.has(day)) days.set(day, indexOfName(fullName(holiday, codes)));
      }
    }
  }
  return days;
}

function encode(days) {
  const byName = new Map();
  for (const day of [...days.keys()].sort((a, b) => a - b)) {
    const index = days.get(day);
    byName.set(index, (byName.get(index) || '') + day.toString(36).padStart(3, '0'));
  }
  return [...byName].sort((a, b) => a[0] - b[0]).map(([index, text]) => `${index}:${text}`).join(',');
}

const lookup = new Holidays();
const countries = lookup.getCountries('en');
const places = {};
for (const country of Object.keys(countries).sort()) {
  const countryDays = encode(daysOf([country]));
  places[country] = { name: countries[country], days: countryDays };
  const states = lookup.getStates(country, 'en') || {};
  for (const state of Object.keys(states).sort()) {
    const stateDays = encode(daysOf([country, state]));
    const code = `${country}-${state}`;
    const place = { name: nameFixes.places[code] || states[state] };
    if (stateDays !== countryDays) place.days = stateDays;
    places[code] = place;
    const localPlaces = lookup.getRegions(country, state, 'en') || {};
    for (const local of Object.keys(localPlaces).sort()) {
      const localDays = encode(daysOf([country, state, local]));
      if (localDays === stateDays) continue;
      const localCode = `${code}-${local}`;
      const localName = nameFixes.places[localCode] || localPlaces[local];
      const region = localName === place.name ? 'city' : place.name;
      places[localCode] = { name: `${localName} (${region})`, days: localDays };
    }
  }
}

const header = `// Generated by tools/build_holidays.js. Do not edit.
// Public holiday data from date-holidays by commenthol (https://github.com/commenthol/date-holidays), changed:
// cut down to public holidays for ${firstYear}-${lastYear}, some names shortened. Licence: CC BY-SA 4.0,
// https://creativecommons.org/licenses/by-sa/4.0/
`;
const output = path.join(__dirname, '..', 'src', 'holiday_data.js');
fs.writeFileSync(output, `${header}var HOLIDAY_DATA = ${JSON.stringify({ firstYear, lastYear, names, places })};\n`);

const longest = Math.max(...names.map(([, short]) => short.length));
console.log(`${fs.statSync(output).size} bytes, ${Object.keys(countries).length} countries, ` +
  `${Object.keys(places).length} places, ${names.length} names, longest short name ${longest}`);
