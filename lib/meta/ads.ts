import "server-only";
import { createHmac } from "node:crypto";
import { cached } from "@/lib/google/client";
import { dayList, windowFor, type MetricFormat, type Row, type Total, type TrendSeries, type Trend, type Window } from "@/lib/google/reports";

/**
 * Meta (Facebook/Instagram) ad results, read-only, through the Marketing API.
 *
 * Each token is a Business Manager system-user token with the ads_read
 * permission, assigned "View performance" on the client's ad account. A system
 * user only sees its own business portfolio, so a client in another portfolio
 * gets its own token: META_ACCESS_TOKEN, plus any META_ACCESS_TOKEN_<NAME>
 * (e.g. META_ACCESS_TOKEN_NORTHWESTERN). Each ad account is read with whichever
 * token can see it.
 * META_APP_SECRET (or META_APP_SECRET_<NAME> for that token) is optional; when
 * set, calls carry an appsecret_proof (needed only if the app requires it).
 */

const GRAPH = `https://graph.facebook.com/${process.env.META_GRAPH_VERSION || "v24.0"}`;
const REPORT_TTL = 10 * 60_000;

export class MetaNotConfiguredError extends Error {
  constructor() {
    super("Meta isn't connected yet. Add META_ACCESS_TOKEN in the Vercel project settings.");
  }
}

export class MetaApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/** One system-user token; `name` is its environment variable. */
type Cred = { name: string; token: string; secret?: string };

function metaTokens(): Cred[] {
  const creds: Cred[] = [];
  for (const [name, value] of Object.entries(process.env)) {
    const match = /^META_ACCESS_TOKEN(_[A-Z0-9_]+)?$/.exec(name);
    const token = value?.trim();
    if (!match || !token) continue;
    const secret = process.env[`META_APP_SECRET${match[1] ?? ""}`]?.trim();
    creds.push({ name, token, ...(secret ? { secret } : {}) });
  }
  // The plain META_ACCESS_TOKEN first, then the rest by name.
  return creds.sort((a, b) => (a.name === "META_ACCESS_TOKEN" ? -1 : b.name === "META_ACCESS_TOKEN" ? 1 : a.name.localeCompare(b.name)));
}

export function metaConfigured() {
  return metaTokens().length > 0;
}

type GraphError = { error?: { message?: string; code?: number; error_subcode?: number } };

async function graph<T>(cred: Cred, path: string, params: Record<string, string | number> = {}): Promise<T> {
  const url = new URL(`${GRAPH}/${path}`);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, String(v));
  if (cred.secret) url.searchParams.set("appsecret_proof", createHmac("sha256", cred.secret).update(cred.token).digest("hex"));
  return graphUrl<T>(cred, url.toString());
}

async function graphUrl<T>(cred: Cred, url: string): Promise<T> {
  const response = await fetch(url, { headers: { Authorization: `Bearer ${cred.token}` }, cache: "no-store" });
  const body = (await response.json().catch(() => ({}))) as T & GraphError;
  if (!response.ok || body.error) {
    const code = body.error?.code;
    const subcode = body.error?.error_subcode;
    // Meta's own words, so a permissions problem can be told apart from the rest.
    const raw = `Meta said: ${body.error?.message ?? response.statusText} (code ${code ?? response.status}${subcode ? `/${subcode}` : ""})`;
    console.error("[meta] API error", cred.name, raw);
    const message =
      code === 190
        ? `The Meta token in ${cred.name} has expired or was revoked. Generate a new system-user token and update ${cred.name}.`
        : code === 4 || code === 17 || code === 613 || code === 80004
          ? "Meta is rate-limiting requests right now. Try again in a few minutes."
          : code === 200 && subcode === 5258005
            ? `Meta has blocked the app behind ${cred.name}. Check the app in Meta for Developers.`
            : code === 10 || code === 200 || (code === 100 && subcode === 33)
              ? "No Meta token can see this ad account. Assign the ad account to the system user (View performance)."
              : null;
    throw new MetaApiError(message ? `${message} ${raw}` : raw, response.status);
  }
  return body;
}

