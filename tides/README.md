# Tides

A Pebble plugin with the next high and low tides. It works with any watchface or app that lets you pick plugin readings.

<img src="docs/dashboard.png" width="200" alt="Dashboard demo app: next high at 05:37, 0.9 m, next low at 12:22, 0.7 m now"> <img src="docs/simply-complicated.png" width="200" alt="High, low, height now and rising in the slots of the Simply Complicated watchface"> <img src="docs/settings.png" width="200" alt="Settings page: where I am or a station I pick, heights in metres or feet, and the next tides">

Pictures from the emulator: the Dashboard demo app, the Simply Complicated watchface and the settings page.

- Times and heights of the next and last tides, the height now, and whether it's rising.
- Official predictions in Canada, Ireland, New Zealand, Norway and the United States. An ocean model everywhere else.
- Uses the nearest station within 25 km, or one you pick.
- Keeps a week of tides on the phone, so it works for days without internet.

**Not for navigation.**

## Install

1. On your phone, download [tides.pbw](https://github.com/882352340891237/pebble-plugins/raw/main/tides/download/tides.pbw).
2. Open it with the Pebble app, version 2.0.0 or later.
3. Allow location, or pick a station in the plugin's settings. Allow internet for the services you need.

Then choose a tide reading in your watchface's settings, or in the Pebble app under Settings, Plugins, Complications.

## State

- Tested in the emulator only, not yet on a real phone.
- Times were compared with official ones in some places only.

## Privacy

There is no server of the plugin's own, no account and no tracking. The phone asks the tide services directly, about once a day, or after you move 5 km. As with any website, they see your internet address.

| Where you are | Service asked | What it gets |
|---|---|---|
| Canada | Canadian Hydrographic Service | The station's number |
| Ireland | Marine Institute | The station's name |
| New Zealand | LINZ | The station's name |
| Norway | Kartverket | Your position, rounded to a square of about 1 km |
| United States and Pacific | NOAA | The station's number |
| Anywhere else, or if a service above fails | Open-Meteo | The same rounded position, and 16 points around it to find the nearest sea |

- A station's name still tells the service roughly where you are.
- If you pick a station, your location isn't used. If its service fails, Open-Meteo gets the station's position.
- Open-Meteo says it keeps logs, which can hold positions, for 90 days.
- The rounded position and the week of tides are kept on the phone. Watchfaces that read the tides need your permission for location too.

## Limits

- The nearest station can be on the wrong side of land, where two harbours are close together. Pick the right one by hand.
- The ocean model is rough in harbours, bays and rivers: the tide there can be an hour or more later. Its times ran 30 minutes early against official ones, so the plugin adds that.
- Weather moves real tides. Only Open-Meteo's heights include some of it.
- Heights are above each service's own zero, such as chart datum or mean sea level. The settings page says which.
- The height now is worked out from the tides either side.
- Inland Norway falls back on the ocean model.

## For developers

Subscribe to category `tides`, item `station`. Your app needs the `Location` permission, because the tides give away the area. There is one instance, `station`, or none far from the sea.

```js
Pebble.subscribeToSource({
  category: 'tides',
  item: 'station',
  onData: ({ instances }) => {
    const tides = instances[0];
    if (tides) console.log(tides.properties.summary.longText.text);   // "High 05:37, 0.9 m"
  },
});
```

| Property | Shapes | Example |
|---|---|---|
| `name` | `shortText`, `longText` | station, `Sea` and `Nearest sea` for the ocean model |
| `next_high`, `next_low`, `next_tide`, `last_tide` | `timestamp`, `shortText`, `longText` | `05:37`, or `5:37a` and `5:37 am` |
| the same with `_height` | `numericValue`, `shortText`, `longText` | `0.9 m` |
| `next_tide_type`, `last_tide_type` | `shortText`, `longText` | `High` |
| `height_now` | `numericValue`, `shortText`, `longText` | `0.7 m` |
| `rising` | `boolean`, `shortText`, `longText` | `true`, `Rising` |
| `summary` | `shortText`, `longText` | `H 05:37`, `High 05:37, 0.9 m` |
| `source` | `shortText`, `longText` | `NOAA` |
| `updated` | `timestamp` | when the tides were fetched |
| `tide_times` | `series.timestamp`, `series.shortText` | the next 8 tides |
| `tide_heights` | `series.numericValue`, `series.shortText` | |
| `tide_highs` | `series.boolean` | |

Most names match the Tides Waves Wind app's `tides/station` source, so one watchface can read either.

Build with `pebble build`, test with `npm test`. More in [AGENTS.md](../AGENTS.md).

## Maintenance

Provided as is and not maintained. Forks are welcome.

## Credits and licences

- Code: [GPL-3.0](../LICENSE), vibe coded with [Claude](https://claude.com/claude-code).
- Canada: this product is not to be used for navigation. It was made by the author of this plugin and contains Canadian Hydrographic Service data, copyright of the Crown. It is not endorsed by the Canadian Hydrographic Service, Fisheries and Oceans Canada or the Crown. The service's [licence](https://tides.gc.ca/en/licence-agreement) doesn't allow commercial use.
- Ireland: [Marine Institute](https://erddap.marine.ie/erddap/info/IMI_TidePrediction_HighLow/index.html), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
- New Zealand: tide predictions from Land Information New Zealand (LINZ), whose tidal data may be used and passed on with acknowledgement.
- Norway: [Kartverket](https://vannstand.kartverket.no/tideapi_en.html), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
- United States and Pacific: [NOAA CO-OPS](https://tidesandcurrents.noaa.gov/), public domain.
- Everywhere else: [Open-Meteo](https://open-meteo.com/), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), changed: highs and lows worked out from its sea levels. It uses the MeteoFrance SMOC model and E.U. Copernicus Marine Service Information. Its free service is for non-commercial use.
