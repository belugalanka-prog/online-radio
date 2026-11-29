import { createHash, timingSafeEqual } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { NextRequest, NextResponse } from "next/server";
import { normalizeHeartbeatSeconds } from "@/lib/device-status";

export const runtime = "nodejs";

type LocalEvent = {
  clientEventId: string; audioId: string; status: "started" | "completed" | "skipped" | "missed" | "failed";
  startedAt: string; completedAt: string | null; recordedOffline: boolean;
  eventKind?: "music" | "advertisement" | "announcement"; campaignId?: string | null; announcementScheduleId?: string | null;
};
type PlayerContext = { id: string; branch_id: string; device_name: string; status: string; credential_hash: string };
type BranchContext = { id: string; business_id: string; name: string; timezone: string | null; status: string };
type BusinessContext = { id: string; name: string; status: string; business_type: string | null };
type AudioAsset = { id: string; title: string; artist: string | null; mime_type: string; storage_key: string; checksum_sha256: string; duration_seconds: number | null; file_size: number | string; is_active: boolean; asset_kind: string };

function adminClient(): SupabaseClient {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error("Player service is not configured. Set SUPABASE_SERVICE_ROLE_KEY on the server.");
  return createClient(url, key, { auth: { autoRefreshToken: false, persistSession: false } });
}
function validCredential(candidate: string, savedHash: string) {
  const candidateHash = createHash("sha256").update(candidate.trim().toLowerCase()).digest();
  let expected: Buffer;
  try { expected = Buffer.from(savedHash, "hex"); } catch { return false; }
  return expected.length === candidateHash.length && timingSafeEqual(candidateHash, expected);
}
function jsonError(message: string, status: number) { return NextResponse.json({ error: message }, { status }); }
function localDate(date: Date, timezone: string) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
}

