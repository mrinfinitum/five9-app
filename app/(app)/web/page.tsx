import { CalendarDays, ExternalLink, Globe, MousePointerClick, Search, Settings, TriangleAlert } from "lucide-react";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { RankedList, TotalTiles, TrendPanel } from "@/components/web-analytics/charts";
import { SiteSwitcher } from "@/components/web-analytics/site-switcher";
import { requireUser } from "@/lib/auth";
import { clarityDashboardUrl, clarityReport, clarityToken } from "@/lib/clarity/clarity";
import { hasWebAnalyticsAccess, visibleWebSites, type WebSite } from "@/lib/google/access";
import { GoogleApiError, GoogleNotConfiguredError } from "@/lib/google/client";
import { formatDay } from "@/lib/google/format";
import { RANGES, ga4Report, rangeFor, searchReport, type Window } from "@/lib/google/reports";
import { metaAdsReport } from "@/lib/meta/ads";

export const metadata = { title: "Web analytics" };

/** One report at a time; the tab is kept in the URL (?view=) so it survives switching client or range. */
const VIEWS = [
  { key: "analytics", label: "Google Analytics" },
  { key: "search", label: "Search Console" },
  { key: "meta", label: "Meta ads" },
  { key: "clarity", label: "Clarity" },
] as const;
type ViewKey = (typeof VIEWS)[number]["key"];

export default function WebAnalyticsPage({ searchParams }: PageProps<"/web">) {
  return (
    <main className="mx-auto w-full max-w-[1500px] px-4 py-8 sm:px-6">
      <Suspense fallback={<div className="h-[32rem] animate-pulse rounded-xl bg-panel" />}>
        <Dashboard searchParams={searchParams} />
      </Suspense>
    </main>
  );
}

