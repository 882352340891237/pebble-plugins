// SPDX-License-Identifier: GPL-3.0-only
// Runs the plugin's scripts with a made-up phone. Run: npm test
'use strict';

const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).pebble.plugin;
const script = new vm.Script(['holiday_data', 'place_data', 'lookup', 'plugin']
  .map(name => fs.readFileSync(path.join(root, 'src', `${name}.js`), 'utf8')).join('\n'));

// A fresh run of the plugin, as the phone does for each request. `storage` carries over between runs.
function startPlugin({ now = '2026-12-24T12:00:00', position = null, locale = 'en-GB', storage = {} } = {}) {
  const phone = { positionRequests: 0, refreshed: [], storage };
  const fixedNow = new Date(now).getTime();
  class PhoneDate extends Date {
    constructor(...parts) { super(...(parts.length ? parts : [fixedNow])); }
    static now() { return fixedNow; }
  }
  const context = vm.createContext({
    atob, console, Date: PhoneDate,
    localStorage: {
      getItem: key => (key in storage ? storage[key] : null),
      setItem: (key, value) => { storage[key] = String(value); },
      removeItem: key => { delete storage[key]; },
    },
    navigator: { geolocation: { getCurrentPosition(resolve, reject) {
      phone.positionRequests++;
      if (position) resolve({ coords: { latitude: position[0], longitude: position[1] } });
      else reject({ message: 'denied' });
    } } },
    Pebble: {
      registerSourceHandler: handler => { phone.onSource = handler; },
      registerConfigHandler: handler => { phone.onConfig = handler; },
      refreshSources: sources => phone.refreshed.push(...sources),
      readSource: async () => ({ instances: [{ properties: { locale: { shortText: { text: locale } } } }] }),
    },
  });
  script.runInContext(context);
  phone.context = context;
  phone.read = (request = {}) => new Promise((resolve, reject) => phone.onSource(
    { category: 'holidays', item: 'holiday', ...request },
    { data: envelope => resolve(JSON.parse(JSON.stringify(envelope))), error: (code, text) => reject(new Error(`${code} ${text}`)) }));
  phone.settings = message => new Promise(resolve =>
    phone.onConfig(message, reply => resolve(JSON.parse(JSON.stringify(reply)))));
  return phone;
}

const { context: shared } = startPlugin();

test('positions give the right place', () => {
  const expected = [
    ['London', 51.5, -0.12, 'GB-ENG'], ['Edinburgh', 55.95, -3.19, 'GB-SCT'], ['Belfast', 54.6, -5.93, 'GB-NIR'],
    ['New York', 40.75, -73.98, 'US-NY'], ['Newark', 40.73, -74.2, 'US-NJ'], ['Singapore', 1.3, 103.85, 'SG'],
    ['Johor Bahru', 1.5, 103.75, 'MY-01'], ['Geneva', 46.2, 6.14, 'CH-GE'], ['Munich', 48.14, 11.58, 'DE-BY'],
    ['Bolzano', 46.5, 11.35, 'IT-32'], ['Hong Kong', 22.3, 114.17, 'HK'], ['Macao', 22.19, 113.55, 'MO'],
    ['Vatican City', 41.903, 12.453, 'VA'], ['Monaco', 43.735, 7.42, 'MC'], ['Bonaire', 12.15, -68.27, 'BQ-BO'],
    ['Banja Luka', 44.77, 17.19, 'BA-SRP'], ['Suva', -18.13, 178.43, 'FJ'], ['Taveuni, across 180°', -16.85, -179.97, 'FJ'],
    ['Stanley', -51.69, -57.85, 'FK'], ['Christmas Island', -10.45, 105.68, 'CX'],
  ];
  for (const [name, latitude, longitude, code] of expected) assert.equal(shared.placeAt(latitude, longitude), code, name);
});

test('a lakeside city gets its own state, not just the country', () => {
  assert.equal(shared.placeAt(41.885, -87.6), 'US-IL');
  assert.equal(shared.placeAt(43.64, -79.38), 'CA-ON');
});

