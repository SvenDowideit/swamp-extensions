/**
 * BOM Weather — reads the Bureau of Meteorology's public product files for
 * a chosen town: the daily precis forecast (eight periods) and the latest
 * station observations.
 *
 * The model resolves a town from its name plus the state whose product file
 * to read, or from an already-known forecast area code, then parses that
 * product.
 *
 * @module
 */
import { z } from "npm:zod@4";
import {
  type AreaResolution,
  type FetchText,
  num,
  parseMeta,
  parsePeriods,
  parseStations,
  pickStation,
  productUrl,
  resolveArea,
  STATES,
  stationDistance,
  type StationObservation,
  weekdayForDate,
} from "./bom_sources.ts";

const DEFAULT_API_URL = "https://www.bom.gov.au/fwo";
const DEFAULT_USER_AGENT = "swamp-bom-weather/1.0";

// ---------------------------------------------------------------------------
// Global arguments
// ---------------------------------------------------------------------------

const GlobalArgsSchema = z.object({
  apiUrl: z.string()
    .default(DEFAULT_API_URL)
    .describe("Base URL of the BOM public product files (default: fwo)."),
  userAgent: z.string()
    .default(DEFAULT_USER_AGENT)
    .describe("User-Agent header sent with every request."),
  name: z.string()
    .default("")
    .describe("Default suburb/town name to search for (e.g. 'Penrith')."),
  state: z.string()
    .default("")
    .describe(
      "Default state/territory code (NSW, VIC, QLD, SA, WA, TAS, NT, ACT). " +
        "The product files are organised by state, so this is required " +
        "unless the town name is unique.",
    ),
  id: z.string()
    .default("")
    .describe(
      "Default BOM forecast area code (e.g. 'NSW_PT114'), when already known.",
    ),
});

type GlobalArgs = z.infer<typeof GlobalArgsSchema>;

// ---------------------------------------------------------------------------
// Shared selector arguments
// ---------------------------------------------------------------------------

/**
 * The ways to identify a location: a town `name`, the `state` whose product
 * file to read, or an already-known forecast area code (`id`). `state` is
 * required to choose the product file unless the name is unique.
 *
 * Every field is an optional per-call override: leave it unset to use the
 * value configured as a model global argument.
 */
const SelectorArgsSchema = z.object({
  name: z.string()
    .optional()
    .describe(
      "Suburb/town name to search for (e.g. 'Penrith'). Overrides the model " +
        "global argument.",
    ),
  state: z.string()
    .optional()
    .describe(
      "State/territory code (NSW, VIC, QLD, SA, WA, TAS, NT, ACT) whose " +
        "product file to read. Overrides the model global argument.",
    ),
  id: z.string()
    .optional()
    .describe(
      "BOM forecast area code (e.g. 'NSW_PT114'), when already known. " +
        "Overrides the model global argument.",
    ),
});

/** A set of location selectors. Unset fields inherit the model globals. */
export interface SelectorArgs {
  /** Suburb/town name to search for. */
  name?: string;
  /** State/territory code whose product file to read. */
  state?: string;
  /** BOM forecast area code, when already known. */
  id?: string;
}

const SyncArgsSchema = SelectorArgsSchema.extend({
  force: z.boolean()
    .default(false)
    .describe(
      "Write a new forecast snapshot even when issue_time is unchanged.",
    ),
});

type SyncArgs = z.infer<typeof SyncArgsSchema>;

const ResolveArgsSchema = SelectorArgsSchema;
type ResolveArgs = z.infer<typeof ResolveArgsSchema>;

const PrintArgsSchema = z.object({
  dataName: z.string()
    .default("forecast")
    .describe(
      "Resource instance holding the forecast to print (sync writes " +
        "`forecast`).",
    ),
});

type PrintArgs = z.infer<typeof PrintArgsSchema>;

// ---------------------------------------------------------------------------
// Data shapes
// ---------------------------------------------------------------------------

const PlaceSchema = z.object({
  id: z.string(),
  name: z.string(),
  state: z.string().nullable(),
  areaCode: z.string(),
  timezone: z.string().nullable(),
  latitude: z.number().nullable(),
  longitude: z.number().nullable(),
});