/** Follows `paging.next` (a few pages at most) and returns every row. */
async function allRows<T>(cred: Cred, path: string, params: Record<string, string | number>, maxPages = 6): Promise<T[]> {
  type Page = { data?: T[]; paging?: { next?: string } };
  let page = await graph<Page>(cred, path, params);
  const rows = [...(page.data ?? [])];
  for (let i = 1; i < maxPages && page.paging?.next; i++) {
    page = await graphUrl<Page>(cred, page.paging.next);
    rows.push(...(page.data ?? []));
  }
  return rows;
}

// ---------- ad accounts (for the admin picker) ----------

export type MetaAdAccount = { id: string; name: string; business: string | null };

type AccountList = { accounts: (MetaAdAccount & { cred: string })[]; failures: string[] };

/** Every token's ad accounts. A failing token is noted, not fatal, unless every token fails. */
function readableAccounts(): Promise<AccountList> {
  return cached("meta:accounts", 5 * 60_000, async () => {
    const creds = metaTokens();
    if (!creds.length) throw new MetaNotConfiguredError();
    const results = await Promise.allSettled(
      creds.map((cred) =>
        allRows<{ account_id: string; name?: string; business_name?: string }>(cred, "me/adaccounts", { fields: "account_id,name,business_name", limit: 200 }),
      ),
    );
    const seen = new Map<string, MetaAdAccount & { cred: string }>();
    const failures: string[] = [];
    results.forEach((result, i) => {
      if (result.status === "rejected") {
        failures.push(`${creds[i].name}: ${result.reason instanceof Error ? result.reason.message : String(result.reason)}`);
        return;
      }
      for (const a of result.value) {
        if (!seen.has(a.account_id)) seen.set(a.account_id, { id: a.account_id, name: a.name || a.account_id, business: a.business_name || null, cred: creds[i].name });
      }
    });
    if (failures.length === creds.length) throw new MetaApiError(failures.join(" · "), 502);
    return { accounts: [...seen.values()].sort((a, b) => a.name.localeCompare(b.name)), failures };
  });
}

/** Ad accounts the tokens can read, plus any token that failed. */
export async function listMetaAdAccounts(): Promise<{ accounts: MetaAdAccount[]; failures: string[] }> {
  const { accounts, failures } = await readableAccounts();
  return { accounts: accounts.map((a) => ({ id: a.id, name: a.name, business: a.business })), failures };
}

/** The token that can read this ad account; the first token when none lists it (so Meta's own error comes back). */
async function credFor(adAccountId: string): Promise<Cred> {
  const creds = metaTokens();
  if (!creds.length) throw new MetaNotConfiguredError();
  if (creds.length === 1) return creds[0];
  const list = await readableAccounts().catch(() => null);
  const name = list?.accounts.find((a) => a.id === adAccountId)?.cred;
  return creds.find((c) => c.name === name) ?? creds[0];
}

/** "act_123", "123" or a pasted URL with act=123 → "123"; null when it isn't an account number. */
export function normalizeAdAccountId(value: string | null | undefined) {
  const v = (value ?? "").trim();
  if (!v) return null;
  const match = /(?:^|act[=_])(\d{1,25})$/.exec(v) ?? /[?&]act=(\d{1,25})/.exec(v);
  return match ? match[1] : undefined;
}

// ---------- report ----------

export type MetaAdsReport = {
  window: Window;
  currency: string;
  accountName: string;
  hasPurchases: boolean;
  totals: Total[];
  trend: Trend;
  campaigns: Row[];
  ads: Row[];
};

type Action = { action_type: string; value: string };
type InsightRow = {
  date_start: string;
  date_stop: string;
  spend?: string;
  impressions?: string;
  reach?: string;
  inline_link_clicks?: string;
  actions?: Action[];
  action_values?: Action[];
  campaign_id?: string;
  campaign_name?: string;
  ad_id?: string;
  ad_name?: string;
};

// Purchases are reported under several action types; the first one present wins.
// omni_purchase is Meta's de-duplicated total across website, app and offline.
const PURCHASE_TYPES = ["omni_purchase", "purchase", "offsite_conversion.fb_pixel_purchase"];

function pick(list: Action[] | undefined) {
  if (!list?.length) return 0;
  for (const type of PURCHASE_TYPES) {
    const hit = list.find((a) => a.action_type === type);
    if (hit) return Number(hit.value) || 0;
  }
  return 0;
}

const num = (v: string | undefined) => Number(v ?? 0) || 0;

