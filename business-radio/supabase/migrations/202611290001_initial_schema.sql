-- Business Radio multi-tenant foundation.
-- Apply with `supabase db push`; never run this against production without a backup.
create extension if not exists pgcrypto;

create type public.platform_role as enum ('super_admin', 'user');
create type public.business_role as enum ('owner', 'admin', 'member');
create type public.branch_role as enum ('manager', 'member');
create type public.subscription_status as enum ('pending', 'active', 'expired', 'suspended', 'cancelled');
create type public.payment_status as enum ('pending', 'approved', 'rejected');
create type public.campaign_status as enum ('draft', 'scheduled', 'active', 'paused', 'completed', 'expired');
create type public.playback_status as enum ('started', 'completed', 'skipped', 'failed', 'missed');

create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text not null default '',
  platform_role public.platform_role not null default 'user',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create or replace function public.create_profile_for_new_user()
returns trigger language plpgsql security definer set search_path = public
as $$
begin
  insert into public.profiles (id, display_name)
  values (new.id, coalesce(new.raw_user_meta_data ->> 'full_name', new.raw_user_meta_data ->> 'name', ''))
  on conflict (id) do nothing;
  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute procedure public.create_profile_for_new_user();

create table public.businesses (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  legal_name text,
  business_type text,
  email text,
  phone text,
  status text not null default 'active' check (status in ('active','suspended','pending')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.business_members (
  business_id uuid not null references public.businesses(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  role public.business_role not null,
  created_at timestamptz not null default now(),
  primary key (business_id, user_id)
);

create table public.branches (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  name text not null,
  address text,
  timezone text not null default 'Asia/Colombo',
  status text not null default 'active' check (status in ('active','inactive','suspended')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (business_id, name)
);

create or replace function public.enforce_branch_entitlement()
returns trigger language plpgsql security definer set search_path = public
as $$
declare
  allowed_branches integer;
  active_branches integer;
begin
  if public.is_platform_admin() then return new; end if;
  select max(s.branch_limit) into allowed_branches
  from public.business_subscriptions s
  where s.business_id = new.business_id
    and s.status = 'active'
    and s.starts_at <= now()
    and s.expires_at > now();
  if allowed_branches is null then
    raise exception 'An active subscription is required to add a branch' using errcode = '42501';
  end if;
  select count(*) into active_branches from public.branches b
  where b.business_id = new.business_id and b.status = 'active';
  if new.status = 'active' and active_branches >= allowed_branches then
    raise exception 'The active subscription branch limit has been reached' using errcode = '42501';
  end if;
  return new;
end;
$$;

create trigger branches_enforce_subscription_limit
  before insert or update of status, business_id on public.branches
  for each row execute procedure public.enforce_branch_entitlement();

create table public.branch_members (
  branch_id uuid not null references public.branches(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  role public.branch_role not null default 'manager',
  created_at timestamptz not null default now(),
  primary key (branch_id, user_id)
);

create table public.devices (
  id uuid primary key default gen_random_uuid(),
  branch_id uuid not null references public.branches(id) on delete cascade,
  device_name text not null,
  credential_hash text not null,
  is_primary boolean not null default true,
  status text not null default 'active' check (status in ('active','revoked','pending')),
  software_version text,
  last_heartbeat_at timestamptz,
  last_sync_at timestamptz,
  current_track_id uuid,
  created_at timestamptz not null default now()
);
create index devices_branch_id_idx on public.devices(branch_id);
create index devices_heartbeat_idx on public.devices(last_heartbeat_at desc);
create unique index devices_one_primary_per_branch_idx on public.devices(branch_id) where is_primary and status <> 'revoked';

create table public.categories (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  language text,
  is_active boolean not null default true,
  created_at timestamptz not null default now()
);

create table public.audio_assets (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  artist text,
  storage_key text not null unique,
  mime_type text not null,
  file_size bigint not null check (file_size >= 0),
  duration_seconds integer check (duration_seconds is null or duration_seconds >= 0),
  checksum_sha256 text not null,
  asset_kind text not null default 'music' check (asset_kind in ('music','advertisement','announcement')),
  is_active boolean not null default true,
  uploaded_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now()
);

create table public.tracks (
  id uuid primary key default gen_random_uuid(),
  audio_asset_id uuid not null unique references public.audio_assets(id) on delete cascade,
  category_id uuid references public.categories(id) on delete set null,
  created_at timestamptz not null default now()
);

create table public.playlists (
  id uuid primary key default gen_random_uuid(),
  business_id uuid references public.businesses(id) on delete cascade,
  branch_id uuid references public.branches(id) on delete cascade,
  name text not null,
  description text,
  shuffle_enabled boolean not null default false,
  repeat_mode text not null default 'off' check (repeat_mode in ('off','playlist','track')),
  crossfade_seconds integer not null default 0 check (crossfade_seconds between 0 and 20),
  default_volume integer not null default 70 check (default_volume between 0 and 100),
  is_active boolean not null default true,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  check (business_id is not null or branch_id is not null)
);

create table public.playlist_tracks (
  playlist_id uuid not null references public.playlists(id) on delete cascade,
  track_id uuid not null references public.tracks(id) on delete cascade,
  position integer not null check (position >= 0),
  primary key (playlist_id, track_id),
  unique (playlist_id, position)
);

create table public.smart_playlist_rules (
  id uuid primary key default gen_random_uuid(),
  playlist_id uuid not null references public.playlists(id) on delete cascade,
  rule_type text not null check (rule_type in ('time_range','category','business_type','occasion','seasonal')),
  rule_config jsonb not null default '{}'::jsonb,
  weekdays smallint[] not null default array[0,1,2,3,4,5,6] check (weekdays <@ array[0,1,2,3,4,5,6]::smallint[]),
  starts_on date,
  ends_on date,
  priority integer not null default 50,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  check (ends_on is null or starts_on is null or ends_on >= starts_on)
);

create table public.branch_playback_settings (
  branch_id uuid primary key references public.branches(id) on delete cascade,
  playlist_id uuid references public.playlists(id) on delete set null,
  volume integer not null default 70 check (volume between 0 and 100),
  announcement_behavior text not null default 'song_boundary' check (announcement_behavior in ('song_boundary','interrupt')),
  offline_cache_hours integer not null default 24 check (offline_cache_hours between 1 and 168),
  updated_at timestamptz not null default now()
);

create table public.subscription_plans (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  duration_months integer not null default 1 check (duration_months > 0),
  branch_limit integer not null check (branch_limit > 0),
  price_lkr numeric(12,2) not null check (price_lkr >= 0),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (name, duration_months)
);

create table public.subscription_orders (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  plan_id uuid not null references public.subscription_plans(id),
  branch_quantity integer not null check (branch_quantity > 0),
  amount_lkr numeric(12,2) not null check (amount_lkr >= 0),
  status text not null default 'awaiting_payment' check (status in ('awaiting_payment','payment_submitted','approved','rejected','cancelled')),
  created_at timestamptz not null default now()
);

create table public.payments (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.subscription_orders(id) on delete cascade,
  transaction_reference text not null,
  receipt_storage_key text,
  status public.payment_status not null default 'pending',
  submitted_by uuid references public.profiles(id) on delete set null,
  reviewed_by uuid references public.profiles(id) on delete set null,
  reviewed_at timestamptz,
  review_note text,
  created_at timestamptz not null default now()
);
create unique index payments_transaction_reference_ci_idx on public.payments (lower(transaction_reference));
create unique index payments_one_pending_per_order_idx on public.payments(order_id) where status = 'pending';

create or replace function public.mark_order_payment_submitted()
returns trigger language plpgsql security definer set search_path = public
as $$
begin
  update public.subscription_orders set status = 'payment_submitted'
  where id = new.order_id and status = 'awaiting_payment';
  return new;
end;
$$;

create trigger payment_submission_updates_order
  after insert on public.payments
  for each row execute procedure public.mark_order_payment_submitted();

create table public.payment_audit_logs (
  id bigint generated always as identity primary key,
  payment_id uuid not null references public.payments(id) on delete cascade,
  acted_by uuid references public.profiles(id) on delete set null,
  previous_status public.payment_status not null,
  new_status public.payment_status not null,
  note text,
  created_at timestamptz not null default now()
);

create or replace function public.audit_payment_review()
returns trigger language plpgsql security definer set search_path = public
as $$
begin
  if old.status <> new.status then
    if old.status <> 'pending' then
      raise exception 'A reviewed payment cannot be reviewed again' using errcode = '23514';
    end if;
    insert into public.payment_audit_logs (payment_id, acted_by, previous_status, new_status, note)
    values (new.id, auth.uid(), old.status, new.status, new.review_note);
  end if;
  return new;
end;
$$;

create trigger payments_audit_review
  before update of status on public.payments
  for each row execute procedure public.audit_payment_review();

create table public.business_subscriptions (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  order_id uuid not null unique references public.subscription_orders(id),
  plan_id uuid not null references public.subscription_plans(id),
  status public.subscription_status not null default 'pending',
  branch_limit integer not null check (branch_limit > 0),
  starts_at timestamptz,
  expires_at timestamptz,
  created_at timestamptz not null default now()
);

create table public.subscription_branches (
  subscription_id uuid not null references public.business_subscriptions(id) on delete cascade,
  branch_id uuid not null references public.branches(id) on delete cascade,
  primary key (subscription_id, branch_id)
);

create table public.activation_codes (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null unique references public.subscription_orders(id) on delete cascade,
  business_id uuid not null references public.businesses(id) on delete cascade,
  code_hash text not null unique,
  branch_limit integer not null check (branch_limit > 0),
  duration_months integer not null check (duration_months > 0),
  redeem_by timestamptz not null,
  redeemed_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);

create table public.activation_redemptions (
  id uuid primary key default gen_random_uuid(),
  activation_code_id uuid not null unique references public.activation_codes(id),
  redeemed_by uuid not null references public.profiles(id),
  subscription_id uuid not null references public.business_subscriptions(id),
  redeemed_at timestamptz not null default now()
);

create table public.activation_code_attempts (
  id bigint generated always as identity primary key,
  user_id uuid references public.profiles(id) on delete set null,
  activation_code_id uuid references public.activation_codes(id) on delete set null,
  succeeded boolean not null default false,
  attempted_at timestamptz not null default now()
);
create index activation_attempts_user_time_idx on public.activation_code_attempts(user_id, attempted_at desc);

create table public.ad_campaigns (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  advertiser_name text not null,
  audio_asset_id uuid not null references public.audio_assets(id),
  status public.campaign_status not null default 'draft',
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  priority integer not null default 50,
  daily_play_limit integer check (daily_play_limit is null or daily_play_limit > 0),
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  check (ends_at > starts_at)
);

create table public.campaign_branches (
  campaign_id uuid not null references public.ad_campaigns(id) on delete cascade,
  branch_id uuid not null references public.branches(id) on delete cascade,
  primary key (campaign_id, branch_id)
);

create table public.ad_creatives (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid not null references public.ad_campaigns(id) on delete cascade,
  audio_asset_id uuid not null references public.audio_assets(id),
  rotation_weight integer not null default 1 check (rotation_weight > 0),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (campaign_id, audio_asset_id)
);

create table public.ad_schedules (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid not null references public.ad_campaigns(id) on delete cascade,
  schedule_type text not null check (schedule_type in ('after_songs','after_minutes','fixed_time')),
  interval_value integer check (interval_value is null or interval_value > 0),
  fixed_time time,
  weekdays smallint[] not null default array[0,1,2,3,4,5,6],
  operating_start time,
  operating_end time,
  created_at timestamptz not null default now()
);

create table public.announcement_assets (
  id uuid primary key default gen_random_uuid(),
  audio_asset_id uuid not null references public.audio_assets(id) on delete cascade,
  language text not null default 'en',
  announcement_type text not null check (announcement_type in ('hourly','special','emergency')),
  created_at timestamptz not null default now()
);

create table public.announcement_schedules (
  id uuid primary key default gen_random_uuid(),
  announcement_asset_id uuid references public.announcement_assets(id) on delete cascade,
  title text not null,
  timezone text not null default 'Asia/Colombo',
  schedule_type text not null check (schedule_type in ('hourly','interval','selected_hours','custom_times')),
  schedule_config jsonb not null default '{}'::jsonb,
  priority integer not null default 30,
  interrupt_playback boolean not null default false,
  starts_at timestamptz,
  ends_at timestamptz,
  is_active boolean not null default true,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  check (ends_at is null or starts_at is null or ends_at > starts_at)
);

create table public.announcement_targets (
  schedule_id uuid not null references public.announcement_schedules(id) on delete cascade,
  branch_id uuid not null references public.branches(id) on delete cascade,
  primary key (schedule_id, branch_id)
);

create table public.playback_sessions (
  id uuid primary key default gen_random_uuid(),
  device_id uuid not null references public.devices(id) on delete cascade,
  branch_id uuid not null references public.branches(id) on delete cascade,
  started_at timestamptz not null default now(),
  ended_at timestamptz,
  offline_seconds integer not null default 0 check (offline_seconds >= 0)
);

create table public.playback_events (
  id uuid primary key default gen_random_uuid(),
  device_id uuid not null references public.devices(id) on delete cascade,
  branch_id uuid not null references public.branches(id) on delete cascade,
  track_id uuid references public.tracks(id) on delete set null,
  campaign_id uuid references public.ad_campaigns(id) on delete set null,
  announcement_schedule_id uuid references public.announcement_schedules(id) on delete set null,
  event_kind text not null check (event_kind in ('music','advertisement','announcement')),
  status public.playback_status not null,
  started_at timestamptz not null,
  completed_at timestamptz,
  recorded_offline boolean not null default false,
  client_event_id uuid not null,
  created_at timestamptz not null default now(),
  unique (device_id, client_event_id)
);
create index playback_events_branch_created_idx on public.playback_events(branch_id, created_at desc);
create index playback_events_campaign_status_idx on public.playback_events(campaign_id, status);

create table public.device_heartbeats (
  id bigint generated always as identity primary key,
  device_id uuid not null references public.devices(id) on delete cascade,
  current_track_id uuid references public.tracks(id) on delete set null,
  current_campaign_id uuid references public.ad_campaigns(id) on delete set null,
  cache_bytes bigint not null default 0 check (cache_bytes >= 0),
  is_online boolean not null default true,
  software_version text,
  recorded_at timestamptz not null default now()
);
create index device_heartbeats_device_recorded_idx on public.device_heartbeats(device_id, recorded_at desc);

create table public.device_cache_records (
  device_id uuid not null references public.devices(id) on delete cascade,
  audio_asset_id uuid not null references public.audio_assets(id) on delete cascade,
  checksum_sha256 text not null,
  valid_until timestamptz,
  cached_at timestamptz not null default now(),
  primary key (device_id, audio_asset_id)
);

create table public.admin_audit_logs (
  id bigint generated always as identity primary key,
  admin_id uuid references public.profiles(id) on delete set null,
  action text not null,
  entity_type text not null,
  entity_id uuid,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create table public.system_settings (
  key text primary key,
  value jsonb not null,
  updated_by uuid references public.profiles(id) on delete set null,
  updated_at timestamptz not null default now()
);

create table public.notification_logs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references public.profiles(id) on delete set null,
  channel text not null check (channel in ('email','in_app')),
  template_key text not null,
  status text not null default 'queued',
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

-- Issue activation codes only after an approved transfer. Only the hash is retained.
create or replace function public.issue_activation_code(target_order uuid)
returns text language plpgsql security definer set search_path = public, extensions
as $$
declare
  order_row public.subscription_orders%rowtype;
  plan_duration integer;
  raw_code text;
  token text;
  code_hash text;
begin
  if not public.is_platform_admin() then raise exception 'Administrator access required' using errcode = '42501'; end if;
  select * into order_row from public.subscription_orders where id = target_order for update;
  if not found or order_row.status <> 'approved' then raise exception 'An approved payment order is required'; end if;
  if exists (select 1 from public.activation_codes where order_id = target_order) then raise exception 'An activation code was already issued for this order'; end if;
  select duration_months into plan_duration from public.subscription_plans where id = order_row.plan_id;
  loop
    token := translate(upper(substr(encode(gen_random_bytes(10), 'base64'), 1, 12)), '/+=O01IL', 'XWYZQ234');
    raw_code := 'BRD-' || substr(token, 1, 4) || '-' || substr(token, 5, 4) || '-' || substr(token, 9, 4);
    code_hash := encode(digest(raw_code, 'sha256'), 'hex');
    exit when not exists (select 1 from public.activation_codes where activation_codes.code_hash = code_hash);
  end loop;
  insert into public.activation_codes (order_id, business_id, code_hash, branch_limit, duration_months, redeem_by)
  values (order_row.id, order_row.business_id, code_hash, order_row.branch_quantity, plan_duration, now() + interval '30 days');
  insert into public.admin_audit_logs (admin_id, action, entity_type, entity_id, details)
  values (auth.uid(), 'activation_code.issued', 'subscription_order', order_row.id, jsonb_build_object('business_id', order_row.business_id, 'branch_limit', order_row.branch_quantity, 'duration_months', plan_duration));
  return raw_code;
end;
$$;

-- Review and activate an order as one auditable database transaction.
create or replace function public.review_bank_payment(target_payment uuid, approve boolean, review_message text default null)
returns text language plpgsql security definer set search_path = public
as $$
declare
  payment_row public.payments%rowtype;
  code_value text;
begin
  if not public.is_platform_admin() then raise exception 'Administrator access required' using errcode = '42501'; end if;
  select * into payment_row from public.payments where id = target_payment for update;
  if not found or payment_row.status <> 'pending' then raise exception 'Payment is unavailable or already reviewed'; end if;
  update public.payments set status = case when approve then 'approved'::public.payment_status else 'rejected'::public.payment_status end,
    reviewed_by = auth.uid(), reviewed_at = now(), review_note = review_message
  where id = target_payment;
  update public.subscription_orders set status = case when approve then 'approved' else 'rejected' end where id = payment_row.order_id;
  if approve then code_value := public.issue_activation_code(payment_row.order_id); end if;
  return code_value;
end;
$$;

-- A submitted activation code is rate limited, consumed once and redeemed against its business.
create or replace function public.redeem_activation_code(raw_code text)
returns uuid language plpgsql security definer set search_path = public, extensions
as $$
declare
  caller uuid := auth.uid();
  code_row public.activation_codes%rowtype;
  order_row public.subscription_orders%rowtype;
  active_branch_count integer;
  base_time timestamptz;
  new_expiry timestamptz;
  new_subscription uuid;
begin
  if caller is null then raise exception 'Sign in before redeeming a code' using errcode = '42501'; end if;
  if (select count(*) from public.activation_code_attempts where user_id = caller and attempted_at > now() - interval '1 hour') >= 10 then
    insert into public.activation_code_attempts (user_id, succeeded) values (caller, false);
    return null;
  end if;
  select * into code_row from public.activation_codes
  where code_hash = encode(digest(upper(trim(raw_code)), 'sha256'), 'hex')
  for update;
  if not found or code_row.redeemed_at is not null or code_row.revoked_at is not null or code_row.redeem_by < now() then
    insert into public.activation_code_attempts (user_id, succeeded) values (caller, false);
    return null;
  end if;
  if not exists (select 1 from public.business_members where business_id = code_row.business_id and user_id = caller and role = 'owner') then
    insert into public.activation_code_attempts (user_id, activation_code_id, succeeded) values (caller, code_row.id, false);
    return null;
  end if;
  select * into order_row from public.subscription_orders where id = code_row.order_id;
  if order_row.status <> 'approved' then
    insert into public.activation_code_attempts (user_id, activation_code_id, succeeded) values (caller, code_row.id, false);
    return null;
  end if;
  select count(*) into active_branch_count from public.branches where business_id = code_row.business_id and status = 'active';
  if active_branch_count > code_row.branch_limit then
    insert into public.activation_code_attempts (user_id, activation_code_id, succeeded) values (caller, code_row.id, false);
    return null;
  end if;
  select coalesce(max(expires_at), now()) into base_time from public.business_subscriptions
  where business_id = code_row.business_id and status = 'active' and expires_at > now();
  new_expiry := ((base_time at time zone 'Asia/Colombo') + make_interval(months => code_row.duration_months)) at time zone 'Asia/Colombo';
  insert into public.business_subscriptions (business_id, order_id, plan_id, status, branch_limit, starts_at, expires_at)
  values (code_row.business_id, code_row.order_id, order_row.plan_id, 'active', code_row.branch_limit, base_time, new_expiry)
  returning id into new_subscription;
  insert into public.subscription_branches (subscription_id, branch_id)
  select new_subscription, b.id from public.branches b where b.business_id = code_row.business_id and b.status = 'active';
  update public.activation_codes set redeemed_at = now() where id = code_row.id and redeemed_at is null and revoked_at is null;
  if not found then return null; end if;
  insert into public.activation_redemptions (activation_code_id, redeemed_by, subscription_id)
  values (code_row.id, caller, new_subscription);
  insert into public.activation_code_attempts (user_id, activation_code_id, succeeded) values (caller, code_row.id, true);
  return new_subscription;
end;
$$;

revoke all on function public.issue_activation_code(uuid) from public;
revoke all on function public.review_bank_payment(uuid, boolean, text) from public;
revoke all on function public.redeem_activation_code(text) from public;
grant execute on function public.issue_activation_code(uuid) to authenticated;
grant execute on function public.review_bank_payment(uuid, boolean, text) to authenticated;
grant execute on function public.redeem_activation_code(text) to authenticated;

-- Membership helpers are SECURITY DEFINER to avoid recursive RLS evaluation.
create or replace function public.is_platform_admin()
returns boolean language sql stable security definer set search_path = public
as $$ select exists (select 1 from public.profiles p where p.id = auth.uid() and p.platform_role = 'super_admin') $$;

create or replace function public.has_business_access(target_business uuid)
returns boolean language sql stable security definer set search_path = public
as $$ select public.is_platform_admin() or exists (select 1 from public.business_members m where m.business_id = target_business and m.user_id = auth.uid()) $$;

create or replace function public.has_business_role(target_business uuid, allowed_roles public.business_role[])
returns boolean language sql stable security definer set search_path = public
as $$ select public.is_platform_admin() or exists (select 1 from public.business_members m where m.business_id = target_business and m.user_id = auth.uid() and m.role = any(allowed_roles)) $$;

create or replace function public.has_branch_access(target_branch uuid)
returns boolean language sql stable security definer set search_path = public
as $$ select public.is_platform_admin() or exists (
  select 1 from public.branches b
  where b.id = target_branch and (
    exists (select 1 from public.business_members m where m.business_id = b.business_id and m.user_id = auth.uid())
    or exists (select 1 from public.branch_members bm where bm.branch_id = b.id and bm.user_id = auth.uid())
  )
) $$;

grant execute on function public.is_platform_admin() to authenticated;
grant execute on function public.has_business_access(uuid) to authenticated;
grant execute on function public.has_business_role(uuid, public.business_role[]) to authenticated;
grant execute on function public.has_branch_access(uuid) to authenticated;

-- Enable RLS on every tenant or platform table.
alter table public.profiles enable row level security;
alter table public.businesses enable row level security;
alter table public.business_members enable row level security;
alter table public.branches enable row level security;
alter table public.branch_members enable row level security;
alter table public.devices enable row level security;
alter table public.categories enable row level security;
alter table public.audio_assets enable row level security;
alter table public.tracks enable row level security;
alter table public.playlists enable row level security;
alter table public.playlist_tracks enable row level security;
alter table public.smart_playlist_rules enable row level security;
alter table public.branch_playback_settings enable row level security;
alter table public.subscription_plans enable row level security;
alter table public.subscription_orders enable row level security;
alter table public.payments enable row level security;
alter table public.payment_audit_logs enable row level security;
alter table public.business_subscriptions enable row level security;
alter table public.subscription_branches enable row level security;
alter table public.activation_codes enable row level security;
alter table public.activation_redemptions enable row level security;
alter table public.activation_code_attempts enable row level security;
alter table public.ad_campaigns enable row level security;
alter table public.campaign_branches enable row level security;
alter table public.ad_creatives enable row level security;
alter table public.ad_schedules enable row level security;
alter table public.announcement_assets enable row level security;
alter table public.announcement_schedules enable row level security;
alter table public.announcement_targets enable row level security;
alter table public.playback_sessions enable row level security;
alter table public.playback_events enable row level security;
alter table public.device_heartbeats enable row level security;
alter table public.device_cache_records enable row level security;
alter table public.admin_audit_logs enable row level security;
alter table public.system_settings enable row level security;
alter table public.notification_logs enable row level security;

create policy "profiles read self or admin" on public.profiles for select to authenticated using (id = auth.uid() or public.is_platform_admin());
create policy "profiles update self" on public.profiles for update to authenticated using (id = auth.uid()) with check (id = auth.uid() and platform_role = 'user');

create policy "business members read own" on public.businesses for select to authenticated using (public.has_business_access(id));
create policy "branch managers read assigned business" on public.businesses for select to authenticated using (exists (select 1 from public.branches b where b.business_id = businesses.id and public.has_branch_access(b.id)));
create policy "admins manage businesses" on public.businesses for all to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin());
create policy "business members list members" on public.business_members for select to authenticated using (public.has_business_access(business_id));
create policy "owners manage business members" on public.business_members for all to authenticated using (public.has_business_role(business_id, array['owner','admin']::public.business_role[])) with check (public.has_business_role(business_id, array['owner','admin']::public.business_role[]));

create policy "business members read branches" on public.branches for select to authenticated using (public.has_business_access(business_id));
create policy "branch managers read assigned branches" on public.branches for select to authenticated using (public.has_branch_access(id));
create policy "business owners manage branches" on public.branches for all to authenticated using (public.has_business_role(business_id, array['owner','admin']::public.business_role[])) with check (public.has_business_role(business_id, array['owner','admin']::public.business_role[]));
create policy "members read branch assignments" on public.branch_members for select to authenticated using (public.has_branch_access(branch_id));
create policy "business admins manage branch assignments" on public.branch_members for all to authenticated using (exists (select 1 from public.branches b where b.id = branch_id and public.has_business_role(b.business_id, array['owner','admin']::public.business_role[]))) with check (exists (select 1 from public.branches b where b.id = branch_id and public.has_business_role(b.business_id, array['owner','admin']::public.business_role[])));

create policy "business members read devices" on public.devices for select to authenticated using (public.has_branch_access(branch_id));
create policy "platform admins manage devices" on public.devices for all to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin());
revoke select on public.devices from authenticated;
grant select (id, branch_id, device_name, is_primary, status, software_version, last_heartbeat_at, last_sync_at, current_track_id, created_at) on public.devices to authenticated;

create policy "signed in users read active categories" on public.categories for select to authenticated using (is_active or public.is_platform_admin());
create policy "platform admins manage categories" on public.categories for all to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin());
create policy "signed in users read active audio" on public.audio_assets for select to authenticated using (is_active or public.is_platform_admin());
create policy "platform admins manage audio" on public.audio_assets for all to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin());
create policy "signed in users read tracks" on public.tracks for select to authenticated using (exists (select 1 from public.audio_assets a where a.id = audio_asset_id and a.is_active));
create policy "platform admins manage tracks" on public.tracks for all to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin());

create policy "users read available playlists" on public.playlists for select to authenticated using (business_id is null and branch_id is null or (business_id is not null and public.has_business_access(business_id)) or (branch_id is not null and public.has_branch_access(branch_id)));
create policy "business users manage own playlists" on public.playlists for all to authenticated using ((business_id is not null and public.has_business_access(business_id)) or (branch_id is not null and public.has_branch_access(branch_id))) with check ((business_id is not null and public.has_business_access(business_id)) or (branch_id is not null and public.has_branch_access(branch_id)));
create policy "users read playlist tracks" on public.playlist_tracks for select to authenticated using (exists (select 1 from public.playlists p where p.id = playlist_id and (p.business_id is null and p.branch_id is null or (p.business_id is not null and public.has_business_access(p.business_id)) or (p.branch_id is not null and public.has_branch_access(p.branch_id)))));
create policy "playlist editors manage playlist tracks" on public.playlist_tracks for all to authenticated using (exists (select 1 from public.playlists p where p.id = playlist_id and ((p.business_id is not null and public.has_business_access(p.business_id)) or (p.branch_id is not null and public.has_branch_access(p.branch_id))))) with check (exists (select 1 from public.playlists p where p.id = playlist_id and ((p.business_id is not null and public.has_business_access(p.business_id)) or (p.branch_id is not null and public.has_branch_access(p.branch_id)))));
create policy "users read smart playlist rules" on public.smart_playlist_rules for select to authenticated using (exists (select 1 from public.playlists p where p.id = playlist_id and ((p.business_id is null and p.branch_id is null) or (p.business_id is not null and public.has_business_access(p.business_id)) or (p.branch_id is not null and public.has_branch_access(p.branch_id)))));
create policy "playlist editors manage smart rules" on public.smart_playlist_rules for all to authenticated using (exists (select 1 from public.playlists p where p.id = playlist_id and ((p.business_id is not null and public.has_business_access(p.business_id)) or (p.branch_id is not null and public.has_branch_access(p.branch_id))))) with check (exists (select 1 from public.playlists p where p.id = playlist_id and ((p.business_id is not null and public.has_business_access(p.business_id)) or (p.branch_id is not null and public.has_branch_access(p.branch_id)))));
create policy "branch members manage playback settings" on public.branch_playback_settings for all to authenticated using (public.has_branch_access(branch_id)) with check (public.has_branch_access(branch_id));

create policy "read active plans" on public.subscription_plans for select to authenticated using (is_active or public.is_platform_admin());
create policy "admins manage plans" on public.subscription_plans for all to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin());
create policy "business users read orders" on public.subscription_orders for select to authenticated using (public.has_business_access(business_id));
create policy "business owners create orders" on public.subscription_orders for insert to authenticated with check (public.has_business_role(business_id, array['owner']::public.business_role[]));
create policy "platform admins manage orders" on public.subscription_orders for all to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin());
create policy "business users read payments" on public.payments for select to authenticated using (exists (select 1 from public.subscription_orders o where o.id = order_id and public.has_business_access(o.business_id)) or public.is_platform_admin());
create policy "business owners submit payments" on public.payments for insert to authenticated with check (submitted_by = auth.uid() and exists (select 1 from public.subscription_orders o where o.id = order_id and public.has_business_role(o.business_id, array['owner']::public.business_role[])));
revoke update on public.payments from authenticated;
create policy "platform admins read payment audit" on public.payment_audit_logs for select to authenticated using (public.is_platform_admin());
create policy "business users read subscriptions" on public.business_subscriptions for select to authenticated using (public.has_business_access(business_id));
create policy "platform admins manage subscriptions" on public.business_subscriptions for all to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin());
create policy "business members read subscription branches" on public.subscription_branches for select to authenticated using (public.has_branch_access(branch_id));
create policy "platform admins manage subscription branches" on public.subscription_branches for all to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin());
create policy "platform admins access activation codes" on public.activation_codes for all to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin());
create policy "business users read redemptions" on public.activation_redemptions for select to authenticated using (exists (select 1 from public.business_subscriptions s where s.id = subscription_id and public.has_business_access(s.business_id)) or public.is_platform_admin());
create policy "platform admins manage redemptions" on public.activation_redemptions for all to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin());
create policy "admins review activation attempts" on public.activation_code_attempts for select to authenticated using (public.is_platform_admin());

