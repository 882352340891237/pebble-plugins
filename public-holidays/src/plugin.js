// SPDX-License-Identifier: GPL-3.0-only
// The plugin itself: answers apps that read holidays/holiday, and the settings page.
// A plugin is started fresh for every request, so anything to remember goes in localStorage.

var SOURCE = 'holidays/holiday';
var DEFAULT_LIMIT = 10;
var MAX_LIMIT = 200;
var PREVIEW_COUNT = 12;

var CHOSEN_PLACE_KEY = 'chosenPlace';     // place code picked in the settings; missing means "where I am"
var LOCATED_PLACE_KEY = 'locatedPlace';   // last place code found from the phone's position, never the position itself
var LOCATED_TIME_KEY = 'locatedTime';
var LOCATION_MAX_AGE_MS = 60 * 60 * 1000;
var LOCATION_TIMEOUT_MS = 10 * 1000;

var WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
var MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October',
  'November', 'December'];

// ---- Where ----

function currentPosition(maxAgeMs) {
  return new Promise(function (resolve, reject) {
    navigator.geolocation.getCurrentPosition(resolve, function (error) {
      reject(new Error((error && error.message) || 'no position'));
    }, { enableHighAccuracy: false, timeout: LOCATION_TIMEOUT_MS, maximumAge: maxAgeMs });
  });
}

// Resolves to a place code. A place found less than maxAgeMs ago is used as it is. When the position can't be
// had, the last place found still counts; with none, this rejects.
function locatedPlace(maxAgeMs) {
  var last = localStorage.getItem(LOCATED_PLACE_KEY);
  var age = Date.now() - Number(localStorage.getItem(LOCATED_TIME_KEY) || 0);
  if (last && age >= 0 && age < maxAgeMs) return Promise.resolve(last);

  return currentPosition(maxAgeMs).then(function (position) {
    var code = placeAt(position.coords.latitude, position.coords.longitude);
    if (!code) {
      // At sea: stay with the last country.
      if (last) return last;
      throw new Error('no country here');
    }
    localStorage.setItem(LOCATED_PLACE_KEY, code);
    localStorage.setItem(LOCATED_TIME_KEY, String(Date.now()));
    return code;
  }).catch(function (error) {
    if (last) return last;
    throw error;
  });
}

function chosenPlace() {
  var code = localStorage.getItem(CHOSEN_PLACE_KEY);
  return code && HOLIDAY_DATA.places[code] ? code : null;
}

function activePlace(maxAgeMs) {
  var chosen = chosenPlace();
  return chosen ? Promise.resolve(chosen) : locatedPlace(maxAgeMs);
}

// ---- What an app gets ----

// Month first for the languages and countries that write it that way, by the phone's or watch's own language.
function isMonthFirst() {
  // The SDK's emulator has no readSource yet.
  if (!Pebble.readSource) return Promise.resolve(false);
  return Pebble.readSource({ category: 'preferences', item: 'units' }).then(function (envelope) {
    var locale = envelope.instances[0].properties.locale.shortText.text;
    return /^en-(US|PH)$/.test(locale.replace('_', '-'));
  }).catch(function () {
    return false;
  });
}

function dayAndMonth(date, monthNames, monthFirst) {
  var month = monthNames[date.getMonth()];
  return monthFirst ? month + ' ' + date.getDate() : date.getDate() + ' ' + month;
}

function abbreviate(name) {
  return name.slice(0, 3);
}

function daysLeftTexts(daysLeft) {
  if (daysLeft === 0) return { short: 'Today', long: 'Today' };
  if (daysLeft === 1) return { short: '1 day', long: 'Tomorrow' };
  return { short: daysLeft + (daysLeft < 1000 ? ' days' : 'd'), long: 'In ' + daysLeft + ' days' };
}

