import "server-only";
import { listWebSites } from "@/lib/google/access";
import { dayList, windowFor, type Row, type Total, type Trend, type TrendSeries, type Window } from "@/lib/google/reports";
import { createAdminClient } from "@/lib/supabase/admin";

/**
 * Microsoft Clarity, read through its Data Export API.
 *
 * The API only returns the last 1–3 days and allows 10 calls per project per
 * day, so a daily job (/api/cron/clarity) saves yesterday's numbers to
 * clarity_snapshots, and the dashboard reads that history. Clarity is never
 * called from the browser.
 *
 * Each project has its own token, made by a Clarity project admin under
 * Settings → Data Export, stored as CLARITY_API_TOKEN_<PROJECT ID IN CAPITALS>
 * (e.g. CLARITY_API_TOKEN_ZMKOTHJOIS) in the server environment only.
 */

const API = "https://www.clarity.ms/export-data/api/v1/project-live-insights";

/** One call per breakdown each day: 5 of the 10 calls Clarity allows. */
const BREAKDOWNS = [
  { key: "total", dimension: null },
  { key: "url", dimension: "URL" },
  { key: "channel", dimension: "Channel" },
  { key: "device", dimension: "Device" },
  { key: "country", dimension: "Country/Region" },
] as const;
type Breakdown = (typeof BREAKDOWNS)[number]["key"];

type Metric = { metricName?: string; information?: Record<string, unknown>[] };

export function clarityToken(projectId: string) {
  return process.env[`CLARITY_API_TOKEN_${projectId.toUpperCase()}`]?.trim() || null;
}

export function clarityDashboardUrl(projectId: string) {
  return `https://clarity.microsoft.com/projects/view/${encodeURIComponent(projectId)}/dashboard`;
}

export class ClarityApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

async function fetchInsights(token: string, dimension: string | null): Promise<Metric[]> {
  const url = new URL(API);
  url.searchParams.set("numOfDays", "1");
  if (dimension) url.searchParams.set("dimension1", dimension);
  const res = await fetch(url, { headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, cache: "no-store" });
  if (!res.ok) {
    const reason =
      res.status === 401
        ? "Clarity rejected the API token (missing, wrong or expired)."
        : res.status === 403
          ? "The Clarity token isn't allowed to export data."
          : res.status === 429
            ? "Clarity's daily limit of 10 calls is used up."
            : `Clarity returned ${res.status}.`;
    throw new ClarityApiError(reason, res.status);
  }
  const body = (await res.json()) as unknown;
  if (!Array.isArray(body)) throw new ClarityApiError("Clarity sent back something unexpected.", 502);
  return body as Metric[];
}

const isoDay = (d: Date) => d.toISOString().slice(0, 10);

/**
 * Saves yesterday's Clarity numbers for every board with a Clarity project and a
 * token. Breakdowns already saved for the day are skipped, so a rerun only makes
 * the calls that failed, and stops at the first daily-limit error.
 */
export async function saveClaritySnapshots(now = new Date()) {
  const day = isoDay(new Date(now.getTime() - 24 * 60 * 60_000));
  const admin = createAdminClient();
  const sites = (await listWebSites()).filter((s) => s.clarityProjectId);
  const results: { board: string; saved: string[]; skipped: string[]; error?: string }[] = [];

  for (const site of sites) {
    const projectId = site.clarityProjectId!;
    const token = clarityToken(projectId);
    const result = { board: site.slug, saved: [] as string[], skipped: [] as string[], error: undefined as string | undefined };
    results.push(result);
    if (!token) {
      result.error = `No token: set CLARITY_API_TOKEN_${projectId.toUpperCase()}.`;
      continue;
    }
    const { data: existing, error } = await admin.from("clarity_snapshots").select("breakdown").eq("board_id", site.boardId).eq("day", day);
    if (error) {
      result.error = error.message;
      continue;
    }
    const have = new Set((existing ?? []).map((r) => r.breakdown as string));
    for (const b of BREAKDOWNS) {
      if (have.has(b.key)) {
        result.skipped.push(b.key);
        continue;
      }
      try {
        const data = await fetchInsights(token, b.dimension);
        const { error: saveError } = await admin
          .from("clarity_snapshots")
          .upsert({ board_id: site.boardId, day, breakdown: b.key, data, fetched_at: new Date().toISOString() }, { onConflict: "board_id,day,breakdown" });
        if (saveError) throw new Error(saveError.message);
        result.saved.push(b.key);
      } catch (e) {
        result.error = e instanceof Error ? e.message : String(e);
        console.error(`Clarity ${site.slug} ${b.key}: ${result.error}`);
        if (e instanceof ClarityApiError && [401, 403, 429].includes(e.status)) break;
      }
    }
  }
  return { day, results };
}

