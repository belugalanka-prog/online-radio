-- Campaign targeting, scheduled announcements, and auditable playback reporting.
create table if not exists public.campaign_businesses (
  campaign_id uuid not null references public.ad_campaigns(id) on delete cascade,
  business_id uuid not null references public.businesses(id) on delete cascade,
  primary key (campaign_id, business_id)
);

alter table public.campaign_businesses enable row level security;
create policy "admins manage campaign businesses" on public.campaign_businesses
  for all to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin());
create policy "business members read targeted campaigns" on public.campaign_businesses
  for select to authenticated using (public.has_business_access(business_id));

create policy "admins manage global smart playlist rules" on public.smart_playlist_rules
  for all to authenticated using (
    public.is_platform_admin() and exists (
      select 1 from public.playlists p where p.id = playlist_id and p.business_id is null and p.branch_id is null
    )
  ) with check (
    public.is_platform_admin() and exists (
      select 1 from public.playlists p where p.id = playlist_id and p.business_id is null and p.branch_id is null
    )
  );

create policy "business users read platform playback defaults" on public.system_settings
  for select to authenticated using (
    key in ('default_timezone','announcement_behavior','offline_cache_hours','device_heartbeat_seconds')
    and (
      exists (select 1 from public.business_members m where m.user_id = auth.uid())
      or exists (select 1 from public.branch_members bm where bm.user_id=auth.uid())
    )
  );

create or replace function public.validate_branch_timezone()
returns trigger language plpgsql set search_path = public
as $$
begin
  new.timezone := coalesce(nullif(trim(new.timezone),''),'Asia/Colombo');
  if not exists (select 1 from pg_timezone_names where name=new.timezone) then raise exception 'Choose a valid IANA timezone'; end if;
  return new;
end;
$$;
drop trigger if exists branches_validate_timezone on public.branches;
create trigger branches_validate_timezone before insert or update of timezone on public.branches
for each row execute procedure public.validate_branch_timezone();

create or replace function public.save_global_playlist_rules(target_playlist uuid, target_rules jsonb)
returns void language plpgsql security definer set search_path = public
as $$
declare
  rule_row jsonb;
  rule_type_value text;
  rule_config_value jsonb;
  weekdays_value smallint[];
  priority_value integer;
  starts_value date;
  ends_value date;
begin
  if not public.is_platform_admin() then raise exception 'Administrator access required' using errcode = '42501'; end if;
  if not exists (select 1 from public.playlists where id=target_playlist and business_id is null and branch_id is null) then raise exception 'A global playlist is required'; end if;
  if coalesce(jsonb_typeof(target_rules),'') <> 'array' then raise exception 'Smart playlist rules must be provided as a list'; end if;
  if jsonb_array_length(target_rules) > 50 then raise exception 'Provide up to 50 playlist rules'; end if;

  delete from public.smart_playlist_rules where playlist_id=target_playlist;
  for rule_row in select value from jsonb_array_elements(target_rules)
  loop
    rule_type_value := rule_row->>'rule_type';
    rule_config_value := coalesce(rule_row->'rule_config','{}'::jsonb);
    priority_value := coalesce(nullif(rule_row->>'priority','')::integer,50);
    starts_value := nullif(rule_row->>'starts_on','')::date;
    ends_value := nullif(rule_row->>'ends_on','')::date;
    if rule_type_value not in ('time_range','category','business_type','occasion','seasonal') then raise exception 'Unsupported smart playlist rule'; end if;
    if priority_value < 1 or priority_value > 100 then raise exception 'Rule priority must be between 1 and 100'; end if;
    if ends_value is not null and starts_value is not null and ends_value < starts_value then raise exception 'Rule end date must be on or after its start date'; end if;
    if jsonb_typeof(rule_row->'weekdays') <> 'array' then raise exception 'Choose one or more weekdays for each rule'; end if;
    select coalesce(array_agg(value::smallint),array[]::smallint[]) into weekdays_value from jsonb_array_elements_text(rule_row->'weekdays') as days(value);
    if cardinality(weekdays_value)=0 or not weekdays_value <@ array[0,1,2,3,4,5,6]::smallint[] then raise exception 'Choose valid weekdays for each rule'; end if;
    if rule_type_value='time_range' and (coalesce(rule_config_value->>'start_time','') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' or coalesce(rule_config_value->>'end_time','') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$') then raise exception 'Time-range rules need valid start and end times'; end if;
    if rule_type_value='time_range' and rule_config_value->>'start_time'=rule_config_value->>'end_time' then raise exception 'Time-range start and end must differ'; end if;
    if rule_type_value='category' and not exists (select 1 from public.categories where id=(rule_config_value->>'category_id')::uuid and is_active) then raise exception 'Choose an active music category'; end if;
    if rule_type_value='business_type' and nullif(trim(rule_config_value->>'business_type'),'') is null then raise exception 'Business-type rules need a business type'; end if;
    if rule_type_value in ('occasion','seasonal') and nullif(trim(rule_config_value->>'name'),'') is null then raise exception 'Occasion and seasonal rules need a name'; end if;
    if rule_type_value in ('occasion','seasonal') and starts_value is null and ends_value is null then raise exception 'Occasion and seasonal rules need a start or end date'; end if;
    insert into public.smart_playlist_rules(playlist_id,rule_type,rule_config,weekdays,starts_on,ends_on,priority,is_active)
    values(target_playlist,rule_type_value,rule_config_value,weekdays_value,starts_value,ends_value,priority_value,coalesce((rule_row->>'is_active')::boolean,true));
  end loop;