create policy "users read active campaign targeting" on public.ad_campaigns for select to authenticated using (public.is_platform_admin() or (status = 'active' and exists (select 1 from public.campaign_branches cb where cb.campaign_id = ad_campaigns.id and public.has_branch_access(cb.branch_id))));
create policy "platform admins manage campaigns" on public.ad_campaigns for all to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin());
create policy "members read targeted campaigns" on public.campaign_branches for select to authenticated using (public.has_branch_access(branch_id));
create policy "admins manage campaign targets" on public.campaign_branches for all to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin());
create policy "members read campaign creatives" on public.ad_creatives for select to authenticated using (is_active and exists (select 1 from public.ad_campaigns c join public.campaign_branches cb on cb.campaign_id = c.id where c.id = ad_creatives.campaign_id and c.status = 'active' and public.has_branch_access(cb.branch_id)) or public.is_platform_admin());
create policy "admins manage campaign creatives" on public.ad_creatives for all to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin());
create policy "admins manage ad schedules" on public.ad_schedules for all to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin());
create policy "users read announcement assets" on public.announcement_assets for select to authenticated using (public.is_platform_admin() or exists (select 1 from public.announcement_schedules s join public.announcement_targets t on t.schedule_id = s.id where s.announcement_asset_id = announcement_assets.id and public.has_branch_access(t.branch_id)));
create policy "admins manage announcement assets" on public.announcement_assets for all to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin());
create policy "members read targeted announcements" on public.announcement_schedules for select to authenticated using (public.is_platform_admin() or exists (select 1 from public.announcement_targets t where t.schedule_id = id and public.has_branch_access(t.branch_id)));
create policy "admins manage announcements" on public.announcement_schedules for all to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin());
create policy "members read announcement targets" on public.announcement_targets for select to authenticated using (public.has_branch_access(branch_id));
create policy "admins manage announcement targets" on public.announcement_targets for all to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin());

