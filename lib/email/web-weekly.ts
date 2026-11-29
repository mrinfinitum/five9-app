import "server-only";
import { listWebSites, type WebSite } from "@/lib/google/access";
import { change, formatDay, formatMetric } from "@/lib/google/format";
import type { Row } from "@/lib/google/reports";
import { averageLabel, weeklyReport, type InsightTone, type WeeklyReport } from "@/lib/google/weekly";
import { metaAdsWeek, metaConfigured, type MetaAdsWeek } from "@/lib/meta/ads";
import { sendEmail } from "./send";
import { button, escapeHtml, layout } from "./templates";

/**
 * Monday web report: one email per emailed client board (webWeeklyEmailBoards) with a GA4 property, built
 * from the same weekly report as /web/weekly. Email clients strip SVG, so the
 * trend is drawn with table cells.
 */

/** The week's Meta ads, or why they couldn't be loaded; absent when the client has no ad account linked. */
export type WeeklyMeta = MetaAdsWeek | { error: string };

export type WebWeeklyEmail = { site: WebSite; to: string[]; subject: string; html: string; report: WeeklyReport; meta?: WeeklyMeta };

/** Meta ads for the report's week, against the week before. Never throws. */
export async function weeklyMeta(site: WebSite, report: WeeklyReport): Promise<WeeklyMeta | undefined> {
  if (!site.metaAdAccountId || !metaConfigured()) return undefined;
  try {
    return await metaAdsWeek(site.metaAdAccountId, report.week, report.previousWeek);
  } catch (error) {
    console.error("[web-weekly] Meta ads failed", site.slug, error);
    return { error: error instanceof Error ? error.message : "Couldn't load Meta ads." };
  }
}

/** Everyone who gets every board's report (override with WEB_WEEKLY_EMAILS, comma-separated). */
const DEFAULT_RECIPIENTS = ["geoff@pgamemes.com", "travis@pgamemes.com"];

/** Extra recipients for one board's report only, by board slug. */
const BOARD_RECIPIENTS: Record<string, string[]> = {
  "upswing-golf": ["justin@upswinggolf.com"],
};

/** Boards whose weekly report is emailed (override with WEB_WEEKLY_BOARDS, comma-separated slugs). Others can still be previewed. */
const DEFAULT_EMAIL_BOARDS = ["upswing-golf"];