end;
$$;
revoke all on function public.save_global_playlist_rules(uuid,jsonb) from public;
grant execute on function public.save_global_playlist_rules(uuid,jsonb) to authenticated;

alter table public.announcement_schedules
  add column if not exists announcement_kind text not null default 'special'
    check (announcement_kind in ('hourly','special','emergency')),
  add column if not exists language text not null default 'en',
  add column if not exists voice text not null default 'default';

create unique index if not exists announcement_assets_audio_idx on public.announcement_assets(audio_asset_id);

create index if not exists ad_schedules_campaign_idx on public.ad_schedules(campaign_id);
create index if not exists announcement_targets_branch_idx on public.announcement_targets(branch_id);
create index if not exists announcement_schedules_active_idx on public.announcement_schedules(is_active, starts_at, ends_at);
create index if not exists campaign_events_proof_idx on public.playback_events(campaign_id, branch_id, started_at desc) where event_kind = 'advertisement';
create index if not exists music_events_report_idx on public.playback_events(track_id, branch_id, started_at desc) where event_kind = 'music';

-- Retain only a non-secret suffix for admin code inventory screens.
alter table public.activation_codes add column if not exists code_hint text not null default '----';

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
  insert into public.activation_codes (order_id, business_id, code_hash, code_hint, branch_limit, duration_months, redeem_by)
  values (order_row.id, order_row.business_id, code_hash, right(raw_code, 4), order_row.branch_quantity, plan_duration, now() + interval '30 days');
  insert into public.admin_audit_logs (admin_id, action, entity_type, entity_id, details)
  values (auth.uid(), 'activation_code.issued', 'subscription_order', order_row.id, jsonb_build_object('business_id', order_row.business_id, 'branch_limit', order_row.branch_quantity, 'duration_months', plan_duration));
  return raw_code;
end;
$$;

create or replace function public.set_activation_code_revoked(target_code uuid,target_revoked boolean)
returns void language plpgsql security definer set search_path = public
as $$
begin
  if not public.is_platform_admin() then raise exception 'Administrator access required' using errcode = '42501'; end if;
  if target_revoked then
    update public.activation_codes set revoked_at=now() where id=target_code and redeemed_at is null;
  else
    update public.activation_codes set revoked_at=null where id=target_code and redeemed_at is null;
  end if;
  if not found then raise exception 'Activation code is unavailable or already redeemed'; end if;
  insert into public.admin_audit_logs(admin_id,action,entity_type,entity_id,details)
  values(auth.uid(),case when target_revoked then 'activation_code.revoked' else 'activation_code.reinstated' end,'activation_code',target_code,jsonb_build_object('revoked',target_revoked));
