/**
 * Free BOM product sources.
 *
 * The JSON API this model used (api.weather.bom.gov.au) now answers every
 * anonymous request with an Akamai 403 - for any User-Agent, any address
 * family and from any source network. This module reads the Bureau's product
 * files instead, which are still served openly from www.bom.gov.au/fwo:
 *
 *   <ID>.xml        precis forecast, one block per town, 8 periods
 *   <ID>60920.xml   live station observations
 *
 * Parsing is narrow string scanning rather than a generic XML parser: these
 * files are machine-generated with a flat, stable shape, so a dependency
 * would buy nothing and would have to be bundled.
 */

export interface StateProducts {
  /** IANA timezone for the state. */
  timezone: string;
  /** Candidate precis-forecast product ids, tried in order. */
  forecast: string[];
  /** Observations product id. */
  observations: string;
}

/** The product ids per state code. */
export const STATES: Record<string, StateProducts> = {
  ACT: {
    timezone: "Australia/Sydney",
    forecast: ["IDN11060"],
    observations: "IDN60920",
  },
  NSW: {
    timezone: "Australia/Sydney",
    forecast: ["IDN11060", "IDN11100"],
    observations: "IDN60920",
  },
  NT: {
    timezone: "Australia/Darwin",
    forecast: ["IDD10207", "IDD10208"],
    observations: "IDD60920",
  },
  QLD: {
    timezone: "Australia/Brisbane",
    forecast: ["IDQ11295", "IDQ11296"],
    observations: "IDQ60920",
  },
  SA: {
    timezone: "Australia/Adelaide",
    forecast: ["IDS10044", "IDS11039"],
    observations: "IDS60920",
  },
  TAS: {
    timezone: "Australia/Hobart",
    forecast: ["IDT16710", "IDT13515"],
    observations: "IDT60920",
  },
  VIC: {
    timezone: "Australia/Melbourne",
    forecast: ["IDV10753", "IDV10752"],
    observations: "IDV60920",
  },
  WA: {
    timezone: "Australia/Perth",
    forecast: ["IDW14199", "IDW14100"],
    observations: "IDW60920",
  },
};

/** Every state code these sources know about. */
export const STATE_CODES = Object.keys(STATES);
// ---------------------------------------------------------------------------
// Low-level helpers
// ---------------------------------------------------------------------------

/** Read one attribute value out of a tag's attribute text. */
export function attr(tag: string, name: string): string {
  const needle = " " + name + '="';
  const at = tag.indexOf(needle);
  if (at < 0) return "";
  const start = at + needle.length;
  const end = tag.indexOf('"', start);
  return end < 0 ? "" : tag.slice(start, end);
}

/** Decode the few XML entities BOM puts in forecast text. */
export function unescapeXml(value: string): string {
  return value
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .trim();
}

/** Parse a numeric element value, or null when it is not a number. */
export function num(value: string | undefined): number | null {
  if (value === undefined) return null;
  const n = Number(value.trim());
  return Number.isFinite(n) ? n : null;
}

/** URL of one product file under the public product base. */
export function productUrl(base: string, id: string): string {
  return base.replace(/\/+$/, "") + "/" + id + ".xml";
}
// ---------------------------------------------------------------------------
// Product header and the precis area index
// ---------------------------------------------------------------------------

/** The amoc header fields every BOM product carries. */
export interface ProductMeta {
  identifier: string;
  issueTime: string;
  nextIssueTime: string;
  region: string;
}

/** One town-level forecast area. */
export interface PrecisArea {
  aac: string;
  description: string;
  parent: string;
}

function tagBody(xml: string, name: string): string {
  const at = xml.indexOf("<" + name);
  if (at < 0) return "";
  const open = xml.indexOf(">", at);
  const close = xml.indexOf("</" + name + ">", open);
  if (open < 0 || close < 0) return "";
  return xml.slice(open + 1, close);
}

function toIso(value: string): string {
  const d = new Date(value.trim());
  return Number.isNaN(d.getTime()) ? "" : d.toISOString();
}

