// SPDX-License-Identifier: GPL-3.0-only
// Asks the real services: a sample of places around the world. Run now and then: npm run test:live
'use strict';

const { startPlugin } = require('./phone');

const PLACES = [
  ['San Francisco', 37.806, -122.466, 'noaa'], ['Honolulu', 21.3, -157.86, 'noaa'], ['Halifax', 44.65, -63.57, 'chs'],
  ['Vancouver', 49.29, -123.12, 'chs'], ['Galway', 53.27, -9.05, 'marine'], ['Bergen', 60.39, 5.32, 'kartverket'],
  ['Bluff', -46.6, 168.35, 'linz'], ['Stanley', -51.693, -57.85, 'openmeteo'], ['Brest', 48.39, -4.49, 'openmeteo'], ['Suva', -18.13, 178.43, null],
  ['Oslo', 59.9, 10.73, 'kartverket'], ['Seville', 37.39, -5.99, 'openmeteo'], ['Zurich', 47.37, 8.54, null],
];

async function realFetch(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`error ${response.status}`);
  return response.text();
}

async function check(name, latitude, longitude, service) {
  const phone = startPlugin({ position: [latitude, longitude], fetch: realFetch });
  const state = await phone.settings({ type: 'open' });
  const got = JSON.parse(phone.storage.tides || '{}').service;
  const isRight = (!service || got === service) && (service ? state.tides.length === 8 : true);
  return { name, isRight, text: `${name}: ${state.place ? `${state.place.name}, ${state.place.service}, sea ${state.sea ? state.sea.distance : 'unknown'}` : state.problem}; ` +
    `${state.tides.slice(0, 2).map(tide => `${tide.type} ${tide.day} ${tide.time} ${tide.height}`).join(', ')}` };
}

async function main() {
  let failures = 0;
  for (let i = 0; i < PLACES.length; i += 6) {
    for (const { isRight, text } of await Promise.all(PLACES.slice(i, i + 6).map(job => check(...job)))) {
      if (!isRight) failures++;
      console.log(isRight ? 'ok  ' : 'FAIL', text);
    }
  }
  console.log(`${PLACES.length} places, ${failures} failed`);
  process.exitCode = failures ? 1 : 0;
}

main();