end;
$$;
revoke all on function public.set_activation_code_revoked(uuid,boolean) from public;
grant execute on function public.set_activation_code_revoked(uuid,boolean) to authenticated;

-- Global platform playlists have neither a business nor a branch owner.
alter table public.playlists drop constraint if exists playlists_check;
alter table public.playlists drop constraint if exists playlists_scope_check;
alter table public.playlists add constraint playlists_scope_check check (business_id is null or branch_id is null);

create or replace function public.save_ad_campaign(
  target_campaign uuid,
  target_name text,
  target_advertiser text,
  target_audio_asset uuid,
  target_starts_at timestamptz,
  target_ends_at timestamptz,
  target_priority integer,
  target_daily_limit integer,
  target_status public.campaign_status,
  target_business_ids uuid[],
  target_branch_ids uuid[],
  target_schedule_type text,
  target_interval integer,
  target_fixed_time time,
  target_weekdays smallint[],
  target_operating_start time,
  target_operating_end time
)
returns uuid language plpgsql security definer set search_path = public
as $$
declare
  campaign_id uuid;
begin
  if not public.is_platform_admin() then raise exception 'Administrator access required' using errcode = '42501'; end if;
  if nullif(trim(target_name), '') is null or nullif(trim(target_advertiser), '') is null then raise exception 'Campaign and advertiser names are required'; end if;
  if target_ends_at <= target_starts_at then raise exception 'Campaign end must be after its start'; end if;
  if target_priority < 1 or target_priority > 100 then raise exception 'Priority must be between 1 and 100'; end if;
  if target_daily_limit is not null and target_daily_limit < 1 then raise exception 'Daily play limit must be positive'; end if;
  if target_schedule_type not in ('after_songs','after_minutes','fixed_time') then raise exception 'Unsupported advertisement schedule'; end if;
  if target_schedule_type in ('after_songs','after_minutes') and coalesce(target_interval, 0) < 1 then raise exception 'A positive schedule interval is required'; end if;
  if target_schedule_type = 'fixed_time' and target_fixed_time is null then raise exception 'Choose a fixed playback time'; end if;
  if not exists (select 1 from public.audio_assets where id = target_audio_asset and asset_kind = 'advertisement' and is_active) then raise exception 'Choose an active advertisement audio asset'; end if;
  if exists (select 1 from unnest(coalesce(target_branch_ids, array[]::uuid[])) as targets(id) left join public.branches b on b.id = targets.id where b.id is null) then raise exception 'One or more selected branches no longer exist'; end if;
  if exists (select 1 from unnest(coalesce(target_business_ids, array[]::uuid[])) as targets(id) left join public.businesses b on b.id = targets.id where b.id is null) then raise exception 'One or more selected businesses no longer exist'; end if;

  if target_campaign is null then
    insert into public.ad_campaigns(name, advertiser_name, audio_asset_id, status, starts_at, ends_at, priority, daily_play_limit, created_by)
    values (trim(target_name), trim(target_advertiser), target_audio_asset, target_status, target_starts_at, target_ends_at, target_priority, target_daily_limit, auth.uid())
    returning id into campaign_id;
  else
    update public.ad_campaigns set name = trim(target_name), advertiser_name = trim(target_advertiser), audio_asset_id = target_audio_asset,
      status = target_status, starts_at = target_starts_at, ends_at = target_ends_at, priority = target_priority, daily_play_limit = target_daily_limit
    where id = target_campaign returning id into campaign_id;
    if campaign_id is null then raise exception 'Campaign not found'; end if;
    delete from public.campaign_businesses where campaign_businesses.campaign_id = target_campaign;
    delete from public.campaign_branches where campaign_branches.campaign_id = target_campaign;
    delete from public.ad_schedules where ad_schedules.campaign_id = target_campaign;
  end if;
  insert into public.campaign_businesses(campaign_id,business_id)
    select campaign_id, id from unnest(coalesce(target_business_ids, array[]::uuid[])) as targets(id) on conflict do nothing;
  insert into public.campaign_branches(campaign_id,branch_id)
    select campaign_id, id from unnest(coalesce(target_branch_ids, array[]::uuid[])) as targets(id) on conflict do nothing;
  insert into public.ad_schedules(campaign_id,schedule_type,interval_value,fixed_time,weekdays,operating_start,operating_end)
  values (campaign_id,target_schedule_type,nullif(target_interval,0),target_fixed_time,
    coalesce(target_weekdays,array[0,1,2,3,4,5,6]::smallint[]),target_operating_start,target_operating_end);
  insert into public.admin_audit_logs(admin_id,action,entity_type,entity_id,details)
  values (auth.uid(),case when target_campaign is null then 'campaign.created' else 'campaign.updated' end,'campaign',campaign_id,
    jsonb_build_object('name',trim(target_name),'status',target_status,'business_count',cardinality(coalesce(target_business_ids,array[]::uuid[])),'branch_count',cardinality(coalesce(target_branch_ids,array[]::uuid[]))));
  return campaign_id;
