-- Per-DM recipient reply limits. A value of 0 means unlimited.
alter table if exists public.bww_dm_threads
  add column if not exists reply_count integer not null default 0,
  add column if not exists max_replies integer not null default 5;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'bww_dm_threads_reply_count_nonnegative'
      and conrelid = 'public.bww_dm_threads'::regclass
  ) then
    alter table public.bww_dm_threads
      add constraint bww_dm_threads_reply_count_nonnegative check (reply_count >= 0);
  end if;

  if not exists (
    select 1
    from pg_constraint
    where conname = 'bww_dm_threads_max_replies_range'
      and conrelid = 'public.bww_dm_threads'::regclass
  ) then
    alter table public.bww_dm_threads
      add constraint bww_dm_threads_max_replies_range check (max_replies between 0 and 1000);
  end if;
end $$;
