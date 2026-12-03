create table if not exists public.bww_scheduled_embeds (
  id uuid primary key default gen_random_uuid(),
  guild_id text not null,
  channel_id text not null,
  payload jsonb not null default '{}'::jsonb,
  schedule_type text not null check (schedule_type in ('once', 'recurring')),
  interval_minutes integer,
  next_run_at timestamptz,
  last_sent_at timestamptz,
  status text not null default 'active' check (status in ('active', 'processing', 'sent', 'cancelled')),
  last_error text,
  created_by text,
  created_at timestamptz not null default now(),
  cancelled_at timestamptz,
  constraint bww_scheduled_embeds_interval_valid check (
    (schedule_type = 'once' and interval_minutes is null)
    or (schedule_type = 'recurring' and interval_minutes between 1 and 525600)
  )
);

create index if not exists bww_scheduled_embeds_due_idx
  on public.bww_scheduled_embeds (next_run_at)
  where status = 'active';

create index if not exists bww_scheduled_embeds_guild_created_idx
  on public.bww_scheduled_embeds (guild_id, created_at desc);

alter table public.bww_scheduled_embeds enable row level security;

-- Access is performed server-side through the Supabase service-role key.
-- Do not add anon/authenticated policies for this internal scheduler table.