end;
$$;
revoke all on function public.save_ad_campaign(uuid,text,text,uuid,timestamptz,timestamptz,integer,integer,public.campaign_status,uuid[],uuid[],text,integer,time,smallint[],time,time) from public;
grant execute on function public.save_ad_campaign(uuid,text,text,uuid,timestamptz,timestamptz,integer,integer,public.campaign_status,uuid[],uuid[],text,integer,time,smallint[],time,time) to authenticated;

create or replace function public.set_ad_campaign_status(target_campaign uuid, target_status public.campaign_status)
returns void language plpgsql security definer set search_path = public
as $$
begin
  if not public.is_platform_admin() then raise exception 'Administrator access required' using errcode = '42501'; end if;
  if target_status not in ('draft','scheduled','active','paused','completed','expired') then raise exception 'Unsupported campaign status'; end if;
  update public.ad_campaigns set status = target_status where id = target_campaign;
  if not found then raise exception 'Campaign not found'; end if;
  insert into public.admin_audit_logs(admin_id,action,entity_type,entity_id,details)
  values (auth.uid(),'campaign.status_changed','campaign',target_campaign,jsonb_build_object('status',target_status));
end;
$$;
revoke all on function public.set_ad_campaign_status(uuid,public.campaign_status) from public;
grant execute on function public.set_ad_campaign_status(uuid,public.campaign_status) to authenticated;

create or replace function public.save_announcement_schedule(
  target_schedule uuid,
  target_title text,
  target_asset uuid,
  target_kind text,
  target_language text,
  target_voice text,
  target_timezone text,
  target_schedule_type text,
  target_config jsonb,
  target_priority integer,
  target_interrupt boolean,
  target_starts_at timestamptz,
  target_ends_at timestamptz,
  target_branch_ids uuid[]
)
returns uuid language plpgsql security definer set search_path = public
as $$
declare
  schedule_id uuid;
  asset_link uuid;