create policy "branch members read sessions" on public.playback_sessions for select to authenticated using (public.has_branch_access(branch_id));
create policy "branch members read playback events" on public.playback_events for select to authenticated using (public.has_branch_access(branch_id));
create policy "branch members read heartbeats" on public.device_heartbeats for select to authenticated using (exists (select 1 from public.devices d where d.id = device_id and public.has_branch_access(d.branch_id)));
create policy "branch members read cache records" on public.device_cache_records for select to authenticated using (exists (select 1 from public.devices d where d.id = device_id and public.has_branch_access(d.branch_id)));
create policy "admins read audit log" on public.admin_audit_logs for select to authenticated using (public.is_platform_admin());
create policy "admins manage system settings" on public.system_settings for all to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin());
create policy "business users read bank transfer instructions" on public.system_settings for select to authenticated using (key = 'bank_transfer_instructions' and exists (select 1 from public.business_members m where m.user_id = auth.uid()));
create policy "users read own notifications" on public.notification_logs for select to authenticated using (user_id = auth.uid() or public.is_platform_admin());

-- Bank receipts remain private. Object names begin with the business UUID and order UUID.
insert into storage.buckets (id, name, public)
values ('bank-payment-receipts', 'bank-payment-receipts', false)
on conflict (id) do nothing;

