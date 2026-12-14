/**
 * Unit tests for bom-weather: the free BOM product parsers and the model's
 * resolve, sync, observe and print methods. No network requests are made.
 *
 * @module
 */
import { assertEquals, assertRejects } from 'jsr:@std/assert@1';
import {
  areaBlock,
  haversineMetres,
  matchAreas,
  parseAreas,
  parseMeta,
  parsePeriods,
  parseStations,
  pickStation,
  resolveArea,
  weekdayForDate,
} from './bom_sources.ts';
import { formatObservation, mergeSelectors, model } from './bom_weather.ts';

const PRECIS = [
  '<product><amoc><identifier>IDN11060</identifier>',
  '<issue-time-utc>2026-12-14T10:46:05Z</issue-time-utc>',
  '<next-routine-issue-time-utc>2026-12-14T17:15:00Z</next-routine-issue-time-utc>',
  '<region>New South Wales</region></amoc><forecast>',
  '<area aac="NSW_PW005" description="Sydney Metropolitan" type="public-district"/>',
  '<area aac="NSW_PT114" description="Penrith" type="location" parent-aac="NSW_PW005">',
  '<forecast-period index="0" start-time-local="2026-12-14T22:00:00+11:00">',
  '<element type="forecast_icon_code">3</element>',
  '<text type="precis">Partly cloudy.</text>',
  '<text type="probability_of_precipitation">10%</text>',
  '</forecast-period>',
  '<forecast-period index="1" start-time-local="2026-12-15T00:00:00+11:00">',
  '<element type="forecast_icon_code">16</element>',
  '<element type="precipitation_range">0 to 5 mm</element>',
  '<element type="air_temperature_minimum" units="Celsius">22</element>',
  '<element type="air_temperature_maximum" units="Celsius">40</element>',
  '<text type="precis">Showers.</text>',
  '<text type="probability_of_precipitation">70%</text>',
  '</forecast-period></area></forecast></product>',
].join('');

const OBSERVATIONS = [
  '<product><amoc><identifier>IDN60920</identifier>',
  '<issue-time-utc>2026-12-14T12:41:02Z</issue-time-utc></amoc>',
  '<observations>',
  '<station bom-id="067113" tz="Australia/Sydney" stn-name="PENRITH LAKES AWS"',
  '  lat="-33.7195" lon="150.6783" forecast-district-id="NSW_PW005" description="Penrith">',
  '<period index="0" time-local="2026-12-14T23:40:00+11:00">',
  '<level index="0" type="surface">',
  '<element units="Celsius" type="air_temperature">25.3</element>',
  '<element units="Celsius" type="apparent_temp">26.5</element>',
  '<element units="%" type="rel-humidity">72</element>',
  '<element units="km/h" type="wind_spd_kmh">13</element>',
  '<element type="wind_dir">S</element>',
  '<element units="mm" type="rainfall">0.0</element>',
  '</level></period></station></observations></product>',
].join('');

const PENRITH = {
  id: 'NSW_PT114',
  name: 'Penrith',
  state: 'NSW',
  areaCode: 'NSW_PT114',
  timezone: 'Australia/Sydney',
  latitude: null,
  longitude: null,
};

const fetchText = (xml: string) => () => Promise.resolve(xml);
Deno.test('parseMeta reads the product header', () => {
  const meta = parseMeta(PRECIS);
  assertEquals(meta.identifier, 'IDN11060');
  assertEquals(meta.issueTime, '2026-12-14T10:46:05.000Z');
  assertEquals(meta.nextIssueTime, '2026-12-14T17:15:00.000Z');
  assertEquals(meta.region, 'New South Wales');
});

Deno.test('parseAreas lists only town areas, sorted by name', () => {
  const areas = parseAreas(PRECIS);
  assertEquals(areas.length, 1);
  assertEquals(areas[0].aac, 'NSW_PT114');
  assertEquals(areas[0].description, 'Penrith');
  assertEquals(areas[0].parent, 'NSW_PW005');
});

