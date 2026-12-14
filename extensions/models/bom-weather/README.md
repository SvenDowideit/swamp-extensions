# @svendowideit/bom-weather

Reads the Australian Bureau of Meteorology's free public product files: the
precis forecast for a town, and the latest station observations. No API key,
no account, nothing to install.

## What it does

- Resolves a town from its name plus the state whose product file to read, or
  from a forecast area code you already know.
- Parses the daily precis product: eight periods of min/max temperature, rain
  chance and range, precis text and icon.
- Parses the observations product for the nearest station in the same forecast
  district: temperature, feels-like, humidity, wind, gust, rain since 9am and
  today's max/min.
- Records the product header's issue times, so callers poll on the Bureau's own
  cadence and can detect a genuinely new forecast.

## Install

    swamp extension pull @svendowideit/bom-weather

Nothing else to install. The model reads https://www.bom.gov.au/fwo over HTTPS.

## Configuration

Model globals (set once per model instance):

| Argument | Default | Meaning |
| -------- | ------- | ------- |
| `name` | `""` | Town name, e.g. `Penrith`. |
| `state` | `""` | State whose product file to read: `NSW`, `VIC`, `QLD`, `SA`, `WA`, `TAS`, `NT` or `ACT`. |
| `id` | `""` | Forecast area code, e.g. `NSW_PT114`, when already known. |
| `apiUrl` | `https://www.bom.gov.au/fwo` | Base URL of the product files. |
| `userAgent` | `swamp-bom-weather/1.0` | `User-Agent` sent with every request. |

Method arguments `name`, `state` and `id` override the globals for one call.

`state` is required in practice: the product files are organised by state, so a
bare name cannot choose the file to read.

## Examples

```sh
# Create the model with a default town.
swamp model create @svendowideit/bom-weather bom \
  --global-arg name=Penrith --global-arg state=NSW

# Store the daily forecast; the snapshot records issue_time / next_issue_time.
swamp behavior run bom sync

# Store the latest observations for the same town.
swamp behavior run bom observe

# Print today and tomorrow from the stored forecast.
swamp behavior run bom print

# See how a name resolves before trusting it.
swamp behavior run bom resolve

# Override the town for one call, leaving the default unchanged.
swamp behavior run bom sync --input name=Bathurst --input state=NSW

# The bundled workflow does sync, observe and print in one run.
swamp workflow run @svendowideit/bom-weather \
  --input name=Bathurst --input state=NSW
```

## Details

Model `@svendowideit/bom-weather`, instance `bom`.

| Method | Arguments | Produces |
| ------ | --------- | -------- |
| `resolve` | `name`, `state`, `id` | `location` — the resolved town (name, state, area code, timezone, candidates) |
| `sync` | `name`, `state`, `id`, `force` | `forecast` — the daily periods plus `issueTime`, `nextIssueTime`, `today`, `tomorrow`, `unchanged` |
| `observe` | `name`, `state`, `id` | `observation` — the nearest station's latest reading |
| `print` | `dataName` | `summary` — logs today and tomorrow plus the issue cadence |

Workflow `@svendowideit/bom-weather`: steps `sync`, `observe` (non-fatal) and
`print`; the cron trigger runs four times daily and carries its own town
(Penrith, NSW). Override it with `swamp workflow trigger set`, then apply it
with a serve reload.

Source layout:

- `bom_weather.ts` — the model: global and method arguments, the four methods,
  and the formatting used by `print`.
- `bom_sources.ts` — the product files: header, area index, forecast periods,
  stations, town matching, distance and area resolution.
- `bom_weather_test.ts` — 23 tests over both files, with a fixture instead of
  the network.
- `bom-weather.yaml` — the bundled workflow.

```sh
# Tests (no network) and type check.
~/.swamp/deno/deno test -A extensions/models/bom-weather/
~/.swamp/deno/deno check extensions/models/bom-weather/bom_weather.ts
```

## Notes

The hourly forecast and warnings methods were retired in 2026.12.14.1: the JSON
API they used now answers anonymous requests with HTTP 403, and the free product
files carry neither. The postcode and geohash selectors went with them, because
the product files are keyed by state and town name.

## License

MIT — see LICENSE.txt.

Forecast and observation data are published by the Australian Government Bureau
of Meteorology and used under its default copyright notice
(http://www.bom.gov.au/other/copyright.shtml). This extension stores snapshots
locally and redistributes none.