async function Dashboard({ searchParams }: { searchParams: PageProps<"/web">["searchParams"] }) {
  const user = await requireUser();
  if (!(await hasWebAnalyticsAccess(user.id))) redirect(user.isAdmin ? "/web/settings" : "/boards");

  const params = await searchParams;
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
  const range = rangeFor(one(params.range));
  // Only the clients (and the parts of each) this person has been given.
  const sites = await visibleWebSites(user.id, user.isAdmin);
  const site = sites.find((s) => s.slug === one(params.client)) ?? sites[0];
  // Tabs for what this client has linked and this person may see; an unavailable ?view= falls back to the first.
  const views = site
    ? VIEWS.filter((v) =>
        v.key === "analytics"
          ? site.canWeb && site.ga4PropertyId
          : v.key === "search"
            ? site.canWeb && site.searchConsoleSite
            : v.key === "meta"
              ? site.canMeta && site.metaAdAccountId
              : site.canClarity,
      )
    : [];
  const view: ViewKey | undefined = (views.find((v) => v.key === one(params.view)) ?? views[0])?.key;
  const href = (client: string, rangeKey: string, viewKey = view) => `/web?client=${encodeURIComponent(client)}&range=${rangeKey}${viewKey ? `&view=${viewKey}` : ""}`;

  return (
    <>
      <header className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-end">
        <div className="min-w-0 flex-1">
          <p className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-[0.25em] text-brand">
            <Globe className="h-3.5 w-3.5" /> Web analytics
          </p>
          <h1 className="mt-1 text-3xl font-black tracking-tight text-white">{site?.name ?? "Client sites"}</h1>
          <p className="mt-1 text-sm text-muted">Google Analytics, Search Console, Meta ads and Clarity for every client, in one place.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {site ? (
            <nav aria-label="Date range" className="flex gap-1 rounded-lg bg-panel p-1">
              {RANGES.map((r) => (
                <Link
                  aria-current={r.key === range.key ? "true" : undefined}
                  className={`rounded-md px-3 py-1.5 text-xs font-semibold ${r.key === range.key ? "bg-brand text-on-brand" : "text-muted hover:text-white"}`}
                  href={href(site.slug, r.key)}
                  key={r.key}
                >
                  {r.label}
                </Link>
              ))}
            </nav>
          ) : null}
          {site?.canWeb && site.ga4PropertyId ? (
            <Link className="btn-ghost inline-flex items-center gap-1.5 px-3 py-1.5 text-xs" href={`/web/weekly?client=${encodeURIComponent(site.slug)}`}>
              <CalendarDays className="h-3.5 w-3.5" /> Weekly report
            </Link>
          ) : null}
          {user.isAdmin ? (
            <Link className="btn-ghost inline-flex items-center gap-1.5 px-3 py-1.5 text-xs" href="/web/settings">
              <Settings className="h-3.5 w-3.5" /> Settings
            </Link>
          ) : null}
        </div>
      </header>

      {!site ? (
        <div className="card p-8 text-center">
          <p className="text-white">{user.isAdmin ? "No client sites are connected yet, or none are shared with you." : "No client sites are shared with you yet."}</p>
          <p className="mt-1 text-sm text-muted">
            {user.isAdmin ? (
              <>
                Link a board to its GA4 property, Search Console site or Meta ad account, and give yourself access, in <Link className="text-brand hover:underline" href="/web/settings">settings</Link>.
              </>
            ) : (
              "Ask an admin to share client sites with you."
            )}
          </p>
        </div>
      ) : (
        <div className="grid gap-6 lg:grid-cols-[15rem_minmax(0,1fr)]">
          <aside className="lg:sticky lg:top-24 lg:self-start">
            <SiteSwitcher
              range={range.key}
              selected={site.slug}
              view={view}
              sites={sites.map((s) => ({ slug: s.slug, name: s.name, hasGa4: s.canWeb && Boolean(s.ga4PropertyId), hasSearch: s.canWeb && Boolean(s.searchConsoleSite), hasMeta: s.canMeta }))}
            />
          </aside>
          <div className="min-w-0 space-y-4">
            <nav aria-label="Report" className="flex overflow-x-auto border-b border-line">
              {views.map((v) => (
                <Link
                  aria-current={v.key === view ? "page" : undefined}
                  className={`-mb-px whitespace-nowrap border-b-2 px-4 py-2.5 text-sm font-semibold ${
                    v.key === view ? "border-brand text-white" : "border-transparent text-muted hover:text-white"
                  }`}
                  href={href(site.slug, range.key, v.key)}
                  key={v.key}
                >
                  {v.label}
                </Link>
              ))}
            </nav>
            {view === "analytics" ? (
              <Suspense fallback={<SectionSkeleton title="Google Analytics" />} key={`ga:${site.boardId}:${range.key}`}>
                <Ga4Section days={range.days} site={site} />
              </Suspense>
            ) : view === "search" ? (
              <Suspense fallback={<SectionSkeleton title="Search Console" />} key={`sc:${site.boardId}:${range.key}`}>
                <SearchSection days={range.days} site={site} />
              </Suspense>
            ) : view === "meta" && site.metaAdAccountId ? (
              <Suspense fallback={<SectionSkeleton title="Meta ads" />} key={`meta:${site.boardId}:${range.key}`}>
                <MetaSection adAccountId={site.metaAdAccountId} days={range.days} />
              </Suspense>
            ) : view === "clarity" && site.canClarity && site.clarityProjectId ? (
              <Suspense fallback={<SectionSkeleton title="Clarity" />} key={`clarity:${site.boardId}:${range.key}`}>
                <ClaritySection boardId={site.boardId} days={range.days} projectId={site.clarityProjectId} />
              </Suspense>
            ) : null}
          </div>
        </div>
      )}
    </>
  );
}

function SectionHeader({ icon, title, window, note }: { icon: React.ReactNode; title: string; window?: Window; note?: string }) {
  return (
    <header className="mb-3 flex flex-wrap items-baseline gap-x-3 gap-y-1">
      <h2 className="flex items-center gap-2 text-xl font-black text-white">
        {icon} {title}
      </h2>
      {window ? (
        <span className="text-xs text-muted">
          {formatDay(window.start, true)} – {formatDay(window.end, true)} vs {formatDay(window.previousStart)} – {formatDay(window.previousEnd, true)}
        </span>
      ) : null}
      {note ? <span className="text-xs text-muted">· {note}</span> : null}
    </header>
  );
}

