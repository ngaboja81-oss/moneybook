-- MoneyBook database setup for Supabase.
-- Safe to run more than once.
--
-- Security model
--  * Every table has row level security (RLS) turned on.
--  * The browser cannot read or write any table directly: all table privileges
--    are revoked from the public roles (anon, authenticated).
--  * The app only calls the functions below. They run on the server, use the
--    signed-in user's id from their login token (never an id sent by the
--    browser), check every value, and enforce rate limits.
--  * There are no roles or admin flags a user could set for themselves.

create schema if not exists private;
revoke all on schema private from public, anon, authenticated;

-- ---------------------------------------------------------------- tables

create table if not exists public.records (
  user_id    uuid        not null default auth.uid() references auth.users (id) on delete cascade,
  id         text        not null check (id ~ '^[A-Za-z0-9_-]{1,100}$'),
  type       text        not null check (type in ('income', 'expense')),
  cents      bigint      not null check (cents > 0 and cents <= 100000000000000),
  cat        text        not null,
  date       date        not null check (date between date '1900-01-01' and date '2200-12-31'),
  note       text        not null default '' check (char_length(note) <= 120),
  updated_at timestamptz not null default now(),
  primary key (user_id, id),
  constraint records_category_valid check (
    (type = 'expense' and cat in ('Food','Transport','Rent','Bills','Airtime & Internet','Health','Education','Clothes','Family','Savings','Other'))
    or (type = 'income' and cat in ('Salary','Allowance','Business','Gift','Loan','Other'))
  )
);

create table if not exists public.settings (
  user_id    uuid        primary key default auth.uid() references auth.users (id) on delete cascade,
  currency   text        not null default 'RWF' check (currency in ('RWF','USD','EUR','RUB','KES','UGX','GBP')),
  updated_at timestamptz not null default now()
);

create table if not exists public.client_errors (
  id      bigint generated always as identity primary key,
  at      timestamptz not null default now(),
  user_id uuid,
  message text not null check (char_length(message) <= 500),
  page    text check (char_length(page) <= 200)
);
create index if not exists client_errors_at on public.client_errors (at);

create table if not exists private.rate_buckets (
  key        text primary key,
  tokens     double precision not null,
  updated_at timestamptz not null default now()
);

-- ---------------------------------------------------------------- RLS on every table

alter table public.records       enable row level security;
alter table public.settings      enable row level security;
alter table public.client_errors enable row level security;
alter table private.rate_buckets enable row level security;

-- Owner-only policies. Direct table access is revoked below, so these are a
-- second line of defence in case access is ever granted by mistake.
drop policy if exists records_owner on public.records;
create policy records_owner on public.records for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

drop policy if exists settings_owner on public.settings;
create policy settings_owner on public.settings for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
-- client_errors and private.rate_buckets get no policies: nobody reads them through the API.

revoke all on public.records, public.settings, public.client_errors from public, anon, authenticated;
revoke all on private.rate_buckets from public, anon, authenticated;

-- ---------------------------------------------------------------- rate limiting (token bucket)
-- Each key has a bucket of p_capacity tokens that refills at p_per_sec tokens per second.
-- A call costs p_cost tokens; when the bucket would go below zero the call is refused.

create or replace function private.take(p_key text, p_cost int, p_capacity int, p_per_sec double precision)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  left_over double precision;
begin
  insert into private.rate_buckets as b (key, tokens, updated_at)
  values (p_key, p_capacity - p_cost, now())
  on conflict (key) do update
    set tokens = least(p_capacity, b.tokens + extract(epoch from now() - b.updated_at) * p_per_sec) - p_cost,
        updated_at = now()
  returning tokens into left_over;

  if left_over < 0 then
    raise exception 'Too many requests. Please wait a moment and try again.'
      using errcode = 'PT429', hint = 'rate_limited';
  end if;
end;
$$;

create or replace function private.require_user()
returns uuid
language plpgsql
stable
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
begin
  if uid is null then
    raise exception 'Please sign in again.' using errcode = '28000', hint = 'not_signed_in';
  end if;
  return uid;
end;
$$;

-- ---------------------------------------------------------------- API used by the app