test('towns and islands with a day of their own get it, and their neighbours do not', () => {
  const expected = [
    ['Milan', 45.46, 9.19, 'IT-25-MI'], ['Monza', 45.58, 9.27, 'IT'], ['Rome', 41.9, 12.5, 'IT-62-RM'],
    ['Copacabana', -22.97, -43.18, 'BR-RJ-RJ'], ['Niterói', -22.89, -43.11, 'BR-RJ'], ['São Paulo', -23.55, -46.63, 'BR-SP-SP'],
    ['Guarulhos', -23.46, -46.53, 'BR-SP'], ['Barcelona', 41.387, 2.17, 'ES-CT-B'], ['Badalona', 41.45, 2.25, 'ES-CT'],
    ['Corralejo', 28.73, -13.87, 'ES-CN-FU'], ['Playa Blanca', 28.86, -13.83, 'ES-CN-LA'], ['Mixco', 14.63, -90.61, 'GT-1-108'],
    ['Heiligenstadt', 51.38, 10.14, 'DE-TH-EIC'], ['Duderstadt', 51.51, 10.26, 'DE-NI'], ['Quito', -0.18, -78.48, 'EC-P-QU'],
  ];
  for (const [name, latitude, longitude, code] of expected) assert.equal(shared.placeAt(latitude, longitude), code, name);
  const milan = shared.holidaysFrom('IT-25-MI', 0, 999).map(({ name }) => name);
  assert.ok(milan.includes('Saint Ambrose') && milan.includes('Christmas Day'));
});

test('off the coast counts as the nearest land, and open sea as nowhere', () => {
  assert.equal(shared.placeAt(50.6, -1.3), 'GB-ENG');
  assert.equal(shared.placeAt(50.55, -0.9), 'GB-ENG');
  assert.equal(shared.placeAt(30, -40), '');
});

test('every place on the map has a holiday list or a plain name', () => {
  const { codes, missing } = shared.PLACE_DATA;
  for (const code of codes.slice(1)) assert.ok(shared.HOLIDAY_DATA.places[code] || missing[code], code);
});

test('holidays fall on the officially published dates', () => {
  const on = (code, year) => Object.fromEntries(shared.holidaysFrom(code, 0, 999)
    .map(({ day, name }) => [shared.dateOfDay(day), name])
    .filter(([date]) => date.getFullYear() === year)
    .map(([date, name]) => [`${date.getMonth() + 1}-${date.getDate()}`, name]));
  const scotland = on('GB-SCT', 2027);
  assert.equal(scotland['1-4'], 'January 2nd (observed)');
  assert.equal(scotland['11-30'], "St Andrew's Day");
  assert.ok(!('3-29' in scotland), 'Easter Monday is not a bank holiday in Scotland');
  const england = on('GB-ENG', 2027);
  assert.equal(england['3-29'], 'Easter Monday');
  assert.equal(england['12-28'], 'Boxing Day (observed)');
  const singapore = on('SG', 2027);
  assert.equal(singapore['2-6'], 'Chinese New Year');
  const milan = on('IT-25-MI', 2027);
  assert.equal(milan['12-7'], 'Saint Ambrose');
  const us = on('US', 2027);
  assert.equal(us['9-6'], 'Labor Day');
  assert.equal(us['11-25'], 'Thanksgiving Day');
});

test('holidays that last several days cover each of them', () => {
  const days = shared.holidaysFrom('SA', 0, 999).filter(({ name }) => name === 'Eid al-Fitr').map(({ day }) => day);
  assert.deepEqual([...days.slice(0, 4)], [0, 1, 2, 3].map(extra => days[0] + extra));
});

test('days are sorted, unique and inside the years covered, everywhere', () => {
  const { places, firstYear, lastYear, names } = shared.HOLIDAY_DATA;
  const dayCount = (Date.UTC(lastYear + 1, 0, 1) - Date.UTC(firstYear, 0, 1)) / 86400000;
  for (const code of Object.keys(places)) {
    const days = shared.holidaysFrom(code, 0, Infinity).map(({ day }) => day);
    assert.ok(days.length > (lastYear - firstYear), `${code} has holidays`);
    assert.ok(days.every((day, i) => day < dayCount && (i === 0 || day > days[i - 1])), code);
  }
  for (const [name, short] of names) assert.ok(name && short && short.length <= 8, `${name}: ${short}`);
});

