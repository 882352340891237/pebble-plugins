// SPDX-License-Identifier: GPL-3.0-only
// Runs the plugin with a made-up phone and saved answers from the services. Run: npm test
'use strict';

const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { root, startPlugin } = require('./phone');

const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).pebble;
const saved = name => fs.readFileSync(path.join(__dirname, 'fixtures', name), 'utf8');
const { context: shared } = startPlugin();

const LINZ_STATION = [-46.6, 168.35];
const STANLEY = [-51.693, -57.85];
const INLAND = [-51.82, -58.45];         // 5 km from the sea
const NEW_YEAR = '2026-12-31T00:00:00Z';   // so the week ahead runs over two yearly tables

// Answers like the services do, from the saved files.
function services(url) {
  if (url.includes('linz')) {
    return saved(`linz-${/(\d{4})\.csv$/.exec(url)[1]}.csv`);
  }
  if (url.includes('noaa')) return saved('noaa.json');
  if (url.includes('dfo-mpo')) return saved('chs.json');
  if (url.includes('marine.ie')) return saved('marine.json');
  if (url.includes('kartverket')) return saved('kartverket.xml');
  return saved('open-meteo.json');
}

const start = options => startPlugin({ fetch: services, ...options });

// The clock in a time zone at an instant, as "26/9 14:05".
function localText(seconds, timeZone) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone, day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(seconds * 1000).map(({ type, value }) => [type, value]));
  return `${Number(parts.day)}/${Number(parts.month)} ${parts.hour}:${parts.minute}`;
}

test('LINZ tables, in local clock time, turn into the right instants', () => {
  const text = saved('linz-2026.csv');
  const written = text.split('\n').filter(line => /^\d+,\w\w,/.test(line)).flatMap(line => {
    const [day, , month, , ...pairs] = line.split(',');
    return pairs.filter((_, i) => i % 2 === 0 && pairs[i]).map(clock => `${Number(day)}/${Number(month)} ${clock}`);
  });
  const tides = shared.parseLinzTable(text, 720);
  assert.ok(tides.length > 30);
  assert.deepEqual([...tides].map(({ time }) => localText(time, 'Pacific/Auckland')), written);
});

test('daylight time in LINZ tables matches the time zone database from one year to the next', () => {
  const zone = new Intl.DateTimeFormat('en-GB', { timeZone: 'Pacific/Auckland', timeZoneName: 'shortOffset' });
  for (let hour = Date.UTC(2026, 0, 1); hour < Date.UTC(2028, 0, 1); hour += 3600000) {
    const isDaylight = zone.formatToParts(hour).some(({ value }) => value === 'GMT+13');
    assert.equal(shared.isLinzDaylightTime(hour), isDaylight, new Date(hour).toISOString());
  }
});

test('the hour that repeats when daylight time ends takes the time that fits the tide before', () => {
  // 02:30 on 5 April 2026 happens twice: 13:30 and 14:30 UTC the day before.
  const table = first => `4,Sa,4,2026,${first},1.0\n5,Su,4,2026,02:30,3.0\n`;
  const at = first => new Date(shared.parseLinzTable(table(first), 720)[1].time * 1000).toISOString().slice(11, 16);
  assert.equal(at('20:18'), '13:30');
  assert.equal(at('21:18'), '14:30');
});

test('around New Year both yearly LINZ tables are used, and a missing next year is no problem', async () => {
  const phone = start({ now: NEW_YEAR, position: LINZ_STATION });
  const { instances: [{ properties }] } = await phone.read();
  assert.equal(phone.requests.length, 2);
  assert.ok(phone.requests.every(url => /\/csv\/Bluff%20202[67]\.csv$/.test(url)), 'only the station and year are sent');
  assert.equal(properties.name.longText.text, 'Bluff');
  const times = properties.tide_times.series.timestamp.values.map(time => localText(time, 'Pacific/Auckland'));
  const lines = [...saved('linz-2026.csv').split('\n'), ...saved('linz-2027.csv').split('\n')];
  assert.ok(times.some(text => text.startsWith('1/1')), 'runs into the new year');
  for (const text of times) {
    const [, day, month, clock] = /(\d+)\/(\d+) (.*)/.exec(text);
    assert.ok(lines.some(line => new RegExp(`^${day},\\w\\w,${month},`).test(line) && line.includes(clock)), text);
  }
  const early = start({ now: NEW_YEAR, position: LINZ_STATION, fetch: url => {
    if (url.includes('2027')) throw new Error('error 404');
    return services(url);
  } });
  assert.ok((await early.read()).instances[0].properties.next_tide);
});

