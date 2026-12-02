-- Microsoft Clarity for client boards, shown in web analytics.
--
-- Clarity's export API only covers the last 1-3 days and allows 10 calls per
-- project per day, so a daily job saves each day's numbers here and the reports
-- are built from this history. Read and written only by the server with the
-- service key: RLS is on with no policies.

alter table public.web_analytics_sites
  add column if not exists clarity_project_id text check (clarity_project_id ~ '^[a-z0-9]{4,32}$');

create table if not exists public.clarity_snapshots (
  board_id uuid not null references public.boards(id) on delete cascade,
  -- The UTC day the numbers cover (the 24 hours before the daily job ran).
  day date not null,
  -- 'total' (no breakdown) or the dimension the rows are broken down by.
  breakdown text not null check (breakdown in ('total', 'url', 'channel', 'device', 'country')),
  -- Clarity's response as it came back, so it can be re-read if parsing changes.
  data jsonb not null,
  fetched_at timestamptz not null default now(),
  primary key (board_id, day, breakdown)
);
alter table public.clarity_snapshots enable row level security;
revoke all on public.clarity_snapshots from anon, authenticated;
