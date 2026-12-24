// SPDX-License-Identifier: GPL-3.0-only
// The coastline lookup, and which tides a place gets because of it. Run: npm test
'use strict';

const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { root, startPlugin } = require('./phone');

const { context: shared } = startPlugin();
const model = fs.readFileSync(path.join(__dirname, 'fixtures', 'open-meteo.json'), 'utf8');
const NOW = '2026-12-24T06:00:00Z';

test('the nearest sea is about as far, and the way, that a map shows', () => {
  const expected = [
    // name, position, km, bearing
    ['Rome', 41.9, 12.5, 25, 270], ['Daly City', 37.69, -122.47, 2.6, 264], ['Bologna', 44.49, 11.34, 74, 82],
    ['Osaka', 34.69, 135.5, 5, 270], ['Singapore', 1.35, 103.82, 7, 135], ['Mumbai', 19.08, 72.88, 5, 280],
  ];
  for (const [name, latitude, longitude, km, bearing] of expected) {
    const sea = shared.nearestSea(latitude, longitude);
    assert.ok(Math.abs(sea.km - km) < 1.5, `${name} ${sea.km} km`);
    assert.ok(Math.abs((sea.bearing - bearing + 540) % 360 - 180) < 30, `${name} ${sea.bearing} degrees`);
    assert.ok(!sea.isAtSea, name);
    assert.ok(Math.abs(shared.distanceKm(latitude, longitude, sea.latitude, sea.longitude) - sea.km) < 0.2, name);
  }
});

test('far inland there is no sea, lakes do not count, and a boat is at sea', () => {
  for (const [latitude, longitude] of [[48.85, 2.35], [47.37, 8.54], [40, -105.3], [41.88, -87.62]]) {
    assert.equal(shared.nearestSea(latitude, longitude), null);
  }
  assert.ok(shared.nearestSea(45, -1.9).isAtSea);
});

test('the date line is no edge', () => {
  const west = shared.nearestSea(-16.8, 179.999);
  const east = shared.nearestSea(-16.8, -179.999);
  assert.ok(Math.abs(west.km - east.km) < 0.3);
});

test('a place between two waters gets the station on the nearest one, not the nearest station', () => {
  const stationFor = (latitude, longitude) => shared.stations()[shared.nearestSea(latitude, longitude).station].name;
  // The nearest station in a straight line is on the bay, across the peninsula.
  assert.match(shared.stationsNear(37.69, -122.47, 25)[0].station.name, /South San Francisco/);
  assert.match(stationFor(37.69, -122.47), /Ocean Beach/);
  // Two oceans, 60 km apart.
  assert.match(stationFor(9.0, -79.5), /Naos/);
  assert.match(stationFor(9.36, -79.9), /Cristobal/);
});

test('the coastline was built for the stations there are now', () => {
  assert.equal(shared.COAST_DATA.stationCount, shared.stations().length);
});

test('a river town past the end of the coast gets its own station', async () => {
  let asked = '';
  const phone = startPlugin({ now: NOW, position: [42.65, -73.75], fetch: url => {
    asked = asked || url;
    throw new Error('error 503');
  } });
  await assert.rejects(phone.read());
  const albany = shared.stationsNear(42.65, -73.75, 25)[0].station;
  assert.ok(asked.includes(`station=${albany.id}`));
});

test('a station on an island too small for the map is used there', async () => {
  let asked = '';
  const reef = shared.stations().find(({ name }) => name.startsWith('Carysfort Reef'));
  const phone = startPlugin({ now: NOW, position: [reef.latitude, reef.longitude], fetch: url => {
    asked = asked || url;
    throw new Error('error 503');
  } });
  await assert.rejects(phone.read());
  assert.ok(asked.includes(`station=${reef.id}`));
});

test('nothing is asked when there is no sea within reach', async () => {
  const phone = startPlugin({ now: NOW, position: [47.37, 8.54], fetch: () => { throw new Error('asked'); } });
  assert.deepEqual((await phone.read()).instances, []);
  assert.equal(phone.requests.length, 0);
});

test('the ocean model gets the point on the shore, not where you are', async () => {
  const phone = startPlugin({ now: NOW, position: [41.9, 12.5], fetch: () => model });
  await phone.read();
  const url = new URL(phone.requests[0]);
  const latitude = Number(url.searchParams.get('latitude').split(',')[0]);
  const longitude = Number(url.searchParams.get('longitude').split(',')[0]);
  assert.ok(shared.distanceKm(41.9, 12.5, latitude, longitude) > 20);
  assert.ok(!JSON.stringify(phone.storage).includes('41.9,'));
});

test('a neck of land counts as in the way', () => {
  const north = { latitude: 38.0, longitude: 22.95 };
  const south = { latitude: 37.87, longitude: 23.05 };
  assert.ok(shared.shoresBetween(north, south) >= 2);
  assert.equal(shared.shoresBetween(south, { latitude: 37.85, longitude: 23.1 }), 0);
});

test('distance and direction follow the units, and say little when the sea is right here', async () => {
  const read = async (position, more) => (await startPlugin({ now: NOW, position, fetch: () => model, ...more }).read()).instances[0].properties;
  const inland = await read([-51.82, -58.45]);
  assert.deepEqual(inland.sea_distance, { numericValue: { value: 5, unit: 'km' }, shortText: { text: '5 km' }, longText: { text: '5 km' } });
  assert.equal(inland.sea_direction.shortText.text, 'E');
  assert.equal((await read([-51.82, -58.45], { distance: 'mi' })).sea_distance.shortText.text, '3 mi');
  const harbour = await read([-51.693, -57.85]);
  assert.equal(harbour.sea_distance.shortText.text, '<1 km');
  assert.equal(harbour.sea_direction, undefined);
  assert.equal((await read([45, -1.9])).sea_distance.longText.text, 'At sea');
});

test('someone who picked a station still gets the nearest sea, when the location is known', async () => {
  const phone = startPlugin({ now: NOW, position: [53.3, -8.75], fetch: () => fs.readFileSync(path.join(root, 'tests/fixtures/marine.json'), 'utf8') });
  await phone.settings({ type: 'choose', key: 'marine:Galway' });
  const { instances: [{ properties }] } = await phone.read();
  assert.equal(properties.name.longText.text, 'Galway');
  assert.equal(properties.sea_distance.shortText.text, '12 km');
});