/** A resolved BOM town with its area code and timezone. */
export interface Place {
  /** Forecast area code (AAC), e.g. NSW_PT114. */
  id: string;
  /** Human-readable place name. */
  name: string;
  /** State/territory code, if known. */
  state: string | null;
  /** Forecast area code (AAC) that identifies this town. */
  areaCode: string;
  /** IANA timezone used to derive local dates. */
  timezone: string | null;
  /** Latitude, if known. */
  latitude: number | null;
  /** Longitude, if known. */
  longitude: number | null;
}

const LocationResultSchema = z.object({
  query: z.string(),
  place: PlaceSchema,
  candidates: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      state: z.string().nullable(),
      areaCode: z.string(),
    }),
  ),
  sourceUrl: z.string(),
});

const DaySchema = z.object({
  date: z.string().describe("Local calendar date, YYYY-MM-DD."),
  weekday: z.string(),
  tempMin: z.number().nullable(),
  tempMax: z.number().nullable(),
  rainChance: z.number().nullable(),
  rainMin: z.number().nullable(),
  rainMax: z.number().nullable(),
  shortText: z.string().nullable(),
  icon: z.string().nullable(),
  uvCategory: z.string().nullable(),
  uvMaxIndex: z.number().nullable(),
  fireDanger: z.string().nullable(),
  sunrise: z.string().nullable(),
  sunset: z.string().nullable(),
});

/** A single day of the forecast, flattened to stable field names. */
export interface ForecastDay {
  /** Local calendar date (YYYY-MM-DD). */
  date: string;
  /** Local weekday name. */
  weekday: string;
  /** Forecast minimum temperature in °C, or null. */
  tempMin: number | null;
  /** Forecast maximum temperature in °C, or null. */
  tempMax: number | null;
  /** Chance of rain as a percentage, or null. */
  rainChance: number | null;
  /** Lower bound of the expected rainfall range in mm, or null. */
  rainMin: number | null;
  /** Upper bound of the expected rainfall range in mm, or null. */
  rainMax: number | null;
  /** Short précis text (e.g. "Shower or two."). */
  shortText: string | null;
  /** Icon descriptor key (e.g. "shower"). */
  icon: string | null;
  /** UV category (e.g. "high"), or null. */
  uvCategory: string | null;
  /** Peak UV index, or null. */
  uvMaxIndex: number | null;
  /** Fire danger rating text, or null. */
  fireDanger: string | null;
  /** Local sunrise time (ISO), or null. */
  sunrise: string | null;
  /** Local sunset time (ISO), or null. */
  sunset: string | null;
}

const ForecastResultSchema = z.object({
  place: PlaceSchema,
  issueTime: z.string(),
  nextIssueTime: z.string(),
  forecastRegion: z.string(),
  forecastType: z.string(),
  fetchedAt: z.string(),
  sourceUrl: z.string(),
  unchanged: z.boolean(),
  days: z.array(DaySchema),
  today: DaySchema.nullable(),
  tomorrow: DaySchema.nullable(),
});

/** A full 9-day forecast plus its issue metadata and today/tomorrow slots. */
export interface Forecast {
  /** The location this forecast is for. */
  place: Place;
  /** When the Bureau issued this forecast (ISO). */
  issueTime: string;
  /** When the next routine revision is due (ISO). */
  nextIssueTime: string;
  /** Bureau forecast region label (e.g. `Penrith`). */
  forecastRegion: string;
  /** Forecast type (e.g. `precis`). */
  forecastType: string;
  /** When this snapshot was fetched (ISO). */
  fetchedAt: string;
  /** Source URL of the forecast response. */
  sourceUrl: string;
  /** True when this snapshot's issueTime matches the previous one. */
  unchanged: boolean;
  /** All returned days, oldest first. */
  days: ForecastDay[];
  /** The forecast day covering today, or null. */
  today: ForecastDay | null;
  /** The forecast day covering tomorrow, or null. */
  tomorrow: ForecastDay | null;
}

// --- Observations ------------------------------------------------------------

