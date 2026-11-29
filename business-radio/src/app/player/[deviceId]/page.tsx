"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import type { FormEvent, SyntheticEvent } from "react";
import { AudioLines, Check, ChevronDown, CircleHelp, Clock3, Info, Music2, Pause, Play, Radio, Repeat2, Shuffle, SkipBack, SkipForward, Volume2, VolumeX, Wifi, WifiOff } from "lucide-react";
import { CachedAudioAsset, CachedPlaybackEvent, cacheAudioBlob, completeLocalPlaybackEvent, deleteCachedAudioAsset, extendCachedAudioValidity, failLocalPlaybackEvent, getCachedAudioAssets, getLocalPlaybackEvents, markLocalPlaybackEventsRejected, markLocalPlaybackEventsSynced, recordMissedAnnouncement, refreshCachedAudioMetadata, skipLocalPlaybackEvent, startLocalPlaybackEvent } from "@/lib/audio-cache";
import { isSupabaseConfigured } from "@/lib/supabase/client";

type RemoteAudio = { id: string; cacheId: string; title: string; artist: string; mimeType: string | null; checksum: string | null; durationSeconds: number | null; sizeBytes: number; signedUrl: string | null; assetKind: "music" | "advertisement" | "announcement"; eventAudioId?: string; campaignId?: string; announcementScheduleId?: string; priority?: number; dailyPlayLimit?: number | null; playsToday?: number; startsAt?: string | null; endsAt?: string | null; schedule?: CachedAudioAsset["schedule"] };
type RemoteAnnouncement = { id: string; title: string; kind: "hourly" | "special" | "emergency"; language: string; voice: string; timezone: string; scheduleType: string; scheduleConfig: Record<string, unknown>; priority: number; interruptPlayback: boolean; startsAt: string | null; endsAt: string | null; cacheId: string | null };
type QueuedOverlay = { key: string; title: string; kind: "advertisement" | "announcement"; cacheId: string | null; campaignId?: string; scheduleId?: string; language?: string; voice?: string; timezone?: string; startsAt?: string | null; endsAt?: string | null; dedupeKey?: string; interrupt: boolean; priority: number };

function safeStorageGet(key: string) {
  try { return typeof window === "undefined" ? null : window.localStorage.getItem(key); } catch { return null; }
}
function safeStorageSet(key: string, value: string) {
  try { if (typeof window === "undefined") return false; window.localStorage.setItem(key, value); return true; } catch { return false; }
}
function safeStorageRemove(key: string) {
  try { if (typeof window !== "undefined") window.localStorage.removeItem(key); } catch { /* Storage can be blocked or full. */ }
}

async function hydrateRemoteAudio(row: RemoteAudio, validUntil: string | undefined, cached: CachedAudioAsset[] = []) {
  if (!row.signedUrl || !row.checksum || !row.mimeType) return null;
  const existing = cached.find(asset => asset.id === row.cacheId);
  const validDate = row.endsAt && validUntil ? new Date(Math.min(Date.parse(row.endsAt), Date.parse(validUntil))).toISOString() : validUntil;
  const metadata = { id: row.cacheId, title: row.title, artist: row.artist, fileName: `${row.title}.${row.mimeType.split("/")[1]?.replace(/[^a-z0-9]/gi, "") || "audio"}`, mimeType: row.mimeType, durationSeconds: row.durationSeconds, validUntil: validDate, checksum: row.checksum, assetKind: row.assetKind, eventAudioId: row.eventAudioId, campaignId: row.campaignId, announcementScheduleId: row.announcementScheduleId, priority: row.priority, dailyPlayLimit: row.dailyPlayLimit, playsToday: row.playsToday, startsAt: row.startsAt, endsAt: row.endsAt, schedule: row.schedule };
  if (existing && existing.checksum.toLowerCase() === row.checksum.toLowerCase()) return refreshCachedAudioMetadata(existing, metadata);
  const response = await fetch(row.signedUrl);
  if (!response.ok) return null;
  const audio = await response.blob();
  return cacheAudioBlob({ ...metadata, audio });
}

const MAX_OFFLINE_CACHE_BYTES = 250 * 1024 * 1024;

async function cachePrioritizedAudio(rows: RemoteAudio[], validUntil: string | undefined, cached: CachedAudioAsset[]) {
  const byId = new Map(cached.map(asset => [asset.id, asset]));
  const selected: RemoteAudio[] = [];
  let budget = 0;
  for (const row of rows) {
    const existing = byId.get(row.cacheId);
    const reusable = existing && existing.checksum.toLowerCase() === (row.checksum || "").toLowerCase();
    const bytes = reusable ? existing.size : Math.max(0, Number(row.sizeBytes) || 0);
    if (bytes <= 0 || budget + bytes > MAX_OFFLINE_CACHE_BYTES) continue;
    budget += bytes;
    selected.push(row);
  }
  const assets = await Promise.all(selected.map(row => hydrateRemoteAudio(row, validUntil, cached)));
  return assets.filter((asset): asset is CachedAudioAsset => Boolean(asset));
}

const demoTracks = [
  { title: "Golden Hour", artist: "JVKE", album: "this is what ____ feels like", duration: "3:29" },
  { title: "Put Your Records On", artist: "Corinne Bailey Rae", album: "Corinne Bailey Rae", duration: "3:35" },
  { title: "Sunset Lover", artist: "Petit Biscuit", album: "Presence", duration: "3:57" },
  { title: "Manike Mage Hithe", artist: "Yohani", album: "Single", duration: "3:15" },
];

function formatTime(value: number) {
  return `${Math.floor(value / 60)}:${String(Math.floor(value % 60)).padStart(2, "0")}`;
}

function durationOf(value: string) {
  const [minutes, seconds] = value.split(":").map(Number);
  return minutes * 60 + seconds;
}

