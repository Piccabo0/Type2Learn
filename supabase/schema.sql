-- Run once in the Supabase SQL Editor for a new project.
create table public.study_progress (
  user_id uuid primary key references auth.users(id) on delete cascade,
  state jsonb not null default '{}'::jsonb,
  revision bigint not null default 0 check (revision >= 0),
  updated_at timestamptz not null default now()
);

alter table public.study_progress enable row level security;
revoke all on public.study_progress from anon, authenticated;
grant select, insert, update on public.study_progress to authenticated;

create policy "Read own progress" on public.study_progress
  for select to authenticated using ((select auth.uid()) = user_id);
create policy "Create own progress" on public.study_progress
  for insert to authenticated with check ((select auth.uid()) = user_id);
create policy "Update own progress" on public.study_progress
  for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);