Deno.test('areaBlock returns a town body and nothing for a bare area', () => {
  assertEquals(areaBlock(PRECIS, 'NSW_PT114').includes('Showers.'), true);
  assertEquals(areaBlock(PRECIS, 'NSW_PW005'), '');
});
Deno.test('parsePeriods flattens rain, temperatures and precis text', () => {
  const periods = parsePeriods(PRECIS, 'NSW_PT114');
  assertEquals(periods.length, 2);
  assertEquals(periods[0].tempMin, null);
  assertEquals(periods[0].shortText, 'Partly cloudy.');
  assertEquals(periods[1].date, '2026-12-15');
  assertEquals(periods[1].tempMin, 22);
  assertEquals(periods[1].tempMax, 40);
  assertEquals(periods[1].rainMin, 0);
  assertEquals(periods[1].rainMax, 5);
  assertEquals(periods[1].rainChance, 70);
  assertEquals(periods[1].iconCode, '16');
});

Deno.test('parseStations flattens a station and its elements', () => {
  const stations = parseStations(OBSERVATIONS);
  assertEquals(stations.length, 1);
  const s = stations[0];
  assertEquals(s.bomId, '067113');
  assertEquals(s.description, 'Penrith');
  assertEquals(s.district, 'NSW_PW005');
  assertEquals(s.observedAt, '2026-12-14T23:40:00+11:00');
  assertEquals(s.el['air_temperature'], '25.3');
  assertEquals(s.el['wind_dir'], 'S');
});
Deno.test('matchAreas matches exactly, by prefix, then by word', () => {
  const areas = [
    { aac: 'A', description: 'Penrith', parent: 'P' },
    { aac: 'B', description: 'Penrith Lakes', parent: 'P' },
    { aac: 'C', description: 'Richmond', parent: 'P' },
  ];
  assertEquals(matchAreas(areas, 'Penrith').map((a) => a.aac), ['A']);
  assertEquals(matchAreas(areas, 'Richmond').map((a) => a.aac), ['C']);
  assertEquals(matchAreas(areas, 'Lakes').map((a) => a.aac), ['B']);
  assertEquals(matchAreas(areas, 'Nowhere').length, 0);
});

Deno.test('haversineMetres gives whole metres between two points', () => {
  const d = haversineMetres(-33.7195, 150.6783, -33.9465, 151.1731);
  assertEquals(d > 50000 && d < 60000, true);
  assertEquals(haversineMetres(0, 0, 0, 0), 0);
});

Deno.test('weekdayForDate names the weekday of a date', () => {
  assertEquals(weekdayForDate('2026-12-14'), 'Monday');
  assertEquals(weekdayForDate('not-a-date'), '');
});
Deno.test('resolveArea resolves a town from name and state', async () => {
  const r = await resolveArea(fetchText(PRECIS), 'https://x/fwo', {
    name: 'penrith',
    state: 'nsw',
  });
  assertEquals(r.place.name, 'Penrith');
  assertEquals(r.place.id, 'NSW_PT114');
  assertEquals(r.area.parent, 'NSW_PW005');
  assertEquals(r.productId, 'IDN11060');
  assertEquals(r.sourceUrl, 'https://x/fwo/IDN11060.xml');
  assertEquals(r.meta.identifier, 'IDN11060');
});

Deno.test('resolveArea rejects a state with no product file', async () => {
  await assertRejects(
    () =>
      resolveArea(fetchText(PRECIS), 'https://x', {
        name: 'Penrith',
        state: 'XX',
      }),
    Error,
    'state must be one of',
  );
});
type Captured = {
  specName: string;
  name: string;
  data: Record<string, unknown>;
};

