-- Spotter database schema (Supabase / Postgres).
-- Run once in the Supabase dashboard: SQL Editor -> New query -> paste -> Run.
--
-- Accounts live in Supabase Auth (auth.users). These tables hold each user's text feedback.
-- Row-level security means a signed-in user can only ever read or change their own rows,
-- even though the browser talks to the database directly with the public anon key.

create table if not exists public.workout_sessions (
  id          text primary key,
  user_id     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  date        timestamptz not null default now(),
  exercises   jsonb not null default '[]'::jsonb,
  created_at  timestamptz not null default now()
);

create index if not exists workout_sessions_user_date on public.workout_sessions (user_id, date);

create table if not exists public.exercise_summaries (
  user_id      uuid not null default auth.uid() references auth.users (id) on delete cascade,
  exercise_id  text not null,
  summary      jsonb not null,
  updated_at   timestamptz not null default now(),
  primary key (user_id, exercise_id)
);

alter table public.workout_sessions enable row level security;
alter table public.exercise_summaries enable row level security;

drop policy if exists "own sessions" on public.workout_sessions;
create policy "own sessions" on public.workout_sessions
  for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

drop policy if exists "own summaries" on public.exercise_summaries;
create policy "own summaries" on public.exercise_summaries
  for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

-- Nobody who isn't signed in gets any access.
revoke all on public.workout_sessions from anon;
revoke all on public.exercise_summaries from anon;
grant select, insert, update, delete on public.workout_sessions to authenticated;
grant select, insert, update, delete on public.exercise_summaries to authenticated;