begin
  if not public.is_platform_admin() then raise exception 'Administrator access required' using errcode = '42501'; end if;
  if nullif(trim(target_title),'') is null then raise exception 'Announcement title is required'; end if;
  if target_kind not in ('hourly','special','emergency') then raise exception 'Unsupported announcement type'; end if;
  if target_schedule_type not in ('hourly','interval','selected_hours','custom_times') then raise exception 'Unsupported announcement schedule'; end if;
  if target_priority < 1 or target_priority > 100 then raise exception 'Priority must be between 1 and 100'; end if;
  if not exists (select 1 from pg_timezone_names where name=coalesce(nullif(target_timezone,''),'Asia/Colombo')) then raise exception 'Choose a valid IANA timezone'; end if;
  if target_starts_at is not null and target_ends_at is not null and target_ends_at <= target_starts_at then raise exception 'Announcement end must be after its start'; end if;
  if target_kind <> 'hourly' and target_asset is null then raise exception 'Special announcements require an audio recording'; end if;
  if target_asset is not null and not exists (select 1 from public.audio_assets where id=target_asset and asset_kind='announcement' and is_active) then raise exception 'Choose an active announcement recording'; end if;
  if cardinality(coalesce(target_branch_ids,array[]::uuid[])) = 0 then raise exception 'Choose at least one target branch'; end if;
  if exists (select 1 from unnest(coalesce(target_branch_ids,array[]::uuid[])) as targets(id) left join public.branches b on b.id=targets.id where b.id is null) then raise exception 'One or more selected branches no longer exist'; end if;

  if target_asset is not null then
    insert into public.announcement_assets(audio_asset_id,language,announcement_type)
    values(target_asset,coalesce(nullif(target_language,''),'en'),target_kind)
    on conflict (audio_asset_id) do update set language=excluded.language,announcement_type=excluded.announcement_type
    returning id into asset_link;
  end if;
  if target_schedule is null then
    insert into public.announcement_schedules(announcement_asset_id,title,timezone,schedule_type,schedule_config,priority,interrupt_playback,starts_at,ends_at,created_by,announcement_kind,language,voice)
    values(asset_link,trim(target_title),coalesce(nullif(target_timezone,''),'Asia/Colombo'),target_schedule_type,coalesce(target_config,'{}'::jsonb),target_priority,target_interrupt,target_starts_at,target_ends_at,auth.uid(),target_kind,coalesce(nullif(target_language,''),'en'),coalesce(nullif(target_voice,''),'default'))
    returning id into schedule_id;
  else
    update public.announcement_schedules set announcement_asset_id=asset_link,title=trim(target_title),timezone=coalesce(nullif(target_timezone,''),'Asia/Colombo'),schedule_type=target_schedule_type,schedule_config=coalesce(target_config,'{}'::jsonb),priority=target_priority,interrupt_playback=target_interrupt,starts_at=target_starts_at,ends_at=target_ends_at,announcement_kind=target_kind,language=coalesce(nullif(target_language,''),'en'),voice=coalesce(nullif(target_voice,''),'default')
    where id=target_schedule returning id into schedule_id;
    if schedule_id is null then raise exception 'Announcement schedule not found'; end if;
    delete from public.announcement_targets where announcement_targets.schedule_id=target_schedule;
  end if;
  insert into public.announcement_targets(schedule_id,branch_id)
    select schedule_id,id from unnest(target_branch_ids) as targets(id) on conflict do nothing;
  insert into public.admin_audit_logs(admin_id,action,entity_type,entity_id,details)
  values(auth.uid(),case when target_schedule is null then 'announcement.created' else 'announcement.updated' end,'announcement',schedule_id,jsonb_build_object('title',trim(target_title),'kind',target_kind,'targets',cardinality(target_branch_ids)));
  return schedule_id;
end;
$$;
revoke all on function public.save_announcement_schedule(uuid,text,uuid,text,text,text,text,text,jsonb,integer,boolean,timestamptz,timestamptz,uuid[]) from public;
grant execute on function public.save_announcement_schedule(uuid,text,uuid,text,text,text,text,text,jsonb,integer,boolean,timestamptz,timestamptz,uuid[]) to authenticated;

create or replace function public.set_announcement_schedule_active(target_schedule uuid, target_active boolean)
returns void language plpgsql security definer set search_path = public
as $$
begin
  if not public.is_platform_admin() then raise exception 'Administrator access required' using errcode = '42501'; end if;
  update public.announcement_schedules set is_active=target_active where id=target_schedule;
  if not found then raise exception 'Announcement schedule not found'; end if;
  insert into public.admin_audit_logs(admin_id,action,entity_type,entity_id,details)
  values(auth.uid(),'announcement.status_changed','announcement',target_schedule,jsonb_build_object('active',target_active));
end;
$$;
revoke all on function public.set_announcement_schedule_active(uuid,boolean) from public;
grant execute on function public.set_announcement_schedule_active(uuid,boolean) to authenticated;

create or replace function public.assign_branch_member_by_email(target_branch uuid,target_email text,target_role public.branch_role default 'manager')
returns uuid language plpgsql security definer set search_path = public
as $$
declare
  target_user uuid;
  parent_business uuid;