function SectionSkeleton({ title }: { title: string }) {
  return (
    <section aria-busy="true">
      <h2 className="mb-3 text-xl font-black text-white">{title}</h2>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {Array.from({ length: 4 }, (_, i) => (
          <div className="h-24 animate-pulse rounded-xl bg-panel" key={i} />
        ))}
      </div>
      <div className="mt-3 h-72 animate-pulse rounded-xl bg-panel" />
    </section>
  );
}

function Problem({ error }: { error: unknown }) {
  const message =
    error instanceof GoogleNotConfiguredError || error instanceof GoogleApiError || error instanceof Error ? error.message : "Couldn't load this report.";
  return (
    <div className="card flex items-start gap-3 border-amber-700/50 p-4 text-sm">
      <TriangleAlert aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
      <p className="text-neutral-200">{message}</p>
    </div>
  );
}

async function Ga4Section({ site, days }: { site: WebSite; days: number }) {
  const icon = <span className="rounded bg-[#f9ab00] px-1.5 py-0.5 text-[0.65rem] font-black text-[#111]">GA4</span>;
  if (!site.ga4PropertyId) {
    return (
      <section>
        <SectionHeader icon={icon} title="Google Analytics" />
        <p className="card p-4 text-sm text-muted">No GA4 property linked for {site.name}.</p>
      </section>
    );
  }
  let report;
  try {
    report = await ga4Report(site.ga4PropertyId, days);
  } catch (error) {
    return (
      <section>
        <SectionHeader icon={icon} title="Google Analytics" />
        <Problem error={error} />
      </section>
    );
  }
  return (
    <section className="space-y-3">
      <SectionHeader icon={icon} title="Google Analytics" window={report.window} />
      <TotalTiles totals={report.totals} />
      <TrendPanel title="Traffic over time" trend={report.trend} />
      <div className="grid gap-3 xl:grid-cols-2">
        {report.products.length ? <RankedList format={`currency:${report.currency}`} rows={report.products} title="Top products" unit="Revenue" /> : null}
        <RankedList rows={report.pages} title="Top pages" unit="Views" />
        <RankedList rows={report.channels} title="Channels" unit="Sessions" />
        <RankedList rows={report.sources} title="Source / medium" unit="Sessions" />
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-1 2xl:grid-cols-2">
          <RankedList rows={report.devices} title="Devices" unit="Sessions" />
          <RankedList rows={report.countries} title="Countries" unit="Users" />
        </div>
      </div>
    </section>
  );
}

async function SearchSection({ site, days }: { site: WebSite; days: number }) {
  const icon = <Search aria-hidden="true" className="h-5 w-5 text-[#4285f4]" />;
  const siteUrl = site.searchConsoleSite;
  if (!siteUrl) {
    return (
      <section>
        <SectionHeader icon={icon} title="Search Console" />
        <p className="card p-4 text-sm text-muted">No Search Console site linked for {site.name}.</p>
      </section>
    );
  }
  let report;
  try {
    report = await searchReport(siteUrl, days);
  } catch (error) {
    return (
      <section>
        <SectionHeader icon={icon} title="Search Console" />
        <Problem error={error} />
      </section>
    );
  }
  return (
    <section className="space-y-3">
      <SectionHeader icon={icon} note="The last 2–3 days are still filling in" title="Search Console" window={report.window} />
      <TotalTiles totals={report.totals} />
      <TrendPanel title="Search performance over time" trend={report.trend} />
      <div className="grid gap-3 xl:grid-cols-2">
        <RankedList rows={report.queries} title="Top queries" unit="Clicks" />
        <RankedList linkUrls rows={report.pages} title="Top pages" unit="Clicks" />
        <RankedList rows={report.countries} title="Countries" unit="Clicks" />
        <RankedList rows={report.devices} title="Devices" unit="Clicks" />
      </div>
    </section>
  );
}