/** Read the amoc header, normalising its times to UTC ISO. */
export function parseMeta(xml: string): ProductMeta {
  return {
    identifier: tagBody(xml, "identifier").trim(),
    issueTime: toIso(tagBody(xml, "issue-time-utc")),
    nextIssueTime: toIso(tagBody(xml, "next-routine-issue-time-utc")),
    region: unescapeXml(tagBody(xml, "region")),
  };
}
/** Every town-level area in a precis product, sorted by name. */
export function parseAreas(xml: string): PrecisArea[] {
  const out: PrecisArea[] = [];
  const re = /<area\s([^>]*)>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) !== null) {
    const tag = " " + m[1];
    if (attr(tag, "type") !== "location") continue;
    const aac = attr(tag, "aac");
    if (!aac) continue;
    out.push({
      aac,
      description: unescapeXml(attr(tag, "description")),
      parent: attr(tag, "parent-aac"),
    });
  }
  out.sort((a, b) => a.description.localeCompare(b.description));
  return out;
}

/** The body of one area's block, or empty for a self-closing area tag. */
export function areaBlock(xml: string, aac: string): string {
  const at = xml.indexOf(' aac="' + aac + '"');
  if (at < 0) return "";
  const open = xml.indexOf(">", at);
  if (open < 0) return "";
  if (xml.slice(open - 1, open) === "/") return "";
  const next = xml.indexOf("<area ", open);
  return xml.slice(open + 1, next < 0 ? xml.length : next);
}
/** One forecast period for a town (index 0 is the rest of today). */
export interface PrecisPeriod {
  index: number;
  date: string;
  tempMin: number | null;
  tempMax: number | null;
  rainChance: number | null;
  rainMin: number | null;
  rainMax: number | null;
  shortText: string | null;
  iconCode: string | null;
}

/** First value of every element and text type found in a period body. */
export interface PeriodParts {
  el: Record<string, string>;
  txt: Record<string, string>;
}

export function periodParts(body: string): PeriodParts {
  const el: Record<string, string> = {};
  const txt: Record<string, string> = {};
  const er = /<element\s([^>]*)>([^<]*)<\/element>/g;
  let m: RegExpExecArray | null;
  while ((m = er.exec(body)) !== null) {
    const t = attr(" " + m[1], "type");
    if (t && el[t] === undefined) el[t] = unescapeXml(m[2]);
  }
  const tr = /<text\s([^>]*)>([^<]*)<\/text>/g;
  while ((m = tr.exec(body)) !== null) {
    const t = attr(" " + m[1], "type");
    if (t && txt[t] === undefined) txt[t] = unescapeXml(m[2]);
  }
  return { el, txt };
}
/** Lower bound of a "0 to 10 mm" style rainfall range. */
export function rangeMin(value: string): number | null {
  const m = value.match(/(\d+(?:\.\d+)?)/);
  return m ? Number(m[1]) : null;
}

/** Upper bound of that range, falling back to the lower bound. */
export function rangeMax(value: string): number | null {
  const all = value.match(/\d+(?:\.\d+)?/g);
  if (!all || all.length === 0) return null;
  return Number(all[all.length - 1]);
}
/** Parse one town's forecast periods out of a precis product. */
export function parsePeriods(xml: string, aac: string): PrecisPeriod[] {
  const block = areaBlock(xml, aac);
  if (!block) return [];
  const out: PrecisPeriod[] = [];
  const re = /<forecast-period\s([^>]*)>([\s\S]*?)<\/forecast-period>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(block)) !== null) {
    const attrs = " " + m[1];
    const parts = periodParts(m[2]);
    const startLocal = attr(attrs, "start-time-local");
    const range = parts.el["precipitation_range"] ?? "";
    const chance = (parts.txt["probability_of_precipitation"] ?? "")
      .replace("%", "");
    out.push({
      index: Number(attr(attrs, "index")),
      date: startLocal.slice(0, 10),
      tempMin: num(parts.el["air_temperature_minimum"]),
      tempMax: num(parts.el["air_temperature_maximum"]),
      rainChance: num(chance),
      rainMin: rangeMin(range),
      rainMax: rangeMax(range),
      shortText: parts.txt["precis"] ?? null,
      iconCode: parts.el["forecast_icon_code"] ?? null,
    });
  }
  return out;
}
// ---------------------------------------------------------------------------
// Observations
// ---------------------------------------------------------------------------

/** One station's latest observation, keyed by BOM element type. */
export interface StationObservation {
  bomId: string;
  name: string;
  description: string;
  district: string;
  lat: number | null;
  lon: number | null;
  timezone: string | null;
  observedAt: string;
  /** Element type -> value. */
  el: Record<string, string>;
  /** Element type -> the local time BOM states for it (may be empty). */
  at: Record<string, string>;
}