const ObservationResultSchema = z.object({
  place: PlaceSchema,
  observationTime: z.string(),
  issueTime: z.string(),
  fetchedAt: z.string(),
  sourceUrl: z.string(),
  temp: z.number().nullable(),
  tempFeelsLike: z.number().nullable(),
  humidity: z.number().nullable(),
  rainSince9am: z.number().nullable(),
  windSpeedKmh: z.number().nullable(),
  windSpeedKnots: z.number().nullable(),
  windDirection: z.string().nullable(),
  gustSpeedKmh: z.number().nullable(),
  gustSpeedKnots: z.number().nullable(),
  maxGustKmh: z.number().nullable(),
  maxGustTime: z.string().nullable(),
  maxTemp: z.number().nullable(),
  maxTempTime: z.string().nullable(),
  minTemp: z.number().nullable(),
  minTempTime: z.string().nullable(),
  stationId: z.string().nullable(),
  stationName: z.string().nullable(),
  stationDistanceMetres: z.number().nullable(),
});

/** Latest observed conditions for the nearest station. */
export interface Observation {
  /** The requested location. */
  place: Place;
  /** When the observation was recorded (ISO). */
  observationTime: string;
  /** When the observation feed was issued (ISO). */
  issueTime: string;
  /** When this snapshot was fetched (ISO). */
  fetchedAt: string;
  /** Source URL of the observations response. */
  sourceUrl: string;
  /** Air temperature in °C. */
  temp: number | null;
  /** Apparent (feels-like) temperature in °C. */
  tempFeelsLike: number | null;
  /** Relative humidity as a percentage. */
  humidity: number | null;
  /** Rainfall since 9am local, in mm. */
  rainSince9am: number | null;
  /** Wind speed in km/h. */
  windSpeedKmh: number | null;
  /** Wind speed in knots. */
  windSpeedKnots: number | null;
  /** Wind direction (16-point compass). */
  windDirection: string | null;
  /** Gust speed in km/h. */
  gustSpeedKmh: number | null;
  /** Gust speed in knots. */
  gustSpeedKnots: number | null;
  /** Strongest gust today in km/h. */
  maxGustKmh: number | null;
  /** Time of the strongest gust today (ISO). */
  maxGustTime: string | null;
  /** Highest temperature today in °C. */
  maxTemp: number | null;
  /** Time of the highest temperature today (ISO). */
  maxTempTime: string | null;
  /** Lowest temperature today in °C. */
  minTemp: number | null;
  /** Time of the lowest temperature today (ISO). */
  minTempTime: string | null;
  /** Observing station BOM id. */
  stationId: string | null;
  /** Observing station name. */
  stationName: string | null;
  /** Station distance from the requested location, in metres. */
  stationDistanceMetres: number | null;
}

const PrintResultSchema = z.object({
  printed: z.boolean(),
  issueTime: z.string().nullable(),
  nextIssueTime: z.string().nullable(),
  location: z.string().nullable(),
  today: DaySchema.nullable(),
  tomorrow: DaySchema.nullable(),
  lines: z.array(z.string()),
  observed: ObservationResultSchema.nullable(),
});

const ObserveArgsSchema = SelectorArgsSchema;
type ObserveArgs = z.infer<typeof ObserveArgsSchema>;

// ---------------------------------------------------------------------------
// Method context
// ---------------------------------------------------------------------------

type MethodContext = {
  globalArgs: GlobalArgs;
  logger: {
    info: (message: string, properties?: Record<string, unknown>) => void;
    debug?: (message: string, properties?: Record<string, unknown>) => void;
    warn?: (message: string, properties?: Record<string, unknown>) => void;
  };
  writeResource: (
    specName: string,
    name: string,
    data: Record<string, unknown>,
  ) => Promise<{ name: string }>;
  readResource: (
    instanceName: string,
    version?: number,
  ) => Promise<Record<string, unknown> | null>;
};

// ---------------------------------------------------------------------------
// Pure helpers (exported for testing)
// ---------------------------------------------------------------------------

/** The local calendar date (YYYY-MM-DD) of an instant, in an IANA timezone. */
export function localDate(date: Date, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(date);
  } catch {
    return date.toISOString().slice(0, 10);
  }
}

/** The local weekday name of an instant, in an IANA timezone. */
export function localWeekday(date: Date, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat("en-AU", {
      timeZone,
      weekday: "long",
    }).format(date);
  } catch {
    return "";
  }
}