begin
  select business_id into parent_business from public.branches where id=target_branch;
  if parent_business is null then raise exception 'Branch not found'; end if;
  if not public.has_business_role(parent_business,array['owner','admin']::public.business_role[]) then raise exception 'Business owner or administrator access required' using errcode='42501'; end if;
  select id into target_user from public.profiles where lower(email)=lower(trim(target_email));
  if target_user is null then raise exception 'Ask this person to register first, then assign their account by sign-in email'; end if;
  insert into public.branch_members(branch_id,user_id,role) values(target_branch,target_user,target_role)
  on conflict(branch_id,user_id) do update set role=excluded.role;
  return target_user;
end;
$$;
revoke all on function public.assign_branch_member_by_email(uuid,text,public.branch_role) from public;
grant execute on function public.assign_branch_member_by_email(uuid,text,public.branch_role) to authenticated;

create or replace function public.remove_branch_manager_by_email(target_branch uuid,target_email text)
returns void language plpgsql security definer set search_path = public
as $$
declare
  parent_business uuid;
  target_user uuid;
begin
  select business_id into parent_business from public.branches where id=target_branch;
  if parent_business is null then raise exception 'Branch not found'; end if;
  if not public.has_business_role(parent_business,array['owner','admin']::public.business_role[]) then raise exception 'Business owner or administrator access required' using errcode='42501'; end if;
  select id into target_user from public.profiles where lower(email)=lower(trim(target_email));
  if target_user is null then raise exception 'No registered account uses that email'; end if;
  delete from public.branch_members where branch_id=target_branch and user_id=target_user and role='manager';
  if not found then raise exception 'That account is not a manager of this branch'; end if;
end;
$$;
revoke all on function public.remove_branch_manager_by_email(uuid,text) from public;
grant execute on function public.remove_branch_manager_by_email(uuid,text) to authenticated;

create or replace function public.validate_branch_playlist_assignment()
returns trigger language plpgsql security definer set search_path = public
as $$
declare
  branch_business uuid;
  playlist_business uuid;
  playlist_branch uuid;
begin
  if new.playlist_id is null then return new; end if;
  select business_id into branch_business from public.branches where id=new.branch_id;
  select business_id,branch_id into playlist_business,playlist_branch from public.playlists where id=new.playlist_id;
  if playlist_business is null and playlist_branch is null then return new; end if;
  if playlist_business=branch_business or playlist_branch=new.branch_id then return new; end if;
  raise exception 'A branch can only use a global playlist or a playlist from its own business';
end;
$$;
drop trigger if exists branch_playlist_assignment_guard on public.branch_playback_settings;
create trigger branch_playlist_assignment_guard before insert or update of playlist_id,branch_id on public.branch_playback_settings
for each row execute procedure public.validate_branch_playlist_assignment();

drop policy if exists "business admins or branch members manage playlists" on public.playlists;
create policy "admins and business managers manage playlists" on public.playlists
  for all to authenticated using (
    public.is_platform_admin()
    or (business_id is not null and public.has_business_role(business_id,array['owner','admin']::public.business_role[]))
    or (branch_id is not null and public.can_manage_branch_audio(branch_id))
  ) with check (
    public.is_platform_admin()
    or (business_id is not null and public.has_business_role(business_id,array['owner','admin']::public.business_role[]))
    or (branch_id is not null and public.can_manage_branch_audio(branch_id))
  );
drop policy if exists "playlist editors manage playlist tracks" on public.playlist_tracks;
create policy "playlist editors manage playlist tracks" on public.playlist_tracks
  for all to authenticated using (
    exists(select 1 from public.playlists p where p.id=playlist_id and (
      public.is_platform_admin()
      or (p.business_id is not null and public.has_business_role(p.business_id,array['owner','admin']::public.business_role[]))
      or (p.branch_id is not null and public.can_manage_branch_audio(p.branch_id))
    ))
  ) with check (
    exists(select 1 from public.playlists p where p.id=playlist_id and (
      public.is_platform_admin()
      or (p.business_id is not null and public.has_business_role(p.business_id,array['owner','admin']::public.business_role[]))
      or (p.branch_id is not null and public.can_manage_branch_audio(p.branch_id))
    ))
  );
