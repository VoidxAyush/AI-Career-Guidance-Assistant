create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  created_at timestamptz not null default now()
);

create or replace function public.create_profile_for_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id) values (new.id)
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.create_profile_for_new_user();

insert into public.profiles (id)
select id from auth.users
on conflict (id) do nothing;

create table if not exists public.quiz_results (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  result_data jsonb not null check (jsonb_typeof(result_data) = 'object'),
  created_at timestamptz not null default now()
);

create index if not exists quiz_results_user_created_idx
  on public.quiz_results (user_id, created_at desc);

create table if not exists public.saved_items (
  user_id uuid not null references auth.users (id) on delete cascade,
  item_type text not null check (item_type in ('course', 'skill', 'exam', 'path', 'destination', 'quiz_result', 'other')),
  item_id text not null check (length(item_id) between 1 and 200),
  item_data jsonb not null check (jsonb_typeof(item_data) = 'object'),
  created_at timestamptz not null default now(),
  primary key (user_id, item_type, item_id)
);

create table if not exists public.recommendation_feedback (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  quiz_result_id uuid not null references public.quiz_results (id) on delete cascade,
  helpful boolean not null,
  created_at timestamptz not null default now(),
  unique (user_id, quiz_result_id)
);

create table if not exists public.daily_activity (
  user_id uuid not null references auth.users (id) on delete cascade,
  activity_date date not null,
  sign_in_count integer not null default 0 check (sign_in_count >= 0),
  last_active_at timestamptz not null default now(),
  last_sign_in_at timestamptz,
  primary key (user_id, activity_date)
);

create index if not exists daily_activity_date_idx
  on public.daily_activity (activity_date desc);

create table if not exists public.admin_users (
  user_id uuid primary key references auth.users (id) on delete cascade,
  created_at timestamptz not null default now()
);

alter table public.profiles enable row level security;
alter table public.quiz_results enable row level security;
alter table public.saved_items enable row level security;
alter table public.recommendation_feedback enable row level security;
alter table public.daily_activity enable row level security;
alter table public.admin_users enable row level security;

revoke all on public.profiles, public.quiz_results, public.saved_items,
  public.recommendation_feedback, public.daily_activity, public.admin_users
  from public, anon, authenticated;
grant select on public.profiles to authenticated;
grant select, insert, delete on public.quiz_results to authenticated;
grant select, insert, update, delete on public.saved_items to authenticated;
grant select, insert, update on public.recommendation_feedback to authenticated;
grant all on public.profiles, public.quiz_results, public.saved_items,
  public.recommendation_feedback, public.daily_activity, public.admin_users to service_role;
grant usage on schema public to authenticated, service_role;

drop policy if exists "Users can read their own profile" on public.profiles;
create policy "Users can read their own profile"
  on public.profiles for select to authenticated
  using ((select auth.uid()) = id);

drop policy if exists "Users can read their own quiz results" on public.quiz_results;
create policy "Users can read their own quiz results"
  on public.quiz_results for select to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists "Users can save their own quiz results" on public.quiz_results;
create policy "Users can save their own quiz results"
  on public.quiz_results for insert to authenticated
  with check ((select auth.uid()) = user_id);

drop policy if exists "Users can delete their own quiz results" on public.quiz_results;
create policy "Users can delete their own quiz results"
  on public.quiz_results for delete to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists "Users can read their own saved items" on public.saved_items;
create policy "Users can read their own saved items"
  on public.saved_items for select to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists "Users can save their own items" on public.saved_items;
create policy "Users can save their own items"
  on public.saved_items for insert to authenticated
  with check ((select auth.uid()) = user_id);

drop policy if exists "Users can update their own saved items" on public.saved_items;
create policy "Users can update their own saved items"
  on public.saved_items for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop policy if exists "Users can remove their own saved items" on public.saved_items;
create policy "Users can remove their own saved items"
  on public.saved_items for delete to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists "Users can read their own feedback" on public.recommendation_feedback;
create policy "Users can read their own feedback"
  on public.recommendation_feedback for select to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists "Users can submit their own feedback" on public.recommendation_feedback;
create policy "Users can submit their own feedback"
  on public.recommendation_feedback for insert to authenticated
  with check (
    (select auth.uid()) = user_id
    and exists (
      select 1 from public.quiz_results
      where quiz_results.id = quiz_result_id
        and quiz_results.user_id = (select auth.uid())
    )
  );

drop policy if exists "Users can update their own feedback" on public.recommendation_feedback;
create policy "Users can update their own feedback"
  on public.recommendation_feedback for update to authenticated
  using ((select auth.uid()) = user_id)
  with check (
    (select auth.uid()) = user_id
    and exists (
      select 1 from public.quiz_results
      where quiz_results.id = quiz_result_id
        and quiz_results.user_id = (select auth.uid())
    )
  );

create or replace function public.record_daily_activity(p_user_id uuid, p_is_sign_in boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.daily_activity (user_id, activity_date, sign_in_count, last_active_at, last_sign_in_at)
  values (
    p_user_id,
    (now() at time zone 'utc')::date,
    case when p_is_sign_in then 1 else 0 end,
    now(),
    case when p_is_sign_in then now() else null end
  )
  on conflict (user_id, activity_date) do update
  set sign_in_count = public.daily_activity.sign_in_count
      + case
          when p_is_sign_in
            and (public.daily_activity.last_sign_in_at is null
              or public.daily_activity.last_sign_in_at < now() - interval '10 minutes')
          then 1
          else 0
        end,
      last_active_at = now(),
      last_sign_in_at = case
        when p_is_sign_in
          and (public.daily_activity.last_sign_in_at is null
            or public.daily_activity.last_sign_in_at < now() - interval '10 minutes')
        then now()
        else public.daily_activity.last_sign_in_at
      end;
end;
$$;

create or replace function public.get_admin_metrics()
returns jsonb
language sql
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'registeredAccounts', (select count(*) from public.profiles),
    'totalSignIns', (select coalesce(sum(sign_in_count), 0) from public.daily_activity),
    'signInsToday', (
      select coalesce(sum(sign_in_count), 0)
      from public.daily_activity
      where activity_date = (now() at time zone 'utc')::date
    ),
    'signIns7d', (
      select coalesce(sum(sign_in_count), 0)
      from public.daily_activity
      where activity_date >= ((now() at time zone 'utc')::date - 6)
    ),
    'activeUsers7d', (
      select count(distinct user_id)
      from public.daily_activity
      where activity_date >= ((now() at time zone 'utc')::date - 6)
    )
  );
$$;

revoke all on function public.record_daily_activity(uuid, boolean) from public, anon, authenticated;
grant execute on function public.record_daily_activity(uuid, boolean) to service_role;
revoke all on function public.get_admin_metrics() from public, anon, authenticated;
grant execute on function public.get_admin_metrics() to service_role;