async function playerConfiguration(client: SupabaseClient, device: PlayerContext, branch: BranchContext, business: BusinessContext, subscriptionId: string, expiresAt: string) {
  const now = new Date(); const nowIso = now.toISOString();
  const [{ data: settings, error: settingsError }, { data: platformSettings, error: platformSettingsError }] = await Promise.all([
    client.from("branch_playback_settings")
      .select("playlist_id,volume,announcement_behavior,offline_cache_hours,playlists(id,name,shuffle_enabled,repeat_mode,crossfade_seconds,default_volume,is_active)").eq("branch_id", branch.id).maybeSingle(),
    client.from("system_settings").select("key,value").in("key", ["default_timezone", "announcement_behavior", "offline_cache_hours", "device_heartbeat_seconds"]),
  ]);
  if (settingsError || platformSettingsError) throw new Error("Player settings could not be loaded.");
  const platform = new Map((platformSettings ?? []).map(row => [row.key, row.value]));
  const heartbeatIntervalSeconds = normalizeHeartbeatSeconds(platform.get("device_heartbeat_seconds"));
  const timezone = branch.timezone || String(platform.get("default_timezone") || "Asia/Colombo");
  const defaultAnnouncementBehavior = platform.get("announcement_behavior") === "interrupt" ? "interrupt" : "song_boundary";
  const defaultOfflineHours = Math.min(168, Math.max(1, Number(platform.get("offline_cache_hours")) || 24));
  const offlineLimit = new Date(Date.now() + Number(settings?.offline_cache_hours ?? defaultOfflineHours) * 60 * 60 * 1000).getTime();
  const offlineValidUntil = new Date(Math.min(offlineLimit, new Date(expiresAt).getTime())).toISOString();
  const assignedPlaylist = settings?.playlists ? (Array.isArray(settings.playlists) ? settings.playlists[0] : settings.playlists) : null;
  const { data: smartRules, error: smartRulesError } = await client.from("smart_playlist_rules")
    .select("id,playlist_id,rule_type,rule_config,weekdays,starts_on,ends_on,priority,playlists!inner(id,name,shuffle_enabled,repeat_mode,crossfade_seconds,default_volume,is_active,business_id,branch_id)")
    .eq("is_active", true).eq("playlists.is_active", true).is("playlists.business_id", null).is("playlists.branch_id", null).order("priority", { ascending: false }).order("playlist_id", { ascending: true }).order("id", { ascending: true });
  if (smartRulesError) throw new Error("Smart playlist rules could not be loaded.");
  const timeParts = new Intl.DateTimeFormat("en", { timeZone: timezone, weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(now);
  const timePart = (type: string) => timeParts.find(part => part.type === type)?.value ?? "00";
  const localWeekday = ({ Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 } as Record<string, number>)[timePart("weekday")] ?? 0;
  const localMinutes = Number(timePart("hour")) * 60 + Number(timePart("minute"));
  const localToday = localDate(now, timezone);
  const matchesSmartRule = (rule: { rule_type: string; rule_config: Record<string, unknown>; weekdays: number[]; starts_on: string | null; ends_on: string | null }) => {
    if (!rule.weekdays?.includes(localWeekday) || (rule.starts_on && localToday < rule.starts_on) || (rule.ends_on && localToday > rule.ends_on)) return false;
    if (rule.rule_type === "time_range") {
      const start = String(rule.rule_config.start_time || "00:00").split(":").map(Number);
      const end = String(rule.rule_config.end_time || "23:59").split(":").map(Number);
      const startMinutes = start[0] * 60 + start[1];
      const endMinutes = end[0] * 60 + end[1];
      return startMinutes <= endMinutes ? localMinutes >= startMinutes && localMinutes < endMinutes : localMinutes >= startMinutes || localMinutes < endMinutes;
    }
    if (rule.rule_type === "business_type") return String(rule.rule_config.business_type || "").trim().toLowerCase() === String(business.business_type || "").trim().toLowerCase();
    if (rule.rule_type === "category") return Boolean(rule.rule_config.category_id);
    if (rule.rule_type === "occasion" || rule.rule_type === "seasonal") return Boolean(rule.rule_config.name) && Boolean(rule.starts_on || rule.ends_on);
    return false;
  };
  const matchingRules = ((smartRules ?? []) as unknown as Array<{ playlist_id: string; rule_type: string; rule_config: Record<string, unknown>; weekdays: number[]; starts_on: string | null; ends_on: string | null; priority: number; playlists: Record<string, unknown> | Record<string, unknown>[] | null }>).filter(matchesSmartRule);
  const smartWinner = matchingRules[0];
  const smartPlaylist = smartWinner ? (Array.isArray(smartWinner.playlists) ? smartWinner.playlists[0] : smartWinner.playlists) : null;
  const playlist = smartPlaylist || (assignedPlaylist?.is_active ? assignedPlaylist : null);
  const playlistId = smartWinner?.playlist_id || (assignedPlaylist?.is_active ? settings?.playlist_id : null);
  const smartCategoryIds = smartWinner ? [...new Set(matchingRules.filter(rule => rule.playlist_id === smartWinner.playlist_id && rule.rule_type === "category").map(rule => String(rule.rule_config.category_id || "" )).filter(Boolean))] : [];
  const tracks: Array<Record<string, unknown>> = [];
  if (playlistId) {
    const { data: rows, error: tracksError } = await client.from("playlist_tracks")
      .select("position,track_id,tracks!inner(id,category_id,audio_assets!inner(title,artist,mime_type,storage_key,checksum_sha256,duration_seconds,file_size,is_active,asset_kind))")
      .eq("playlist_id", playlistId).eq("tracks.audio_assets.is_active", true).eq("tracks.audio_assets.asset_kind", "music").order("position").limit(200);
    if (tracksError) throw new Error("The active playlist could not be loaded.");
    for (const row of rows ?? []) {
      const trackRow = Array.isArray(row.tracks) ? row.tracks[0] : row.tracks;
      const asset = trackRow ? (Array.isArray(trackRow.audio_assets) ? trackRow.audio_assets[0] : trackRow.audio_assets) : null;
      if (smartCategoryIds.length && !smartCategoryIds.includes(trackRow?.category_id || "")) continue;
      if (!asset || !asset.is_active) continue;
      const { data: signed, error: signedError } = await client.storage.from("business-radio-audio").createSignedUrl(asset.storage_key, 3600);
      if (!signedError && signed?.signedUrl) tracks.push({ id: row.track_id, assetId: trackRow?.id, title: asset.title, artist: asset.artist || "Unknown artist", mimeType: asset.mime_type, checksum: asset.checksum_sha256, durationSeconds: asset.duration_seconds, sizeBytes: Number(asset.file_size), signedUrl: signed.signedUrl });
      if (tracks.length >= 20) break;
    }
  }

  const { data: campaignRows, error: campaignError } = await client.from("ad_campaigns")
    .select("id,name,advertiser_name,audio_asset_id,status,starts_at,ends_at,priority,daily_play_limit")
    .in("status", ["active", "scheduled"]).lte("starts_at", nowIso).gt("ends_at", nowIso).order("priority", { ascending: false }).limit(20);
  if (campaignError) throw new Error("Active advertisement schedules could not be loaded.");
  const campaignIds = (campaignRows ?? []).map(row => row.id);
  const [branchTargets, businessTargets, schedules, assetRows, playEvents] = campaignIds.length ? await Promise.all([
    client.from("campaign_branches").select("campaign_id,branch_id").in("campaign_id", campaignIds),
    client.from("campaign_businesses").select("campaign_id,business_id").in("campaign_id", campaignIds),
    client.from("ad_schedules").select("campaign_id,schedule_type,interval_value,fixed_time,weekdays,operating_start,operating_end").in("campaign_id", campaignIds),
    client.from("audio_assets").select("id,title,artist,mime_type,storage_key,checksum_sha256,duration_seconds,file_size,is_active,asset_kind").in("id", (campaignRows ?? []).map(row => row.audio_asset_id)).eq("asset_kind", "advertisement").eq("is_active", true),
    client.from("playback_events").select("campaign_id,started_at").eq("branch_id", branch.id).eq("event_kind", "advertisement").eq("status", "completed").in("campaign_id", campaignIds).gte("started_at", new Date(Date.now() - 36 * 3600000).toISOString()),
  ]) : [{ data: [], error: null }, { data: [], error: null }, { data: [], error: null }, { data: [], error: null }, { data: [], error: null }];
  if (branchTargets.error || businessTargets.error || schedules.error || assetRows.error || playEvents.error) throw new Error("Campaign delivery configuration could not be loaded.");
  const targetBranchIds = new Set((branchTargets.data ?? []).filter(row => row.branch_id === branch.id).map(row => row.campaign_id));
  const targetBusinessIds = new Set((businessTargets.data ?? []).filter(row => row.business_id === business.id).map(row => row.campaign_id));
  const schedulesByCampaign = new Map((schedules.data ?? []).map(row => [row.campaign_id, row] as const));
  const assetsById = new Map(((assetRows.data ?? []) as AudioAsset[]).map(row => [row.id, row] as const));
  const day = localDate(now, timezone);
  const playsByCampaign = new Map<string, number>();
  for (const event of playEvents.data ?? []) if (localDate(new Date(event.started_at), timezone) === day) playsByCampaign.set(event.campaign_id, (playsByCampaign.get(event.campaign_id) || 0) + 1);
  const advertisements: Array<Record<string, unknown>> = [];
  for (const campaign of campaignRows ?? []) {
    if (!targetBranchIds.has(campaign.id) && !targetBusinessIds.has(campaign.id)) continue;
    const asset = assetsById.get(campaign.audio_asset_id); const schedule = schedulesByCampaign.get(campaign.id);
    if (!asset || !schedule) continue;
    const { data: signed, error: signedError } = await client.storage.from("business-radio-audio").createSignedUrl(asset.storage_key, 3600);
    if (signedError || !signed?.signedUrl) continue;
    advertisements.push({ id: campaign.id, campaignId: campaign.id, assetId: asset.id, title: campaign.name, advertiser: campaign.advertiser_name, artist: asset.artist || campaign.advertiser_name, mimeType: asset.mime_type, checksum: asset.checksum_sha256, durationSeconds: asset.duration_seconds, sizeBytes: Number(asset.file_size), signedUrl: signed.signedUrl, startsAt: campaign.starts_at, endsAt: campaign.ends_at, priority: campaign.priority, dailyPlayLimit: campaign.daily_play_limit, playsToday: playsByCampaign.get(campaign.id) || 0, schedule: { type: schedule.schedule_type, interval: schedule.interval_value, time: schedule.fixed_time, weekdays: schedule.weekdays, operatingStart: schedule.operating_start, operatingEnd: schedule.operating_end } });
  }

  const { data: announcementRows, error: announcementError } = await client.from("announcement_schedules")
    .select("id,title,announcement_kind,language,voice,timezone,schedule_type,schedule_config,priority,interrupt_playback,starts_at,ends_at,announcement_asset_id")
    .eq("is_active", true).order("priority", { ascending: false }).limit(20);
  if (announcementError) throw new Error("Announcement schedules could not be loaded.");
  const scheduleIds = (announcementRows ?? []).map(row => row.id);
  const [announcementTargets, announcementLinks] = scheduleIds.length ? await Promise.all([
    client.from("announcement_targets").select("schedule_id,branch_id").in("schedule_id", scheduleIds).eq("branch_id", branch.id),
    client.from("announcement_assets").select("id,audio_asset_id,language,announcement_type").in("id", (announcementRows ?? []).map(row => row.announcement_asset_id).filter((id): id is string => Boolean(id))),
  ]) : [{ data: [], error: null }, { data: [], error: null }];
  if (announcementTargets.error || announcementLinks.error) throw new Error("Announcement targeting could not be loaded.");
  const targetedSchedules = new Set((announcementTargets.data ?? []).map(row => row.schedule_id));
  const linkedAssets = new Map((announcementLinks.data ?? []).map(row => [row.id, row.audio_asset_id] as const));
  const announcedAssetIds = [...new Set((announcementLinks.data ?? []).map(row => row.audio_asset_id))];
  const { data: announcementAudioRows, error: announcementAudioError } = announcedAssetIds.length ? await client.from("audio_assets")
    .select("id,title,artist,mime_type,storage_key,checksum_sha256,duration_seconds,file_size,is_active,asset_kind").in("id", announcedAssetIds).eq("asset_kind", "announcement").eq("is_active", true) : { data: [], error: null };
  if (announcementAudioError) throw new Error("Announcement audio could not be loaded.");
  const audioById = new Map(((announcementAudioRows ?? []) as AudioAsset[]).map(asset => [asset.id, asset] as const));
  const announcements: Array<Record<string, unknown>> = [];
  for (const row of announcementRows ?? []) {
    if (!targetedSchedules.has(row.id) || (row.starts_at && new Date(row.starts_at) > now) || (row.ends_at && new Date(row.ends_at) <= now)) continue;
    const audioAssetId = row.announcement_asset_id ? linkedAssets.get(row.announcement_asset_id) : null;
    const asset = audioAssetId ? audioById.get(audioAssetId) : null;
    let signedUrl: string | null = null;
    if (asset) {
      const { data: signed, error: signedError } = await client.storage.from("business-radio-audio").createSignedUrl(asset.storage_key, 3600);
      if (signedError || !signed?.signedUrl) continue;
      signedUrl = signed.signedUrl;
    }
    if (!asset && row.announcement_kind !== "hourly") continue;
    announcements.push({ id: row.id, title: row.title, kind: row.announcement_kind, language: row.language, voice: row.voice, timezone: row.timezone, scheduleType: row.schedule_type, scheduleConfig: row.schedule_config, priority: row.priority, interruptPlayback: row.interrupt_playback, startsAt: row.starts_at, endsAt: row.ends_at, assetId: asset?.id || null, artist: asset?.artist || "Business Radio", mimeType: asset?.mime_type || null, checksum: asset?.checksum_sha256 || null, durationSeconds: asset?.duration_seconds || null, sizeBytes: asset ? Number(asset.file_size) : 0, signedUrl });
  }
  return { device: { id: device.id, name: device.device_name }, business: business.name, branch: branch.name, timezone, playlist: playlist?.name || null, volume: settings?.volume ?? playlist?.default_volume ?? 70, shuffleEnabled: playlist?.shuffle_enabled ?? false, repeatMode: playlist?.repeat_mode ?? "off", crossfadeSeconds: playlist?.crossfade_seconds ?? 0, announcementBehavior: settings?.announcement_behavior || defaultAnnouncementBehavior, heartbeatIntervalSeconds, offlineValidUntil, subscriptionId, tracks, advertisements, announcements };
}

export async function POST(request: NextRequest, context: { params: Promise<{ deviceId: string }> }) {
  let body: { credential?: string; action?: string; events?: LocalEvent[]; currentTrackId?: string | null; cacheBytes?: number };
  try { body = await request.json(); } catch { return jsonError("Invalid request body.", 400); }
  if (!body.credential || body.credential.length > 256) return jsonError("Enter the device pairing credential.", 401);
  try {
    const { deviceId } = await context.params; const client = adminClient();
    const { data: device, error: deviceError } = await client.from("devices").select("id,branch_id,device_name,status,credential_hash").eq("id", deviceId).maybeSingle();
    if (deviceError) return jsonError("The player device could not be loaded.", 500);
    if (!device) return jsonError("This branch has no paired player device. Ask your administrator to pair it first.", 404);
    if (device.status !== "active") return jsonError("This player device has been revoked.", 403);
    if (!validCredential(body.credential, device.credential_hash)) return jsonError("This device credential is invalid.", 401);

    const now = new Date(); const nowIso = now.toISOString();
    const { data: branch, error: branchError } = await client.from("branches").select("id,business_id,name,timezone,status").eq("id", device.branch_id).maybeSingle();
    if (branchError || !branch || branch.status !== "active") return jsonError("This branch is inactive.", 403);
    const { data: business, error: businessError } = await client.from("businesses").select("id,name,status,business_type").eq("id", branch.business_id).maybeSingle();
    if (businessError || !business || business.status !== "active") return jsonError("This business is inactive.", 403);
    const { data: subscription, error: subscriptionError } = await client.from("business_subscriptions").select("id,branch_limit,expires_at").eq("business_id", business.id).eq("status", "active").lte("starts_at", nowIso).gt("expires_at", nowIso).order("expires_at", { ascending: false }).limit(1).maybeSingle();
    if (subscriptionError || !subscription) return jsonError("The business subscription is not active.", 403);
    const { data: entitlement, error: entitlementError } = await client.from("subscription_branches").select("branch_id").eq("subscription_id", subscription.id).eq("branch_id", branch.id).maybeSingle();
    if (entitlementError || !entitlement) return jsonError("This branch is not covered by the active subscription.", 403);

    const { error: heartbeatError } = await client.from("devices").update({ last_heartbeat_at: nowIso, last_sync_at: nowIso }).eq("id", device.id);
    if (heartbeatError) return jsonError("The player heartbeat could not be recorded.", 500);
    await client.from("device_heartbeats").insert({ device_id: device.id, is_online: true, cache_bytes: typeof body.cacheBytes === "number" && Number.isFinite(body.cacheBytes) ? Math.min(2_000_000_000, Math.max(0, Math.floor(body.cacheBytes))) : 0, software_version: "web-1.0" });

    if (body.action === "sync") {
      const events = (Array.isArray(body.events) ? body.events : []).filter(event => event && typeof event === "object" && typeof event.audioId === "string" && typeof event.clientEventId === "string" && typeof event.status === "string" && typeof event.startedAt === "string").slice(0, 100);
      const possibleTrackIds = [...new Set(events.filter(event => !event.campaignId && !event.announcementScheduleId).map(event => event.audioId).filter(value => /^[0-9a-f-]{36}$/i.test(value)))];
      const { data: existingTracks } = possibleTrackIds.length ? await client.from("tracks").select("id").in("id", possibleTrackIds) : { data: [] };
      const trackIds = new Set((existingTracks ?? []).map(track => track.id));
      const eventRows = events.filter(event => /^[0-9a-f-]{36}$/i.test(event.clientEventId) && ["started", "completed", "skipped", "missed", "failed"].includes(event.status) && !Number.isNaN(Date.parse(event.startedAt)))
        .map(event => ({ device_id: device.id, branch_id: branch.id, track_id: !event.campaignId && !event.announcementScheduleId && trackIds.has(event.audioId) ? event.audioId : null,
          campaign_id: event.campaignId && /^[0-9a-f-]{36}$/i.test(event.campaignId) ? event.campaignId : null,
          announcement_schedule_id: event.announcementScheduleId && /^[0-9a-f-]{36}$/i.test(event.announcementScheduleId) ? event.announcementScheduleId : null,
          event_kind: event.campaignId ? "advertisement" : event.announcementScheduleId || event.eventKind === "announcement" || event.audioId === "hourly-announcement" ? "announcement" : "music",
          status: event.status, started_at: event.startedAt, completed_at: event.completedAt && !Number.isNaN(Date.parse(event.completedAt)) ? event.completedAt : null,
          recorded_offline: Boolean(event.recordedOffline), client_event_id: event.clientEventId }));
      if (eventRows.length) {
        const { error: eventError } = await client.from("playback_events").upsert(eventRows, { onConflict: "device_id,client_event_id", ignoreDuplicates: true });
        if (eventError) return jsonError("Playback events could not be synchronized.", 500);
      }
      const { error: currentError } = await client.from("devices").update({ current_track_id: trackIds.has(body.currentTrackId || "") ? body.currentTrackId : null }).eq("id", device.id);
      if (currentError) return jsonError("Current playback status could not be synchronized.", 500);
      const config = await playerConfiguration(client, device as PlayerContext, branch as BranchContext, business as BusinessContext, subscription.id, subscription.expires_at);
      return NextResponse.json({ synced: eventRows.length, ...config });
    }
    const config = await playerConfiguration(client, device as PlayerContext, branch as BranchContext, business as BusinessContext, subscription.id, subscription.expires_at);
    return NextResponse.json(config);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Player service request failed.";
    return jsonError(message, message.includes("SUPABASE_SERVICE_ROLE_KEY") ? 503 : 500);
  }
}