type Sums = { spend: number; impressions: number; reach: number; clicks: number; purchases: number; value: number };

function sums(row: InsightRow | undefined): Sums {
  return {
    spend: num(row?.spend),
    impressions: num(row?.impressions),
    reach: num(row?.reach),
    clicks: num(row?.inline_link_clicks),
    purchases: pick(row?.actions),
    value: pick(row?.action_values),
  };
}

const ratio = (a: number, b: number, scale = 1) => (b ? (a / b) * scale : 0);

type Span = { start: string; end: string };

function accountInfo(cred: Cred, adAccountId: string) {
  return cached(`meta:info:${adAccountId}`, 24 * 60 * 60_000, () =>
    graph<{ name?: string; currency?: string; timezone_name?: string }>(cred, `act_${adAccountId}`, { fields: "name,currency,timezone_name" }),
  );
}

/** Account totals for two date ranges, as [current, previous]. */
async function twoPeriods(cred: Cred, act: string, current: Span, previous: Span): Promise<[Sums, Sums]> {
  const rows =
    (
      await graph<{ data?: InsightRow[] }>(cred, `${act}/insights`, {
        level: "account",
        fields: "spend,impressions,reach,inline_link_clicks,actions,action_values",
        time_ranges: JSON.stringify([
          { since: current.start, until: current.end },
          { since: previous.start, until: previous.end },
        ]),
      })
    ).data ?? [];
  return [sums(rows.find((r) => r.date_start === current.start)), sums(rows.find((r) => r.date_start === previous.start))];
}

/** Campaigns or ads in a date range, most spend first, zero-spend rows dropped. */
function ranked(cred: Cred, act: string, level: "campaign" | "ad", span: Span, limit: number) {
  return graph<{ data?: InsightRow[] }>(cred, `${act}/insights`, {
    level,
    fields: `${level === "campaign" ? "campaign_id,campaign_name" : "ad_id,ad_name"},spend,actions,action_values`,
    time_range: JSON.stringify({ since: span.start, until: span.end }),
    sort: JSON.stringify(["spend_descending"]),
    limit,
  }).then((r) => (r.data ?? []).filter((row) => num(row.spend) > 0));
}

function buildTotals(now: Sums, before: Sums, currency: string, hasPurchases: boolean): Total[] {
  const money: MetricFormat = `currency:${currency}`;
  const tile = (key: string, label: string, format: MetricFormat, get: (s: Sums) => number, lowerIsBetter?: boolean): Total => ({
    key,
    label,
    format,
    current: get(now),
    previous: get(before),
    ...(lowerIsBetter ? { lowerIsBetter } : {}),
  });
  const totals: Total[] = [tile("spend", "Spend", money, (s) => s.spend)];
  if (hasPurchases) {
    totals.push(
      tile("value", "Purchase value", money, (s) => s.value),
      tile("roas", "ROAS", "multiple", (s) => ratio(s.value, s.spend)),
      tile("purchases", "Purchases", "number", (s) => s.purchases),
      tile("cpa", "Cost per purchase", money, (s) => ratio(s.spend, s.purchases), true),
    );
  } else {
    totals.push(tile("reach", "Reach", "number", (s) => s.reach), tile("cpm", "CPM", money, (s) => ratio(s.spend, s.impressions, 1000), true));
  }
  totals.push(
    tile("impressions", "Impressions", "number", (s) => s.impressions),
    tile("ctr", "Link CTR", "percent", (s) => ratio(s.clicks, s.impressions)),
    tile("cpc", "Cost per link click", money, (s) => ratio(s.spend, s.clicks), true),
  );
  return totals;
}

function rankedRow(row: InsightRow, hasPurchases: boolean): Row {
  const s = sums(row);
  const campaign = row.campaign_id !== undefined || row.campaign_name !== undefined;
  return {
    key: (campaign ? (row.campaign_id ?? row.campaign_name) : (row.ad_id ?? row.ad_name)) ?? "",
    label: (campaign ? row.campaign_name : row.ad_name) || (campaign ? "(unnamed campaign)" : "(unnamed ad)"),
    value: s.spend,
    ...(hasPurchases
      ? {
          cells: [
            { label: "Purch.", value: s.purchases, format: "number" as MetricFormat },
            { label: "ROAS", value: ratio(s.value, s.spend), format: "multiple" as MetricFormat },
          ],
        }
      : {}),
  };
}