/** Every station in an observations product. */
export function parseStations(xml: string): StationObservation[] {
  const out: StationObservation[] = [];
  const re = /<station\s([^>]*)>([\s\S]*?)<\/station>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) !== null) {
    const attrs = " " + m[1];
    const body = m[2];
    const periodAt = body.indexOf("<period");
    if (periodAt < 0) continue;
    const periodOpen = body.indexOf(">", periodAt);
    const periodClose = body.indexOf("</period>", periodOpen);
    const periodTag = " " +
      body.slice(periodAt + "<period".length, periodOpen);
    const block = body.slice(
      periodOpen + 1,
      periodClose < 0 ? body.length : periodClose,
    );
    const el: Record<string, string> = {};
    const at: Record<string, string> = {};
    const er = /<element\s([^>]*)>([^<]*)<\/element>/g;
    let e: RegExpExecArray | null;
    while ((e = er.exec(block)) !== null) {
      const tag = " " + e[1];
      const type = attr(tag, "type");
      if (!type || el[type] !== undefined) continue;
      el[type] = unescapeXml(e[2]);
      at[type] = attr(tag, "time-local");
    }
    out.push({
      bomId: attr(attrs, "bom-id"),
      name: unescapeXml(attr(attrs, "stn-name")),
      description: unescapeXml(attr(attrs, "description")),
      district: attr(attrs, "forecast-district-id"),
      lat: num(attr(attrs, "lat")),
      lon: num(attr(attrs, "lon")),
      timezone: attr(attrs, "tz") || null,
      observedAt: attr(periodTag, "time-local"),
      el,
      at,
    });
  }
  return out;
}
// ---------------------------------------------------------------------------
// Resolution helpers
// ---------------------------------------------------------------------------

/** Great-circle distance between two points, in whole metres. */
export function haversineMetres(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number,
): number {
  const earth = 6371000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) *
      Math.sin(dLon / 2) * Math.sin(dLon / 2);
  return Math.round(earth * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)));
}

/** Weekday name for a YYYY-MM-DD date, using date arithmetic only. */
export function weekdayForDate(date: string): string {
  const parts = date.split("-").map(Number);
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return "";
  const d = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
  return new Intl.DateTimeFormat("en-AU", {
    timeZone: "UTC",
    weekday: "long",
  }).format(d);
}
/** Rank areas for a free-text place name: exact, then prefix, then contains. */
export function matchAreas(areas: PrecisArea[], query: string): PrecisArea[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const exact = areas.filter((a) => a.description.toLowerCase() === q);
  if (exact.length > 0) return exact;
  const prefix = areas.filter((a) => {
    const name = a.description.toLowerCase();
    return name.startsWith(q) || q.startsWith(name);
  });
  if (prefix.length > 0) return prefix;
  const contains = areas.filter((a) =>
    a.description.toLowerCase().indexOf(q) >= 0
  );
  if (contains.length > 0) return contains;
  const words = q.split(/\s+/).filter((w) => w.length > 3);
  return areas.filter((a) => {
    const name = a.description.toLowerCase();
    return words.some((w) => name.indexOf(w) >= 0);
  });
}

// ---------------------------------------------------------------------------
// Area resolution across a state's precis products
// ---------------------------------------------------------------------------

/** A resolved place, mirroring the model's `Place` shape. */
export interface PlaceInfo {
  id: string;
  name: string;
  state: string | null;
  areaCode: string;
  timezone: string | null;
  latitude: number | null;
  longitude: number | null;
}

/** What the caller passes in: any of the model's location selectors. */
export interface AreaSelector {
  name?: string;
  state?: string;
  postcode?: string;
  geohash?: string;
  id?: string;
}

/** A resolved area plus the product body it was found in. */
export interface AreaResolution {
  place: PlaceInfo;
  candidates: PlaceInfo[];
  sourceUrl: string;
  productId: string;
  area: PrecisArea;
  meta: ProductMeta;
  /** The product file itself, so callers need not fetch it again. */
  xml: string;
}

/** Fetch one URL and return its body as text. */
export type FetchText = (url: string) => Promise<string>;
/** Raised when a selector cannot be satisfied by the free sources. */
export class SourceError extends Error {}