test('a station is found from its own position', () => {
  for (const service of ['chs', 'linz', 'marine', 'noaa']) {
    const [station] = shared.stations().filter(candidate => candidate.service === service);
    const nearest = shared.stationsNear(station.latitude, station.longitude, 25)[0];
    assert.equal(nearest.km, 0, station.key);
  }
});

test('each service is read right', async () => {
  const cases = [
    ['noaa', '2026-12-24T02:00:00Z', [37.806, -122.466], 'H', '2026-12-24T08:19:00Z', 1.5, 'noaa'],
    ['marine', '2026-12-24T05:00:00Z', [53.27, -9.05], 'L', '2026-12-24T10:50:00Z', -2.2, 'marine.ie'],
    ['kartverket', '2026-12-24T10:00:00Z', [69.655, 18.965], 'H', '2026-12-24T12:16:00Z', 3.2, 'kartverket'],
  ];
  for (const [name, now, position, kind, time, height, host] of cases) {
    const phone = start({ now, position });
    const { instances: [{ properties }] } = await phone.read();
    assert.equal(properties.next_tide_type.longText.text.charAt(0), kind, name);
    assert.equal(properties.next_tide.timestamp.value, Date.parse(time) / 1000, name);
    assert.equal(properties.next_tide_height.numericValue.value, height, name);
    assert.ok(phone.requests.length === 1 && phone.requests[0].includes(host), name);
  }
});

test('Canadian tides are told apart as high or low, with the notice the licence asks for', async () => {
  const phone = start({ now: '2026-12-24T06:00:00Z', position: [58.733, -69.833] });
  const state = await phone.settings({ type: 'open' });
  assert.match(state.place.notice, /not to be used for navigation/);
  const { instances: [{ properties }] } = await phone.read();
  const highs = properties.tide_highs.series.boolean.values;
  const heights = properties.tide_heights.series.numericValue.values;
  highs.slice(1).forEach((high, i) => {
    assert.notEqual(high, highs[i]);
    assert.equal(high, heights[i + 1] > heights[i]);
  });
});

test('positions are only sent rounded to 1 km, and only where there is no station', async () => {
  const phone = start({ now: '2026-12-24T06:00:00Z', position: [-51.69312, -57.85678] });
  await phone.read();
  assert.equal(phone.requests.length, 1);
  const url = new URL(phone.requests[0]);
  assert.equal(url.host, 'marine-api.open-meteo.com');
  assert.ok(!phone.requests[0].includes('51.693'));
  assert.equal(url.searchParams.get('latitude').split(',')[0], '-51.695');
  assert.equal(url.searchParams.get('latitude').split(',').length, 17);
  assert.ok(!JSON.stringify(phone.storage).includes('57.85678'), 'nor kept in full');
  const { latitude, longitude } = shared.roundPosition(-51.69312, -57.85678);
  assert.ok(shared.distanceKm(-51.69312, -57.85678, latitude, longitude) < 0.8);
});

test('every property and shape sent is declared in the manifest, and the other way round', async () => {
  const { instances: [{ properties }] } = await start({ now: '2026-12-24T06:00:00Z', position: INLAND }).read();
  const sent = Object.fromEntries(Object.entries(properties).map(([name, shapes]) =>
    [name, Object.keys(shapes.series || shapes).map(shape => (shapes.series ? `series.${shape}` : shape)).sort()]));
  const declared = Object.fromEntries(Object.entries(manifest.plugin.sources[0].properties).map(([name, shapes]) => [name, [...shapes].sort()]));
  assert.deepEqual(sent, declared);
});

test('every host the plugin asks is declared, and nothing more', () => {
  const declared = manifest.usesPermissions.filter(({ name }) => name === 'Internet').flatMap(({ parameters }) => parameters.domains);
  const used = [...fs.readFileSync(path.join(root, 'src', 'services.js'), 'utf8').matchAll(/https:\/\/([^/]+)/g)].map(match => match[1]);
  assert.deepEqual(new Set(declared), new Set(used));
});