test('an app gets the next holidays, today included', async () => {
  const { instances, validUntilMs } = await startPlugin({ now: '2026-12-25T08:00:00', position: [51.5, -0.12] }).read({ limit: 3 });
  assert.deepEqual(instances.map(({ instanceId }) => instanceId), ['next', 'next-2', 'next-3']);
  assert.deepEqual(instances[0].properties, {
    name: { shortText: { text: 'Xmas' }, longText: { text: 'Christmas Day' } },
    date: { timestamp: { value: new Date(2026, 11, 25).getTime() / 1000 }, shortText: { text: '25 Dec' },
      longText: { text: 'Friday 25 December' } },
    days_left: { numericValue: { value: 0, unit: 'days' }, shortText: { text: 'Today' }, longText: { text: 'Today' } },
    summary: { longText: { text: 'Christmas Day: today' } },
    is_today: { boolean: { value: true }, shortText: { text: 'Yes' } },
    place: { shortText: { text: 'GB' }, longText: { text: 'United Kingdom, England' } },
  });
  assert.equal(instances[1].properties.days_left.longText.text, 'Tomorrow');
  assert.equal(validUntilMs, new Date(2026, 11, 26).getTime());
});

test('every property and shape sent is declared in the manifest, and the other way round', async () => {
  const { instances } = await startPlugin({ position: [51.5, -0.12] }).read();
  const sent = Object.fromEntries(Object.entries(instances[0].properties).map(([name, shapes]) => [name, Object.keys(shapes).sort()]));
  const declared = Object.fromEntries(Object.entries(manifest.sources[0].properties).map(([name, shapes]) => [name, [...shapes].sort()]));
  assert.deepEqual(sent, declared);
  assert.equal(instances.length, 10);
});

test('American English puts the month first', async () => {
  const { instances } = await startPlugin({ position: [40.75, -73.98], locale: 'en_US' }).read();
  assert.equal(instances[0].properties.date.shortText.text, 'Dec 25');
  assert.equal(instances[0].properties.date.longText.text, 'Friday December 25');
});

test('the place is remembered for an hour, and kept when the location goes away', async () => {
  const storage = {};
  await startPlugin({ position: [51.5, -0.12], storage }).read();
  const soon = startPlugin({ now: '2026-12-24T12:30:00', position: [48.14, 11.58], storage });
  assert.equal((await soon.read()).instances[0].properties.place.shortText.text, 'GB');
  assert.equal(soon.positionRequests, 0);
  const denied = startPlugin({ now: '2026-12-24T14:00:00', storage });
  assert.equal((await denied.read()).instances[0].properties.place.shortText.text, 'GB');
  const moved = startPlugin({ now: '2026-12-24T14:00:00', position: [48.14, 11.58], storage });
  assert.equal((await moved.read()).instances[0].properties.place.longText.text, 'Germany, Bayern');
  assert.ok(!JSON.stringify(storage).includes('48.1'), 'the position itself is not stored');
});

test('without a location or a picked place, apps get an error', async () => {
  await assert.rejects(startPlugin().read(), /PERMISSION_DENIED/);
});

test('a country without a list gives an empty answer', async () => {
  assert.deepEqual((await startPlugin({ position: [25.29, 51.53] }).read()).instances, []);
});

test('after the last year there is nothing left', async () => {
  const year = shared.HOLIDAY_DATA.lastYear + 1;
  assert.deepEqual((await startPlugin({ now: `${year}-01-01T12:00:00`, position: [51.5, -0.12] }).read()).instances, []);
});

test('picking a place in the settings wins, never asks for the location, and can be undone', async () => {
  const phone = startPlugin();
  const opened = await phone.settings({ type: 'open' });
  assert.equal(opened.place, null);
  assert.ok(opened.choices.length > 200);
  const requests = phone.positionRequests;
  const picked = await phone.settings({ type: 'choose', code: 'CA-QC' });
  assert.equal(picked.place.name, 'Canada, Quebec');
  assert.deepEqual(phone.refreshed, ['holidays/holiday']);
  assert.equal((await phone.read()).instances[0].properties.place.shortText.text, 'CA');
  assert.equal(phone.positionRequests, requests);
  assert.equal((await phone.settings({ type: 'choose', code: null })).chosen, null);
});

test('the settings page looks up the place again, even within the hour', async () => {
  const storage = {};
  await startPlugin({ position: [51.5, -0.12], storage }).read();
  const travelled = startPlugin({ position: [48.14, 11.58], storage });
  assert.equal((await travelled.settings({ type: 'open' })).place.code, 'DE-BY');
  assert.equal((await travelled.read()).instances[0].properties.place.shortText.text, 'DE');
});

test('the settings page says so when a country has no list', async () => {
  const state = await startPlugin({ position: [25.29, 51.53] }).settings({ type: 'open' });
  assert.deepEqual([state.place.name, state.place.listCode, state.holidays.length], ['Qatar', null, 0]);
});