export default function AudioPlayer() {
  const { deviceId } = useParams<{ deviceId: string }>();
  const [playing, setPlaying] = useState(false);
  const [trackIndex, setTrackIndex] = useState(0);
  const [online, setOnline] = useState(true);
  const [showFullQueue, setShowFullQueue] = useState(false);
  const [volume, setVolume] = useState(72);
  const [seconds, setSeconds] = useState(0);
  const [pending, setPending] = useState(false);
  const [hourlyPending, setHourlyPending] = useState(false);
  const [clock, setClock] = useState("");
  const [audioAssets, setAudioAssets] = useState<CachedAudioAsset[]>([]);
  const [advertisements, setAdvertisements] = useState<CachedAudioAsset[]>([]);
  const [announcementSchedules, setAnnouncementSchedules] = useState<RemoteAnnouncement[]>([]);
  const [currentOverlay, setCurrentOverlay] = useState<QueuedOverlay | null>(null);
  const [overlayPlaying, setOverlayPlaying] = useState(false);
  const [businessLabel, setBusinessLabel] = useState("Business Radio preview");
  const [branchLabel, setBranchLabel] = useState("No branch connected");
  const [activePlaylistName, setActivePlaylistName] = useState("No playlist assigned");
  const [branchTimezone, setBranchTimezone] = useState("Asia/Colombo");
  const [announcementBehavior, setAnnouncementBehavior] = useState<"song_boundary"|"interrupt">("song_boundary");
  const [shuffleEnabled, setShuffleEnabled] = useState(false);
  const [repeatMode, setRepeatMode] = useState<"off" | "playlist" | "track">("off");
  const [crossfadeSeconds, setCrossfadeSeconds] = useState(0);
  const [heartbeatIntervalSeconds, setHeartbeatIntervalSeconds] = useState(60);
  const [playbackIteration, setPlaybackIteration] = useState(0);
  const [credentialInput, setCredentialInput] = useState("");
  const [credentialRequired, setCredentialRequired] = useState(false);
  const [credentialError, setCredentialError] = useState("");
  const [credentialEpoch, setCredentialEpoch] = useState(0);
  const [savedEventCount, setSavedEventCount] = useState(0);
  const [rejectedEvents, setRejectedEvents] = useState<CachedPlaybackEvent[]>([]);
  const [showSyncIssues, setShowSyncIssues] = useState(false);
  const audioRef = useRef<HTMLAudioElement>(null);
  const overlayAudioRef = useRef<HTMLAudioElement>(null);
  const speechUtteranceRef = useRef<SpeechSynthesisUtterance | null>(null);
  const hourlyPendingRef = useRef(false);
  const pendingOverlaysRef = useRef<QueuedOverlay[]>([]);
  const songCountRef = useRef(0);
  const lastAdTimeRef = useRef<Record<string, number>>({});
  const currentOverlayEventRef = useRef<string | null>(null);
  const currentOverlayRef = useRef(currentOverlay);
  currentOverlayRef.current = currentOverlay;
  const currentTrackIdRef = useRef<string | null>(null);
  const scheduledOverlayKeysRef = useRef(new Set<string>());
  const playbackEventRef = useRef<string | null>(null);
  const eventTrackRef = useRef<string | null>(null);
  const trackOutcomeRef = useRef<Record<string, "completed" | "skipped" | "failed">>({});
  const shuffleTouchedRef = useRef(false);
  const repeatTouchedRef = useRef(false);
  const volumeTouchedRef = useRef(false);
  const sourceMusicOrderRef = useRef<CachedAudioAsset[]>([]);
  const audioAssetsRef = useRef(audioAssets);
  audioAssetsRef.current = audioAssets;
  const advertisementsRef = useRef(advertisements);
  advertisementsRef.current = advertisements;
  const localTrack = audioAssets.length ? audioAssets[trackIndex % audioAssets.length] : null;
  currentTrackIdRef.current = localTrack?.eventAudioId || localTrack?.id || null;
  const sampleTrack = demoTracks[trackIndex % demoTracks.length];
  const noLiveTrack = isSupabaseConfigured() && deviceId !== "demo-device" && !localTrack;
  const track = localTrack ? {
    title: localTrack.title,
    artist: localTrack.artist,
    album: localTrack.fileName,
    duration: localTrack.durationSeconds == null ? "—" : formatTime(localTrack.durationSeconds),
  } : noLiveTrack ? { title: "No music assigned", artist: "Ask your administrator to assign a playlist.", album: "Playback is paused", duration: "0:00" } : sampleTrack;
  const displayedTrack = currentOverlay ? { title: currentOverlay.title, artist: currentOverlay.kind === "advertisement" ? "Sponsored audio" : "Business Radio announcement", album: currentOverlay.kind === "advertisement" ? "Central advertising campaign" : "Scheduled announcement" } : track;
  const duration = localTrack?.durationSeconds ?? (noLiveTrack ? 0 : durationOf(sampleTrack.duration));
  const refreshPlaybackRecords = useCallback(async () => {
    const events = await getLocalPlaybackEvents().catch(() => []);
    const localEvents = events.filter(event => event.deviceId === (deviceId || "demo-device"));
    setSavedEventCount(localEvents.filter(event => !event.syncedAt && !event.syncError).length);
    setRejectedEvents(localEvents.filter(event => Boolean(event.syncError)));
  }, [deviceId]);

  useEffect(() => {
    void refreshPlaybackRecords();
    const onOnline = () => setOnline(true);
    const onOffline = () => setOnline(false);
    setOnline(navigator.onLine);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => { window.removeEventListener("online", onOnline); window.removeEventListener("offline", onOffline); };
  }, [refreshPlaybackRecords]);
  useEffect(() => {
    let current = true;
    const cachedPlaylistKey = `business-radio-playlist:${deviceId || "demo-device"}`;
    const cachedAnnouncementKey = `business-radio-announcements:${deviceId || "demo-device"}`;
    const cachedScheduleKey = `business-radio-schedules:${deviceId || "demo-device"}`;
    const cachedPlayerConfigKey = `business-radio-config:${deviceId || "demo-device"}`;
    const load = async () => {
      const cached = await getCachedAudioAssets().catch(() => []);
      const paired = isSupabaseConfigured() && Boolean(deviceId) && deviceId !== "demo-device";
      const allowedCached = paired ? cached.filter(asset => Boolean(asset.validUntil && Date.parse(asset.validUntil) > Date.now()) && asset.id.startsWith(`${deviceId}:`)) : cached;
      if (paired) void Promise.all(cached.filter(asset => asset.id.startsWith(`${deviceId}:`) && !allowedCached.some(valid => valid.id === asset.id)).map(asset => deleteCachedAudioAsset(asset.id).catch(() => {})));
      const restoreCachedPlaylist = () => {
        try {
          const ids = JSON.parse(safeStorageGet(cachedPlaylistKey) || "[]") as string[];
          const music = allowedCached.filter(asset => !asset.assetKind || asset.assetKind === "music");
          const byId = new Map(music.map(asset => [asset.id, asset]));
          const ordered = ids.map(id => byId.get(id)).filter((asset): asset is CachedAudioAsset => Boolean(asset));
          if (current) {
            setAudioAssets(ordered.length ? ordered : music);
            setAdvertisements(allowedCached.filter(asset => asset.assetKind === "advertisement"));
            setAnnouncementSchedules(JSON.parse(safeStorageGet(cachedScheduleKey) || "[]") as RemoteAnnouncement[]);
            const savedConfig = JSON.parse(safeStorageGet(cachedPlayerConfigKey) || "null") as { business?: string; branch?: string; timezone?: string; playlist?: string | null; volume?: number; announcementBehavior?: string; shuffleEnabled?: boolean; repeatMode?: string; crossfadeSeconds?: number; heartbeatIntervalSeconds?: number } | null;
          if(savedConfig){setBusinessLabel(savedConfig.business||"Business Radio");setBranchLabel(savedConfig.branch||"Branch");setBranchTimezone(savedConfig.timezone||"Asia/Colombo");setActivePlaylistName(savedConfig.playlist||"No playlist assigned");if(!volumeTouchedRef.current)setVolume(savedConfig.volume??70);setAnnouncementBehavior(savedConfig.announcementBehavior==="interrupt"?"interrupt":"song_boundary");if(!shuffleTouchedRef.current)setShuffleEnabled(Boolean(savedConfig.shuffleEnabled));if(!repeatTouchedRef.current)setRepeatMode(savedConfig.repeatMode==="playlist"||savedConfig.repeatMode==="track"?savedConfig.repeatMode:"off");setCrossfadeSeconds(Math.max(0,Number(savedConfig.crossfadeSeconds)||0));setHeartbeatIntervalSeconds(Math.min(600,Math.max(15,Number(savedConfig.heartbeatIntervalSeconds)||60)));}
          }
        } catch { if (current) setAudioAssets(allowedCached.filter(asset => !asset.assetKind || asset.assetKind === "music")); }
      };
      if (!paired) { if (current) { setAudioAssets(cached.filter(asset => !asset.assetKind || asset.assetKind === "music")); setAdvertisements([]); } return; }
      const credential = safeStorageGet(`business-radio-device-token:${deviceId}`);
      if (!credential) {
        restoreCachedPlaylist();
        if (navigator.onLine && current) { setCredentialRequired(true); setCredentialError("Enter this player's pairing credential to connect it."); }
        return;
      }
      try {
        const response = await fetch(`/api/player/${encodeURIComponent(deviceId)}/session`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ credential, action: "config", cacheBytes: cached.filter(asset => asset.id.startsWith(`${deviceId}:`)).reduce((sum, asset) => sum + asset.size, 0) }) });
        const config = await response.json() as { error?: string; device?: { name: string }; business?: string; branch?: string; timezone?: string; playlist?: string | null; volume?: number; shuffleEnabled?: boolean; repeatMode?: string; crossfadeSeconds?: number; heartbeatIntervalSeconds?: number; announcementBehavior?: string; offlineValidUntil?: string; tracks?: Array<{ id: string; title: string; artist: string; mimeType: string; checksum: string; durationSeconds: number | null; sizeBytes: number; signedUrl: string }>; advertisements?: Array<{ id: string; campaignId: string; title: string; advertiser: string; artist: string; mimeType: string; checksum: string; durationSeconds: number | null; sizeBytes: number; signedUrl: string; startsAt: string; endsAt: string; priority: number; dailyPlayLimit: number | null; playsToday: number; schedule: NonNullable<CachedAudioAsset["schedule"]> }>; announcements?: Array<Omit<RemoteAnnouncement, "cacheId"> & { assetId: string | null; artist: string; mimeType: string | null; checksum: string | null; durationSeconds: number | null; sizeBytes: number; signedUrl: string | null }> };
        if (!response.ok) {
          if (current) { setAudioAssets([]); setAdvertisements([]); setAnnouncementSchedules([]); setPlaying(false); setCredentialError(config.error || "This device is not authorized."); setCredentialRequired(true); }
          return;
        }
        if (current) {
          setCredentialRequired(false); setCredentialError(""); setBusinessLabel(config.business || "Business Radio"); setBranchLabel(config.branch || "Branch");
          setBranchTimezone(config.timezone || "Asia/Colombo"); setActivePlaylistName(config.playlist || "No playlist assigned"); if (!volumeTouchedRef.current) setVolume(config.volume ?? 70); setAnnouncementBehavior(config.announcementBehavior === "interrupt" ? "interrupt" : "song_boundary");
          if (!shuffleTouchedRef.current) setShuffleEnabled(Boolean(config.shuffleEnabled));
          if (!repeatTouchedRef.current) setRepeatMode(config.repeatMode === "playlist" || config.repeatMode === "track" ? config.repeatMode : "off");
          setCrossfadeSeconds(Math.max(0, Number(config.crossfadeSeconds) || 0));
          setHeartbeatIntervalSeconds(Math.min(600, Math.max(15, Number(config.heartbeatIntervalSeconds) || 60)));
          safeStorageSet(cachedPlayerConfigKey,JSON.stringify({business:config.business,branch:config.branch,timezone:config.timezone,playlist:config.playlist,volume:config.volume,announcementBehavior:config.announcementBehavior,shuffleEnabled:config.shuffleEnabled,repeatMode:config.repeatMode,crossfadeSeconds:config.crossfadeSeconds,heartbeatIntervalSeconds:config.heartbeatIntervalSeconds}));
        }
        const remoteMusic: RemoteAudio[] = (config.tracks ?? []).map(row => ({ ...row, cacheId: `${deviceId}:music:${row.id}`, eventAudioId: row.id, assetKind: "music" }));
        const remoteAds: RemoteAudio[] = (config.advertisements ?? []).map(row => ({ ...row, cacheId: `${deviceId}:advertisement:${row.campaignId}`, assetKind: "advertisement" }));
        const remoteAnnouncements = (config.announcements ?? []).map(row => ({ ...row, cacheId: row.assetId ? `announcement:${row.id}` : null }));
        const remoteAnnouncementAudio: RemoteAudio[] = remoteAnnouncements.flatMap(row => row.assetId && row.signedUrl && row.checksum && row.mimeType ? [{ id: row.id, cacheId: `${deviceId}:announcement:${row.id}`, title: row.title, artist: row.artist, mimeType: row.mimeType, checksum: row.checksum, durationSeconds: row.durationSeconds, sizeBytes: row.sizeBytes, signedUrl: row.signedUrl, assetKind: "announcement", announcementScheduleId: row.id, priority: row.priority, startsAt: row.startsAt, endsAt: row.endsAt }] : []);
        const remoteRows = [...remoteMusic, ...remoteAds, ...remoteAnnouncementAudio];
        const activeCacheIds = new Set(remoteRows.map(row => row.cacheId));
        await Promise.all(cached.filter(asset => asset.id.startsWith(`${deviceId}:`) && !activeCacheIds.has(asset.id)).map(asset => deleteCachedAudioAsset(asset.id).catch(() => {})));
        const refreshedCache = await cachePrioritizedAudio(remoteRows, config.offlineValidUntil, allowedCached.filter(asset => activeCacheIds.has(asset.id)));
        const retainedCacheIds = new Set(refreshedCache.map(asset => asset.id));
        await Promise.all(cached.filter(asset => asset.id.startsWith(`${deviceId}:`) && activeCacheIds.has(asset.id) && !retainedCacheIds.has(asset.id)).map(asset => deleteCachedAudioAsset(asset.id).catch(() => {})));
        let ordered = refreshedCache.filter(asset => asset.assetKind === "music");
        sourceMusicOrderRef.current = [...ordered];
        const shouldShuffle = shuffleTouchedRef.current ? shuffleEnabled : Boolean(config.shuffleEnabled);
        if (shouldShuffle && ordered.length > 1) {
          const byId = new Map(ordered.map(asset => [asset.id, asset]));
          let savedIds: string[] = [];
          try { savedIds = JSON.parse(safeStorageGet(cachedPlaylistKey) || "[]") as string[]; } catch { /* Make a new shuffled order below. */ }
          if (savedIds.length === ordered.length && savedIds.every(id => byId.has(id))) ordered = savedIds.map(id => byId.get(id)!);
          else {
            ordered = [...ordered];
            for (let index = ordered.length - 1; index > 0; index -= 1) {
              const target = Math.floor(Math.random() * (index + 1));
              [ordered[index], ordered[target]] = [ordered[target], ordered[index]];
            }
          }
        }
        const adCache = refreshedCache.filter(asset => asset.assetKind === "advertisement");
        const announcementCache = refreshedCache.filter(asset => asset.assetKind === "announcement");
        if (current) {
          setAudioAssets(ordered);
          setAdvertisements(adCache);
          const cacheBySchedule = new Map(announcementCache.map(asset => [asset.announcementScheduleId, asset.id]));
          const schedules = remoteAnnouncements.map(row => ({ ...row, cacheId: row.cacheId ? cacheBySchedule.get(row.id) || null : null }));
          setAnnouncementSchedules(schedules);
          safeStorageSet(cachedPlaylistKey, JSON.stringify(ordered.map(asset => asset.id)));
          safeStorageSet(cachedAnnouncementKey, JSON.stringify(announcementCache.map(asset => asset.id)));
          safeStorageSet(cachedScheduleKey, JSON.stringify(schedules));
        }
      } catch (error) {
        if (current) { restoreCachedPlaylist(); setCredentialError(error instanceof Error ? error.message : "Could not connect to the player service."); }
      }
    };
    void load();
    return () => { current = false; };
  }, [deviceId, credentialEpoch]);
  useEffect(() => {
    if (!isSupabaseConfigured() || !deviceId || deviceId === "demo-device") return;
    const timer = window.setInterval(() => {
      setAudioAssets(current => {
        const valid = current.filter(asset => Boolean(asset.validUntil && Date.parse(asset.validUntil) > Date.now()));
        if (valid.length !== current.length) setPlaying(false);
        return valid;
      });
      setAdvertisements(current => current.filter(asset => Boolean(asset.validUntil && Date.parse(asset.validUntil) > Date.now())));
      if (currentOverlay) void getCachedAudioAssets().then(cached => {
        if (currentOverlayRef.current?.key !== currentOverlay.key) return;
        const expiredBySchedule = Boolean(currentOverlay.endsAt && Date.parse(currentOverlay.endsAt) <= Date.now());
        const cachedAudio = currentOverlay.cacheId ? cached.find(asset => asset.id === currentOverlay.cacheId) : null;
        const expiredByAuthorization = Boolean(currentOverlay.cacheId && (!cachedAudio || (isSupabaseConfigured() && (!cachedAudio.validUntil || Date.parse(cachedAudio.validUntil) <= Date.now()))));
        if (!expiredBySchedule && !expiredByAuthorization) return;
        if (currentOverlayEventRef.current) void failLocalPlaybackEvent(currentOverlayEventRef.current).catch(() => {});
        if (currentOverlay.dedupeKey) { scheduledOverlayKeysRef.current.delete(currentOverlay.dedupeKey); safeStorageRemove(currentOverlay.dedupeKey); }
        currentOverlayEventRef.current = null;
        const next = pendingOverlaysRef.current.sort((a, b) => b.priority - a.priority)[0];
        if (next) { pendingOverlaysRef.current = pendingOverlaysRef.current.filter(item => item.key !== next.key); setCurrentOverlay(next); }
        else { setCurrentOverlay(null); setPlaying(true); }
        setOverlayPlaying(false);
      }).catch(() => {});
    }, 15000);
    return () => window.clearInterval(timer);
  }, [deviceId, currentOverlay]);
  useEffect(() => {
    if (!isSupabaseConfigured() || !deviceId || deviceId === "demo-device" || !online || !navigator.onLine) return;
    const timer = window.setInterval(() => setCredentialEpoch(value => value + 1), 15 * 60 * 1000);
    return () => window.clearInterval(timer);
  }, [deviceId, online]);
  useEffect(() => {
    if (!isSupabaseConfigured() || !deviceId || deviceId === "demo-device" || !online || !navigator.onLine) return;
    const credential = safeStorageGet(`business-radio-device-token:${deviceId}`);
    if (!credential) return;
    let current = true;
    const syncEvents = async () => {
      const events = (await getLocalPlaybackEvents().catch(() => [])).filter(event => event.deviceId === deviceId && !event.syncedAt && !event.syncError && event.status !== "started");
      if (!current) return;
      try {
        const cacheAssets = (await getCachedAudioAssets()).filter(asset => asset.id.startsWith(`${deviceId}:`));
        let offlineValidUntil: string | undefined;
        for (let offset = 0; offset < events.length; offset += 100) {
          const batch = events.slice(offset, offset + 100);
          const response = await fetch(`/api/player/${encodeURIComponent(deviceId)}/session`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ credential, action: "sync", events: batch, currentTrackId: currentTrackIdRef.current, cacheBytes: cacheAssets.reduce((sum, asset) => sum + asset.size, 0) }) });
          if (response.status === 401 || response.status === 403) {
            const result = await response.json() as { error?: string };
            if (current) { setAudioAssets([]); setAdvertisements([]); setPlaying(false); setCredentialError(result.error || "Device authorization expired."); setCredentialRequired(true); }
            return;
          }
          if (!response.ok) return;
          const syncResult = await response.json() as { acceptedEventIds?: string[]; rejectedEvents?: Array<{ clientEventId: string; reason: string }>; offlineValidUntil?: string };
          if (syncResult.acceptedEventIds?.length) await markLocalPlaybackEventsSynced(syncResult.acceptedEventIds);
          if (syncResult.rejectedEvents?.length) await markLocalPlaybackEventsRejected(syncResult.rejectedEvents);
          offlineValidUntil = syncResult.offlineValidUntil || offlineValidUntil;
        }
        if (!events.length) return;
        const syncResult = { offlineValidUntil };
        if (syncResult.offlineValidUntil) {
          const cachedForDevice = (await getCachedAudioAssets()).filter(asset => asset.id.startsWith(`${deviceId}:`));
          if (cachedForDevice.some(asset => asset.validUntil !== syncResult.offlineValidUntil)) {
            const groups = new Map<string, string[]>();
            for (const asset of cachedForDevice) {
              const validity = asset.endsAt ? new Date(Math.min(Date.parse(asset.endsAt), Date.parse(syncResult.offlineValidUntil))).toISOString() : syncResult.offlineValidUntil;
              groups.set(validity, [...(groups.get(validity) || []), asset.id]);
            }
            await Promise.all([...groups].map(([validity, ids]) => extendCachedAudioValidity(ids, validity)));
            if (current) {
              setAudioAssets(current => current.map(asset => ({ ...asset, validUntil: syncResult.offlineValidUntil })));
              setAdvertisements(current => current.map(asset => ({ ...asset, validUntil: asset.endsAt ? new Date(Math.min(Date.parse(asset.endsAt), Date.parse(syncResult.offlineValidUntil!))).toISOString() : syncResult.offlineValidUntil })));
            }
          }
        }
        if (current) await refreshPlaybackRecords();
      } catch { /* Retry queued events on the next interval. */ }
    };
    void syncEvents();
    const timer = window.setInterval(() => void syncEvents(), heartbeatIntervalSeconds * 1000);
    return () => { current = false; window.clearInterval(timer); };
  }, [deviceId, online, credentialEpoch, heartbeatIntervalSeconds, refreshPlaybackRecords]);
  useEffect(() => { hourlyPendingRef.current = hourlyPending; }, [hourlyPending]);

  const advanceTrack = useCallback((completed = false, repeatCurrent = false) => {
    if (localTrack?.id) trackOutcomeRef.current[localTrack.id] = completed ? "completed" : "skipped";
    if (playbackEventRef.current) void (completed ? completeLocalPlaybackEvent(playbackEventRef.current) : skipLocalPlaybackEvent(playbackEventRef.current)).then(refreshPlaybackRecords).catch(() => {});
    playbackEventRef.current = null;
    eventTrackRef.current = null;
    if (completed) {
      songCountRef.current += 1;
      safeStorageSet(`business-radio-song-count:${deviceId || "demo-device"}`, String(songCountRef.current));
    }
    const length = Math.max(1, audioAssets.length || demoTracks.length);
    if (repeatCurrent) setPlaybackIteration(value => value + 1);
    else if (completed && repeatMode === "off" && trackIndex + 1 >= length) setPlaying(false);
    else setTrackIndex(index => (index + 1) % length);
    setSeconds(0);
  }, [audioAssets.length, deviceId, localTrack?.id, repeatMode, trackIndex, refreshPlaybackRecords]);

  const failTrack = useCallback(() => {
    const failedTrackId = localTrack?.id;
    if (!failedTrackId) return;
    trackOutcomeRef.current[failedTrackId] = "failed";
    if (playbackEventRef.current) void failLocalPlaybackEvent(playbackEventRef.current).then(refreshPlaybackRecords).catch(() => {});
    playbackEventRef.current = null;
    eventTrackRef.current = null;
    const remaining = audioAssetsRef.current.filter(asset => asset.id !== failedTrackId);
    audioAssetsRef.current = remaining;
    sourceMusicOrderRef.current = sourceMusicOrderRef.current.filter(asset => asset.id !== failedTrackId);
    void deleteCachedAudioAsset(failedTrackId).catch(() => {});
    setAudioAssets(remaining);
    setTrackIndex(index => remaining.length ? index % remaining.length : 0);
    setSeconds(0);
    if (!remaining.length) setPlaying(false);
  }, [localTrack?.id, refreshPlaybackRecords]);

  useEffect(() => {
    if (!playing || !localTrack || eventTrackRef.current === localTrack.id) return;
    delete trackOutcomeRef.current[localTrack.id];
    eventTrackRef.current = localTrack.id;
    let cancelled = false;
    let outcomeAtCleanup: "completed" | "skipped" | "failed" | undefined;
    void startLocalPlaybackEvent({
      deviceId: deviceId || "demo-device",
      audioId: localTrack.eventAudioId || localTrack.id,
      title: localTrack.title,
      recordedOffline: !online || !navigator.onLine,
      eventKind: "music",
    }).then(eventId => {
      if (cancelled) {
        const outcome = outcomeAtCleanup || trackOutcomeRef.current[localTrack.id];
        if (outcome === "completed") void completeLocalPlaybackEvent(eventId);
        else if (outcome === "failed") void failLocalPlaybackEvent(eventId);
        else void skipLocalPlaybackEvent(eventId);
      }
    else { playbackEventRef.current = eventId; void refreshPlaybackRecords(); }
    }).catch(() => {});
    return () => { outcomeAtCleanup = trackOutcomeRef.current[localTrack.id]; cancelled = true; };
  }, [playing, localTrack?.id, playbackIteration, online, deviceId, refreshPlaybackRecords]);

  const finishTrack = useCallback(() => {
    const queued = pendingOverlaysRef.current.sort((a, b) => b.priority - a.priority)[0];
    if (queued) {
      pendingOverlaysRef.current = pendingOverlaysRef.current.filter(item => item.key !== queued.key);
      setPending(pendingOverlaysRef.current.some(item => item.kind === "advertisement"));
      advanceTrack(true);
      setCurrentOverlay(queued);
      setPlaying(false);
      hourlyPendingRef.current = false;
      setHourlyPending(false);
      return;
    }
    if (!hourlyPendingRef.current) {
      setPending(false);
      advanceTrack(true, repeatMode === "track");
      return;
    }
    hourlyPendingRef.current = false;
    setHourlyPending(false);
    setPending(false);
    advanceTrack(true);
    setPlaying(false);
    setCurrentOverlay({ key: `hourly:${Date.now()}`, title: "Hourly time announcement", kind: "announcement", cacheId: null, language: "en-LK", interrupt: false, priority: 300 });
  }, [advanceTrack, repeatMode]);

  useEffect(() => {
    const audio = overlayAudioRef.current;
    if (!currentOverlay || !audio) { if (audio) { audio.pause(); audio.removeAttribute("src"); } setOverlayPlaying(false); return; }
    let cancelled = false; let objectUrl = ""; let eventId: string | null = null; let completed = false;
    setPlaying(false);
    const finish = async (success: boolean) => {
      if (completed || cancelled) return; completed = true;
      if (eventId) { if (success) await completeLocalPlaybackEvent(eventId).catch(()=>{}); else await failLocalPlaybackEvent(eventId).catch(()=>{}); }
        if (currentOverlay.dedupeKey) {
          scheduledOverlayKeysRef.current.delete(currentOverlay.dedupeKey);
          if (success) safeStorageSet(currentOverlay.dedupeKey, "1");
          else safeStorageRemove(currentOverlay.dedupeKey);
        }
      speechUtteranceRef.current=null;
      if (currentOverlay.kind === "advertisement" && currentOverlay.campaignId && success) {
        const date = new Intl.DateTimeFormat("en-CA",{timeZone:branchTimezone,year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date()); const key=`business-radio-ad-local:${deviceId}:${currentOverlay.campaignId}:${date}`; safeStorageSet(key,String(Number(safeStorageGet(key)||"0")+1)); safeStorageSet(`business-radio-last-ad:${deviceId}`,currentOverlay.campaignId);
      }
      if (cancelled) return;
      setOverlayPlaying(false); currentOverlayEventRef.current=null;
      const next=pendingOverlaysRef.current.sort((a,b)=>b.priority-a.priority)[0];
      if(next){pendingOverlaysRef.current=pendingOverlaysRef.current.filter(item=>item.key!==next.key);setCurrentOverlay(next);}
      else { setCurrentOverlay(null); setPlaying(true); }
      void refreshPlaybackRecords();
    };
    void (async()=>{
      let cached: CachedAudioAsset | undefined;
      if(currentOverlay.cacheId){cached=(await getCachedAudioAssets().catch(()=>[])).find(asset=>asset.id===currentOverlay.cacheId&&(!isSupabaseConfigured()||Boolean(asset.validUntil&&Date.parse(asset.validUntil)>Date.now())));}
      if(currentOverlay.cacheId&&!cached){ await finish(false); return; }
      eventId=await startLocalPlaybackEvent({deviceId:deviceId||"demo-device",audioId:currentOverlay.campaignId||currentOverlay.scheduleId||"hourly-announcement",title:currentOverlay.title,recordedOffline:!online||!navigator.onLine,eventKind:currentOverlay.kind,campaignId:currentOverlay.campaignId||null,announcementScheduleId:currentOverlay.scheduleId||null}).catch(()=>null);
      currentOverlayEventRef.current=eventId;
      if(cancelled){if(eventId)await skipLocalPlaybackEvent(eventId).catch(()=>{});return;}
      if(cached){ objectUrl=URL.createObjectURL(cached.audio);audio.src=objectUrl;audio.volume=volume/100;audio.onended=()=>void finish(true);audio.onerror=()=>void finish(false);audio.load();setOverlayPlaying(true);void audio.play().catch(()=>void finish(false));return; }
      if(currentOverlay.kind==="announcement"&&typeof window!=="undefined"&&"speechSynthesis" in window){
        const hour=Number(new Intl.DateTimeFormat("en-GB",{timeZone:currentOverlay.timezone||branchTimezone,hour:"2-digit",hour12:false}).format(new Date()));const words=["twelve","one","two","three","four","five","six","seven","eight","nine","ten","eleven","twelve"];
        const spoken=hour===0?"twelve o'clock midnight":hour===12?"twelve o'clock noon":`${words[hour%12]} o'clock ${hour<12?"in the morning":hour<17?"in the afternoon":"in the evening"}`;
        const utterance=new SpeechSynthesisUtterance(`It is now ${spoken}.`);utterance.lang=currentOverlay.language||"en-LK";utterance.volume=volume/100;speechUtteranceRef.current=utterance;
        const voices=window.speechSynthesis.getVoices();const voice=voices.find(item=>currentOverlay.voice&&currentOverlay.voice!=="default"&&item.name===currentOverlay.voice)||voices.find(item=>item.lang.toLowerCase().startsWith(utterance.lang.slice(0,2).toLowerCase()));if(voice)utterance.voice=voice;
        utterance.onend=()=>void finish(true);utterance.onerror=()=>void finish(false);setOverlayPlaying(true);window.speechSynthesis.cancel();window.speechSynthesis.speak(utterance);return;
      }
      await finish(false);
    })();
    return()=>{cancelled=true;if(eventId&&!completed)void skipLocalPlaybackEvent(eventId).catch(()=>{});audio.pause();audio.removeAttribute("src");audio.onended=null;audio.onerror=null;if(objectUrl)URL.revokeObjectURL(objectUrl);if(typeof window!=="undefined"&&"speechSynthesis" in window)window.speechSynthesis.cancel();};
  },[currentOverlay,deviceId,branchTimezone,refreshPlaybackRecords]);

  useEffect(()=>{const audio=overlayAudioRef.current;if(!audio)return;audio.volume=volume/100;if(speechUtteranceRef.current)speechUtteranceRef.current.volume=volume/100;if(currentOverlay){if(overlayPlaying)void audio.play().catch(()=>{});else audio.pause();if(typeof window!=="undefined"&&"speechSynthesis" in window){if(overlayPlaying)window.speechSynthesis.resume();else window.speechSynthesis.pause();}}},[overlayPlaying,volume,currentOverlay?.key]);

  useEffect(() => {
    const updateClock = () => setClock(new Intl.DateTimeFormat("en-LK", { timeZone: branchTimezone, hour: "numeric", minute: "2-digit", hour12: true }).format(new Date()));
    updateClock();
    const clockTimer = window.setInterval(updateClock, 15000);
    const songCountKey = `business-radio-song-count:${deviceId || "demo-device"}`;
    if (!songCountRef.current) songCountRef.current = Number(safeStorageGet(songCountKey) || "0");
    const scheduleTimer = window.setInterval(() => { void (async () => {
      const now = new Date();
      const parts = new Intl.DateTimeFormat("en-CA", { timeZone: branchTimezone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", weekday: "short", hour12: false }).formatToParts(now);
      const getPart = (type: Intl.DateTimeFormatPartTypes) => parts.find(part => part.type === type)?.value ?? "00";
      const year = getPart("year"), month = getPart("month"), day = getPart("day"), hour = Number(getPart("hour")), minute = Number(getPart("minute"));
      const dateKey = `${year}-${month}-${day}`, hourKey = `${dateKey}-${String(hour).padStart(2, "0")}`, minuteKey = `${hourKey}-${String(minute).padStart(2, "0")}`;
      const weekday = ({ Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 } as Record<string, number>)[getPart("weekday")] ?? 0;
      const minutesNow = hour * 60 + minute;
      const withinWindow = (start: string | null, end: string | null) => {
        if (!start || !end) return true;
        const a = start.slice(0, 5), b = end.slice(0, 5), current = `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
        return a <= b ? current >= a && current <= b : current >= a || current <= b;
      };
      const slotForAnnouncement = (item: RemoteAnnouncement) => {
        const itemParts = new Intl.DateTimeFormat("en-CA", { timeZone: item.timezone || branchTimezone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", weekday: "short", hour12: false }).formatToParts(now);
        const part = (type: Intl.DateTimeFormatPartTypes) => itemParts.find(value => value.type === type)?.value ?? "00";
        const itemYear = part("year"), itemMonth = part("month"), itemDay = part("day"), itemHour = Number(part("hour")), itemMinute = Number(part("minute"));
        const itemDateKey = `${itemYear}-${itemMonth}-${itemDay}`, itemHourKey = `${itemDateKey}-${String(itemHour).padStart(2, "0")}`, itemMinuteKey = `${itemHourKey}-${String(itemMinute).padStart(2, "0")}`;
        const itemMinutes = itemHour * 60 + itemMinute;
        const itemWeekday = ({ Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 } as Record<string, number>)[part("weekday")] ?? 0;
        const config = item.scheduleConfig || {};
        const days = Array.isArray(config.weekdays) ? config.weekdays as number[] : [0, 1, 2, 3, 4, 5, 6];
        if (!days.includes(itemWeekday)) return null;
        if (item.scheduleType === "hourly") return itemMinute === Number(config.minute ?? 0) ? itemHourKey : null;
        if (item.scheduleType === "interval") { const interval = Math.max(1, Number(config.interval_minutes || 30)); return itemMinutes % interval === 0 ? `${itemDateKey}-${Math.floor(itemMinutes / interval)}` : null; }
        if (item.scheduleType === "selected_hours") { const hours = Array.isArray(config.selected_hours) ? config.selected_hours as number[] : []; return itemMinute === 0 && hours.includes(itemHour) ? itemHourKey : null; }
        if (item.scheduleType === "custom_times") { const times = Array.isArray(config.custom_times) ? config.custom_times as string[] : []; return times.includes(`${String(itemHour).padStart(2, "0")}:${String(itemMinute).padStart(2, "0")}`) ? itemMinuteKey : null; }
        return null;
      };
      const due: QueuedOverlay[] = [];
      for (const item of announcementSchedules) {
        if ((item.startsAt && new Date(item.startsAt) > now) || (item.endsAt && new Date(item.endsAt) <= now)) continue;
        const slot = slotForAnnouncement(item); if (!slot) continue;
        const dedupeKey = `business-radio-announcement-slot:${deviceId}:${item.id}:${slot}`;
        if (safeStorageGet(dedupeKey) || scheduledOverlayKeysRef.current.has(dedupeKey)) continue;
        scheduledOverlayKeysRef.current.add(dedupeKey);
        const canGenerateHourlySpeechOffline = item.kind === "hourly" && item.language === "en" && "speechSynthesis" in window;
        if ((!online || !navigator.onLine) && !item.cacheId && !canGenerateHourlySpeechOffline) {
          await recordMissedAnnouncement(deviceId || "demo-device", item.id, item.title).catch(() => {});
          void refreshPlaybackRecords();
          scheduledOverlayKeysRef.current.delete(dedupeKey);
          safeStorageSet(dedupeKey, "1");
          continue;
        }
        if (item.kind !== "hourly" && !item.cacheId) {
          await recordMissedAnnouncement(deviceId || "demo-device", item.id, item.title).catch(() => {});
          scheduledOverlayKeysRef.current.delete(dedupeKey);
          safeStorageSet(dedupeKey, "1");
          continue;
        }
        if (item.kind === "hourly" && item.language !== "en" && !item.cacheId) {
          await recordMissedAnnouncement(deviceId || "demo-device", item.id, item.title).catch(() => {});
          scheduledOverlayKeysRef.current.delete(dedupeKey);
          safeStorageSet(dedupeKey, "1");
          continue;
        }
      due.push({ key: `announcement:${item.id}:${slot}`, title: item.title, kind: "announcement", cacheId: item.cacheId, scheduleId: item.id, language: item.language === "en" ? "en-LK" : item.language, voice:item.voice, timezone:item.timezone, startsAt:item.startsAt, endsAt:item.endsAt, dedupeKey, interrupt: item.interruptPlayback || announcementBehavior === "interrupt", priority: item.priority + (item.kind === "emergency" ? 1000 : item.kind === "special" ? 500 : 300) });
      }
      const eligibleAds = advertisements.filter(asset => asset.campaignId && asset.validUntil && Date.parse(asset.validUntil) > Date.now() && (!asset.schedule?.weekdays || asset.schedule.weekdays.includes(weekday)) && withinWindow(asset.schedule?.operatingStart || null, asset.schedule?.operatingEnd || null));
      const dueAds: Array<{ asset: CachedAudioAsset; dedupeKey: string }> = [];
      for (const asset of eligibleAds) {
        const schedule = asset.schedule; if (!schedule) continue;
        if (asset.startsAt && Date.now() < Date.parse(asset.startsAt)) continue;
        const localPlays = Number(safeStorageGet(`business-radio-ad-local:${deviceId}:${asset.campaignId}:${dateKey}`) || "0");
        if (asset.dailyPlayLimit != null && (asset.playsToday || 0) + localPlays >= asset.dailyPlayLimit) continue;
        let slot: string | null = null;
        if (schedule.type === "after_songs") { const interval = Math.max(1, schedule.interval || 1); if (songCountRef.current > 0 && songCountRef.current % interval === 0) slot = `songs-${songCountRef.current}`; }
        else if (schedule.type === "after_minutes") {
          const interval = Math.max(1, schedule.interval || 1), timeKey = `business-radio-ad-last-time:${deviceId}:${asset.campaignId}`;
          let last = lastAdTimeRef.current[asset.campaignId!] || Number(safeStorageGet(timeKey) || "0");
          if (!last) { last = Date.now(); lastAdTimeRef.current[asset.campaignId!] = last; safeStorageSet(timeKey, String(last)); }
          else if (Date.now() - last >= interval * 60000) slot = `minutes-${dateKey}-${Math.floor(minutesNow / interval)}`;
        } else if (schedule.type === "fixed_time" && schedule.time?.slice(0, 5) === `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`) slot = `fixed-${minuteKey}`;
        if (!slot) continue;
        const dedupeKey = `business-radio-ad-slot:${deviceId}:${asset.campaignId}:${slot}`;
        if (safeStorageGet(dedupeKey) || scheduledOverlayKeysRef.current.has(dedupeKey)) continue;
        dueAds.push({ asset, dedupeKey });
      }
      const lastCampaign = safeStorageGet(`business-radio-last-ad:${deviceId}`);
      const choices = dueAds.length > 1 ? dueAds.filter(item => item.asset.campaignId !== lastCampaign) : dueAds;
      choices.sort((a, b) => (b.asset.priority || 0) - (a.asset.priority || 0));
      if (choices[0]) {
        const { asset: scheduled, dedupeKey } = choices[0];
        scheduledOverlayKeysRef.current.add(dedupeKey);
        due.push({ key: `advertisement:${scheduled.campaignId}:${minuteKey}`, title: scheduled.title, kind: "advertisement", cacheId: scheduled.id, campaignId: scheduled.campaignId, startsAt: scheduled.startsAt, endsAt: scheduled.endsAt, dedupeKey, interrupt: false, priority: scheduled.priority || 50 });
      }
      if (due.length) {
        const immediate = due.filter(item => item.interrupt).sort((a, b) => b.priority - a.priority)[0];
        for (const item of due) if (item.key !== immediate?.key && !pendingOverlaysRef.current.some(existing => existing.key === item.key)) pendingOverlaysRef.current.push(item);
        if (immediate) { setCurrentOverlay(immediate); setPlaying(false); }
        setPending(pendingOverlaysRef.current.some(item => item.kind === "advertisement"));
      }
    })().catch(() => {}); }, 15000);
    return () => { window.clearInterval(clockTimer); window.clearInterval(scheduleTimer); };
  }, [online, branchTimezone, announcementBehavior, deviceId, advertisements, announcementSchedules, refreshPlaybackRecords]);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio || !localTrack) return;
    const url = URL.createObjectURL(localTrack.audio);
    audio.src = url;
    audio.load();
    audio.onended = finishTrack;
    audio.onerror = failTrack;
    return () => { audio.onended = null; audio.onerror = null; audio.pause(); audio.removeAttribute("src"); URL.revokeObjectURL(url); };
  }, [localTrack?.id, audioAssets.length, playbackIteration, finishTrack, failTrack]);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio || !localTrack) return;
    const fadeSeconds = Math.min(Math.max(0, crossfadeSeconds), Number.isFinite(audio.duration) ? audio.duration / 2 : 0);
    const fadeIn = fadeSeconds > 0 && audio.currentTime < fadeSeconds ? audio.currentTime / fadeSeconds : 1;
    const fadeOut = fadeSeconds > 0 && audio.duration - audio.currentTime < fadeSeconds ? Math.max(0, (audio.duration - audio.currentTime) / fadeSeconds) : 1;
    audio.volume = (volume / 100) * Math.min(fadeIn, fadeOut);
    if (playing) void audio.play().catch(() => setPlaying(false));
    else audio.pause();
  }, [playing, localTrack?.id, playbackIteration, volume, crossfadeSeconds]);

  useEffect(() => {
    if (!playing || localTrack) return;
    const timer = window.setInterval(() => {
      if (seconds >= duration) finishTrack();
      else setSeconds(value => value + 1);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [playing, localTrack, duration, seconds, finishTrack]);

  const next = () => {
    if(currentOverlay){setCurrentOverlay(null);setOverlayPlaying(false);}
    advanceTrack();
    if (audioRef.current) audioRef.current.currentTime = 0;
  };
  const previous = () => {
    if(playbackEventRef.current)void skipLocalPlaybackEvent(playbackEventRef.current).catch(()=>{});
    playbackEventRef.current=null;eventTrackRef.current=null;
    if(currentOverlay){setCurrentOverlay(null);setOverlayPlaying(false);}
    const length = Math.max(1, localTrack ? audioAssets.length : demoTracks.length);
    setTrackIndex(index => (index + length - 1) % length);
    setSeconds(0);
    if (audioRef.current) audioRef.current.currentTime = 0;
  };
  const toggleShuffle = () => {
    const next = !shuffleEnabled;
    shuffleTouchedRef.current = true;
    setShuffleEnabled(next);
    let reordered = next ? [...(sourceMusicOrderRef.current.length ? sourceMusicOrderRef.current : audioAssetsRef.current)] : [...sourceMusicOrderRef.current];
    if (next) for (let index = reordered.length - 1; index > 0; index -= 1) { const target = Math.floor(Math.random() * (index + 1)); [reordered[index], reordered[target]] = [reordered[target], reordered[index]]; }
    if (!reordered.length) reordered = [...audioAssetsRef.current];
    audioAssetsRef.current = reordered;
    setAudioAssets(reordered);
    setTrackIndex(0);
    safeStorageSet(`business-radio-playlist:${deviceId || "demo-device"}`, JSON.stringify(reordered.map(asset => asset.id)));
  };
  const cycleRepeat = () => {
    repeatTouchedRef.current = true;
    setRepeatMode(current => current === "off" ? "playlist" : current === "playlist" ? "track" : "off");
  };
  const updateAudioProgress = (event: SyntheticEvent<HTMLAudioElement>) => {
    const audio = event.currentTarget;
    const currentTime = Number.isFinite(audio.currentTime) ? audio.currentTime : 0;
    setSeconds(Math.floor(currentTime));
    const fadeSeconds = Math.min(Math.max(0, crossfadeSeconds), Number.isFinite(audio.duration) ? audio.duration / 2 : 0);
    if (fadeSeconds > 0 && !currentOverlay) {
      const fadeIn = currentTime < fadeSeconds ? currentTime / fadeSeconds : 1;
      const fadeOut = audio.duration - currentTime < fadeSeconds ? Math.max(0, (audio.duration - currentTime) / fadeSeconds) : 1;
      audio.volume = (volume / 100) * Math.min(fadeIn, fadeOut);
    }
  };
  const connectDevice = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const token = credentialInput.trim().toLowerCase();
    if (!/^[a-f0-9]{64}$/.test(token)) { setCredentialError("Pairing credentials must contain 64 hexadecimal characters."); return; }
    if (!safeStorageSet(`business-radio-device-token:${deviceId}`, token)) { setCredentialError("This browser could not save the pairing credential. Allow site storage and try again."); return; }
    setCredentialInput("");
    setCredentialError("");
    setCredentialRequired(false);
    setCredentialEpoch(value => value + 1);
  };

  const queueItems = localTrack ? audioAssets.filter((_, index) => index !== trackIndex) : noLiveTrack ? [] : demoTracks.slice(1);

  return <main className="player-shell">
    <header className="player-topbar">
      <Link className="player-brand" href="/admin"><span className="brand-mark"><AudioLines size={19} /></span><span>business<span className="brand-light">radio</span></span></Link>
      <div className="player-location"><span className="location-live"><i />PLAYER LIVE</span><span className="player-location-name"><strong>{businessLabel}</strong><span>{branchLabel} <ChevronDown size={14} /></span></span></div>
      <div className="player-top-actions"><span className="player-connect" aria-live="polite">{online ? <Wifi size={15} /> : <WifiOff size={15} />}{online ? "Connected" : "Offline mode"}</span><a className="player-help" href="mailto:support@businessradio.lk"><CircleHelp size={18} /><span>Help</span></a><Link href="/business" className="exit-player">Exit player</Link></div>
    </header>
    <div className="player-main">
      <div className="player-context"><span>{branchLabel.toUpperCase()}</span><i>·</i><span>BUSINESS RADIO PLAYER</span><span className="context-clock"><Clock3 size={14} /> {clock}</span></div>
      <section className="now-playing">
        <div className="artwork-wrap"><div className="album-art"><div className="art-orb orb-one"/><div className="art-orb orb-two"/><div className="art-orb orb-three"/><div className="album-glow"/><span>{displayedTrack.title.split(" ").slice(0, 2).map((word, index) => <span key={`${word}-${index}`}>{word}<br/></span>)}</span><small>{displayedTrack.artist}</small></div><span className="artwork-eq"><i/><i/><i/><i/><i/></span></div>
        <div className="now-playing-content">
          <div className="playing-status"><span><AudioLines size={15}/> {currentOverlay?.kind === "advertisement" ? "ADVERTISEMENT" : currentOverlay ? "ANNOUNCEMENT" : "NOW PLAYING"}</span></div>
          <h1>{displayedTrack.title}</h1><p className="artist-name">{displayedTrack.artist}</p><p className="album-name">{currentOverlay ? displayedTrack.album : localTrack ? "Cached on this device" : track.album}</p>
          <div className="track-progress"><div className="track-time"><span>{formatTime(seconds)}</span><span>{track.duration}</span></div><div className="track-line"><i style={{ width: `${Math.min(100, duration ? seconds / duration * 100 : 0)}%` }}/></div></div>
          <div className="player-controls"><button className="sub-control" aria-label="Previous" disabled={noLiveTrack} onClick={previous}><SkipBack size={19}/></button><button className="play-control" disabled={!currentOverlay&&isSupabaseConfigured()&&deviceId!=="demo-device"&&!localTrack} onClick={() => currentOverlay ? setOverlayPlaying(value=>!value) : setPlaying(value => !value)} aria-label={(currentOverlay?overlayPlaying:playing) ? "Pause" : "Play"}>{(currentOverlay?overlayPlaying:playing) ? <Pause size={21} fill="currentColor"/> : <Play size={21} fill="currentColor"/>}</button><button className="sub-control" aria-label="Next" disabled={noLiveTrack} onClick={next}><SkipForward size={19}/></button><span className="control-separator"/><button className="sub-control" disabled={noLiveTrack} onClick={toggleShuffle} aria-label={shuffleEnabled?"Turn shuffle off":"Turn shuffle on"} aria-pressed={shuffleEnabled} title={shuffleEnabled?"Shuffle on":"Shuffle off"} style={{color:shuffleEnabled?"#6e5bd8":undefined}}><Shuffle size={17}/></button><button className="sub-control" disabled={noLiveTrack} onClick={cycleRepeat} aria-label={`Repeat ${repeatMode}`} aria-pressed={repeatMode!=="off"} title={`Repeat: ${repeatMode}`} style={{color:repeatMode!=="off"?"#6e5bd8":undefined}}><Repeat2 size={18}/></button><div className="volume-control"><button aria-label="Toggle mute" onClick={() => {volumeTouchedRef.current=true;setVolume(value => value ? 0 : 72);}}>{volume ? <Volume2 size={18}/> : <VolumeX size={18}/>}</button><input type="range" min="0" max="100" value={volume} onChange={event => {volumeTouchedRef.current=true;setVolume(Number(event.target.value));}}/><span>{volume}%</span></div></div>
          <div className="playing-from"><span className="mini-cover"><Music2 size={17}/></span><span><small>PLAYING FROM PLAYLIST</small><strong>{activePlaylistName}</strong></span></div>
        </div>
      </section>
      <section className="player-lower">
        <div className="queue-panel"><div className="queue-header"><div><h2>Up next</h2><p>{activePlaylistName} <i>·</i> {localTrack ? audioAssets.length : noLiveTrack ? 0 : demoTracks.length} tracks</p></div>{queueItems.length > 4 && <button type="button" onClick={() => setShowFullQueue(value => !value)}>{showFullQueue ? "Show less" : "View full queue"} <ChevronDown size={14}/></button>}</div><div className="queue-list">{(showFullQueue ? queueItems : queueItems.slice(0, 4)).map((item, index) => <div className={`queue-item ${index === 0 ? "next-track" : ""}`} key={"id" in item ? item.id : item.title}><span className="queue-number">{String(index + 1).padStart(2, "0")}</span><span className={`queue-art queue-color-${index % 3}`}><AudioLines size={16}/></span><span className="queue-detail"><strong>{item.title}</strong><small>{item.artist}</small></span><span className="queue-duration">{"durationSeconds" in item && item.durationSeconds ? formatTime(item.durationSeconds) : "duration" in item ? item.duration : "—"}</span></div>)}{!queueItems.length && <p className="queue-empty">No tracks are in the queue yet.</p>}</div></div>
        <aside className="player-status-panel"><div className="status-heading"><span className="status-heading-icon"><Radio size={18}/></span><div><strong>Player status</strong><small>Everything sounds good</small></div><span className={`status-dot ${online ? "online" : "offline"}`}/></div><div className="status-divider"/><div className="status-fact"><span>Internet connection</span><strong className={online ? "text-green" : "text-amber"}><i/> {online ? "Connected" : "Offline playback"}</strong></div><div className="status-fact"><span>Audio cache</span><strong><Check size={14}/> {audioAssets.length ? `${audioAssets.length} files ready` : "No files cached"}</strong></div><div className="status-fact"><span>Playback records</span><strong>{savedEventCount} awaiting sync</strong>{rejectedEvents.length > 0 && <button className="sync-issues-link" onClick={() => setShowSyncIssues(true)}>{rejectedEvents.length} need review</button>}</div><div className="status-fact"><span>Device ID</span><strong>{deviceId || "demo-device"}</strong></div><div className="status-divider"/><div className="announcement-box"><span className="announcement-icon"><Clock3 size={17}/></span><span><strong>Next hourly announcement</strong><small>At the next hour · plays after this song</small></span><Info size={15}/></div></aside>
      </section>
      <footer className="player-footer"><span><i className={`status-dot ${online ? "online" : "offline"}`}/> {localTrack ? "Authorized cached audio ready" : noLiveTrack ? "No active playlist audio is available" : "Preview player · connect a branch device for live audio"}</span><button type="button" disabled={hourlyPending || Boolean(currentOverlay)} onClick={() => { if (!playing && !localTrack) { setCurrentOverlay({ key: `test-announcement:${Date.now()}`, title: "Test announcement", kind: "announcement", cacheId: null, language: "en-LK", interrupt: true, priority: 300 }); return; } hourlyPendingRef.current = true; setHourlyPending(true); setPending(true); }}>{hourlyPending ? <Check size={14}/> : <Clock3 size={14}/>} {hourlyPending ? "Announcement queued" : "Queue test announcement"}</button><span className="footer-device">{deviceId || "demo-device"} <i>·</i> Version 1.0.0</span></footer>
    </div>
    {(pending || hourlyPending) && <div className="player-toast"><Check size={16}/> {hourlyPending ? "Hourly announcement queued for the next song boundary." : "Test announcement will play after this song."}</div>}
    {showSyncIssues && <div className="review-backdrop"><section className="review-dialog sync-issues-dialog" role="dialog" aria-modal="true" aria-label="Playback records needing review"><button className="review-close" onClick={() => setShowSyncIssues(false)} aria-label="Close record list"><ChevronDown size={18}/></button><span className="eyebrow">LOCAL PLAYBACK RECORDS</span><h2>Records needing review</h2><p>These records remain on this device because the server rejected their event data. They are kept here and will not be retried automatically.</p><div className="sync-issues-list">{rejectedEvents.map(event => <article key={event.clientEventId}><strong>{event.title}</strong><span>{new Date(event.startedAt).toLocaleString()}</span><small>{event.syncError}</small></article>)}</div><div className="review-actions"><button className="button-primary" onClick={() => setShowSyncIssues(false)}>Close</button></div></section></div>}
    {credentialRequired && <div className="review-backdrop"><form className="review-dialog payment-dialog" onSubmit={event => void connectDevice(event)}><span className="review-icon success"><Radio size={19}/></span><span className="eyebrow">DEVICE AUTHENTICATION</span><h2>Connect this player</h2><p>Paste the pairing credential generated for device <strong>{deviceId}</strong>. The player stores it locally and sends it only to the Business Radio server.</p>{credentialError && <div className="player-auth-error">{credentialError}</div>}<label className="review-note-label">Pairing credential<input type="password" value={credentialInput} onChange={event => setCredentialInput(event.target.value)} autoComplete="off" spellCheck={false} required placeholder="64 character device credential" /></label><div className="review-actions"><button type="button" className="button-secondary" onClick={() => { safeStorageRemove(`business-radio-device-token:${deviceId}`); setCredentialInput(""); setCredentialError("Enter a device credential to connect."); }}>Clear saved credential</button><button className="button-primary">Connect player</button></div><small className="payment-footnote">Offline cached audio is available only until its authorization window expires.</small></form></div>}
    <audio ref={audioRef} hidden onTimeUpdate={updateAudioProgress}/><audio ref={overlayAudioRef} hidden/>
  </main>;
}