test('units and clock follow the Pebble app, and the settings can overrule the heights', async () => {
  const options = { now: '2026-12-24T06:00:00Z', position: STANLEY };
  const read = async more => (await start({ ...options, ...more }).read()).instances[0].properties;
  const metric = await read();
  assert.match(metric.next_tide.shortText.text, /^\d\d:\d\d$/);
  assert.equal(metric.next_tide_height.numericValue.unit, 'm');
  const american = await read({ clock: '12h', distance: 'mi' });
  assert.match(american.next_tide.shortText.text, /^\d{1,2}:\d\d[ap]$/);
  assert.match(american.next_tide.longText.text, / [ap]m$/);
  assert.equal(american.next_tide_height.numericValue.unit, 'ft');
  const storage = {};
  const phone = start({ ...options, storage });
  await phone.settings({ type: 'unit', unit: 'ft' });
  assert.deepEqual(phone.refreshed, ['tides/station']);
  assert.equal((await read({ storage })).next_high_height.numericValue.unit, 'ft');
  await start({ ...options, storage }).settings({ type: 'unit', unit: '' });
  assert.equal((await read({ storage })).next_high_height.numericValue.unit, 'm');
  for (const properties of [metric, american]) {
    for (const [name, { shortText }] of Object.entries(properties)) if (shortText) assert.ok(shortText.text.length <= 7, `${name} ${shortText.text}`);
  }
});

test('the ocean model, which runs half an hour early, is put right', async () => {
  const { instances: [{ properties }] } = await start({ now: '2026-12-24T00:30:00Z', position: STANLEY }).read();
  const { time, sea_level_height_msl: heights } = JSON.parse(saved('open-meteo.json')).minutely_15;
  const lowest = time[heights.indexOf(Math.min(...heights.slice(0, 20)))];
  assert.ok(Math.abs(properties.next_low.timestamp.value - lowest - 30 * 60) <= 15 * 60);
});

test('the height now is between the tides around it', () => {
  const last = { time: 0, height: 1 };
  const next = { time: 100, height: 3 };
  assert.equal(shared.heightNow(last, next, 0), 1);
  assert.equal(Math.round(shared.heightNow(last, next, 50) * 1000), 2000);
  assert.ok(shared.heightNow(last, next, 10) < 1.1, 'slow near the turn');
  assert.equal(shared.heightNow(null, next, 50), null);
});

test('the saved tides are used again, offline too, until they are old or you have moved', async () => {
  const storage = {};
  await start({ now: '2026-12-24T06:00:00Z', position: STANLEY, storage }).read();
  const soon = start({ now: '2026-12-24T07:00:00Z', position: STANLEY, storage });
  await soon.read();
  assert.equal(soon.requests.length, 0);
  const offline = start({ now: '2026-12-25T08:00:00Z', position: STANLEY, storage, offline: true });
  assert.ok((await offline.read()).instances.length);
  assert.equal(offline.requests.length, 1);
  const retry = start({ now: '2026-12-25T08:05:00Z', position: STANLEY, storage, offline: true });
  await retry.read();
  assert.equal(retry.requests.length, 0, 'waits before asking again');
  const moved = start({ now: '2026-12-25T09:00:00Z', position: [37.806, -122.466], storage });
  await moved.read();
  assert.ok(moved.requests[0].includes('noaa'));
});

test('when an official service fails the ocean model stands in, and says so', async () => {
  const phone = start({ now: '2026-12-24T06:00:00Z', position: [37.806, -122.466], fetch: url => {
    if (url.includes('noaa')) throw new Error('error 503');
    return services(url);
  } });
  const state = await phone.settings({ type: 'open' });
  assert.ok(state.place.isStandIn);
  assert.match(state.place.service, /Open-Meteo/);
});

test('a picked station needs no location, and can be undone', async () => {
  const phone = start({ now: '2026-12-24T06:00:00Z' });
  await assert.rejects(phone.read(), /PERMISSION_DENIED/);
  const { results } = await phone.settings({ type: 'search', text: 'galway' });
  assert.equal(results[0].key, 'marine:Galway');
  const picked = await phone.settings({ type: 'choose', key: 'marine:Galway' });
  assert.equal(picked.chosen.name, 'Galway');
  assert.ok(picked.tides.length);
  assert.equal(picked.sea, undefined);
  assert.equal((await phone.settings({ type: 'choose', key: null })).chosen, null);
});

test('searching ignores accents and capitals', () => {
  for (const [text, name] of [['trois rivieres', 'Trois-Rivières'], ['GALWAY', 'Galway'], ['golden gate', 'San Francisco (Golden Gate), CA']]) {
    assert.ok(shared.searchStations(text, 30).some(station => station.name === name), text);
  }
});

test('far from the sea the answer is empty, not an error', async () => {
  const inland = JSON.stringify({ latitude: 47, longitude: 8, hourly: { time: [0, 1, 2], sea_level_height_msl: [null, null, null] } });
  const phone = start({ now: '2026-12-24T06:00:00Z', position: [47, 8], fetch: () => inland });
  assert.deepEqual((await phone.read()).instances, []);
  assert.match((await phone.settings({ type: 'open' })).problem, /no sea/);
});