export type MetaAdsWeek = { currency: string; accountName: string; hasPurchases: boolean; totals: Total[]; campaigns: Row[] };

/** One fixed date range against another (the weekly report's Monday–Sunday weeks). */
export function metaAdsWeek(adAccountId: string, week: Span, previousWeek: Span): Promise<MetaAdsWeek> {
  if (!/^\d{1,25}$/.test(adAccountId)) throw new Error("Invalid Meta ad account ID.");
  const act = `act_${adAccountId}`;
  return cached(`meta:week:${adAccountId}:${week.start}:${previousWeek.start}`, REPORT_TTL, async () => {
    const cred = await credFor(adAccountId);
    const [info, [now, before], campaignRows] = await Promise.all([
      accountInfo(cred, adAccountId),
      twoPeriods(cred, act, week, previousWeek),
      ranked(cred, act, "campaign", week, 8),
    ]);
    const currency = info.currency || "USD";
    const hasPurchases = Boolean(now.purchases || before.purchases);
    return {
      currency,
      accountName: info.name || act,
      hasPurchases,
      totals: buildTotals(now, before, currency, hasPurchases),
      campaigns: campaignRows.map((r) => rankedRow(r, hasPurchases)),
    };
  });
}

export function metaAdsReport(adAccountId: string, days: number): Promise<MetaAdsReport> {
  if (!/^\d{1,25}$/.test(adAccountId)) throw new Error("Invalid Meta ad account ID.");
  const act = `act_${adAccountId}`;
  return cached(`meta:${adAccountId}:${days}`, REPORT_TTL, async () => {
    const cred = await credFor(adAccountId);
    const info = await accountInfo(cred, adAccountId);
    const currency = info.currency || "USD";
    const win = windowFor(days, info.timezone_name || "America/Chicago");
    const current = { start: win.start, end: win.end };
    const money: MetricFormat = `currency:${currency}`;

    const [[now, before], dailyRows, campaignRows, adRows] = await Promise.all([
      twoPeriods(cred, act, current, { start: win.previousStart, end: win.previousEnd }),
      allRows<InsightRow>(cred, `${act}/insights`, {
        level: "account",
        fields: "spend,impressions,inline_link_clicks,actions,action_values",
        time_range: JSON.stringify({ since: win.previousStart, until: win.end }),
        time_increment: 1,
        limit: 500,
      }),
      ranked(cred, act, "campaign", current, 15),
      ranked(cred, act, "ad", current, 10),
    ]);

    const hasPurchases = Boolean(now.purchases || before.purchases);
    const totals = buildTotals(now, before, currency, hasPurchases);

    // Daily trend, zero-filled so the two windows line up day by day.
    const dates = dayList(win.start, days);
    const previousDates = dayList(win.previousStart, days);
    const index = new Map<string, ["current" | "previous", number]>();
    dates.forEach((d, i) => index.set(d, ["current", i]));
    previousDates.forEach((d, i) => index.set(d, ["previous", i]));
    const defs: { key: keyof Sums; label: string; format: MetricFormat; store?: boolean }[] = [
      { key: "spend", label: "Spend", format: money },
      { key: "value", label: "Purchase value", format: money, store: true },
      { key: "purchases", label: "Purchases", format: "number", store: true },
      { key: "clicks", label: "Link clicks", format: "number" },
      { key: "impressions", label: "Impressions", format: "number" },
    ];
    const series: TrendSeries[] = defs
      .filter((d) => hasPurchases || !d.store)
      .map((d) => ({ key: d.key, label: d.label, format: d.format, current: Array(days).fill(0), previous: Array(days).fill(0) }));
    for (const row of dailyRows) {
      const slot = index.get(row.date_start);
      if (!slot) continue;
      const s = sums(row);
      for (const line of series) line[slot[0]][slot[1]] = s[line.key as keyof Sums];
    }

    return {
      window: win,
      currency,
      accountName: info.name || act,
      hasPurchases,
      totals,
      trend: { dates, previousDates, series },
      campaigns: campaignRows.map((r) => rankedRow(r, hasPurchases)),
      ads: adRows.map((r) => rankedRow(r, hasPurchases)),
    };
  });
}