async function MetaSection({ adAccountId, days }: { adAccountId: string; days: number }) {
  const icon = <span className="rounded bg-[#0866ff] px-1.5 py-0.5 text-[0.65rem] font-black text-white">Meta</span>;
  let report;
  try {
    report = await metaAdsReport(adAccountId, days);
  } catch (error) {
    return (
      <section>
        <SectionHeader icon={icon} title="Meta ads" />
        <Problem error={error} />
      </section>
    );
  }
  const money = `currency:${report.currency}` as const;
  return (
    <section className="space-y-3">
      <SectionHeader
        icon={icon}
        note={report.hasPurchases ? "Purchases use Meta's own attribution, so they won't match GA4" : report.accountName}
        title="Meta ads"
        window={report.window}
      />
      <TotalTiles totals={report.totals} />
      <TrendPanel title="Ad results over time" trend={report.trend} />
      <div className="grid gap-3 xl:grid-cols-2">
        <RankedList empty="No ad spend in this period." format={money} rows={report.campaigns} title="Campaigns" unit="Spend" />
        <RankedList empty="No ad spend in this period." format={money} rows={report.ads} title="Top ads" unit="Spend" />
      </div>
    </section>
  );
}

async function ClaritySection({ boardId, projectId, days }: { boardId: string; projectId: string; days: number }) {
  const icon = <MousePointerClick aria-hidden="true" className="h-5 w-5 text-[#7f5af0]" />;
  const dashboard = (
    <a className="btn-ghost inline-flex items-center gap-1.5 px-3 py-1.5 text-xs" href={clarityDashboardUrl(projectId)} rel="noreferrer" target="_blank">
      Recordings and heatmaps in Clarity <ExternalLink className="h-3.5 w-3.5" />
    </a>
  );
  let report;
  try {
    report = await clarityReport(boardId, days);
  } catch (error) {
    return (
      <section>
        <SectionHeader icon={icon} title="Clarity" />
        <Problem error={error} />
      </section>
    );
  }
  if (!report.daysWithData) {
    return (
      <section className="space-y-3">
        <SectionHeader icon={icon} title="Clarity" window={report.window} />
        <div className="card space-y-3 p-4 text-sm text-muted">
          <p>
            {clarityToken(projectId)
              ? "No Clarity data saved for this period yet. Clarity's API only covers the last day, so numbers are saved once a day (just after midnight UTC) and build up from there."
              : `Clarity isn't connected yet: a Clarity project admin needs to make an API token (Settings → Data Export) and add it to the server as CLARITY_API_TOKEN_${projectId.toUpperCase()}.`}
          </p>
          {dashboard}
        </div>
      </section>
    );
  }
  const partial = report.daysWithData < days ? `${report.daysWithData} of ${days} days saved so far` : "Clarity counts its own sessions, so they won't match GA4";
  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-start gap-2">
        <div className="min-w-0 flex-1">
          <SectionHeader icon={icon} note={partial} title="Clarity" window={report.window} />
        </div>
        {dashboard}
      </div>
      <TotalTiles totals={report.totals} />
      <TrendPanel title="Sessions and frustration over time" trend={report.trend} />
      <div className="grid gap-3 xl:grid-cols-2">
        <RankedList linkUrls rows={report.pages} title="Top pages" unit="Sessions" />
        <RankedList empty="No rage clicks in this period." linkUrls rows={report.rageByPage} title="Pages with rage clicks" unit="Sessions" />
        <RankedList rows={report.channels} title="Channels" unit="Sessions" />
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-1 2xl:grid-cols-2">
          <RankedList rows={report.devices} title="Devices" unit="Sessions" />
          <RankedList rows={report.countries} title="Countries" unit="Sessions" />
        </div>
      </div>
    </section>
  );
}