function toInstance(holiday, position, today, code, monthFirst) {
  var date = dateOfDay(holiday.day);
  var daysLeft = holiday.day - today;
  var left = daysLeftTexts(daysLeft);
  var isToday = daysLeft === 0;
  return {
    // By position, so a slot set to "the next holiday" keeps working once that holiday is over.
    instanceId: position === 0 ? 'next' : 'next-' + (position + 1),
    properties: {
      name: { shortText: { text: holiday.shortName }, longText: { text: holiday.name } },
      date: {
        timestamp: { value: Math.floor(date.getTime() / 1000) },
        shortText: { text: dayAndMonth(date, MONTHS.map(abbreviate), monthFirst) },
        longText: { text: WEEKDAYS[date.getDay()] + ' ' + dayAndMonth(date, MONTHS, monthFirst) },
      },
      days_left: {
        numericValue: { value: daysLeft, unit: 'days' },
        shortText: { text: left.short },
        longText: { text: left.long },
      },
      summary: { longText: { text: holiday.name + ': ' + left.long.toLowerCase() } },
      is_today: { boolean: { value: isToday }, shortText: { text: isToday ? 'Yes' : 'No' } },
      place: { shortText: { text: countryOf(code) }, longText: { text: placeName(code) } },
    },
  };
}

function nextMidnight(now) {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime();
}

Pebble.registerSourceHandler(function (request, respond) {
  if (request.category + '/' + request.item !== SOURCE) {
    respond.error('PLUGIN_UNAVAILABLE');
    return;
  }
  var limit = Math.min(MAX_LIMIT, Math.max(1, Math.floor(Number(request.limit)) || DEFAULT_LIMIT));
  return Promise.all([activePlace(LOCATION_MAX_AGE_MS), isMonthFirst()]).then(function (results) {
    var code = results[0];
    var monthFirst = results[1];
    var now = new Date();
    var today = dayNumber(now);
    respond.data({
      validUntilMs: nextMidnight(now),
      instances: holidaysFrom(code, today, limit).map(function (holiday, position) {
        return toInstance(holiday, position, today, code, monthFirst);
      }),
    });
  }, function (error) {
    respond.error('PERMISSION_DENIED', 'No location (' + error.message +
      '). Allow it, or pick a country in the Public Holidays settings.');
  });
});

// ---- Settings page ----

// Every place with a list, for the pickers: [{code, name, regions: [{code, name}]}], by name.
function placeChoices() {
  function byName(a, b) { return a.name.localeCompare(b.name); }
  var countries = {};
  Object.keys(HOLIDAY_DATA.places).forEach(function (code) {
    var country = countryOf(code);
    var name = HOLIDAY_DATA.places[code].name;
    if (code === country) countries[country] = { code: code, name: name, regions: [] };
  });
  Object.keys(HOLIDAY_DATA.places).forEach(function (code) {
    var country = countryOf(code);
    if (code !== country) countries[country].regions.push({ code: code, name: HOLIDAY_DATA.places[code].name });
  });
  return Object.keys(countries).map(function (country) {
    countries[country].regions.sort(byName);
    return countries[country];
  }).sort(byName);
}

function settingsState(withChoices) {
  var state = { chosen: chosenPlace(), lastYear: HOLIDAY_DATA.lastYear };
  if (withChoices) state.choices = placeChoices();
  // The page always looks again, so someone who has just travelled sees the new place.
  return Promise.all([activePlace(0), isMonthFirst()]).then(function (results) {
    var code = results[0];
    var today = dayNumber(new Date());
    state.place = { code: code, name: placeName(code), listCode: listCode(code) };
    state.holidays = holidaysFrom(code, today, PREVIEW_COUNT).map(function (holiday) {
      var date = dateOfDay(holiday.day);
      return {
        name: holiday.name,
        date: abbreviate(WEEKDAYS[date.getDay()]) + ' ' + dayAndMonth(date, MONTHS.map(abbreviate), results[1]) +
          ' ' + date.getFullYear(),
        left: daysLeftTexts(holiday.day - today).long,
      };
    });
    return state;
  }).catch(function () {
    state.place = null;
    state.holidays = [];
    return state;
  });
}

Pebble.registerConfigHandler(function (message, respond) {
  if (message.type === 'choose') {
    if (message.code && HOLIDAY_DATA.places[message.code]) {
      localStorage.setItem(CHOSEN_PLACE_KEY, message.code);
    } else {
      localStorage.removeItem(CHOSEN_PLACE_KEY);
    }
    Pebble.refreshSources([SOURCE]);
  }
  return settingsState(message.type === 'open').then(respond);
});