-- All of the signed-in user's records and currency.
create or replace function public.get_book()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := private.require_user();
begin
  perform private.take('read:' || uid, 1, 60, 1);          -- 60 reads at once, then 1 per second
  return jsonb_build_object(
    'currency', (select s.currency from public.settings s where s.user_id = uid),
    'records', coalesce((
      select jsonb_agg(jsonb_build_object('id', r.id, 'type', r.type, 'cents', r.cents,
                                          'cat', r.cat, 'date', r.date, 'note', r.note))
      from public.records r where r.user_id = uid), '[]'::jsonb)
  );
end;
$$;

-- Add or update up to 500 records. Every value is checked by the table's rules.
create or replace function public.save_records(p_records jsonb)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := private.require_user();
  n   integer;
begin
  if p_records is null or jsonb_typeof(p_records) <> 'array' then
    raise exception 'Bad request.' using errcode = '22023';
  end if;
  n := jsonb_array_length(p_records);
  if n = 0 then
    return 0;
  end if;
  if n > 500 then
    raise exception 'Send at most 500 records at a time.' using errcode = '22023';
  end if;

  perform private.take('write:' || uid, n, 2000, 20);      -- 2000 changes at once, then 20 per second

  insert into public.records as t (user_id, id, type, cents, cat, date, note, updated_at)
  select uid, e->>'id', e->>'type', (e->>'cents')::bigint, e->>'cat', (e->>'date')::date,
         coalesce(e->>'note', ''), now()
  from jsonb_array_elements(p_records) as e
  on conflict (user_id, id) do update
    set type = excluded.type, cents = excluded.cents, cat = excluded.cat,
        date = excluded.date, note = excluded.note, updated_at = now();

  if (select count(*) from public.records r where r.user_id = uid) > 50000 then
    raise exception 'You have reached the limit of 50,000 records.' using errcode = '54000';
  end if;
  return n;
end;
$$;

-- Delete up to 500 of the signed-in user's own records.
create or replace function public.delete_records(p_ids text[])
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := private.require_user();
  n   integer := coalesce(cardinality(p_ids), 0);
begin
  if n = 0 then
    return 0;
  end if;
  if n > 500 then
    raise exception 'Delete at most 500 records at a time.' using errcode = '22023';
  end if;
  perform private.take('write:' || uid, n, 2000, 20);
  delete from public.records r where r.user_id = uid and r.id = any (p_ids);
  get diagnostics n = row_count;
  return n;
end;
$$;

create or replace function public.set_currency(p_currency text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := private.require_user();
begin
  perform private.take('write:' || uid, 1, 2000, 20);
  insert into public.settings as s (user_id, currency) values (uid, p_currency)
  on conflict (user_id) do update set currency = excluded.currency, updated_at = now();
end;
$$;

-- The app reports unexpected errors here, so the health check can alert you.
create or replace function public.report_error(p_message text, p_page text default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.take('errors:' || coalesce(auth.uid()::text, 'anon'), 1, 20, 0.2);
  perform private.take('errors:all', 1, 500, 2);
  insert into public.client_errors (user_id, message, page)
  values (auth.uid(), left(coalesce(p_message, ''), 500), left(p_page, 200));
end;
$$;

-- Old rate-limit buckets and error reports are cleaned up when the health check runs.
create or replace function private.cleanup()
returns void
language sql
security definer
set search_path = ''
as $$
  delete from private.rate_buckets where updated_at < now() - interval '1 day';
  delete from public.client_errors where at < now() - interval '30 days';
$$;

-- Used by the scheduled health check. Reveals only a count, never any data.
-- It has no rate limit on purpose, so nobody can block the health check by using it up.
create or replace function public.health()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.cleanup();
  return jsonb_build_object(
    'ok', true,
    'errors_last_10_min', (select count(*) from public.client_errors c where c.at > now() - interval '10 minutes'),
    'time', now()
  );
end;
$$;

-- ---------------------------------------------------------------- who may call what

revoke execute on all functions in schema public  from public, anon, authenticated;
revoke execute on all functions in schema private from public, anon, authenticated;
alter default privileges in schema public revoke execute on functions from anon, authenticated;

grant execute on function public.get_book()                 to authenticated;
grant execute on function public.save_records(jsonb)        to authenticated;
grant execute on function public.delete_records(text[])     to authenticated;
grant execute on function public.set_currency(text)         to authenticated;
grant execute on function public.report_error(text, text)   to anon, authenticated;
grant execute on function public.health()                   to anon, authenticated;