create policy "business owners upload private receipts" on storage.objects
for insert to authenticated with check (
  bucket_id = 'bank-payment-receipts'
  and public.has_business_role((storage.foldername(name))[1]::uuid, array['owner']::public.business_role[])
);
create policy "business and admins read private receipts" on storage.objects
for select to authenticated using (
  bucket_id = 'bank-payment-receipts'
  and (public.is_platform_admin() or public.has_business_access((storage.foldername(name))[1]::uuid))
);

-- Seed the editable launch plans. Prices remain controlled by platform admins.
insert into public.subscription_plans (name, duration_months, branch_limit, price_lkr) values
  ('Starter', 1, 1, 2500),
  ('Small Business', 1, 3, 6000),
  ('Business Plus', 1, 5, 9000),
  ('Enterprise', 1, 10, 15000),
  ('Starter Annual', 12, 1, 30000),
  ('Small Business Annual', 12, 3, 72000),
  ('Business Plus Annual', 12, 5, 108000),
  ('Enterprise Annual', 12, 10, 180000)
on conflict (name, duration_months) do nothing;

insert into public.categories (name, language) values
  ('Sinhala Music', 'si'),
  ('English Music', 'en'),
  ('Tamil Music', 'ta'),
  ('Instrumental', 'mixed'),
  ('Classical', 'mixed'),
  ('Relaxing', 'mixed'),
  ('Romantic', 'mixed'),
  ('Energetic', 'mixed'),
  ('Background Music', 'mixed'),
  ('Seasonal Music', 'mixed')
on conflict (name) do nothing;

insert into public.system_settings (key, value) values
  ('default_timezone', '"Asia/Colombo"'::jsonb),
  ('announcement_behavior', '"song_boundary"'::jsonb),
  ('offline_cache_hours', '24'::jsonb),
  ('device_heartbeat_seconds', '60'::jsonb),
  ('bank_transfer_instructions', '{"bank_name":"","account_name":"","account_number":"","branch":"","instructions":"Contact your platform administrator for bank transfer details."}'::jsonb)
on conflict (key) do nothing;
