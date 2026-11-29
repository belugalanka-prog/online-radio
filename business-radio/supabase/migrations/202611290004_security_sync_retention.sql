-- Harden member roles and catalog visibility, repair activation-code issuance,
-- and retain only a bounded history of device heartbeat samples.

create or replace function public.issue_activation_code(target_order uuid)
returns text language plpgsql security definer set search_path = public, extensions
as $$
declare
  order_row public.subscription_orders%rowtype;
  plan_duration integer;
  raw_code text;
  token text;
  v_code_hash text;
begin
  if not public.is_platform_admin() then
    raise exception 'Administrator access required' using errcode = '42501';
  end if;

  select * into order_row from public.subscription_orders where id = target_order for update;
  if not found or order_row.status <> 'approved' then
    raise exception 'An approved payment order is required';
  end if;
  if exists (select 1 from public.activation_codes where order_id = target_order) then
    raise exception 'An activation code was already issued for this order';
  end if;
  select duration_months into plan_duration from public.subscription_plans where id = order_row.plan_id;

  loop
    token := translate(upper(substr(encode(gen_random_bytes(10), 'base64'), 1, 12)), '/+=O01IL', 'XWYZQ234');
    raw_code := 'BRD-' || substr(token, 1, 4) || '-' || substr(token, 5, 4) || '-' || substr(token, 9, 4);
    v_code_hash := encode(digest(raw_code, 'sha256'), 'hex');
    exit when not exists (
      select 1 from public.activation_codes as existing_code
      where existing_code.code_hash = v_code_hash
    );
  end loop;

  insert into public.activation_codes (order_id, business_id, code_hash, code_hint, branch_limit, duration_months, redeem_by)
  values (order_row.id, order_row.business_id, v_code_hash, right(raw_code, 4), order_row.branch_quantity, plan_duration, now() + interval '30 days');
  insert into public.admin_audit_logs (admin_id, action, entity_type, entity_id, details)
  values (auth.uid(), 'activation_code.issued', 'subscription_order', order_row.id,
    jsonb_build_object('business_id', order_row.business_id, 'branch_limit', order_row.branch_quantity, 'duration_months', plan_duration));
  return raw_code;
end;
$$;

-- Only owners can grant the owner role. Business admins can manage other
-- membership rows but cannot edit or create an owner membership.
drop policy if exists "owners manage business members" on public.business_members;
drop policy if exists "business owners manage member roles" on public.business_members;
drop policy if exists "business admins manage non-owner members" on public.business_members;
create policy "business owners manage member roles" on public.business_members
  for all to authenticated
  using (public.has_business_role(business_id, array['owner']::public.business_role[]))
  with check (public.has_business_role(business_id, array['owner']::public.business_role[]));
create policy "business admins manage non-owner members" on public.business_members
  for all to authenticated
  using (role <> 'owner' and public.has_business_role(business_id, array['admin']::public.business_role[]))
  with check (role <> 'owner' and public.has_business_role(business_id, array['admin']::public.business_role[]));

-- The catalog is shared, but it is for platform staff and actual business or
-- branch members. Anonymous/signed-in accounts without a membership get no rows.
create or replace function public.can_access_audio_catalog()
returns boolean language sql stable security definer set search_path = public
as $$
  select public.is_platform_admin()
    or exists (select 1 from public.business_members bm where bm.user_id = auth.uid())
    or exists (select 1 from public.branch_members brm where brm.user_id = auth.uid());
$$;
revoke all on function public.can_access_audio_catalog() from public;
grant execute on function public.can_access_audio_catalog() to authenticated, service_role;

drop policy if exists "signed in users read active categories" on public.categories;
drop policy if exists "business members read active categories" on public.categories;
create policy "business members read active categories" on public.categories
  for select to authenticated using (is_active and public.can_access_audio_catalog() or public.is_platform_admin());
drop policy if exists "signed in users read active audio" on public.audio_assets;
drop policy if exists "business members read active audio" on public.audio_assets;
create policy "business members read active audio" on public.audio_assets
  for select to authenticated using (is_active and public.can_access_audio_catalog() or public.is_platform_admin());
drop policy if exists "signed in users read tracks" on public.tracks;
drop policy if exists "business members read active tracks" on public.tracks;
create policy "business members read active tracks" on public.tracks
  for select to authenticated using (
    public.can_access_audio_catalog()
    and exists (select 1 from public.audio_assets a where a.id = audio_asset_id and a.is_active)
  );

-- Heartbeat status is also kept on devices.last_heartbeat_at. Keep the detailed
-- time series for 90 days and avoid writing a sample more than once per 5 min.
create extension if not exists pg_cron with schema pg_catalog;
do $$
declare
  existing_job bigint;
begin
  for existing_job in select jobid from cron.job where jobname = 'business-radio-heartbeat-retention' loop
    perform cron.unschedule(existing_job);
  end loop;
  perform cron.schedule(
    'business-radio-heartbeat-retention',
    '17 3 * * *',
    $job$delete from public.device_heartbeats where recorded_at < now() - interval '90 days'$job$
  );
end;
$$;
