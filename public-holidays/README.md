# Public Holidays

A Pebble plugin with the next public holidays for your country and region. It works with any watchface or app that lets you pick plugin readings.

<img src="docs/dashboard.png" width="200" alt="Dashboard demo app: Christmas Day in 1 day, Boxing Day in 2 days"> <img src="docs/simply-complicated.png" width="200" alt="Holiday name, days left, date and country in the slots of the Simply Complicated watchface"> <img src="docs/settings.png" width="200" alt="Settings page: where I am or a place I pick, with the next holidays below">

Pictures from the emulator: the Dashboard demo app, the Simply Complicated watchface and the settings page.

- 207 countries and territories, with regions and some towns where holidays differ, 2026 to 2035.
- Finds your country and region by itself, or you pick them.
- No internet access. Your location stays on the phone.

## Install

1. On your phone, download [public-holidays.pbw](https://github.com/882352340891237/pebble-plugins/raw/main/public-holidays/download/public-holidays.pbw).
2. Open it with the Pebble app, version 2.0.0 or later.
3. Allow location, or pick your place in the plugin's settings.

Then choose a holiday reading in your watchface's settings, or in the Pebble app under Settings, Plugins, Complications.

## State

- Tested in the emulator only, not yet on a real phone.
- Dates and places were checked for some countries only. The rest come straight from the holiday list.

## Limits

- One-off holidays announced after December 2026 aren't included.
- Islamic holidays are calculated. The real date can differ by a day.
- Some districts and employers keep a different day from the rest of their region.
- Around 50 towns, islands and districts have their own days, eg. Milan, Rio de Janeiro and Tenerife. Their edges are rough, and other towns may have days that aren't in the list. For the parts of Bavaria, Saxony and Thuringia with a Catholic holiday, pick the place by hand.
- Near a border it can pick the neighbour: the map's squares are about 5 km. Pick your place by hand if so.
- Names are in English, or as the source has them.
- No list for: Afghanistan, Bhutan, Cambodia, Falkland Islands, Iraq, Jordan, Kiribati, Kuwait, Kyrgyzstan, Laos, Lebanon, Macao, Maldives, Marshall Islands, Micronesia, Mongolia, Myanmar, Nauru, Nepal, Niue, North Korea, Northern Mariana Islands, Oman, Palau, Palestine, Papua New Guinea, Pitcairn Islands, Qatar, Samoa, Solomon Islands, Syria, Tajikistan, Timor-Leste, Turkmenistan, Tuvalu, Yemen.

## For developers

Subscribe to category `holidays`, item `holiday`. Your app needs the `Location` permission, because holidays give away the country.

```js
Pebble.subscribeToSource({
  category: 'holidays',
  item: 'holiday',
  limit: 5,   // default 10, up to 200
  onData: ({ instances }) => {
    const next = instances[0];
    if (next) console.log(next.properties.summary.longText.text);   // "Christmas Day: in 8 days"
  },
});
```

Instances are the holidays from today on, soonest first, with ids `next`, `next-2`, `next-3` and so on.

| Property | Shapes | Example |
|---|---|---|
| `name` | `shortText`, `longText` | `Xmas`, `Christmas Day` |
| `date` | `timestamp`, `shortText`, `longText` | local midnight, `25 Dec`, `Friday 25 December` |
| `days_left` | `numericValue`, `shortText`, `longText` | `8`, `8 days`, `In 8 days` |
| `summary` | `longText` | `Christmas Day: in 8 days` |
| `is_today` | `boolean`, `shortText` | `false`, `No` |
| `place` | `shortText`, `longText` | `GB`, `United Kingdom, England` |

Build with `pebble build`, test with `npm test`. More in [AGENTS.md](../AGENTS.md).

## Maintenance

Provided as is and not maintained. Forks are welcome.

## Credits and licences

- Code: [GPL-3.0](../LICENSE), vibe coded with [Claude](https://claude.com/claude-code).
- Holiday list: [date-holidays](https://github.com/commenthol/date-holidays) by commenthol, [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/), partly from Wikipedia. Changed: cut down to public holidays, worked out for ten years, some names changed or shortened. `src/holiday_data.js` is under CC BY-SA 4.0 too, so if you share a changed copy, keep that licence and the credit.
- Borders: [Natural Earth](https://www.naturalearthdata.com/), public domain. They show who runs a place, not whose it should be. Some region borders, and the towns and islands with a day of their own, were drawn by hand to about 5 km.