export function webWeeklyEmailBoards() {
  const configured = (process.env.WEB_WEEKLY_BOARDS ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  return configured.length ? configured : DEFAULT_EMAIL_BOARDS;
}

export function webWeeklyRecipients(boardSlug: string) {
  const configured = (process.env.WEB_WEEKLY_EMAILS ?? "")
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
  return [...new Set([...(configured.length ? configured : DEFAULT_RECIPIENTS), ...(BOARD_RECIPIENTS[boardSlug] ?? [])])];
}

/** `withMeta: false` leaves the Meta ads section out (a preview for someone without Meta access). */
export async function buildWebWeeklyEmails(
  origin: string,
  only?: { slug?: string; slugs?: string[]; week?: string; withMeta?: boolean },
): Promise<WebWeeklyEmail[]> {
  const sites = (await listWebSites()).filter(
    (s) => s.ga4PropertyId && (!only?.slug || s.slug === only.slug) && (!only?.slugs || only.slugs.includes(s.slug)),
  );
  const emails: WebWeeklyEmail[] = [];
  for (const site of sites) {
    const report = await weeklyReport(site.ga4PropertyId!, only?.week);
    const meta = only?.withMeta === false ? undefined : await weeklyMeta(site, report);
    const range = `${formatDay(report.week.start)}–${formatDay(report.week.end)}`;
    emails.push({ site, to: webWeeklyRecipients(site.slug), report, meta, subject: `${site.name} web report · ${range}`, html: renderEmail(site, report, origin, meta) });
  }
  return emails;
}

export async function sendWebWeeklyEmails(emails: WebWeeklyEmail[]) {
  const results: { board: string; ok: boolean; error?: string }[] = [];
  for (const email of emails) {
    try {
      await sendEmail({ to: email.to, subject: email.subject, html: email.html });
      results.push({ board: email.site.slug, ok: true });
    } catch (error) {
      results.push({ board: email.site.slug, ok: false, error: error instanceof Error ? error.message : String(error) });
    }
  }
  return results;
}

// ---------- rendering ----------

const RED = "#e10600";
const GREEN = "#15803d";
const MUTED = "#777";
const LINE = "#e5e5e5";

/** `tone`: "up" when a rise is good (the default), "down" when a fall is good, "none" for no color (spend). */
function delta(current: number, base: number | null, tone: "up" | "down" | "none" = "up") {
  if (base === null) return `<span style="color:${MUTED}">–</span>`;
  const d = change(current, base);
  if (d === null) return `<span style="color:${MUTED}">new</span>`;
  const rounded = Math.round(d * 100);
  if (!rounded) return `<span style="color:${MUTED}">0%</span>`;
  const good = tone === "down" ? rounded < 0 : rounded > 0;
  const color = tone === "none" ? "#333" : good ? GREEN : RED;
  return `<span style="color:${color};font-weight:700">${rounded > 0 ? "+" : "−"}${Math.abs(rounded)}%</span>`;
}

const TONE: Record<InsightTone, { color: string; mark: string }> = {
  bad: { color: RED, mark: "●" },
  watch: { color: "#d97706", mark: "●" },
  good: { color: GREEN, mark: "●" },
  info: { color: "#0284c7", mark: "●" },
};

function renderEmail(site: WebSite, r: WeeklyReport, origin: string, meta?: WeeklyMeta) {
  const label = averageLabel(r.weeksInAverage);
  const range = `${formatDay(r.week.start)} – ${formatDay(r.week.end, true)}`;
  const link = `${origin}/web/weekly?client=${encodeURIComponent(site.slug)}&week=${r.week.start}`;

  // Scorecards, two per row.
  const cards = r.scorecards.map(
    (c) => `<td width="50%" valign="top" style="padding:6px">
<div style="border:1px solid ${LINE};border-radius:8px;padding:10px 12px">
<div style="font-size:11px;letter-spacing:1px;text-transform:uppercase;color:${MUTED}">${escapeHtml(c.label)}</div>
<div style="font-size:24px;font-weight:900;margin:2px 0">${formatMetric(c.current, c.format, true)}</div>
<div style="font-size:12px;color:${MUTED}">Last week ${formatMetric(c.previous, c.format, true)} ${delta(c.current, c.previous)}</div>
<div style="font-size:12px;color:${MUTED}">${escapeHtml(label)} ${c.average === null ? "–" : formatMetric(c.average, c.format, true)} ${delta(c.current, c.average)}</div>
</div></td>`,
  );
  const cardRows = [];
  for (let i = 0; i < cards.length; i += 2) cardRows.push(`<tr>${cards[i]}${cards[i + 1] ?? '<td width="50%"></td>'}</tr>`);

  const insights = r.insights.length
    ? r.insights
        .map(
          (i) =>
            `<tr><td valign="top" style="padding:4px 8px 4px 0;color:${TONE[i.tone].color};font-size:12px">${TONE[i.tone].mark}</td><td style="padding:4px 0;font-size:14px"><strong>${escapeHtml(i.title)}</strong> ${escapeHtml(i.body)}</td></tr>`,
        )
        .join("")
    : `<tr><td style="font-size:14px;color:${MUTED}">Nothing unusual this week: traffic, engagement and channels are all close to normal.</td></tr>`;

  // Trend as table bars (no SVG in email).
  const average = r.scorecards[0].average;
  const max = Math.max(1, ...r.weeks.map((w) => w.sessions), average ?? 0);
  const barHeight = 80;
  const bars = r.weeks
    .map((w, i) => {
      const h = Math.max(w.sessions ? 2 : 0, Math.round((w.sessions / max) * barHeight));
      const color = i === r.weeks.length - 1 ? RED : "#c8c8c8";
      return `<td valign="bottom" style="padding:0 1px;height:${barHeight}px" title="${escapeHtml(formatDay(w.start))}: ${w.sessions}">${
        h ? `<div style="height:${h}px;background:${color};border-radius:2px 2px 0 0;font-size:0;line-height:0">&nbsp;</div>` : ""
      }</td>`;
    })
    .join("");
  const trend = `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="table-layout:fixed"><tr>${bars}</tr></table>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="font-size:11px;color:${MUTED};margin-top:4px"><tr>
<td>${formatDay(r.weeks[0].start)}</td><td align="right">${formatDay(r.week.start)}</td></tr></table>
<p style="font-size:12px;color:${MUTED};margin:6px 0 0">Red is this week (${formatMetric(r.weeks.at(-1)!.sessions, "number")}).${
    average !== null ? ` Usual week: ${formatMetric(Math.round(average), "number")} sessions.` : ""
  }</p>`;

  const th = (text: string, align = "right") =>
    `<th align="${align}" style="padding:6px 4px;font-size:11px;text-transform:uppercase;color:${MUTED};border-bottom:1px solid ${LINE}">${text}</th>`;
  const td = (html: string, align = "right") => `<td align="${align}" style="padding:6px 4px;font-size:13px;border-bottom:1px solid ${LINE}">${html}</td>`;
  const channels = r.channels
    .filter((c) => c.current || (c.average ?? 0) >= 1)
    .map(
      (c) =>
        `<tr>${td(escapeHtml(c.name), "left")}${td(`<strong>${formatMetric(c.current, "number")}</strong>`)}${td(delta(c.current, c.previous))}${td(
          c.average === null ? "–" : formatMetric(Math.round(c.average), "number"),
        )}${td(delta(c.current, c.average === null ? null : Math.round(c.average)))}</tr>`,
    )
    .join("");

  const list = (title: string, unit: string, rows: Row[]) =>
    rows.length
      ? `<h3 style="font-size:15px;margin:22px 0 6px">${title}</h3><table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>${th("", "left")}${th(unit)}</tr>${rows
          .slice(0, 8)
          .map((row) => `<tr>${td(escapeHtml(row.label), "left")}${td(formatMetric(row.value, "number"))}</tr>`)
          .join("")}</table>`
      : "";

  const content = `
<p style="margin:0;font-size:12px;letter-spacing:2px;text-transform:uppercase;color:${RED};font-weight:700">Weekly web report</p>
<h1 style="margin:4px 0 2px;font-size:22px">${escapeHtml(site.name)}</h1>
<p style="margin:0 0 14px;color:${MUTED};font-size:13px">${range} · vs the week before${
    r.averageFrom ? ` and the ${r.weeksInAverage}-week average since ${formatDay(r.averageFrom, true)}` : ""
  } · Google Analytics</p>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 -6px">${cardRows.join("")}</table>
<h3 style="font-size:15px;margin:22px 0 6px">What stood out</h3>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0">${insights}</table>
<h3 style="font-size:15px;margin:22px 0 8px">Sessions per week</h3>
${trend}
${
  channels
    ? `<h3 style="font-size:15px;margin:22px 0 6px">Traffic by channel</h3><table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>${th("Channel", "left")}${th("Sessions")}${th("vs last wk")}${th(escapeHtml(label))}${th("vs avg")}</tr>${channels}</table>`
    : ""
}
${list("Top pages", "Views", r.pages)}
${list("Landing pages", "Sessions", r.landingPages)}
${list("Countries", "Users", r.countries)}
${meta ? renderMeta(meta, th, td) : ""}
${button(link, "Open the full report")}
${r.isStore ? `<p style="font-size:12px;color:${MUTED}">Purchases and revenue are what Google Analytics recorded; the store's own sales report is the true number.</p>` : ""}`;
  return layout(content, origin);
}

type Cell = (html: string, align?: string) => string;

function renderMeta(meta: WeeklyMeta, th: Cell, td: Cell) {
  const heading = `<h2 style="font-size:18px;margin:30px 0 2px;padding-top:18px;border-top:2px solid ${LINE}"><span style="display:inline-block;background:#0866ff;color:#fff;font-size:11px;font-weight:900;padding:2px 6px;border-radius:4px;vertical-align:middle">Meta</span> Meta ads</h2>`;
  if ("error" in meta) {
    return `${heading}<p style="font-size:14px;color:${MUTED}">Meta ads couldn't be loaded this week: ${escapeHtml(meta.error)}</p>`;
  }
  const spend = meta.totals.find((t) => t.key === "spend");
  if (spend && !spend.current && !spend.previous) {
    return `${heading}<p style="font-size:14px;color:${MUTED}">No ad spend this week or last.</p>`;
  }
  const cards = meta.totals.map(
    (t) => `<td width="50%" valign="top" style="padding:6px">
<div style="border:1px solid ${LINE};border-radius:8px;padding:10px 12px">
<div style="font-size:11px;letter-spacing:1px;text-transform:uppercase;color:${MUTED}">${escapeHtml(t.label)}</div>
<div style="font-size:22px;font-weight:900;margin:2px 0">${formatMetric(t.current, t.format, true)}</div>
<div style="font-size:12px;color:${MUTED}">Last week ${formatMetric(t.previous, t.format, true)} ${delta(t.current, t.previous, t.key === "spend" ? "none" : t.lowerIsBetter ? "down" : "up")}</div>
</div></td>`,
  );
  const rows = [];
  for (let i = 0; i < cards.length; i += 2) rows.push(`<tr>${cards[i]}${cards[i + 1] ?? '<td width="50%"></td>'}</tr>`);
  const money = `currency:${meta.currency}` as const;
  const campaigns = meta.campaigns.length
    ? `<h3 style="font-size:15px;margin:22px 0 6px">Campaigns</h3><table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>${th("Campaign", "left")}${th("Spend")}${
        meta.hasPurchases ? `${th("Purch.")}${th("ROAS")}` : ""
      }</tr>${meta.campaigns
        .map(
          (c) =>
            `<tr>${td(escapeHtml(c.label), "left")}${td(formatMetric(c.value, money))}${(meta.hasPurchases ? (c.cells ?? []) : []).map((cell) => td(formatMetric(cell.value, cell.format))).join("")}</tr>`,
        )
        .join("")}</table>`
    : `<p style="font-size:14px;color:${MUTED}">No ad spend this week.</p>`;
  return `${heading}<p style="margin:0 0 10px;color:${MUTED};font-size:13px">Same week vs the week before · ${escapeHtml(meta.accountName)}${
    meta.hasPurchases ? " · purchases use Meta's own attribution, so they won't match Google Analytics" : ""
  }</p>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 -6px">${rows.join("")}</table>
${campaigns}`;
}
