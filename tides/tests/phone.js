// SPDX-License-Identifier: GPL-3.0-only
// A made-up phone to run the plugin's scripts in, shared by the tests and the live check.
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const script = new vm.Script(['station_data', 'coast_data', 'coast', 'tides', 'services', 'plugin']
  .map(name => fs.readFileSync(path.join(root, 'src', `${name}.js`), 'utf8')).join('\n'));

// A fresh run of the plugin, as the phone does for each request. `storage` carries over between runs.
// `fetch` gets a url and returns the text of the answer, or throws. now null means the real time.
function startPlugin({ now = null, position = null, clock = '24h', distance = 'km', storage = {}, fetch, offline = false } = {}) {
  const phone = { requests: [], positionRequests: 0, refreshed: [], storage };
  const fixedNow = now && new Date(now).getTime();
  class PhoneDate extends Date {
    constructor(...parts) { super(...(parts.length || !fixedNow ? parts : [fixedNow])); }
    static now() { return fixedNow || Date.now(); }
  }
  const context = vm.createContext({
    console: { log: text => { phone.log = text; } }, Date: PhoneDate, setTimeout, clearTimeout, atob,
    fetch: async url => {
      phone.requests.push(url);
      if (offline) throw new Error('offline');
      const text = await fetch(url);
      return { ok: true, status: 200, text: async () => text };
    },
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
      subscribeSource() {},
      readSource: async () => ({ instances: [{ properties: { clock: { shortText: { text: clock } }, distance: { shortText: { text: distance } } } }] }),
    },
  });
  script.runInContext(context);
  phone.context = context;
  phone.read = () => new Promise((resolve, reject) => phone.onSource({ category: 'tides', item: 'station' },
    { data: envelope => resolve(JSON.parse(JSON.stringify(envelope))), error: (code, text) => reject(new Error(`${code} ${text}`)) }));
  phone.settings = message => new Promise(resolve =>
    phone.onConfig(message, reply => resolve(JSON.parse(JSON.stringify(reply)))));
  return phone;
}

module.exports = { root, startPlugin };