drop policy if exists "playlist editors manage smart rules" on public.smart_playlist_rules;
create policy "playlist editors manage smart rules" on public.smart_playlist_rules
  for all to authenticated using (
    exists(select 1 from public.playlists p where p.id=playlist_id and (
      public.is_platform_admin()
      or (p.business_id is not null and public.has_business_role(p.business_id,array['owner','admin']::public.business_role[]))
      or (p.branch_id is not null and public.can_manage_branch_audio(p.branch_id))
    ))
  ) with check (
    exists(select 1 from public.playlists p where p.id=playlist_id and (
      public.is_platform_admin()
      or (p.business_id is not null and public.has_business_role(p.business_id,array['owner','admin']::public.business_role[]))
      or (p.branch_id is not null and public.can_manage_branch_audio(p.branch_id))
    ))
  );

-- Make real report reads available to tenant members and platform administrators.
create or replace function public.get_playback_summary(target_from timestamptz default now() - interval '30 days', target_to timestamptz default now())
returns table(event_kind text,event_status public.playback_status,branch_id uuid,branch_name text,business_id uuid,business_name text,device_id uuid,device_name text,track_id uuid,track_title text,campaign_id uuid,campaign_name text,announcement_schedule_id uuid,announcement_title text,started_at timestamptz,completed_at timestamptz,recorded_offline boolean)
language sql stable security invoker set search_path = public
as $$
  select e.event_kind,e.status,e.branch_id,b.name,b.business_id,bo.name,e.device_id,d.device_name,e.track_id,a.title,e.campaign_id,c.name,e.announcement_schedule_id,s.title,e.started_at,e.completed_at,e.recorded_offline
  from public.playback_events e
  join public.branches b on b.id=e.branch_id
  join public.businesses bo on bo.id=b.business_id
  left join public.devices d on d.id=e.device_id
  left join public.tracks t on t.id=e.track_id
  left join public.audio_assets a on a.id=t.audio_asset_id
  left join public.ad_campaigns c on c.id=e.campaign_id
  left join public.announcement_schedules s on s.id=e.announcement_schedule_id
  where e.started_at >= target_from and e.started_at < target_to
  order by e.started_at desc;
$$;
revoke all on function public.get_playback_summary(timestamptz,timestamptz) from public;
grant execute on function public.get_playback_summary(timestamptz,timestamptz) to authenticated;

create or replace function public.validate_playback_event_target()
returns trigger language plpgsql security definer set search_path = public
as $$
begin
  if new.event_kind = 'advertisement' then
    if new.campaign_id is null then raise exception 'Advertisement proof must include a campaign'; end if;
    if not exists (
      select 1 from public.ad_campaigns c
      where c.id = new.campaign_id and new.started_at >= c.starts_at and new.started_at < c.ends_at
        and (
          exists (select 1 from public.campaign_branches cb where cb.campaign_id = c.id and cb.branch_id = new.branch_id)
          or exists (select 1 from public.campaign_businesses cb join public.branches b on b.business_id = cb.business_id where cb.campaign_id = c.id and b.id = new.branch_id)
        )
    ) then raise exception 'Campaign is not authorized for this branch or playback time'; end if;
  elsif new.event_kind = 'announcement' and new.announcement_schedule_id is not null then
    if not exists (
      select 1 from public.announcement_schedules s
      join public.announcement_targets t on t.schedule_id = s.id
      where s.id = new.announcement_schedule_id and t.branch_id = new.branch_id
        and (s.starts_at is null or new.started_at >= s.starts_at)
        and (s.ends_at is null or new.started_at < s.ends_at)
    ) then raise exception 'Announcement is not authorized for this branch or playback time'; end if;
  end if;
  return new;
end;
$$;
drop trigger if exists playback_event_target_guard on public.playback_events;
create trigger playback_event_target_guard before insert or update of event_kind,campaign_id,announcement_schedule_id,branch_id,started_at on public.playback_events
for each row execute procedure public.validate_playback_event_target();