/**
 * Resolve a selector against a state's precis products. The state chooses the
 * product family; `name` (or an AAC `id`) chooses the town inside it.
 */
export async function resolveArea(
  fetchText: FetchText,
  base: string,
  selector: AreaSelector,
): Promise<AreaResolution> {
  const state = (selector.state ?? "").trim().toUpperCase();
  const products = STATES[state];
  if (!products) {
    throw new SourceError(
      "state must be one of " + STATE_CODES.join(", ") +
        ", because the free product files are organised by state; got '" +
        (selector.state ?? "") + "'.",
    );
  }
  if ((selector.geohash ?? "").trim() || (selector.postcode ?? "").trim()) {
    throw new SourceError(
      "The postcode and geohash selectors are not available from the free " +
        "product files, which are keyed by state and town name. " +
        "Use name=<town> with state=<STATE> instead.",
    );
  }
  const idSelector = (selector.id ?? "").trim().toLowerCase();
  const query = (selector.name ?? "").trim() || (selector.id ?? "").trim();
  if (!query) {
    throw new SourceError(
      "No location selector supplied. Set name (a BOM town such as " +
        "'Brisbane') and state (such as 'QLD') as model globals or method " +
        "inputs.",
    );
  }
  let seen: PrecisArea[] = [];
  for (const id of products.forecast) {
    const url = productUrl(base, id);
    const xml = await fetchText(url);
    const areas = parseAreas(xml);
    const byAac = idSelector
      ? areas.filter((a) => a.aac.toLowerCase() === idSelector)
      : [];
    const hits = byAac.length > 0 ? byAac : matchAreas(areas, query);
    if (hits.length === 0) {
      seen = seen.concat(areas);
      continue;
    }
    const area = hits[0];
    const place: PlaceInfo = {
      id: area.aac,
      name: area.description,
      state,
      areaCode: area.aac,
      timezone: products.timezone,
      latitude: null,
      longitude: null,
    };
    const candidates = hits.slice(0, 20).map((a) => ({
      ...place,
      id: a.aac,
      name: a.description,
    }));
    return {
      place,
      candidates,
      sourceUrl: url,
      productId: id,
      area,
      meta: parseMeta(xml),
      xml,
    };
  }
  if (seen.length === 0) {
    throw new SourceError(
      "No town areas were found in any " + state + " product file (" +
        products.forecast.join(", ") + "). The Bureau may be refusing this " +
        "client or the product shape may have changed; check " +
        productUrl(base, products.forecast[0]) + " in a browser.",
    );
  }
  const sample = seen.slice(0, 8).map((a) => a.description).join(", ");
  throw new SourceError(
    "No " + state + " forecast area matched '" + query + "'. The free " +
      "product files list " + seen.length + " towns (for example " + sample +
      "); these are towns and cities, not suburbs.",
  );
}

// ---------------------------------------------------------------------------
// Station selection
// ---------------------------------------------------------------------------

/**
 * Choose the observation station for a place: same forecast district first,
 * then nearest when coordinates are known, then an exact name match.
 */
export function pickStation(
  stations: StationObservation[],
  district: string,
  name: string,
  lat: number | null,
  lon: number | null,
): StationObservation | null {
  if (stations.length === 0) return null;
  const local = stations.filter((s) => s.district === district);
  const pool = local.length > 0 ? local : stations;
  if (lat !== null && lon !== null) {
    let best = pool[0];
    let bestD = Number.MAX_SAFE_INTEGER;
    for (const s of pool) {
      if (s.lat === null || s.lon === null) continue;
      const d = haversineMetres(lat, lon, s.lat, s.lon);
      if (d < bestD) {
        bestD = d;
        best = s;
      }
    }
    return best;
  }
  const wanted = name.trim().toLowerCase();
  const named = pool.find((s) =>
    s.description.toLowerCase() === wanted ||
    s.name.toLowerCase() === wanted
  );
  return named ?? pool[0];
}

/** Distance from a place to a station, when both have coordinates. */
export function stationDistance(
  station: StationObservation,
  lat: number | null,
  lon: number | null,
): number | null {
  if (lat === null || lon === null) return null;
  if (station.lat === null || station.lon === null) return null;
  return haversineMetres(lat, lon, station.lat, station.lon);
}