function makeContext(
  globals: Record<string, unknown>,
  previous: Record<string, unknown> | null = null,
) {
  const written: Captured[] = [];
  const context = {
    globalArgs: model.globalArguments.parse(globals),
    logger: { info: () => {}, debug: () => {}, warn: () => {} },
    writeResource: (
      specName: string,
      name: string,
      data: Record<string, unknown>,
    ) => {
      written.push({ specName, name, data });
      return Promise.resolve({ name });
    },
    readResource: () => Promise.resolve(previous),
  };
  return { context, written };
}
async function withProducts<T>(
  fn: (calls: string[]) => Promise<T>,
): Promise<T> {
  const original = globalThis.fetch;
  const calls: string[] = [];
  // deno-lint-ignore no-explicit-any
  (globalThis as any).fetch = (input: string | URL | Request) => {
    const url = String(input);
    calls.push(url);
    const body = url.includes('60920') ? OBSERVATIONS : PRECIS;
    return Promise.resolve(new Response(body, { status: 200 }));
  };
  try {
    return await fn(calls);
  } finally {
    // deno-lint-ignore no-explicit-any
    (globalThis as any).fetch = original;
  }
}
Deno.test('mergeSelectors lets method args override globals', () => {
  const globals = { name: 'Penrith', state: 'NSW' };
  assertEquals(mergeSelectors(globals, {}), { name: 'Penrith', state: 'NSW' });
  assertEquals(mergeSelectors(globals, { name: 'Bathurst' }), {
    name: 'Bathurst',
    state: 'NSW',
  });
  assertEquals(mergeSelectors(globals, { name: '' }), {
    name: 'Penrith',
    state: 'NSW',
  });
});

Deno.test('resolve writes the location from one product fetch', async () => {
  const { context, written } = makeContext({ name: 'Penrith', state: 'NSW' });
  await withProducts(async (calls) => {
    await model.methods.resolve.execute({}, context);
    assertEquals(calls.length, 1);
    assertEquals(calls[0], 'https://www.bom.gov.au/fwo/IDN11060.xml');
  });
  assertEquals(written[0].specName, 'location');
  const place = written[0].data.place as { name: string; id: string };
  assertEquals(place.name, 'Penrith');
  assertEquals(place.id, 'NSW_PT114');
});
Deno.test('sync writes the forecast with issue times and days', async () => {
  const { context, written } = makeContext({ name: 'Penrith', state: 'NSW' });
  await withProducts(async () => {
    await model.methods.sync.execute({ force: false }, context);
  });
  assertEquals(written[0].specName, 'forecast');
  assertEquals(written[0].data.unchanged, false);
  assertEquals(written[0].data.issueTime, '2026-12-14T10:46:05.000Z');
  assertEquals(written[0].data.nextIssueTime, '2026-12-14T17:15:00.000Z');
  assertEquals((written[0].data.days as unknown[]).length, 2);
});

Deno.test('sync marks a repeated issue unchanged unless forced', async () => {
  const previous = { issueTime: '2026-12-14T10:46:05.000Z' };
  const a = makeContext({ name: 'Penrith', state: 'NSW' }, previous);
  await withProducts(async () => {
    await model.methods.sync.execute({ force: false }, a.context);
  });
  assertEquals(a.written[0].data.unchanged, true);
  const b = makeContext({ name: 'Penrith', state: 'NSW' }, previous);
  await withProducts(async () => {
    await model.methods.sync.execute({ force: true }, b.context);
  });
  assertEquals(b.written[0].data.unchanged, false);
});
Deno.test('observe reads the state observations product', async () => {
  const { context, written } = makeContext({ name: 'Penrith', state: 'NSW' });
  await withProducts(async (calls) => {
    await model.methods.observe.execute({}, context);
    assertEquals(calls.length, 2);
    assertEquals(calls[1], 'https://www.bom.gov.au/fwo/IDN60920.xml');
  });
  assertEquals(written[0].specName, 'observation');
  assertEquals(written[0].data.temp, 25.3);
  assertEquals(written[0].data.stationName, 'Penrith');
});