// ---------- reading Clarity's rows ----------

/** "Rage Click Count" / "RageClickCount" / "rageClickCount" → "rageclickcount". */
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

const toNumber = (v: unknown) => {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
};

function metricRows(data: Metric[], ...names: string[]) {
  const wanted = names.map(norm);
  return data.find((m) => wanted.includes(norm(m.metricName ?? "")))?.information ?? [];
}

/** The first numeric field whose name matches one of the patterns, tried in order. */
function field(row: Record<string, unknown> | undefined, ...patterns: RegExp[]) {
  if (!row) return null;
  for (const p of patterns) {
    for (const [k, v] of Object.entries(row)) {
      if (p.test(k)) {
        const n = toNumber(v);
        if (n !== null) return n;
      }
    }
  }
  return null;
}

/** The row's value for the breakdown dimension (e.g. its "URL" or "Device"). */
function dimensionValue(row: Record<string, unknown>, breakdown: Breakdown) {
  const keys: Record<Breakdown, string[]> = { total: [], url: ["url", "pageurl"], channel: ["channel"], device: ["device"], country: ["countryregion", "country"] };
  for (const [k, v] of Object.entries(row)) if (keys[breakdown].includes(norm(k)) && typeof v === "string") return v;
  return null;
}

/** Frustration signals Clarity reports, each as the share of sessions where it happened. */
const SIGNALS = [
  { key: "rage", label: "Rage clicks", metric: ["RageClickCount", "Rage Click Count"] },
  { key: "dead", label: "Dead clicks", metric: ["DeadClickCount", "Dead Click Count"] },
  { key: "quickback", label: "Quick backs", metric: ["QuickbackClick", "Quickback Click"] },
  { key: "errorClick", label: "Error clicks", metric: ["ErrorClickCount", "Error Click Count"] },
  { key: "scriptError", label: "Script errors", metric: ["ScriptErrorCount", "Script Error Count"] },
  { key: "excessiveScroll", label: "Excessive scrolling", metric: ["ExcessiveScroll", "Excessive Scroll"] },
] as const;

type Day = {
  sessions: number;
  bots: number;
  users: number;
  pagesPerSession: number;
  engagementSeconds: number | null;
  scrollDepth: number | null;
  /** Share of sessions (0–1) with each signal. */
  signals: Record<string, number | null>;
};

function readTotal(data: Metric[]): Day {
  const traffic = metricRows(data, "Traffic")[0];
  const sessions = field(traffic, /^totalsessioncount$/i, /session/i) ?? 0;
  const signals: Record<string, number | null> = {};
  for (const s of SIGNALS) {
    const row = metricRows(data, ...s.metric)[0];
    const pct = field(row, /sessionswithmetricpercentage/i, /withmetric.*percent/i);
    const count = field(row, /^sessionscount$/i, /sessions.*count/i);
    signals[s.key] = pct !== null ? pct / 100 : count !== null && sessions ? count / sessions : null;
  }
  const engagement = metricRows(data, "EngagementTime", "Engagement Time")[0];
  const scroll = metricRows(data, "ScrollDepth", "Scroll Depth")[0];
  const depth = field(scroll, /average/i, /depth/i, /scroll/i);
  return {
    sessions,
    bots: field(traffic, /bot/i) ?? 0,
    users: field(traffic, /distantuser|user/i) ?? 0,
    pagesPerSession: field(traffic, /pagespersession/i) ?? 0,
    engagementSeconds: field(engagement, /active/i, /total/i, /time/i),
    scrollDepth: depth === null ? null : depth > 1 ? depth / 100 : depth,
    signals,
  };
}

// ---------- the report ----------

export type ClarityReport = {
  window: Window;
  daysWithData: number;
  lastDay: string | null;
  totals: Total[];
  trend: Trend;
  pages: Row[];
  rageByPage: Row[];
  channels: Row[];
  devices: Row[];
  countries: Row[];
};

/** Session-weighted average of a per-day value, skipping days without it. */
function weighted(days: Day[], pick: (d: Day) => number | null) {
  let sum = 0;
  let weight = 0;
  for (const d of days) {
    const v = pick(d);
    if (v === null || !d.sessions) continue;
    sum += v * d.sessions;
    weight += d.sessions;
  }
  return weight ? sum / weight : 0;
}