/** The local clock time (HH:MM) of an instant, in an IANA timezone. */
export function localTime(iso: string, timeZone: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  try {
    return new Intl.DateTimeFormat("en-AU", {
      timeZone,
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(date);
  } catch {
    return iso;
  }
}

export function formatDay(day: ForecastDay): string {
  const temps = day.tempMin !== null && day.tempMax !== null
    ? `${day.tempMin}–${day.tempMax}°C`
    : day.tempMax !== null
    ? `max ${day.tempMax}°C`
    : day.tempMin !== null
    ? `min ${day.tempMin}°C`
    : "no temperature data";
  const rain = day.rainChance !== null
    ? `${day.rainChance}% chance${
      day.rainMin !== null && day.rainMax !== null
        ? `, ${day.rainMin}–${day.rainMax} mm`
        : ""
    }`
    : "no rain data";
  return `${day.weekday} ${day.date}: ${temps}; ${
    day.shortText ?? "n/a"
  }; ${rain}`;
}

/** Render the print summary (today, tomorrow, issue metadata) as lines. */
export function formatSummary(forecast: Forecast): string[] {
  const lines: string[] = [];
  lines.push(
    `Location: ${forecast.place.name}${
      forecast.place.state ? `, ${forecast.place.state}` : ""
    } (${forecast.place.areaCode})`,
  );
  lines.push(`Issue time:      ${forecast.issueTime}`);
  lines.push(`Next issue time: ${forecast.nextIssueTime}`);
  lines.push("");
  lines.push(
    forecast.today
      ? `Today:    ${formatDay(forecast.today)}`
      : "Today:    no forecast data",
  );
  lines.push(
    forecast.tomorrow
      ? `Tomorrow: ${formatDay(forecast.tomorrow)}`
      : "Tomorrow: no forecast data",
  );
  return lines;
}

/** Render a single line describing the latest observation. */
export function formatObservation(obs: Observation): string[] {
  const wind = obs.windSpeedKmh !== null
    ? `${obs.windSpeedKmh} km/h${
      obs.windDirection ? ` ${obs.windDirection}` : ""
    }`
    : "n/a";
  const gust = obs.gustSpeedKmh !== null ? `${obs.gustSpeedKmh} km/h` : "n/a";
  const station = obs.stationName
    ? `${obs.stationName}${
      obs.stationDistanceMetres !== null
        ? ` (${obs.stationDistanceMetres} m away)`
        : ""
    }`
    : "unknown station";
  const lines: string[] = [];
  lines.push("Observed:");
  lines.push(
    `  ${obs.temp ?? "n/a"}°C (feels like ${obs.tempFeelsLike ?? "n/a"}°C), ` +
      `humidity ${obs.humidity ?? "n/a"}%, ` +
      `rain since 9am ${obs.rainSince9am ?? "n/a"} mm`,
  );
  lines.push(`  Wind ${wind}, gust ${gust}`);
  lines.push(
    `  Today max ${obs.maxTemp ?? "n/a"}°C, min ${
      obs.minTemp ?? "n/a"
    }°C — ${station}`,
  );
  lines.push(`  Observation time: ${obs.observationTime}`);
  return lines;
}

// ---------------------------------------------------------------------------
// Fetching + resolution
// ---------------------------------------------------------------------------

/** GET a product file and return its body as text. */
async function getText(ctx: MethodContext, url: string): Promise<string> {
  ctx.logger.debug?.("GET {url}", { url });
  const response = await fetch(url, {
    headers: {
      "Accept": "application/xml,text/xml,*/*",
      "User-Agent": ctx.globalArgs.userAgent,
    },
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new Error(
      "BOM product request failed: " + response.status + " " +
        response.statusText + " (" + url + ")" +
        (body ? " - " + body.slice(0, 200) : ""),
    );
  }
  return await response.text();
}

/**
 * Resolve a selector against the free product files. The resolution carries
 * the product body, so the caller does not fetch it a second time.
 */
async function resolveFree(
  ctx: MethodContext,
  rawArgs: SelectorArgs,
): Promise<AreaResolution> {
  const args = mergeSelectors(ctx.globalArgs, rawArgs);
  const fetchText: FetchText = (url) => getText(ctx, url);
  return await resolveArea(fetchText, ctx.globalArgs.apiUrl, {
    name: args.name,
    state: args.state,
    id: args.id,
  });
}

/** Shape parsed precis periods into the model's `Forecast` resource. */
function buildForecast(
  resolved: AreaResolution,
  periods: ReturnType<typeof parsePeriods>,
  fetchedAt: string,
): Forecast {
  const days: ForecastDay[] = periods.map((p) => ({
    date: p.date,
    weekday: weekdayForDate(p.date),
    tempMin: p.tempMin,
    tempMax: p.tempMax,
    rainChance: p.rainChance,
    rainMin: p.rainMin,
    rainMax: p.rainMax,
    shortText: p.shortText,
    icon: p.iconCode,
    uvCategory: null,
    uvMaxIndex: null,
    fireDanger: null,
    sunrise: null,
    sunset: null,
  }));
  const tz = STATES[resolved.place.state ?? ""]?.timezone ??
    "Australia/Sydney";
  const todayDate = localDate(new Date(), tz);
  const today = days.find((d) => d.date === todayDate) ?? null;
  const at = today ? days.indexOf(today) : -1;
  const tomorrow = at >= 0 ? (days[at + 1] ?? null) : (days[0] ?? null);
  return {
    place: resolved.place,
    issueTime: resolved.meta.issueTime,
    nextIssueTime: resolved.meta.nextIssueTime,
    forecastRegion: resolved.area.description,
    forecastType: "precis",
    fetchedAt,
    sourceUrl: resolved.sourceUrl,
    unchanged: false,
    days,
    today,
    tomorrow,
  };
}

/** Shape one station's elements into the model's `Observation` resource. */
function buildObservation(
  xml: string,
  place: Place,
  station: StationObservation,
  fetchedAt: string,
  sourceUrl: string,
): Observation {
  const el = station.el;
  const at = station.at;
  const n = (key: string): number | null => num(el[key]);
  const when = (key: string): string | null =>
    at[key] ? new Date(at[key]).toISOString() : null;
  const observed = station.observedAt
    ? new Date(station.observedAt).toISOString()
    : "";
  return {
    place,
    observationTime: observed,
    issueTime: parseMeta(xml).issueTime,
    fetchedAt,
    sourceUrl,
    temp: n("air_temperature"),
    tempFeelsLike: n("apparent_temp"),
    humidity: n("rel-humidity"),
    rainSince9am: n("rainfall"),
    windSpeedKmh: n("wind_spd_kmh"),
    windSpeedKnots: n("wind_spd"),
    windDirection: el["wind_dir"] ? el["wind_dir"].trim() : null,
    gustSpeedKmh: n("gust_kmh"),
    gustSpeedKnots: n("wind_gust_spd"),
    maxGustKmh: n("maximum_gust_kmh"),
    maxGustTime: when("maximum_gust_kmh"),
    maxTemp: n("maximum_air_temperature"),
    maxTempTime: when("maximum_air_temperature"),
    minTemp: n("minimum_air_temperature"),
    minTempTime: when("minimum_air_temperature"),
    stationId: station.bomId || null,
    stationName: station.description || station.name || null,
    stationDistanceMetres: stationDistance(
      station,
      place.latitude,
      place.longitude,
    ),
  };
}

function describeSelector(args: SelectorArgs): string {
  if (args.id) return `id=${args.id}`;
  if (args.name) return `name=${args.name}`;
  return "";
}

/**
 * Merge a method's selector arguments with the model's global-argument
 * defaults. A non-empty argument wins; otherwise the global value is used.
 */
export function mergeSelectors(
  globals: SelectorArgs,
  args: SelectorArgs,
): SelectorArgs {
  const pick = (a?: string, g?: string): string | undefined => {
    const av = a?.trim();
    if (av) return av;
    const gv = g?.trim();
    return gv ? gv : undefined;
  };
  const merged: SelectorArgs = {};
  for (const key of ["name", "state", "id"] as const) {
    const value = pick(args[key], globals[key]);
    if (value !== undefined) merged[key] = value;
  }
  return merged;
}

// ---------------------------------------------------------------------------
// Model definition
// ---------------------------------------------------------------------------

/** Client for BOM's public 9-day location forecast service. */
export const model = {
  type: "@svendowideit/bom-weather",
  version: "2026.12.14.1",
  globalArguments: GlobalArgsSchema,
  upgrades: [
    {
      toVersion: "2026.09.23.1",
      description:
        "Add hourly forecast, station observations and warnings methods " +
        "(new resources: hourly, observation, warnings). No global-argument " +
        "or existing-resource schema changes.",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
    {
      toVersion: "2026.09.23.2",
      description:
        "print now logs a consolidated view of forecast, observation, hourly " +
        "and warnings; adds print inputs hourlyHours and warningsDetail, and " +
        "summary fields observed/hourly/warnings. No global-argument or other " +
        "resource schema changes.",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
    {
      toVersion: "2026.10.12.1",
      description:
        "Documentation-only release: the manifest and README now explain that " +
        "the bundled workflow's trigger carries a default location (Penrith, " +
        "NSW) and that changing the scheduled sync's location requires a " +
        "`swamp workflow trigger set` override, not a model global. No schema " +
        "or behaviour change.",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
    {
      toVersion: "2026.12.14.1",
      description:
        "Switched to the Bureau's free product files after the JSON API " +
        "began refusing anonymous requests. Removes the retired hourly and " +
        "warnings methods and their resources, and the postcode and geohash " +
        "selectors, which the product files cannot serve. The location " +
        "resource now reports the forecast area code as areaCode rather " +
        "than postcode/geohash.",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
  ],
  resources: {
    location: {
      description: "A resolved BOM location (place metadata)",
      schema: LocationResultSchema,
      lifetime: "infinite",
      garbageCollection: 10,
    },
    forecast: {
      description: "The 9-day daily forecast plus issue metadata",
      schema: ForecastResultSchema,
      lifetime: "infinite",
      garbageCollection: 10,
    },
    summary: {
      description: "The printed today/tomorrow summary",
      schema: PrintResultSchema,
      lifetime: "infinite",
      garbageCollection: 10,
    },
    observation: {
      description: "The latest observed conditions at the nearest station",
      schema: ObservationResultSchema,
      lifetime: "infinite",
      garbageCollection: 10,
    },
  },
  methods: {
    resolve: {
      description:
        "Resolve a location selector (name + state, or a forecast area " +
        "code) into a BOM forecast area. Makes no forecast request — use " +
        "this to inspect how an ambiguous name resolves.",
      arguments: ResolveArgsSchema,
      execute: async (args: ResolveArgs, context: MethodContext) => {
        const resolved = await resolveFree(context, args);
        const { place, candidates, sourceUrl } = resolved;
        const selector = mergeSelectors(context.globalArgs, args);
        const handle = await context.writeResource("location", "location", {
          query: describeSelector(selector),
          place,
          candidates,
          sourceUrl,
        });
        context.logger.info(
          "Resolved {query} → {name} (" + place.areaCode + ")",
          {
            query: describeSelector(selector) || "default",
            name: place.name,
          },
        );
        return { dataHandles: [handle] };
      },
    },
    sync: {
      description:
        "Resolve a selector and fetch the location's 9-day daily forecast. " +
        "Records issue_time and next_issue_time from the upstream response so " +
        "callers can poll on the Bureau's own cadence. Unchanged issue_time " +
        "still writes a snapshot unless `force` is set (the snapshot is " +
        "deduplicated by the resource instance name).",
      arguments: SyncArgsSchema,
      execute: async (args: SyncArgs, context: MethodContext) => {
        const resolved = await resolveFree(context, args);
        const { place } = resolved;
        const periods = parsePeriods(resolved.xml, resolved.area.aac);
        if (periods.length === 0) {
          throw new Error(
            "The BOM product " + resolved.productId +
              " carries no forecast periods for " +
              resolved.area.description + ".",
          );
        }
        const fetchedAt = new Date().toISOString();
        const forecast = buildForecast(resolved, periods, fetchedAt);

        const previous = await context.readResource("forecast") as {
          issueTime?: string;
        } | null;
        const unchanged = !args.force && previous !== null &&
          previous.issueTime === forecast.issueTime &&
          forecast.issueTime !== "";
        forecast.unchanged = unchanged;

        const handle = await context.writeResource("forecast", "forecast", {
          ...forecast,
        });
        context.logger.info(
          "Synced {name} (" + place.areaCode +
            "): {days} days, issue {issue}{unchanged}",
          {
            name: place.name,
            days: forecast.days.length,
            issue: forecast.issueTime,
            unchanged: unchanged ? " (unchanged)" : "",
          },
        );
        return { dataHandles: [handle] };
      },
    },
    print: {
      description:
        "Log a consolidated view of everything the other methods stored: " +
        "today/tomorrow plus issue_time/next_issue_time from `forecast`, the " +
        "latest reading from `observation`, the next hours from `hourly`, and " +
        "the active `warnings`. Every source except `forecast` is optional — " +
        "run the matching method earlier in the workflow to include it.",
      arguments: PrintArgsSchema,
      execute: async (args: PrintArgs, context: MethodContext) => {
        const stored = await context.readResource(args.dataName) as
          | Forecast
          | null;

        if (!stored || stored.issueTime === undefined) {
          const empty = {
            printed: false,
            issueTime: null,
            nextIssueTime: null,
            location: null,
            today: null,
            tomorrow: null,
            lines: ["No forecast snapshot found — run the sync method first."],
            observed: null,
          };
          const handle = await context.writeResource(
            "summary",
            "summary",
            empty,
          );
          context.logger.warn?.(
            "print: no forecast snapshot found at '{name}'",
            { name: args.dataName },
          );
          return { dataHandles: [handle] };
        }

        const forecast = stored as unknown as Forecast;
        const lines = formatSummary(forecast);
        // A snapshot only belongs in this view when it was fetched in the same
        // cycle as the forecast. Sources that can no longer be refreshed (the
        // retired hourly and warnings endpoints) would otherwise be printed
        // indefinitely as if they were current.
        const fresh = (snapshot: { fetchedAt?: string } | null): boolean => {
          if (!snapshot) return false;
          const at = snapshot.fetchedAt;
          if (typeof at !== "string" || !at) return true;
          const age = new Date(forecast.fetchedAt).getTime() -
            new Date(at).getTime();
          return age <= 3600000;
        };

        const observed = await context.readResource("observation") as
          | Observation
          | null;
        // The forecast block always prints; a blank line separates each block
        // that has a snapshot to show.
        if (observed && fresh(observed)) {
          lines.push("");
          lines.push(...formatObservation(observed));
        }

        for (const line of lines) context.logger.info(line);

        const result = {
          printed: true,
          issueTime: forecast.issueTime ?? null,
          nextIssueTime: forecast.nextIssueTime ?? null,
          location: forecast.place?.name ?? null,
          today: forecast.today ?? null,
          tomorrow: forecast.tomorrow ?? null,
          lines,
          observed: observed && fresh(observed) ? observed : null,
        };
        const handle = await context.writeResource(
          "summary",
          "summary",
          result,
        );
        return { dataHandles: [handle] };
      },
    },
    observe: {
      description:
        "Resolve a selector and fetch the latest observed conditions from the " +
        "nearest BOM station — temperature, feels-like, humidity, wind, gust, " +
        "rain since 9am, and today's max/min.",
      arguments: ObserveArgsSchema,
      execute: async (args: ObserveArgs, context: MethodContext) => {
        const resolved = await resolveFree(context, args);
        const { place } = resolved;
        const products = STATES[place.state ?? ""];
        const url = productUrl(
          context.globalArgs.apiUrl,
          products.observations,
        );
        const xml = await getText(context, url);
        const station = pickStation(
          parseStations(xml),
          resolved.area.parent,
          place.name,
          place.latitude,
          place.longitude,
        );
        if (!station) {
          throw new Error("No BOM observing station found in " + url + ".");
        }
        const fetchedAt = new Date().toISOString();
        const observation = buildObservation(
          xml,
          place,
          station,
          fetchedAt,
          url,
        );
        const handle = await context.writeResource(
          "observation",
          "observation",
          { ...observation },
        );
        context.logger.info(
          "Observed {name} (" + place.areaCode +
            "): {temp}°C at {station}, {obsTime}",
          {
            name: place.name,
            temp: observation.temp ?? "n/a",
            station: observation.stationName ?? "unknown station",
            obsTime: observation.observationTime,
          },
        );
        return { dataHandles: [handle] };
      },
    },
  },
};