Deno.test('print reports a missing snapshot instead of throwing', async () => {
  const { context, written } = makeContext({}, null);
  await model.methods.print.execute({ dataName: 'forecast' }, context);
  assertEquals(written[0].specName, 'summary');
  assertEquals(written[0].data.printed, false);
  assertEquals(written[0].data.issueTime, null);
});

Deno.test('print renders the stored forecast', async () => {
  const previous = {
    place: PENRITH,
    issueTime: '2026-12-14T10:46:05.000Z',
    nextIssueTime: '2026-12-14T17:15:00.000Z',
    fetchedAt: '2026-12-14T12:00:00.000Z',
    today: { date: '2026-12-14', weekday: 'Monday', tempMax: 29 },
    tomorrow: { date: '2026-12-15', weekday: 'Tuesday', tempMax: 32 },
  };
  const { context, written } = makeContext({}, previous);
  await model.methods.print.execute({ dataName: 'forecast' }, context);
  assertEquals(written[0].data.printed, true);
  const lines = written[0].data.lines as string[];
  assertEquals(lines[0], 'Location: Penrith, NSW (NSW_PT114)');
});

Deno.test('pickStation prefers the same forecast district', () => {
  const stations = parseStations(OBSERVATIONS);
  const other = {
    ...stations[0],
    district: 'NSW_PW999',
    description: 'Elsewhere',
  };
  const chosen = pickStation(
    [other, ...stations],
    'NSW_PW005',
    'Penrith',
    null,
    null,
  );
  assertEquals(chosen?.description, 'Penrith');
});

Deno.test('pickStation uses the nearest station when given coordinates', () => {
  const stations = parseStations(OBSERVATIONS);
  const far = { ...stations[0], description: 'Far', lat: 0, lon: 0 };
  const near = { ...stations[0], description: 'Near', lat: -33.7, lon: 150.6 };
  const chosen = pickStation([far, near], 'NSW_PW999', 'x', -33.72, 150.68);
  assertEquals(chosen?.description, 'Near');
});

Deno.test('resolveArea accepts a known area code', async () => {
  const r = await resolveArea(fetchText(PRECIS), 'https://x/fwo', {
    state: 'NSW',
    id: 'NSW_PT114',
  });
  assertEquals(r.place.name, 'Penrith');
  assertEquals(r.area.aac, 'NSW_PT114');
});

Deno.test('resolveArea reports a product with no towns distinctly', async () => {
  const blocked = '<html><body>access blocked</body></html>';
  const err = await assertRejects(
    () =>
      resolveArea(fetchText(blocked), 'https://x', {
        name: 'Penrith',
        state: 'NSW',
      }),
    Error,
  );
  assertEquals(err.message.includes('No town areas were found'), true);
});

Deno.test('resolveArea refuses postcode and geohash selectors', async () => {
  await assertRejects(
    () =>
      resolveArea(fetchText(PRECIS), 'https://x', {
        name: 'Penrith',
        state: 'NSW',
        postcode: '2750',
      }),
    Error,
    'not available from the free',
  );
});

Deno.test('formatObservation renders the stored reading', () => {
  const obs = {
    temp: 25.3,
    tempFeelsLike: 26.5,
    humidity: 72,
    rainSince9am: 0,
    windSpeedKmh: 13,
    windDirection: 'S',
    gustSpeedKmh: null,
    maxTemp: null,
    minTemp: null,
    stationName: 'Penrith',
    stationDistanceMetres: null,
    observationTime: '2026-12-14T12:40:00.000Z',
  };
  const lines = formatObservation(obs as never);
  assertEquals(lines[0], 'Observed:');
  assertEquals(
    lines[1],
    '  25.3°C (feels like 26.5°C), humidity 72%, rain since 9am 0 mm',
  );
  assertEquals(lines[2], '  Wind 13 km/h S, gust n/a');
  assertEquals(lines[3], '  Today max n/a°C, min n/a°C — Penrith');
  assertEquals(lines[4], '  Observation time: 2026-12-14T12:40:00.000Z');
});

// END