/** Adds up a breakdown's rows across days, ranked by sessions (or the signal's session count). */
function ranked(snapshots: { breakdown: string; data: Metric[] }[], breakdown: Breakdown, metric: readonly string[] = ["Traffic"], limit = 10): Row[] {
  const totals = new Map<string, number>();
  for (const s of snapshots) {
    if (s.breakdown !== breakdown) continue;
    for (const row of metricRows(s.data, ...metric)) {
      const key = dimensionValue(row, breakdown);
      const value = field(row, /^totalsessioncount$/i, /^sessionscount$/i, /session.*count/i, /count/i);
      if (!key || !value) continue;
      totals.set(key, (totals.get(key) ?? 0) + value);
    }
  }
  return [...totals]
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([key, value]) => ({ key, label: key, value }));
}

export async function clarityReport(boardId: string, days: number): Promise<ClarityReport> {
  const win = windowFor(days, "UTC");
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("clarity_snapshots")
    .select("day, breakdown, data")
    .eq("board_id", boardId)
    .gte("day", win.previousStart)
    .lte("day", win.end)
    .order("day");
  if (error) throw new Error(error.message);
  const rows = (data ?? []) as { day: string; breakdown: string; data: Metric[] }[];

  const daily = new Map<string, Day>();
  for (const r of rows) if (r.breakdown === "total") daily.set(r.day, readTotal(r.data));
  const current = dayList(win.start, days);
  const previous = dayList(win.previousStart, days);
  const inRange = (list: string[]) => list.map((d) => daily.get(d)).filter((d): d is Day => Boolean(d));
  const now = inRange(current);
  const before = inRange(previous);

  const sum = (list: Day[], pick: (d: Day) => number) => list.reduce((t, d) => t + pick(d), 0);
  const totals: Total[] = [
    { key: "sessions", label: "Sessions", format: "number", current: sum(now, (d) => d.sessions), previous: sum(before, (d) => d.sessions) },
    { key: "users", label: "Users (daily, added up)", format: "number", current: sum(now, (d) => d.users), previous: sum(before, (d) => d.users) },
    { key: "pagesPerSession", label: "Pages / session", format: "decimal", current: weighted(now, (d) => d.pagesPerSession), previous: weighted(before, (d) => d.pagesPerSession) },
    { key: "engagement", label: "Engagement time", format: "duration", current: weighted(now, (d) => d.engagementSeconds), previous: weighted(before, (d) => d.engagementSeconds) },
    { key: "scroll", label: "Scroll depth", format: "percent", current: weighted(now, (d) => d.scrollDepth), previous: weighted(before, (d) => d.scrollDepth) },
    // A signal Clarity never sent stays hidden rather than showing as 0%.
    ...SIGNALS.filter((s) => [...now, ...before].some((d) => d.signals[s.key] !== null)).map((s) => ({
      key: s.key,
      label: `${s.label} (sessions)`,
      format: "percent" as const,
      lowerIsBetter: true,
      current: weighted(now, (d) => d.signals[s.key]),
      previous: weighted(before, (d) => d.signals[s.key]),
    })),
    { key: "bots", label: "Bot sessions (excluded)", format: "number", lowerIsBetter: true, current: sum(now, (d) => d.bots), previous: sum(before, (d) => d.bots) },
  ];

  const series = (key: string, label: string, format: TrendSeries["format"], pick: (d: Day) => number | null): TrendSeries => ({
    key,
    label,
    format,
    current: current.map((d) => (daily.has(d) ? (pick(daily.get(d)!) ?? 0) : 0)),
    previous: previous.map((d) => (daily.has(d) ? (pick(daily.get(d)!) ?? 0) : 0)),
  });

  const inCurrent = rows.filter((r) => r.day >= win.start);
  const dataDays = [...daily.keys()].filter((d) => d >= win.start).sort();
  return {
    window: win,
    daysWithData: dataDays.length,
    lastDay: dataDays.at(-1) ?? null,
    totals,
    trend: {
      dates: current,
      previousDates: previous,
      series: [
        series("sessions", "Sessions", "number", (d) => d.sessions),
        series("rage", "Rage clicks", "percent", (d) => d.signals.rage),
        series("dead", "Dead clicks", "percent", (d) => d.signals.dead),
        series("engagement", "Engagement time", "duration", (d) => d.engagementSeconds),
      ],
    },
    pages: ranked(inCurrent, "url"),
    rageByPage: ranked(inCurrent, "url", SIGNALS[0].metric),
    channels: ranked(inCurrent, "channel"),
    devices: ranked(inCurrent, "device", ["Traffic"], 5),
    countries: ranked(inCurrent, "country"),
  };
}
