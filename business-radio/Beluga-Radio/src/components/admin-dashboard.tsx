"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import type { ElementType, FormEvent, ReactNode } from "react";
import {
  Activity, ArrowDownRight, ArrowRight, ArrowUpRight, AudioLines, Bell, Building2,
  CalendarDays, Check, ChevronDown, CircleHelp, Clock3, Copy, CreditCard, Disc3,
  Ellipsis, FileAudio, Headphones, LayoutDashboard, Menu, Music2, Pause, Play,
  Plus, Radio, Search, Settings2, ShieldCheck, SlidersHorizontal, Sparkles,
  Volume2, X,
} from "lucide-react";
import { businesses, campaigns, devices, navGroups, tracks } from "@/lib/demo";
import { CachedAudioAsset, getCachedAudioAssets, saveAudioFiles } from "@/lib/audio-cache";
import { createSupabaseBrowserClient, isSupabaseConfigured } from "@/lib/supabase/client";
import { deleteAudioFromR2, normalizedClientAudioMime, uploadAudioToR2 } from "@/lib/r2/upload";
import { useAppDialogs } from "@/components/app-dialogs";
import { isHeartbeatRecent, normalizeHeartbeatSeconds } from "@/lib/device-status";
import { AdminCampaignManager } from "@/components/admin-campaign-manager";
import { AdminAnnouncementManager } from "@/components/admin-announcement-manager";
import { ReportsDashboard } from "@/components/reports-dashboard";
import { AdminPlaylistManager } from "@/components/admin-playlist-manager";

const iconFor: Record<string, ElementType> = {
  Overview: LayoutDashboard, Businesses: Building2, Branches: Building2, Devices: Radio,
  "Music library": Disc3, Categories: SlidersHorizontal, Playlists: Music2,
  "Ad campaigns": AudioLines, Announcements: Bell, "Hourly announcements": Clock3,
  "Scheduled announcements": CalendarDays, "Seasonal campaigns": Sparkles,
  "Subscription plans": CreditCard, Subscriptions: CreditCard,
  Payments: CreditCard, "Activation codes": ShieldCheck, Analytics: Activity, Reports: FileAudio,
};

type PaymentRecord = {
  id: string;
  orderId: string;
  orderCode: string;
  businessName: string;
  planName: string;
  branchQuantity: number;
  amount: number;
  transactionReference: string;
  receiptKey: string | null;
  status: string;
  createdAt: string;
};
type PaymentQueryRow = {
  id: string;
  order_id: string;
  transaction_reference: string;
  receipt_storage_key: string | null;
  status: string;
  created_at: string;
  subscription_orders: {
    id: string;
    amount_lkr: number | string;
    branch_quantity: number;
    businesses: { name: string } | null;
    subscription_plans: { name: string } | null;
  } | null;
};

type AudioAssetQueryRow = {
  id: string;
  title: string;
  artist: string | null;
  mime_type: string;
  duration_seconds: number | null;
  is_active: boolean;
  tracks: { categories: { name: string } | null } | { categories: { name: string } | null }[] | null;
};
type CategoryRecord = { id: string; name: string; language: string | null; is_active: boolean };
type PlanRecord = { id: string; name: string; duration_months: number; branch_limit: number; price_lkr: number | string; is_active: boolean };
type BusinessRecord = { id: string; name: string; business_type: string | null; status: string; branchCount: number; deviceCount: number };
type BranchRecord = { id: string; name: string; businessName: string; address: string | null; status: string };
type DeviceRecord = { id: string; branchId: string; name: string; branchName: string; businessName: string; status: string; lastSync: string };
type ActivationRecord = { id: string; businessName: string; codeHint: string; branchLimit: number; durationMonths: number; redeemBy: string; status: string };
type SubscriptionRecord = { id: string; businessId: string; businessName: string; planName: string; branchLimit: number; activeBranchCount: number; startsAt: string | null; expiresAt: string | null; status: string };

type PlatformSettings = {
  bank_name: string;
  account_name: string;
  account_number: string;
  branch: string;
  instructions: string;
  default_timezone: string;
  announcement_behavior: "song_boundary" | "interrupt";
  offline_cache_hours: number;
  device_heartbeat_seconds: number;
};

const defaultPlatformSettings: PlatformSettings = {
  bank_name: "",
  account_name: "",
  account_number: "",
  branch: "",
  instructions: "Contact your platform administrator for bank transfer details.",
  default_timezone: "Asia/Colombo",
  announcement_behavior: "song_boundary",
  offline_cache_hours: 24,
  device_heartbeat_seconds: 60,
};

const settingKeys = ["bank_transfer_instructions", "default_timezone", "announcement_behavior", "offline_cache_hours", "device_heartbeat_seconds"] as const;

function SystemSettings({ configured, notify }: { configured: boolean; notify: (message: string) => void }) {
  const [settings, setSettings] = useState<PlatformSettings>(defaultPlatformSettings);
  const [loading, setLoading] = useState(configured);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    let current = true;
    void (async () => {
      if (!configured) {
        try {
          const stored = window.localStorage.getItem("business-radio-platform-settings");
          if (stored && current) setSettings({ ...defaultPlatformSettings, ...JSON.parse(stored) as Partial<PlatformSettings> });
        } catch { /* Use default demo settings. */ }
        setLoading(false);
        return;
      }
      try {
        const { data, error } = await createSupabaseBrowserClient().from("system_settings").select("key,value").in("key", [...settingKeys]);
        if (error) throw error;
        const values = new Map((data ?? []).map(row => [row.key, row.value]));
        const bank = values.get("bank_transfer_instructions");
        const next: PlatformSettings = {
          ...defaultPlatformSettings,
          ...(bank && typeof bank === "object" ? bank as Partial<PlatformSettings> : {}),
          default_timezone: String(values.get("default_timezone") ?? defaultPlatformSettings.default_timezone),
          announcement_behavior: values.get("announcement_behavior") === "interrupt" ? "interrupt" : "song_boundary",
          offline_cache_hours: Number(values.get("offline_cache_hours") ?? defaultPlatformSettings.offline_cache_hours),
          device_heartbeat_seconds: Number(values.get("device_heartbeat_seconds") ?? defaultPlatformSettings.device_heartbeat_seconds),
        };
        if (current) setSettings(next);
      } catch {
        if (current) notify("Could not load settings. Check the admin role and system_settings policy.");
      } finally { if (current) setLoading(false); }
    })();
    return () => { current = false; };
  }, [configured, notify]);
  const update = <K extends keyof PlatformSettings>(key: K, value: PlatformSettings[K]) => setSettings(current => ({ ...current, [key]: value }));
  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSaving(true);
    try {
      if (!configured) {
        window.localStorage.setItem("business-radio-platform-settings", JSON.stringify(settings));
      } else {
        const client = createSupabaseBrowserClient();
        const { data: { user }, error: userError } = await client.auth.getUser();
        if (userError || !user) throw new Error("Sign in again before saving platform settings.");
        const values: Record<string, unknown> = {
          bank_transfer_instructions: { bank_name: settings.bank_name.trim(), account_name: settings.account_name.trim(), account_number: settings.account_number.trim(), branch: settings.branch.trim(), instructions: settings.instructions.trim() },
          default_timezone: settings.default_timezone,
          announcement_behavior: settings.announcement_behavior,
          offline_cache_hours: settings.offline_cache_hours,
          device_heartbeat_seconds: settings.device_heartbeat_seconds,
        };
        const rows = Object.entries(values).map(([key, value]) => ({ key, value, updated_by: user.id, updated_at: new Date().toISOString() }));
        const { error } = await client.from("system_settings").upsert(rows, { onConflict: "key" });
        if (error) throw error;
      }
      notify(configured ? "Platform settings saved." : "Settings saved in this browser preview.");
    } catch (error) {
      notify(error instanceof Error ? error.message : "Settings could not be saved.");
    } finally { setSaving(false); }
  };
  return <section className="panel settings-panel"><div className="panel-header"><div><h2>Platform settings</h2><p>Defaults used by new branches and subscription payments.</p></div><span className="pill pill-green"><i />{configured ? "Connected" : "Preview mode"}</span></div>{loading ? <div className="branch-loading">Loading platform settings…</div> : <form className="settings-form" onSubmit={event => void save(event)}>
    <div className="settings-group"><div><h3>Bank transfer instructions</h3><p>Shown to business owners when they submit a subscription payment.</p></div><div className="settings-fields"><label className="review-note-label">Bank name<input value={settings.bank_name} onChange={event => update("bank_name", event.target.value)} placeholder="e.g. Bank of Ceylon" /></label><label className="review-note-label">Account name<input value={settings.account_name} onChange={event => update("account_name", event.target.value)} placeholder="Registered account holder" /></label><label className="review-note-label">Account number<input value={settings.account_number} onChange={event => update("account_number", event.target.value)} autoComplete="off" /></label><label className="review-note-label">Bank branch<input value={settings.branch} onChange={event => update("branch", event.target.value)} /></label><label className="review-note-label settings-wide">Payment instructions<textarea value={settings.instructions} onChange={event => update("instructions", event.target.value)} placeholder="Include payment reference requirements or other instructions." /></label></div></div>
    <div className="settings-group"><div><h3>Playback defaults</h3><p>Applied to players when their branch has no custom value.</p></div><div className="settings-fields"><label className="review-note-label">Default timezone<select value={settings.default_timezone} onChange={event => update("default_timezone", event.target.value)}><option value="Asia/Colombo">Asia/Colombo</option><option value="UTC">UTC</option></select></label><label className="review-note-label">Announcement playback<select value={settings.announcement_behavior} onChange={event => update("announcement_behavior", event.target.value as PlatformSettings["announcement_behavior"])}><option value="song_boundary">Play at song boundary</option><option value="interrupt">Interrupt current audio</option></select></label><label className="review-note-label">Offline cache validity (hours)<input type="number" min="1" max="168" value={settings.offline_cache_hours} onChange={event => update("offline_cache_hours", Number(event.target.value))} /></label><label className="review-note-label">Device heartbeat interval (seconds)<input type="number" min="15" max="600" value={settings.device_heartbeat_seconds} onChange={event => update("device_heartbeat_seconds", Number(event.target.value))} /></label></div></div>
    <div className="settings-submit"><span>{configured ? "Settings are saved to the Supabase platform database." : "Preview settings stay in this browser until Supabase is configured."}</span><button className="button-primary" disabled={saving}>{saving ? "Saving…" : "Save settings"}</button></div>
  </form>}</section>;
}

function Brand() {
  return <div className="brand"><span className="brand-mark"><AudioLines size={20} strokeWidth={2.3} /></span><span>Beluga<span className="brand-light"> Radio</span></span></div>;
}

function Sidebar({ active, setActive, mobile, close, displayName, roleLabel }: { active: string; setActive: (v: string) => void; mobile: boolean; close: () => void; displayName: string; roleLabel: string }) {
  const initials = displayName.split(/\s+/).filter(Boolean).slice(0, 2).map(word => word[0]).join("").toUpperCase() || "AD";
  return <aside className={"sidebar " + (mobile ? "sidebar-open" : "")}>
    <div className="sidebar-top"><Brand /><button className="icon-button sidebar-close" onClick={close} aria-label="Close menu"><X size={18} /></button></div>
    <div className="workspace-switch"><span className="workspace-avatar">BR</span><span className="workspace-copy"><strong>Beluga Radio</strong><small>Platform workspace</small></span></div>
    <div className="sidebar-nav">
      {navGroups.map(group => <div className="nav-group" key={group.title}><div className="nav-caption">{group.title}</div>
        {group.items.map(item => { const Icon = iconFor[item] || CircleHelp; return <button key={item} className={"nav-item " + (active === item ? "active" : "")} onClick={() => { setActive(item); close(); }}><Icon size={17} strokeWidth={1.8} /><span>{item}</span></button>; })}
      </div>)}
    </div>
    <div className="sidebar-bottom">
      <div className="upgrade-card"><span className="upgrade-icon"><Activity size={16} /></span><strong>Listening report</strong><p>See what each branch has played and check recent device activity.</p><button onClick={() => setActive("Reports")}>View reports <ArrowRight size={14} /></button></div>
      <button className="nav-item" onClick={() => setActive("System settings")}><Settings2 size={17} /><span>System settings</span></button>
      <a className="help-row" href="mailto:support@businessradio.lk"><span className="help-icon"><CircleHelp size={17} /></span><span>Help & support</span><ArrowUpRight size={14} /></a>
      <div className="profile-row"><span className="profile-avatar">{initials}</span><span className="profile-copy"><strong>{displayName}</strong><small>{roleLabel}</small></span><Ellipsis size={18} /></div>
      <form action="/auth/signout" method="post"><button className="sign-out-button">Sign out of workspace</button></form>
    </div>
  </aside>;
}
function Header({ title, openMenu, setActive }: { title: string; openMenu: () => void; setActive: (value: string) => void }) {
  const [query, setQuery] = useState("");
  const currentDate = new Intl.DateTimeFormat("en-LK", { month: "short", day: "numeric", year: "numeric", timeZone: "Asia/Colombo" }).format(new Date());
  const pages = navGroups.flatMap(group => group.items);
  const openMatchingPage = () => {
    const match = pages.find(page => page.toLowerCase() === query.trim().toLowerCase()) || pages.find(page => page.toLowerCase().includes(query.trim().toLowerCase()));
    if (match) { setActive(match); setQuery(""); }
  };
  return <header className="topbar"><div className="topbar-left"><button className="icon-button menu-button" onClick={openMenu} aria-label="Open menu"><Menu size={20} /></button><span className="breadcrumb-muted">Workspace</span><span className="crumb-slash">/</span><strong>{title}</strong></div><div className="topbar-actions"><label className="search-box"><Search size={16} /><input value={query} onChange={event => setQuery(event.target.value)} onKeyDown={event => { if (event.key === "Enter") openMatchingPage(); }} placeholder="Find a page · Enter" aria-label="Find a dashboard page" /></label><span className="topbar-divider" /><span className="header-date"><CalendarDays size={15} /> {currentDate}</span></div></header>;
}
function PageHeading({ eyebrow, title, description, action }: { eyebrow?: string; title: string; description: string; action?: ReactNode }) {
  return <div className="page-heading"><div>{eyebrow && <div className="eyebrow">{eyebrow}</div>}<h1>{title}</h1><p>{description}</p></div>{action && <div className="heading-action">{action}</div>}</div>;
}

type OverviewPlaybackRow = { event_kind: string; event_status: string; campaign_id: string | null; started_at: string; completed_at: string | null };
type OverviewDeviceRow = {
  id: string;
  device_name: string;
  last_heartbeat_at: string | null;
  branches: { name: string; businesses: { name: string } | { name: string }[] | null } | { name: string; businesses: { name: string } | { name: string }[] | null }[] | null;
  tracks: { title: string; audio_assets: { title: string; artist: string | null } | { title: string; artist: string | null }[] | null } | { title: string; audio_assets: { title: string; artist: string | null } | { title: string; artist: string | null }[] | null }[] | null;
};
type OverviewCampaignRow = { id: string; name: string; advertiser_name: string; status: string; starts_at: string; ends_at: string; priority: number; daily_play_limit: number | null };

function firstRelation<T>(value: T | T[] | null | undefined): T | undefined {
  return Array.isArray(value) ? value[0] : value ?? undefined;
}

function dateKeyInColombo(value: Date) {
  const parts = new Intl.DateTimeFormat("en", { timeZone: "Asia/Colombo", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(value);
  const get = (type: string) => parts.find(part => part.type === type)?.value ?? "";
  return get("year") + "-" + get("month") + "-" + get("day");
}

function overviewChartPath(values: number[], closed = false, scale = Math.max(1, ...values)) {
  if (!values.length) return "";
  const max = scale;
  const points = values.map((value, index) => {
    const x = values.length === 1 ? 350 : index * (700 / (values.length - 1));
    const y = 164 - (value / max) * 132;
    return x.toFixed(1) + " " + y.toFixed(1);
  });
  return "M" + points.join(" L") + (closed ? " L700 180 L0 180 Z" : "");
}

function StatCard({ label, value, detail, icon, tone = "lavender" }: { label: string; value: string; detail: string; icon: ReactNode; tone?: string }) {
  return <div className="stat-card"><div className="stat-top"><span>{label}</span><span className={"stat-icon " + tone}>{icon}</span></div><div className="stat-value">{value}</div><div className="stat-foot"><span>{detail}</span></div></div>;
}

function Overview({ setActive }: { setActive: (v: string) => void }) {
  const configured = isSupabaseConfigured();
  const [loading, setLoading] = useState(configured);
  const [error, setError] = useState("");
  const [businessCount, setBusinessCount] = useState(0);
  const [branchCount, setBranchCount] = useState(0);
  const [activeDeviceCount, setActiveDeviceCount] = useState(0);
  const [onlineDeviceCount, setOnlineDeviceCount] = useState(0);
  const [activeSubscriptionCount, setActiveSubscriptionCount] = useState(0);
  const [expiredSubscriptionCount, setExpiredSubscriptionCount] = useState(0);
  const [expiringSubscriptionCount, setExpiringSubscriptionCount] = useState(0);
  const [pendingPaymentCount, setPendingPaymentCount] = useState(0);
  const [monthlyRevenue, setMonthlyRevenue] = useState(0);
  const [trackCount, setTrackCount] = useState(0);
  const [campaignCount, setCampaignCount] = useState(0);
  const [monthlyAdPlays, setMonthlyAdPlays] = useState(0);
  const [activityRows, setActivityRows] = useState<OverviewPlaybackRow[]>([]);
  const [recentDevices, setRecentDevices] = useState<OverviewDeviceRow[]>([]);
  const [recentCampaigns, setRecentCampaigns] = useState<OverviewCampaignRow[]>([]);
  const [heartbeatIntervalSeconds, setHeartbeatIntervalSeconds] = useState(60);
  useEffect(() => {
    if (!configured) { setLoading(false); return; }
    let current = true;
    void (async () => {
      setLoading(true);
      setError("");
      try {
        const client = createSupabaseBrowserClient();
        const now = new Date();
        const nowIso = now.toISOString();
        const { data: heartbeatSetting, error: heartbeatSettingError } = await client.from("system_settings").select("value").eq("key", "device_heartbeat_seconds").maybeSingle();
        if (heartbeatSettingError) throw heartbeatSettingError;
        const heartbeatSeconds = normalizeHeartbeatSeconds(heartbeatSetting?.value);
        const cutoff = new Date(now.getTime() - heartbeatSeconds * 2000).toISOString();
        const soon = new Date(now.getTime() + 14 * 24 * 60 * 60 * 1000).toISOString();
        const localDateParts = new Intl.DateTimeFormat("en", { timeZone: "Asia/Colombo", year: "numeric", month: "2-digit" }).formatToParts(now);
        const localYear = Number(localDateParts.find(part => part.type === "year")?.value);
        const localMonth = Number(localDateParts.find(part => part.type === "month")?.value);
        const monthStart = new Date(Date.UTC(localYear, localMonth - 1, 1) - 330 * 60 * 1000).toISOString();
        const activityStart = new Date(now.getTime() - 15 * 24 * 60 * 60 * 1000).toISOString();
        const [
          businesses, branches, activeDevices, onlineDevices, activeSubscriptions, expiredMarked, expiredByDate,
          expiringSubscriptions, pendingPayments, revenue, tracks, campaigns, deviceRows, campaignRows, activity, monthActivity,
        ] = await Promise.all([
          client.from("businesses").select("id", { count: "exact", head: true }),
          client.from("branches").select("id", { count: "exact", head: true }).eq("status", "active"),
          client.from("devices").select("id", { count: "exact", head: true }).eq("status", "active"),
          client.from("devices").select("id", { count: "exact", head: true }).eq("status", "active").gte("last_heartbeat_at", cutoff),
          client.from("business_subscriptions").select("id", { count: "exact", head: true }).eq("status", "active").lte("starts_at", nowIso).gt("expires_at", nowIso),
          client.from("business_subscriptions").select("id", { count: "exact", head: true }).eq("status", "expired"),
          client.from("business_subscriptions").select("id", { count: "exact", head: true }).eq("status", "active").lte("expires_at", nowIso),
          client.from("business_subscriptions").select("id", { count: "exact", head: true }).eq("status", "active").gt("expires_at", nowIso).lte("expires_at", soon),
          client.from("payments").select("id", { count: "exact", head: true }).eq("status", "pending"),
          client.from("payments").select("order_id,subscription_orders!inner(amount_lkr)").eq("status", "approved").gte("reviewed_at", monthStart),
          client.from("tracks").select("id", { count: "exact", head: true }),
          client.from("ad_campaigns").select("id", { count: "exact", head: true }).eq("status", "active").lte("starts_at", nowIso).gt("ends_at", nowIso),
          client.from("devices").select("id,device_name,last_heartbeat_at,branches!inner(name,businesses!inner(name)),tracks(title,audio_assets(title,artist))").eq("status", "active").order("last_heartbeat_at", { ascending: false, nullsFirst: false }).limit(4),
          client.from("ad_campaigns").select("id,name,advertiser_name,status,starts_at,ends_at,priority,daily_play_limit").in("status", ["active", "scheduled"]).order("priority", { ascending: false }).order("starts_at", { ascending: true }).limit(4),
          client.rpc("get_playback_summary", { target_from: activityStart, target_to: nowIso }),
          client.rpc("get_playback_summary", { target_from: monthStart, target_to: nowIso }),
        ]);
        const failures = [businesses.error, branches.error, activeDevices.error, onlineDevices.error, activeSubscriptions.error, expiredMarked.error, expiredByDate.error, expiringSubscriptions.error, pendingPayments.error, revenue.error, tracks.error, campaigns.error, deviceRows.error, campaignRows.error, activity.error, monthActivity.error].filter(Boolean);
        if (failures.length) throw failures[0];
        if (!current) return;
        const revenueRows = (revenue.data ?? []) as unknown as Array<{ subscription_orders: { amount_lkr: number | string } | { amount_lkr: number | string }[] | null }>;
        const earned = revenueRows.reduce((total, row) => {
          const order = firstRelation(row.subscription_orders);
          return total + Number(order?.amount_lkr ?? 0);
        }, 0);
        setBusinessCount(businesses.count ?? 0);
        setBranchCount(branches.count ?? 0);
        setActiveDeviceCount(activeDevices.count ?? 0);
        setOnlineDeviceCount(onlineDevices.count ?? 0);
        setActiveSubscriptionCount(activeSubscriptions.count ?? 0);
        setExpiredSubscriptionCount((expiredMarked.count ?? 0) + (expiredByDate.count ?? 0));
        setExpiringSubscriptionCount(expiringSubscriptions.count ?? 0);
        setPendingPaymentCount(pendingPayments.count ?? 0);
        setMonthlyRevenue(earned);
        setTrackCount(tracks.count ?? 0);
        setCampaignCount(campaigns.count ?? 0);
        setHeartbeatIntervalSeconds(heartbeatSeconds);
        setRecentDevices((deviceRows.data ?? []) as unknown as OverviewDeviceRow[]);
        setRecentCampaigns((campaignRows.data ?? []) as unknown as OverviewCampaignRow[]);
        setActivityRows((activity.data ?? []) as OverviewPlaybackRow[]);
        setMonthlyAdPlays(((monthActivity.data ?? []) as OverviewPlaybackRow[]).filter(row => row.event_kind === "advertisement" && row.event_status === "completed").length);
      } catch (reason) {
        if (current) setError(reason instanceof Error ? reason.message : "Overview could not be loaded. Apply the migrations and check administrator access.");
      } finally {
        if (current) setLoading(false);
      }
    })();
    return () => { current = false; };
  }, [configured]);

  const now = new Date();
  const dateLabel = new Intl.DateTimeFormat("en-LK", { weekday: "long", month: "long", day: "numeric", timeZone: "Asia/Colombo" }).format(now).toUpperCase();
  const todayKey = dateKeyInColombo(now);
  const todayUtc = new Date(todayKey + "T00:00:00Z");
  const dayKeys = Array.from({ length: 14 }, (_, index) => {
    const day = new Date(todayUtc);
    day.setUTCDate(todayUtc.getUTCDate() - 13 + index);
    return day.toISOString().slice(0, 10);
  });
  const minutesByDay = new Map(dayKeys.map(key => [key, 0]));
  for (const row of activityRows) {
    if (row.event_status !== "completed" || !row.completed_at) continue;
    const start = new Date(row.started_at).getTime();
    const end = new Date(row.completed_at).getTime();
    const dayKey = dateKeyInColombo(new Date(start));
    if (Number.isFinite(start) && Number.isFinite(end) && end > start && minutesByDay.has(dayKey)) {
      minutesByDay.set(dayKey, (minutesByDay.get(dayKey) ?? 0) + (end - start) / 60000);
    }
  }
  const dayMinutes = dayKeys.map(key => minutesByDay.get(key) ?? 0);
  const previousWeek = dayMinutes.slice(0, 7);
  const currentWeek = dayMinutes.slice(7);
  const currentHours = currentWeek.reduce((sum, value) => sum + value, 0) / 60;
  const previousHours = previousWeek.reduce((sum, value) => sum + value, 0) / 60;
  const chartScale = Math.max(1, ...currentWeek, ...previousWeek);
  const offlineDevices = Math.max(0, activeDeviceCount - onlineDeviceCount);
  const loadingValue = loading ? "…" : !configured || error ? "—" : "";
  const weekLabels = dayKeys.slice(7).map(key => {
    const day = new Date(key + "T12:00:00Z");
    return new Intl.DateTimeFormat("en", { weekday: "short", timeZone: "Asia/Colombo" }).format(day);
  });
  const recentDeviceCards = recentDevices.map(device => {
    const branch = firstRelation(device.branches);
    const business = firstRelation(branch?.businesses);
    const track = firstRelation(device.tracks);
    const asset = firstRelation(track?.audio_assets);
    const lastSync = device.last_heartbeat_at ? new Date(device.last_heartbeat_at).getTime() : 0;
    const isOnline = isHeartbeatRecent(device.last_heartbeat_at, Date.now(), heartbeatIntervalSeconds);
    const recent = lastSync > 0 ? Math.max(1, Math.floor((Date.now() - lastSync) / 60000)) + " min ago" : "No heartbeat yet";
    return { ...device, branchName: branch?.name ?? "Branch", businessName: business?.name ?? "Business", trackTitle: asset?.title ?? track?.title ?? "", isOnline, recent };
  });
  const adEventCounts = new Map<string, number>();
  for (const row of activityRows) if (row.event_kind === "advertisement" && row.event_status === "completed" && row.campaign_id) adEventCounts.set(row.campaign_id, (adEventCounts.get(row.campaign_id) ?? 0) + 1);
  const statValue = (value: number) => loadingValue || value.toLocaleString("en-LK");

  return <>
    <PageHeading eyebrow={dateLabel} title="Platform overview" description="Live account, playback, subscription and device activity across Beluga Radio." action={<button className="button-primary" onClick={() => setActive("Businesses")}><Plus size={17} /> Add business</button>} />
    {!configured && <div className="branch-loading">Connect Supabase to load live platform totals. Preview data is not included in these figures.</div>}
    {error && <div className="branch-loading">Could not load the live overview: {error}</div>}
    <section className="stats-grid">
      <StatCard label="Registered businesses" value={statValue(businessCount)} detail="All customer accounts" icon={<Building2 size={17} />} />
      <StatCard label="Active branches" value={statValue(branchCount)} detail="Within subscription entitlement" icon={<Radio size={17} />} tone="mint" />
      <StatCard label="Devices online" value={statValue(onlineDeviceCount)} detail={loadingValue || (offlineDevices.toLocaleString("en-LK") + " offline · " + activeDeviceCount.toLocaleString("en-LK") + " active")} icon={<Activity size={17} />} tone="blue" />
      <StatCard label="Completed ad plays" value={statValue(monthlyAdPlays)} detail="This calendar month" icon={<AudioLines size={17} />} tone="peach" />
    </section>
    <div className="dashboard-grid">
      <section className="panel activity-panel">
        <div className="panel-header"><div><h2>Listening activity</h2><p>Completed playback time per day, Asia/Colombo</p></div><span className="pill pill-blue">Last 7 days</span></div>
        <div className="chart-summary"><strong>{loadingValue || currentHours.toFixed(1)} <span>hrs</span></strong><span className="chart-growth"><Activity size={14} /> {loadingValue || previousHours.toFixed(1) + " hrs"}</span><small>previous 7 days</small></div>
        <div className="chart"><div className="chart-ylabels"><span>peak</span><span>75%</span><span>50%</span><span>25%</span><span>0</span></div><div className="chart-main"><div className="chart-gridlines"><i /><i /><i /><i /><i /></div><svg className="chart-svg" viewBox="0 0 700 190" preserveAspectRatio="none" aria-label="Daily completed playback hours for the last two weeks"><defs><linearGradient id="fill-a" x1="0" x2="0" y1="0" y2="1"><stop offset="0%" stopColor="#7667ee" stopOpacity=".2" /><stop offset="100%" stopColor="#7667ee" stopOpacity="0" /></linearGradient></defs><path d={overviewChartPath(currentWeek, true, chartScale)} fill="url(#fill-a)" /><path d={overviewChartPath(currentWeek, false, chartScale)} fill="none" stroke="#7667ee" strokeWidth="2.5" vectorEffect="non-scaling-stroke" /><path d={overviewChartPath(previousWeek, false, chartScale)} fill="none" stroke="#b8b1fb" strokeWidth="2" strokeDasharray="5 5" vectorEffect="non-scaling-stroke" /></svg><div className="chart-xlabels">{weekLabels.map((label, index) => <span key={dayKeys[index + 7]}>{label}</span>)}</div></div></div>
        <div className="chart-legend"><span><i className="legend-dot purple" /> This week</span><span><i className="legend-dot pale" /> Previous week</span><span className="legend-note">From completed playback records</span></div>
      </section>
      <section className="panel plan-panel">
        <div className="panel-header"><div><h2>Subscription overview</h2><p>Verified bank payments and current entitlements</p></div></div>
        <div className="revenue-block"><div><span className="muted-label">Approved revenue this month</span><div className="revenue-value">{loading ? "…" : error ? "—" : "Rs. " + monthlyRevenue.toLocaleString("en-LK")}</div></div><span className="revenue-badge"><CreditCard size={13} /> Bank transfer</span></div>
        <div className="plan-meter"><div className="meter-label"><span>Active subscriptions</span><strong>{statValue(activeSubscriptionCount)}</strong></div><div className="meter-track"><i style={{ width: businessCount ? Math.min(100, activeSubscriptionCount / businessCount * 100) + "%" : "0%" }} /></div></div>
        <div className="plan-split"><div><span className="split-dot split-purple" />Pending payments<strong>{statValue(pendingPaymentCount)}</strong></div><div><span className="split-dot split-peach" />Expired subscriptions<strong>{statValue(expiredSubscriptionCount)}</strong></div></div>
        <div className="plan-alert"><span className="alert-dot" /><span><strong>{statValue(expiringSubscriptionCount)} subscriptions</strong> expire within 14 days</span><ArrowRight size={15} /></div>
      </section>
      <section className="panel devices-panel">
        <div className="panel-header"><div><h2>Live devices</h2><p>Latest heartbeat status</p></div><button className="text-link" onClick={() => setActive("Devices")}>View all <ArrowRight size={15} /></button></div>
        <div className="device-list">{recentDeviceCards.map(device => <div className="device-row" key={device.id}><span className={"device-avatar " + (device.isOnline ? "mint" : "blue")}><Radio size={17} /></span><div className="device-detail"><strong>{device.branchName}</strong><span>{device.businessName} <i>·</i> {device.isOnline ? device.trackTitle || "Connected" : device.recent}</span></div><span className={"status-dot " + (device.isOnline ? "online" : "offline")} title={device.isOnline ? "Online" : "Offline"} /></div>)}{!recentDeviceCards.length && <p className="branch-loading">{configured && !loading && !error ? "No active devices are registered yet." : "Live device data will appear here when Supabase is connected."}</p>}</div>
        <div className="devices-summary"><span><i className="status-dot online" />{statValue(onlineDeviceCount)} online</span><span><i className="status-dot offline" />{statValue(offlineDevices)} offline</span><button onClick={() => setActive("Devices")}>Monitor devices</button></div>
      </section>
      <section className="panel campaigns-panel">
        <div className="panel-header"><div><h2>Active campaigns</h2><p>{statValue(campaignCount)} running now · completed ads in the last 14 days</p></div><button className="text-link" onClick={() => setActive("Ad campaigns")}>All campaigns <ArrowRight size={15} /></button></div>
        <div className="campaign-list">{recentCampaigns.filter(campaign => campaign.status === "scheduled" || (Date.parse(campaign.starts_at) <= Date.now() && Date.parse(campaign.ends_at) > Date.now())).slice(0, 3).map(campaign => {
          const plays = adEventCounts.get(campaign.id) ?? 0;
          const color = ["lavender", "peach", "mint"][campaign.priority % 3];
          return <div className="campaign-row" key={campaign.id}><span className={"campaign-icon " + color}><AudioLines size={17} /></span><div className="campaign-info"><div className="campaign-title"><strong>{campaign.name}</strong><span className={"pill " + (campaign.status === "active" ? "pill-green" : "pill-blue")}>{campaign.status}</span></div><small>{campaign.advertiser_name} <i>·</i> {plays.toLocaleString("en-LK")} completed plays in the last 14 days</small></div><div className="campaign-plays"><strong>{plays.toLocaleString("en-LK")}</strong><small>plays</small></div></div>;
        })}{!recentCampaigns.filter(campaign => campaign.status === "scheduled" || (Date.parse(campaign.starts_at) <= Date.now() && Date.parse(campaign.ends_at) > Date.now())).length && <p className="branch-loading">No active or scheduled campaigns.</p>}</div>
      </section>
    </div>
    <div className="bottom-note"><span className="note-icon"><Activity size={15} /></span><span>{configured && !loading && !error ? "Live platform summary" : "Waiting for live platform data"}</span><i />{configured && !loading && !error ? "Updated " + new Intl.DateTimeFormat("en-LK", { hour: "numeric", minute: "2-digit", timeZone: "Asia/Colombo" }).format(now) : "Connect Supabase to synchronize"}<span className="note-right">Asia/Colombo · {statValue(trackCount)} music tracks · {statValue(monthlyAdPlays)} ads this month</span>
    </div>
  </>;
}
function DataTable({ kind }: { kind: string }) {
  const dialogs = useAppDialogs();
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("All statuses");
  const [tablePage, setTablePage] = useState(0);
  const [extraRows, setExtraRows] = useState<string[][]>([]);
  const [notice, setNotice] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [paymentRecords, setPaymentRecords] = useState<PaymentRecord[] | null>(null);
  const [libraryRows, setLibraryRows] = useState<string[][] | null>(null);
  const [categoryRecords, setCategoryRecords] = useState<CategoryRecord[] | null>(null);
  const [planRecords, setPlanRecords] = useState<PlanRecord[] | null>(null);
  const [businessRecords, setBusinessRecords] = useState<BusinessRecord[] | null>(null);
  const [branchRecords, setBranchRecords] = useState<BranchRecord[] | null>(null);
  const [deviceRecords, setDeviceRecords] = useState<DeviceRecord[] | null>(null);
  const [activationRecords, setActivationRecords] = useState<ActivationRecord[] | null>(null);
  const [subscriptionRecords, setSubscriptionRecords] = useState<SubscriptionRecord[] | null>(null);
  const [issuedPairing, setIssuedPairing] = useState<{ deviceId: string; credential: string } | null>(null);
  const [selectedPayment, setSelectedPayment] = useState<PaymentRecord | null>(null);
  const [receiptUrl, setReceiptUrl] = useState("");
  const [reviewMessage, setReviewMessage] = useState("");
  const [reviewBusy, setReviewBusy] = useState(false);
  const [issuedCode, setIssuedCode] = useState("");
  const configured = isSupabaseConfigured();
  const notifySettings = useCallback((message: string) => {
    setNotice(message);
    window.setTimeout(() => setNotice(""), 3500);
  }, []);
  useEffect(() => {
    if (kind !== "Payments" || !configured) { setPaymentRecords(null); return; }
    let current = true;
    void (async () => {
      try {
        const client = createSupabaseBrowserClient();
        const { data, error } = await client.from("payments").select("id,order_id,transaction_reference,receipt_storage_key,status,created_at,subscription_orders!inner(id,amount_lkr,branch_quantity,businesses(name),subscription_plans(name))").order("created_at", { ascending: false });
        if (error) throw error;
        const mapped = ((data ?? []) as unknown as PaymentQueryRow[]).flatMap((payment) => {
          const order = Array.isArray(payment.subscription_orders) ? payment.subscription_orders[0] : payment.subscription_orders;
          if (!order) return [];
          const date = new Date(payment.created_at);
          return [{
            id: payment.id,
            orderId: order.id,
            orderCode: `BR-${order.id.slice(0, 8).toUpperCase()}`,
            businessName: order.businesses?.name || "Business account",
            planName: order.subscription_plans?.name || "Subscription plan",
            branchQuantity: order.branch_quantity,
            amount: Number(order.amount_lkr),
            transactionReference: payment.transaction_reference,
            receiptKey: payment.receipt_storage_key,
            status: payment.status,
            createdAt: Number.isNaN(date.getTime()) ? payment.created_at : date.toLocaleString("en-LK", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Colombo" }),
          }];
        });
        if (current) setPaymentRecords(mapped);
      } catch {
        if (current) { setPaymentRecords([]); setNotice("Could not load bank payments. Check the Supabase migration and administrator access."); }
      }
    })();
    return () => { current = false; };
  }, [kind, configured]);
  useEffect(() => {
    if (kind !== "Categories" || !configured) { setCategoryRecords(null); return; }
    let current = true;
    void Promise.resolve(createSupabaseBrowserClient().from("categories").select("id,name,language,is_active").order("name"))
      .then(({ data, error }) => {
        if (error) throw error;
        if (current) setCategoryRecords((data ?? []) as CategoryRecord[]);
      })
      .catch(() => { if (current) { setCategoryRecords([]); setNotice("Could not load music categories."); } });
    return () => { current = false; };
  }, [kind, configured]);
  useEffect(() => {
    if (kind !== "Subscription plans" || !configured) { setPlanRecords(null); return; }
    let current = true;
    void Promise.resolve(createSupabaseBrowserClient().from("subscription_plans").select("id,name,duration_months,branch_limit,price_lkr,is_active").order("duration_months").order("branch_limit"))
      .then(({ data, error }) => {
        if (error) throw error;
        if (current) setPlanRecords((data ?? []) as PlanRecord[]);
      })
      .catch(() => { if (current) { setPlanRecords([]); setNotice("Could not load subscription plans."); } });
    return () => { current = false; };
  }, [kind, configured]);
  useEffect(() => {
    if (kind !== "Activation codes" || !configured) { setActivationRecords(null); return; }
    let current = true;
    void (async () => {
      try {
        const { data, error } = await createSupabaseBrowserClient().from("activation_codes")
          .select("id,branch_limit,duration_months,redeem_by,redeemed_at,revoked_at,code_hint,businesses(name)")
          .order("created_at", { ascending: false });
        if (error) throw error;
        const now = Date.now();
        const rows = (data ?? []) as unknown as Array<{ id: string; branch_limit: number; duration_months: number; redeem_by: string; redeemed_at: string | null; revoked_at: string | null; code_hint: string; businesses: { name: string } | { name: string }[] | null }>;
        if (current) setActivationRecords(rows.map(row => ({
          id: row.id, businessName: (Array.isArray(row.businesses) ? row.businesses[0] : row.businesses)?.name || "Business account",
          codeHint: row.code_hint || "----", branchLimit: row.branch_limit, durationMonths: row.duration_months, redeemBy: row.redeem_by,
          status: row.revoked_at ? "Revoked" : row.redeemed_at ? "Redeemed" : new Date(row.redeem_by).getTime() <= now ? "Expired" : "Issued",
        })));
      } catch { if (current) { setActivationRecords([]); setNotice("Could not load activation codes. Apply the reporting migration and check administrator access."); } }
    })();
    return () => { current = false; };
  }, [kind, configured]);
  useEffect(() => {
    if (kind !== "Subscriptions" || !configured) { setSubscriptionRecords(null); return; }
    let current = true;
    void (async () => {
      try {
        const client = createSupabaseBrowserClient();
        const { data, error } = await client.from("business_subscriptions")
          .select("id,business_id,branch_limit,starts_at,expires_at,status,businesses(name),subscription_plans(name)")
          .order("created_at", { ascending: false });
        if (error) throw error;
        const ids = (data ?? []).map(row => row.id);
        const { data: entitlements, error: entitlementError } = ids.length ? await client.from("subscription_branches").select("subscription_id,branch_id").in("subscription_id", ids) : { data: [], error: null };
        if (entitlementError) throw entitlementError;
        const branchCounts = new Map<string, number>();
        (entitlements ?? []).forEach(row => branchCounts.set(row.subscription_id, (branchCounts.get(row.subscription_id) || 0) + 1));
        const now = Date.now();
        const rows = (data ?? []) as unknown as Array<{ id: string; business_id: string; branch_limit: number; starts_at: string | null; expires_at: string | null; status: string; businesses: { name: string } | { name: string }[] | null; subscription_plans: { name: string } | { name: string }[] | null }>;
        if (current) setSubscriptionRecords(rows.map(row => {
          const business = Array.isArray(row.businesses) ? row.businesses[0] : row.businesses;
          const plan = Array.isArray(row.subscription_plans) ? row.subscription_plans[0] : row.subscription_plans;
          const status = row.status === "active" && row.expires_at && Date.parse(row.expires_at) <= now ? "Expired" : row.status === "active" && row.starts_at && Date.parse(row.starts_at) > now ? "Scheduled" : row.status[0].toUpperCase() + row.status.slice(1);
          return { id: row.id, businessId: row.business_id, businessName: business?.name || "Business account", planName: plan?.name || "Subscription plan", branchLimit: row.branch_limit, activeBranchCount: branchCounts.get(row.id) || 0, startsAt: row.starts_at, expiresAt: row.expires_at, status };
        }));
      } catch { if (current) { setSubscriptionRecords([]); setNotice("Could not load subscriptions. Check the billing migration and administrator access."); } }
    })();
    return () => { current = false; };
  }, [kind, configured]);
  useEffect(() => {
    if (kind !== "Businesses" || !configured) { setBusinessRecords(null); return; }
    let current = true;
    void (async () => {
      try {
        const client = createSupabaseBrowserClient();
        const [{ data: businessesRows, error: businessError }, { data: branchesRows, error: branchError }] = await Promise.all([
          client.from("businesses").select("id,name,business_type,status").order("name"),
          client.from("branches").select("id,business_id,status"),
        ]);
        if (businessError || branchError) throw businessError || branchError;
        const branchRows = branchesRows ?? [];
        const branchIds = branchRows.map(branch => branch.id);
        const { data: devicesRows, error: deviceError } = branchIds.length ? await client.from("devices").select("branch_id,status").in("branch_id", branchIds).neq("status", "revoked") : { data: [], error: null };
        if (deviceError) throw deviceError;
        const branchCounts = new Map<string, number>();
        const businessByBranch = new Map(branchRows.map(branch => [branch.id, branch.business_id] as const));
        const deviceCounts = new Map<string, number>();
        branchRows.forEach(branch => branchCounts.set(branch.business_id, (branchCounts.get(branch.business_id) ?? 0) + (branch.status === "active" ? 1 : 0)));
        (devicesRows ?? []).forEach(device => { const owner = businessByBranch.get(device.branch_id); if (owner) deviceCounts.set(owner, (deviceCounts.get(owner) ?? 0) + 1); });
        if (current) setBusinessRecords((businessesRows ?? []).map(row => ({ ...row, branchCount: branchCounts.get(row.id) ?? 0, deviceCount: deviceCounts.get(row.id) ?? 0 })) as BusinessRecord[]);
      } catch {
        if (current) { setBusinessRecords([]); setNotice("Could not load business accounts. Check administrator access and database policies."); }
      }
    })();
    return () => { current = false; };
  }, [kind, configured]);
  useEffect(() => {
    if (kind !== "Branches" || !configured) { setBranchRecords(null); return; }
    let current = true;
    void (async () => {
      try {
        const { data, error } = await createSupabaseBrowserClient().from("branches").select("id,name,address,status,businesses(name)").order("name");
        if (error) throw error;
        const rows = (data ?? []) as unknown as Array<{ id: string; name: string; address: string | null; status: string; businesses: { name: string } | { name: string }[] | null }>;
        if (current) setBranchRecords(rows.map(row => ({ id: row.id, name: row.name, businessName: (Array.isArray(row.businesses) ? row.businesses[0] : row.businesses)?.name || "Business account", address: row.address, status: row.status })));
      } catch {
        if (current) { setBranchRecords([]); setNotice("Could not load branches. Check administrator access and database policies."); }
      }
    })();
    return () => { current = false; };
  }, [kind, configured]);
  useEffect(() => {
    if (kind !== "Devices" || !configured) { setDeviceRecords(null); return; }
    let current = true;
    void (async () => {
      try {
        const client = createSupabaseBrowserClient();
        const [{ data, error }, { data: heartbeatSetting, error: heartbeatError }] = await Promise.all([
          client.from("devices").select("id,branch_id,device_name,status,last_heartbeat_at,last_sync_at,branches(name,businesses(name))").order("created_at", { ascending: false }),
          client.from("system_settings").select("value").eq("key", "device_heartbeat_seconds").maybeSingle(),
        ]);
        if (error || heartbeatError) throw error || heartbeatError;
        const heartbeatSeconds = normalizeHeartbeatSeconds(heartbeatSetting?.value);
        const rows = (data ?? []) as unknown as Array<{ id: string; branch_id: string; device_name: string; status: string; last_heartbeat_at: string | null; last_sync_at: string | null; branches: { name: string; businesses: { name: string } | { name: string }[] | null } | { name: string; businesses: { name: string } | { name: string }[] | null }[] | null }>;
        const now = Date.now();
        if (current) setDeviceRecords(rows.map(row => {
          const branch = Array.isArray(row.branches) ? row.branches[0] : row.branches;
          const business = branch ? (Array.isArray(branch.businesses) ? branch.businesses[0] : branch.businesses) : null;
          return { id: row.id, branchId: row.branch_id, name: row.device_name, branchName: branch?.name || "Branch", businessName: business?.name || "Business", status: row.status !== "active" ? "Revoked" : isHeartbeatRecent(row.last_heartbeat_at, now, heartbeatSeconds) ? "Online" : "Offline", lastSync: row.last_sync_at ? new Date(row.last_sync_at).toLocaleString("en-LK", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Colombo" }) : "Never" };
        }));
      } catch {
        if (current) { setDeviceRecords([]); setNotice("Could not load player devices. Check the migration and administrator access."); }
      }
    })();
    return () => { current = false; };
  }, [kind, configured]);
  useEffect(() => {
    if (kind !== "Music library" || !configured) { setLibraryRows(null); return; }
    let current = true;
    void (async () => {
      try {
        const { data, error } = await createSupabaseBrowserClient().from("audio_assets")
          .select("id,title,artist,mime_type,duration_seconds,is_active,tracks(categories(name))")
          .eq("asset_kind", "music").order("created_at", { ascending: false });
        if (error) throw error;
        const rows = ((data ?? []) as unknown as AudioAssetQueryRow[]).map(asset => {
          const track = Array.isArray(asset.tracks) ? asset.tracks[0] : asset.tracks;
          const duration = asset.duration_seconds == null ? "—" : `${Math.floor(asset.duration_seconds / 60)}:${String(asset.duration_seconds % 60).padStart(2, "0")}`;
          return [`♫|${asset.title}|${asset.artist || "Unknown artist"}`, track?.categories?.name || "Uncategorized", duration, "—", asset.is_active ? "Active" : "Inactive", "More"];
        });
        if (current) setLibraryRows(rows);
      } catch {
        if (current) { setLibraryRows([]); setNotice("Could not load central audio. Check the audio storage migration and administrator access."); }
      }
    })();
    return () => { current = false; };
  }, [kind, configured]);
  useEffect(() => {
    if (!selectedPayment?.receiptKey || !configured) { setReceiptUrl(""); return; }
    let current = true;
    void createSupabaseBrowserClient().storage.from("bank-payment-receipts").createSignedUrl(selectedPayment.receiptKey, 300)
      .then(({ data, error }) => { if (current && !error && data?.signedUrl) setReceiptUrl(data.signedUrl); })
      .catch(() => {});
    return () => { current = false; };
  }, [selectedPayment?.id, selectedPayment?.receiptKey, configured]);
  useEffect(() => {
    setLoaded(false);
    if (kind === "Music library") {
      getCachedAudioAssets().then((assets) => setExtraRows(assets.map(audioRow))).catch(() => {}).finally(() => setLoaded(true));
      return;
    }
    try {
      const stored = window.localStorage.getItem(`business-radio-demo:${kind}`);
      setExtraRows(stored ? JSON.parse(stored) as string[][] : []);
    } catch { setExtraRows([]); }
    setLoaded(true);
  }, [kind]);
  useEffect(() => {
    if (!loaded || kind === "Music library") return;
    try { window.localStorage.setItem(`business-radio-demo:${kind}`, JSON.stringify(extraRows)); } catch { /* Demo persistence is optional when storage is full or blocked. */ }
  }, [extraRows, kind, loaded]);
  const config: Record<string, { eyebrow: string; title: string; description: string; action: string; headers: string[]; rows: string[][] }> = {
    Businesses: { eyebrow: "CUSTOMER ACCOUNTS", title: "Businesses", description: "Manage customer accounts, branches and subscription access.", action: "Add business", headers: ["BUSINESS", "BRANCHES", "DEVICES", "PLAN", "STATUS", ""], rows: businesses.map(b => [`${b.initials}|${b.name}|${b.category}`, `${b.branches}`, `${b.devices} active`, b.plan, b.status, "More"]) },
    Branches: { eyebrow: "LOCATIONS", title: "Branches", description: "Every location, its playback device and business owner.", action: "Add branch", headers: ["BRANCH", "BUSINESS", "PLAYLIST", "DEVICE", "STATUS", ""], rows: [["C1|Colombo 01|Colombo", "Cinnamon & Co.", "Sunday mornings", "Online · 2h 14m", "Active", "More"], ["GF|Galle Fort|Galle", "Cinnamon & Co.", "Golden hour", "Online · 48m", "Active", "More"], ["KC|Kandy City|Kandy", "Good Morning Café", "Café classics", "Online · 1h 06m", "Active", "More"], ["MA|Matara|Matara", "Serendib Living", "Easy listening", "Offline · 16m", "Needs attention", "More"], ["BM|Bambalapitiya|Colombo", "Bloom Pharmacy", "Calm days", "Online · 3h 20m", "Active", "More"]] },
    Devices: { eyebrow: "PLAYER NETWORK", title: "Devices", description: "Monitor connected players and playback health across branches.", action: "Pair device", headers: ["DEVICE", "BUSINESS", "NOW PLAYING", "LAST SYNC", "STATUS", ""], rows: devices.map(d => [`${d.initials}|${d.name}|${d.branch}`, d.business, d.track, d.status === "Online" ? "Just now" : "16 min ago", d.status, "More"]) },
    "Music library": { eyebrow: "AUDIO ASSETS", title: "Music library", description: "A centrally managed collection, ready for branch playlists.", action: "Upload tracks", headers: ["TRACK", "CATEGORY", "DURATION", "PLAYS THIS MONTH", "STATUS", ""], rows: tracks.map(t => [`♫|${t.title}|${t.artist}`, t.category, t.duration, t.plays, t.status, "More"]) },
    Categories: { eyebrow: "LIBRARY ORGANIZATION", title: "Categories", description: "Curate the music categories available to every business.", action: "New category", headers: ["CATEGORY", "LANGUAGE", "TRACKS", "PLAYLISTS", "STATUS", ""], rows: [["♫|Sinhala Music|Warm contemporary & classics", "Sinhala", "182 tracks", "36 playlists", "Active", "More"], ["♫|English Music|Pop, soul & easy listening", "English", "426 tracks", "58 playlists", "Active", "More"], ["♫|Tamil Music|Melody and modern favourites", "Tamil", "106 tracks", "22 playlists", "Active", "More"], ["♫|Instrumental|Ambient sounds and piano", "Mixed", "83 tracks", "44 playlists", "Active", "More"], ["♫|Seasonal Music|A little something for the season", "Mixed", "54 tracks", "16 playlists", "Active", "More"]] },
    Playlists: { eyebrow: "CURATED AUDIO", title: "Playlists", description: "Build music experiences for different businesses and moments.", action: "Create playlist", headers: ["PLAYLIST", "TRACKS", "USED BY", "UPDATED", "STATUS", ""], rows: [["♫|Sunday mornings|Warm & unhurried", "32 tracks", "18 branches", "Today", "Active", "More"], ["♫|Golden hour|Easy listening · 4–7 PM", "48 tracks", "32 branches", "Yesterday", "Active", "More"], ["♫|Café classics|Familiar favourites", "64 tracks", "27 branches", "Nov 26", "Active", "More"], ["♫|Calm days|Relaxed instrumental mix", "28 tracks", "14 branches", "Nov 24", "Active", "More"], ["♫|Weekend energy|Bright & upbeat", "52 tracks", "39 branches", "Nov 22", "Active", "More"]] },
    "Ad campaigns": { eyebrow: "CENTRAL ADVERTISING", title: "Ad campaigns", description: "Schedule centrally managed ads and follow their proof of play.", action: "New campaign", headers: ["CAMPAIGN", "SCHEDULE", "PLAYS", "DELIVERY", "STATUS", ""], rows: campaigns.map(c => [`${c.name}|${c.advertiser}`, c.schedule, c.plays, `${c.progress}%`, c.status, "More"]) },
    Announcements: { eyebrow: "SCHEDULED AUDIO", title: "Announcements", description: "Hourly time checks and special messages for every branch.", action: "Create announcement", headers: ["ANNOUNCEMENT", "SCHEDULE", "TARGETS", "NEXT PLAY", "STATUS", ""], rows: [["◷|Hourly time announcement|English · Sri Lanka", "Every hour · at song end", "All branches", "12:00 PM", "Active", "More"], ["◷|Store opening reminder|Cinnamon & Co.", "Daily · 8:45 AM", "8 branches", "Tomorrow", "Active", "More"], ["◷|Seasonal welcome|The Sunday Edit", "Weekends · 10:00 AM", "2 branches", "Today, 10 AM", "Scheduled", "More"]] },
    "Hourly announcements": { eyebrow: "TIME ANNOUNCEMENTS", title: "Hourly announcements", description: "Choose a recorded voice or generate spoken time announcements at the branch timezone.", action: "Configure hourly audio", headers: ["ANNOUNCEMENT", "LANGUAGE", "SCHEDULE", "TARGETS", "STATUS", ""], rows: [["◷|English time announcement|Browser speech · song boundary", "English · en-LK", "Every hour", "All branches", "Active", "Edit"], ["◷|Sinhala time announcement|Pre-recorded audio", "Sinhala", "Selected hours", "Colombo region", "Not configured", "Edit"], ["◷|Tamil time announcement|Pre-recorded audio", "Tamil", "Selected hours", "Northern branches", "Not configured", "Edit"]] },
    "Scheduled announcements": { eyebrow: "BRANCH MESSAGES", title: "Scheduled announcements", description: "Plan store openings, closing reminders and customer messages.", action: "Create announcement", headers: ["ANNOUNCEMENT", "SCHEDULE", "TARGETS", "NEXT PLAY", "STATUS", ""], rows: [["◷|Store opening reminder|Cinnamon & Co.", "Daily · 8:45 AM", "8 branches", "Tomorrow", "Active", "More"], ["◷|Customer service message|Bloom Pharmacy", "Weekdays · 2:00 PM", "6 branches", "Tomorrow", "Active", "More"], ["◷|Seasonal welcome|The Sunday Edit", "Weekends · 10:00 AM", "2 branches", "Sunday, 10 AM", "Scheduled", "More"]] },
    "Seasonal campaigns": { eyebrow: "SEASONAL AUDIO", title: "Seasonal campaigns", description: "Coordinate timely music and promotional audio across selected branches.", action: "Create seasonal campaign", headers: ["CAMPAIGN", "AUDIO MIX", "RUN DATES", "TARGETS", "STATUS", ""], rows: [["☀|Year-end in store|Music · ads · welcome", "Warm festive mix", "Dec 01–31, 2026", "All active branches", "Scheduled", "More"], ["☀|New year, new mood|Light music refresh", "Relaxed instrumental", "Jan 01–15, 2027", "Cafés & dining", "Draft", "More"]] },
    "Subscription plans": { eyebrow: "PLAN CATALOG", title: "Subscription plans", description: "Set branch allowances and editable monthly or annual pricing.", action: "Create plan", headers: ["PLAN", "BILLING", "BRANCHES", "PRICE", "STATUS", ""], rows: [["Starter|For a single location", "Monthly", "1 branch", "Rs. 2,500", "Active", "Edit"], ["Small Business|For growing teams", "Monthly", "3 branches", "Rs. 6,000", "Active", "Edit"], ["Business Plus|For established businesses", "Monthly", "5 branches", "Rs. 9,000", "Active", "Edit"], ["Enterprise|Flexible multi-branch plan", "Monthly", "10 branches", "Rs. 15,000", "Active", "Edit"], ["Starter Annual|Twelve month term", "Yearly", "1 branch", "Rs. 30,000", "Active", "Edit"]] },
    Subscriptions: { eyebrow: "BILLING & ACCESS", title: "Subscriptions", description: "Review active entitlements, branch allowances and renewal dates.", action: "Subscription workflow", headers: ["BUSINESS", "PLAN", "BRANCHES", "RENEWAL DATE", "STATUS", ""], rows: businesses.map((b, i) => [`${b.initials}|${b.name}|${b.category}`, b.plan, `${b.branches} / ${b.plan === "Enterprise" ? 10 : b.plan === "Business Plus" ? 5 : 3}`, ["Dec 12, 2026", "Dec 04, 2026", "Nov 29, 2026", "Dec 16, 2026", "Jan 02, 2027"][i], b.status === "Payment due" ? "Payment due" : "Active", "More"]) },
    Payments: { eyebrow: "BANK TRANSFER VERIFICATION", title: "Payments", description: "Review submitted transfers and keep an auditable approval history.", action: "Payment instructions", headers: ["BUSINESS", "ORDER", "AMOUNT", "SUBMITTED", "STATUS", ""], rows: [["SL|Serendib Living|Business Plus · 5 branches", "BR-2026-0248", "Rs. 9,000", "Today · 10:18 AM", "Pending review", "Review"], ["GM|Good Morning Café|Small Business · 3 branches", "BR-2026-0246", "Rs. 6,000", "Yesterday · 3:42 PM", "Pending review", "Review"], ["SE|The Sunday Edit|Small Business · 2 branches", "BR-2026-0241", "Rs. 6,000", "Nov 27 · 11:20 AM", "Pending review", "Review"], ["CC|Cinnamon & Co.|Business Plus · 5 branches", "BR-2026-0238", "Rs. 9,000", "Nov 25 · 9:12 AM", "Approved", "View"]] },
    "Activation codes": { eyebrow: "SUBSCRIPTION REDEMPTION", title: "Activation codes", description: "Track code status using its non-secret suffix. Full codes are shown only once after payment approval.", action: "Codes issue after approval", headers: ["BUSINESS", "CODE", "ENTITLEMENT", "EXPIRES", "STATUS", ""], rows: [["CC|Cinnamon & Co.", "BRD-••••-••••-9XQA", "5 branches · 1 month", "Dec 08, 2026", "Redeemed", "View"], ["GM|Good Morning Café", "BRD-••••-••••-2PWR", "3 branches · 1 month", "Dec 10, 2026", "Issued", "More"], ["SL|Serendib Living", "BRD-••••-••••-7KME", "5 branches · 1 month", "Dec 12, 2026", "Issued", "More"]] },
    Analytics: { eyebrow: "PLATFORM PERFORMANCE", title: "Analytics", description: "Explore listening, campaign delivery and subscription growth.", action: "Export report", headers: ["METRIC", "THIS MONTH", "LAST MONTH", "CHANGE", "TREND", ""], rows: [["◉|Total playback|Across all branches", "128,642 hrs", "114,420 hrs", "+12.4%", "Growing", "View"], ["♫|Completed ad plays|Verified proof of play", "84,204", "70,992", "+18.6%", "Growing", "View"], ["▣|Active businesses|Paying customer accounts", "218", "202", "+7.9%", "Growing", "View"], ["◷|Device uptime|Network average", "96.3%", "95.8%", "+0.5%", "Growing", "View"]] },
    Reports: { eyebrow: "EXPORTS & HISTORY", title: "Reports", description: "Download clear, shareable records for the platform and its customers.", action: "Create report", headers: ["REPORT", "SCOPE", "DATE RANGE", "CREATED BY", "FORMAT", ""], rows: [["▤|Advertisement proof of play|Completed campaign plays", "All businesses", "Nov 1–29, 2026", "Nimal Silva", "CSV", "Download"], ["▤|Subscription revenue|Paid and pending orders", "Platform wide", "Nov 1–29, 2026", "Nimal Silva", "PDF", "Download"], ["▤|Device health summary|Uptime and last heartbeat", "All branches", "Nov 1–29, 2026", "System", "CSV", "Download"]] },
    "System settings": { eyebrow: "PLATFORM CONFIGURATION", title: "System settings", description: "Manage defaults that keep the listening experience consistent.", action: "Save changes", headers: ["SETTING", "VALUE", "SCOPE", "LAST UPDATED", "STATUS", ""], rows: [["◷|Default timezone|Branch playback schedule", "Asia/Colombo", "Platform default", "Nov 21, 2026", "Active", "Edit"], ["♫|Announcement behavior|When music is playing", "Play at song boundary", "All branches", "Nov 18, 2026", "Active", "Edit"], ["◉|Device heartbeat|Presence interval", "Every 60 seconds", "All devices", "Nov 16, 2026", "Active", "Edit"], ["▤|Offline campaign grace|Cached campaign validity", "24 hours", "All devices", "Nov 16, 2026", "Active", "Edit"]] },
  };
  const page = config[kind] || config.Businesses;
  const paymentByOrderCode = new Map((paymentRecords ?? []).map(payment => [payment.orderCode, payment]));
  const paymentRows = (paymentRecords ?? []).map(payment => {
    const initials = payment.businessName.split(/\s+/).slice(0, 2).map(word => word[0]).join("").toUpperCase();
    const state = payment.status === "pending" ? "Pending review" : payment.status === "approved" ? "Approved" : "Rejected";
    return [`${initials}|${payment.businessName}|${payment.planName} · ${payment.branchQuantity} branches`, payment.orderCode, `Rs. ${payment.amount.toLocaleString("en-LK")}`, payment.createdAt, state, payment.status === "pending" ? "Review" : "View"];
  });
  const categoryTableRows = (categoryRecords ?? []).map(category => [`♫|${category.name}|Central music category`, category.language || "Mixed", "— tracks", "— playlists", category.is_active ? "Active" : "Inactive", "More"]);
  const planTableRows = (planRecords ?? []).map(plan => [`${plan.name}|${plan.duration_months} month${plan.duration_months === 1 ? "" : "s"}`, plan.duration_months >= 12 ? "Yearly" : "Monthly", `${plan.branch_limit} branches`, `Rs. ${Number(plan.price_lkr).toLocaleString("en-LK")}`, plan.is_active ? "Active" : "Inactive", "Edit"]);
  const businessTableRows = (businessRecords ?? []).map(business => [`${business.name.split(/\s+/).slice(0, 2).map(word => word[0]).join("").toUpperCase()}|${business.name}|${business.business_type || "Business account"}`, String(business.branchCount), `${business.deviceCount} active`, "—", business.status[0].toUpperCase() + business.status.slice(1), "More"]);
  const branchTableRows = (branchRecords ?? []).map(branch => [`${branch.name.slice(0, 2).toUpperCase()}|${branch.name}|${branch.address || "Address not set"}`, branch.businessName, "Not assigned", "Not paired", branch.status[0].toUpperCase() + branch.status.slice(1), "More"]);
  const deviceTableRows = (deviceRecords ?? []).map(device => [`${device.name.slice(0, 2).toUpperCase()}|${device.name}|${device.branchName}|${device.id}`, device.businessName, "—", device.lastSync, device.status, device.status === "Revoked" ? "View" : "Revoke"]);
  const activationTableRows = (activationRecords ?? []).map(code => [`${code.businessName.split(/\s+/).slice(0, 2).map(word => word[0]).join("").toUpperCase()}|${code.businessName}|Activation code|${code.id}`, `BRD-••••-••••-${code.codeHint}`, `${code.branchLimit} branches · ${code.durationMonths} month${code.durationMonths === 1 ? "" : "s"}`, new Date(code.redeemBy).toLocaleDateString("en-LK", { dateStyle: "medium", timeZone: "Asia/Colombo" }), code.status, code.status === "Issued" ? "Revoke" : code.status === "Revoked" && Date.parse(code.redeemBy) > Date.now() ? "Reinstate" : "View"]);
  const subscriptionTableRows = (subscriptionRecords ?? []).map(subscription => [`${subscription.businessName.split(/\s+/).slice(0, 2).map(word => word[0]).join("").toUpperCase()}|${subscription.businessName}|${subscription.id.slice(0, 8).toUpperCase()}|${subscription.id}`, subscription.planName, `${subscription.activeBranchCount} / ${subscription.branchLimit}`, subscription.expiresAt ? new Date(subscription.expiresAt).toLocaleDateString("en-LK", { dateStyle: "medium", timeZone: "Asia/Colombo" }) : "Not activated", subscription.status, "View"]);
  const categoryByName = new Map((categoryRecords ?? []).map(category => [category.name, category]));
  const planByName = new Map((planRecords ?? []).map(plan => [plan.name, plan]));
  const branchByName = new Map((branchRecords ?? []).map(branch => [branch.name, branch]));
  const deviceByName = new Map((deviceRecords ?? []).map(device => [device.id, device]));
  const activationById = new Map((activationRecords ?? []).map(code => [code.id, code]));
  const subscriptionById = new Map((subscriptionRecords ?? []).map(subscription => [subscription.id, subscription]));
  const rows = kind === "Payments" && paymentRecords !== null ? paymentRows : kind === "Music library" && configured ? libraryRows ?? [] : kind === "Categories" && configured ? categoryTableRows : kind === "Subscription plans" && configured ? planTableRows : kind === "Businesses" && configured ? businessTableRows : kind === "Branches" && configured ? branchTableRows : kind === "Devices" && configured ? deviceTableRows : kind === "Activation codes" && configured ? activationTableRows : kind === "Subscriptions" && configured ? subscriptionTableRows : [...page.rows, ...extraRows];
  const statusColumnIndex = Math.max(0, page.headers.findIndex(header => /status|state/i.test(header)));
  const statusOptions = [...new Set(rows.map(row => row[statusColumnIndex]).filter(Boolean))];
  const filtered = rows.filter(row => row.join(" ").toLowerCase().includes(search.toLowerCase()) && (statusFilter === "All statuses" || row[statusColumnIndex] === statusFilter));
  const pageSize = 10;
  const pageCount = Math.max(1, Math.ceil(filtered.length / pageSize));
  const displayedRows = filtered.slice(tablePage * pageSize, (tablePage + 1) * pageSize);
  const exportCsv = (fileName = `${kind.toLowerCase().replace(/\s+/g, "-")}.csv`) => {
    const quote = (value: string) => `"${value.replace(/"/g, '""')}"`;
    const content = [page.headers, ...filtered].map(row => row.map(quote).join(",")).join("\r\n");
    const url = URL.createObjectURL(new Blob([content], { type: "text/csv;charset=utf-8" }));
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = fileName;
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    setNotice("CSV export downloaded.");
    window.setTimeout(() => setNotice(""), 2500);
  };
  const addRecord = async () => {
    if (["Analytics", "Reports"].includes(kind)) { exportCsv(); return; }
    if (kind === "Activation codes") { setNotice("A single-use code is issued automatically when an administrator approves a bank payment."); window.setTimeout(() => setNotice(""), 3500); return; }
    if (kind === "Subscriptions") { setNotice("A subscription becomes active when its owner redeems the code issued after payment approval."); window.setTimeout(() => setNotice(""), 3500); return; }
    if (["Payments", "System settings"].includes(kind)) {
      setNotice(kind === "Payments" ? "Bank details and verification become active after payment services are connected." : "This action is ready to connect to the reporting service.");
      window.setTimeout(() => setNotice(""), 3000);
      return;
    }
    if (configured && kind === "Businesses") {
      const values = await dialogs.form({ title: "Add a business", description: "Create the account and connect its registered owner. The owner must sign up before you add them.", confirmLabel: "Create business", fields: [
        { name: "name", label: "Business name", placeholder: "Serendib Café", required: true },
        { name: "businessType", label: "Business type", placeholder: "Café, hotel, retail…", required: false },
        { name: "ownerEmail", label: "Owner sign-in email", type: "email", placeholder: "owner@example.com", required: true },
        { name: "phone", label: "Contact phone", type: "tel", placeholder: "+94 …", required: false },
      ] });
      if (!values?.name.trim() || !values.ownerEmail.trim()) return;
      const name = values.name; const businessType = values.businessType || ""; const ownerEmail = values.ownerEmail; const phone = values.phone.trim() || null;
      const { data, error } = await createSupabaseBrowserClient().rpc("create_business_account", { target_name: name.trim(), target_type: businessType.trim(), target_owner_email: ownerEmail.trim(), target_phone: phone });
      if (error || !data) { setNotice(error?.message || "Business account could not be created."); window.setTimeout(() => setNotice(""), 4500); return; }
      setBusinessRecords(current => [{ id: data as string, name: name.trim(), business_type: businessType || null, status: "active", branchCount: 0, deviceCount: 0 }, ...(current ?? [])]);
      setNotice(`${name.trim()} created. ${ownerEmail.trim()} is assigned as the business owner.`);
      window.setTimeout(() => setNotice(""), 3500);
      return;
    }
    if (configured && kind === "Branches") {
      const values = await dialogs.form({ title: "Add a branch", description: "Choose the business that owns this location, then enter the branch details.", confirmLabel: "Create branch", fields: [
        { name: "businessId", label: "Business", type: "select", required: true, options: (businessRecords ?? []).filter(item => item.status === "active").map(item => ({ value: item.id, label: item.name })) },
        { name: "name", label: "Branch name", placeholder: "Colombo Fort", required: true },
        { name: "address", label: "Street address", placeholder: "Optional", required: false },
      ] });
      if (!values?.businessId || !values.name.trim()) return;
      const client = createSupabaseBrowserClient();
      const { data: business, error: businessError } = await client.from("businesses").select("id,name").eq("id", values.businessId).maybeSingle();
      if (businessError || !business) { setNotice("Parent business was not found. Copy its name from the Businesses page."); return; }
      const name = values.name; const address = values.address.trim() || null;
      const { data: settings, error: settingsError } = await client.from("system_settings").select("key,value").in("key", ["default_timezone", "announcement_behavior", "offline_cache_hours"]);
      if (settingsError) { setNotice("Platform playback defaults could not be loaded. Try again."); return; }
      const defaults = new Map((settings ?? []).map(row => [row.key, row.value]));
      const timezone = String(defaults.get("default_timezone") || "Asia/Colombo");
      const announcementBehavior = defaults.get("announcement_behavior") === "interrupt" ? "interrupt" : "song_boundary";
      const offlineCacheHours = Math.min(168, Math.max(1, Number(defaults.get("offline_cache_hours") || 24)));
      const { data, error } = await client.from("branches").insert({ business_id: business.id, name: name.trim(), address, timezone }).select("id,name,address,status").single();
      if (error || !data) { setNotice(error?.message.includes("branch limit") ? "The business has reached its active subscription branch limit." : "Branch could not be created."); return; }
      const { error: playbackError } = await client.from("branch_playback_settings").upsert({ branch_id: data.id, volume: 70, offline_cache_hours: offlineCacheHours, announcement_behavior: announcementBehavior }, { onConflict: "branch_id" });
      setBranchRecords(current => [{ id: data.id, name: data.name, businessName: business.name, address: data.address, status: data.status }, ...(current ?? [])]);
      setNotice(playbackError ? `${data.name} was created, but its playback defaults could not be applied.` : `${data.name} branch created for ${business.name}.`);
      window.setTimeout(() => setNotice(""), 3000);
      return;
    }
    if (configured && kind === "Devices") {
      const values = await dialogs.form({ title: "Pair a player", description: "Choose an active branch and give this listening device a name.", confirmLabel: "Create pairing", fields: [
        { name: "branchId", label: "Active branch", type: "select", required: true, options: (branchRecords ?? []).filter(item => item.status === "active").map(item => ({ value: item.id, label: `${item.name} · ${item.businessName}` })) },
        { name: "deviceName", label: "Player name", placeholder: "Front counter player", required: true },
      ] });
      if (!values?.branchId || !values.deviceName.trim()) return;
      const client = createSupabaseBrowserClient();
      const { data: branch, error: branchError } = await client.from("branches").select("id,name,businesses(name)").eq("id", values.branchId).eq("status", "active").maybeSingle();
      if (branchError || !branch) { setNotice("Active branch was not found. Branch names must be unique for pairing."); return; }
      const deviceName = values.deviceName;
      const { data, error } = await client.rpc("pair_branch_device", { target_branch: branch.id, target_name: deviceName.trim() });
      if (error || !data || typeof data !== "object") { setNotice(error?.message || "Device pairing could not be created."); return; }
      const pairing = data as { device_id?: string; credential?: string };
      if (!pairing.device_id || !pairing.credential) { setNotice("Pairing service returned an incomplete device credential."); return; }
      const branchBusiness = Array.isArray(branch.businesses) ? branch.businesses[0] : branch.businesses;
      setDeviceRecords(current => [{ id: pairing.device_id as string, branchId: branch.id, name: deviceName.trim(), branchName: branch.name, businessName: branchBusiness?.name || "Business", status: "Offline", lastSync: "Never" }, ...(current ?? [])]);
      setIssuedPairing({ deviceId: pairing.device_id, credential: pairing.credential });
      return;
    }
    if (configured && kind === "Categories") {
      const values = await dialogs.form({ title: "Add a music category", description: "Keep the library easy to browse. Category names must be unique.", confirmLabel: "Add category", fields: [
        { name: "name", label: "Category name", placeholder: "Sinhala classics", required: true },
        { name: "language", label: "Language", value: "mixed", placeholder: "Sinhala, English, Tamil or mixed", required: false },
      ] });
      if (!values?.name.trim()) return;
      const name = values.name; const language = values.language.trim() || "mixed";
      const { data, error } = await createSupabaseBrowserClient().from("categories").insert({ name: name.trim(), language }).select("id,name,language,is_active").single();
      if (error || !data) { setNotice(error?.message.includes("duplicate") ? "That category already exists." : "Category could not be created."); return; }
      setCategoryRecords(current => [...(current ?? []), data as CategoryRecord].sort((a, b) => a.name.localeCompare(b.name)));
      setNotice(`${data.name} category created.`);
      window.setTimeout(() => setNotice(""), 2500);
      return;
    }
    if (configured && kind === "Subscription plans") {
      const values = await dialogs.form({ title: "Create a subscription plan", description: "Set the allowance and monthly price in Sri Lankan rupees.", confirmLabel: "Create plan", fields: [
        { name: "name", label: "Plan name", placeholder: "Small business", required: true },
        { name: "branches", label: "Included branches", type: "number", value: "1", min: 1, required: true },
        { name: "duration", label: "Duration in months", type: "number", value: "1", min: 1, required: true },
        { name: "price", label: "Price (LKR)", type: "number", value: "2500", min: 0, required: true },
      ] });
      if (!values?.name.trim()) return;
      const name = values.name; const branches = Number(values.branches); const duration = Number(values.duration); const price = Number(values.price);
      if (![branches, duration, price].every(Number.isFinite) || branches < 1 || duration < 1 || price < 0) { setNotice("Enter a valid branch allowance, duration and price."); return; }
      const { data, error } = await createSupabaseBrowserClient().from("subscription_plans").insert({ name: name.trim(), branch_limit: Math.floor(branches), duration_months: Math.floor(duration), price_lkr: price }).select("id,name,duration_months,branch_limit,price_lkr,is_active").single();
      if (error || !data) { setNotice(error?.message.includes("duplicate") ? "A plan with that name and duration already exists." : "Subscription plan could not be created."); return; }
      setPlanRecords(current => [...(current ?? []), data as PlanRecord].sort((a, b) => a.duration_months - b.duration_months || a.branch_limit - b.branch_limit));
      setNotice(`${data.name} plan created.`);
      window.setTimeout(() => setNotice(""), 2500);
      return;
    }
    const name = await dialogs.prompt("Name", "", { title: `Add ${kind.toLowerCase().replace(/s$/, "")}`, description: "Choose a clear name people on your team will recognize." });
    if (!name?.trim()) return;
    const clean = name.trim();
    const initials = clean.split(/\s+/).slice(0, 2).map(word => word[0]).join("").toUpperCase();
    const templates: Record<string, string[]> = {
      Businesses: [`${initials}|${clean}|New account`, "0", "0 active", "Starter", "Pending setup", "More"],
      Branches: [`${initials}|${clean}|New location`, "Cinnamon & Co.", "Choose a playlist", "Not paired", "Active", "More"],
      Devices: [`${initials}|${clean}|New device`, "Cinnamon & Co.", "Waiting for pairing", "Never", "Pending", "More"],
      Categories: [`♫|${clean}|New music category`, "Mixed", "0 tracks", "0 playlists", "Active", "More"],
      Playlists: [`♫|${clean}|New playlist`, "0 tracks", "0 branches", "Today", "Active", "More"],
      "Ad campaigns": [`${clean}|New advertiser`, "Every 5 songs", "0", "0%", "Draft", "More"],
      Announcements: [`◷|${clean}|Custom announcement`, "Custom schedule", "Select branches", "Not scheduled", "Draft", "More"],
      "Hourly announcements": [`◷|${clean}|Time announcement`, "English", "Every hour", "All branches", "Draft", "Edit"],
      "Scheduled announcements": [`◷|${clean}|Branch message`, "Custom schedule", "Select branches", "Not scheduled", "Draft", "More"],
      "Seasonal campaigns": [`☀|${clean}|Seasonal audio campaign`, "Choose audio mix", "Set run dates", "Select branches", "Draft", "More"],
      "Subscription plans": [`${initials}|${clean}|New editable plan`, "Monthly", "Set branch allowance", "Set price", "Active", "Edit"],
      Subscriptions: [`${initials}|${clean}|New subscription`, "Starter", "0 / 1", "Not set", "Pending", "More"],
      "Activation codes": [`${initials}|${clean}`, "Issued after payment approval", "1 branch · 1 month", "Not set", "Pending", "More"],
    };
    const row = templates[kind];
    if (row) setExtraRows(current => [...current, row]);
    else setNotice("This workflow needs a connected service.");
    window.setTimeout(() => setNotice(""), 2500);
  };
  const uploadAudio = async (files: FileList | null) => {
    if (!files?.length) return;
    const oversized = Array.from(files).find(file => file.size > 100 * 1024 * 1024);
    if (oversized) { setNotice(`${oversized.name} is larger than the 100 MB upload limit.`); window.setTimeout(() => setNotice(""), 3500); return; }
    try {
      const assets = await saveAudioFiles(files);
      if (!configured) {
        setExtraRows(current => [...current, ...assets.map(audioRow)]);
        setNotice(`${assets.length} audio file${assets.length === 1 ? "" : "s"} cached on this device.`);
      } else {
        const client = createSupabaseBrowserClient();
        const { data: { user }, error: userError } = await client.auth.getUser();
        if (userError || !user) throw new Error("Sign in again before uploading central audio.");
        const details = await dialogs.form({ title: assets.length === 1 ? "Add track details" : "Add library details", description: "Files upload directly to your private Cloudflare R2 bucket. Audio files can be up to 100 MB each.", confirmLabel: "Upload to library", fields: [
          { name: "artist", label: "Artist or source", placeholder: "Optional", required: false },
          { name: "categoryName", label: "Category", placeholder: "Use an existing category name or leave blank", required: false },
        ] });
        if (!details) return;
        const artist = details.artist.trim() || null;
        const categoryName = details.categoryName.trim();
        let categoryId: string | null = null;
        if (categoryName) {
          const { data: category, error } = await client.from("categories").select("id").ilike("name", categoryName).maybeSingle();
          if (error) throw error;
          if (!category) throw new Error(`The category “${categoryName}” does not exist. Create it in Categories first.`);
          categoryId = category.id;
        }
        const addedRows: string[][] = [];
        for (const asset of assets) {
          if (asset.size > 100 * 1024 * 1024) throw new Error(`${asset.fileName} is larger than the 100 MB upload limit.`);
          const storageKey = await uploadAudioToR2(asset.audio, asset.fileName, asset.mimeType);
          const { data: audioRowData, error: assetError } = await client.from("audio_assets").insert({ title: asset.title, artist, storage_key: storageKey, mime_type: normalizedClientAudioMime(asset.mimeType), file_size: asset.size, duration_seconds: asset.durationSeconds, checksum_sha256: asset.checksum, asset_kind: "music", uploaded_by: user.id }).select("id").single();
          if (assetError || !audioRowData) {
            await deleteAudioFromR2(storageKey).catch(() => undefined);
            throw new Error(assetError?.message || `Could not save metadata for ${asset.fileName}.`);
          }
          const { error: trackError } = await client.from("tracks").insert({ audio_asset_id: audioRowData.id, category_id: categoryId });
          if (trackError) {
            await client.from("audio_assets").delete().eq("id", audioRowData.id);
            await deleteAudioFromR2(storageKey).catch(() => undefined);
            throw new Error(`Could not add ${asset.fileName} to the track library: ${trackError.message}`);
          }
          const duration = asset.durationSeconds == null ? "—" : `${Math.floor(asset.durationSeconds / 60)}:${String(asset.durationSeconds % 60).padStart(2, "0")}`;
          const row = [`♫|${asset.title}|${artist || "Unknown artist"}`, categoryName || "Uncategorized", duration, "—", "Active", "More"];
          addedRows.push(row);
          setLibraryRows(current => [row, ...(current ?? [])]);
        }
        setNotice(`${addedRows.length} track${addedRows.length === 1 ? "" : "s"} uploaded to the central library and cached on this device.`);
      }
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Could not cache these audio files.");
    }
    window.setTimeout(() => setNotice(""), 3500);
  };
  const submitPaymentReview = async (approve: boolean) => {
    if (!selectedPayment || !configured) return;
    if (approve && !(await dialogs.confirm("Confirm that the deposit reached the official bank account before activating this subscription.", { title: "Approve this payment?", confirmLabel: "Approve payment" }))) return;
    const note = approve ? reviewMessage.trim() : (await dialogs.prompt("Reason for rejection", reviewMessage, { title: "Reject this payment", description: "Add a short note so the business knows what to fix.", type: "textarea", required: true, confirmLabel: "Reject payment" }))?.trim();
    if (!approve && !note) return;
    setReviewBusy(true);
    try {
      const client = createSupabaseBrowserClient();
      const { data, error } = await client.rpc("review_bank_payment", { target_payment: selectedPayment.id, approve, review_message: note || null });
      if (error) throw error;
      if (approve && typeof data !== "string") throw new Error("The payment was approved but no activation code was returned.");
      setPaymentRecords(current => current?.map(payment => payment.id === selectedPayment.id ? { ...payment, status: approve ? "approved" : "rejected" } : payment) ?? null);
      setSelectedPayment(null);
      setReviewMessage("");
      if (approve) setIssuedCode(data as string);
      else setNotice("Payment rejected and recorded in the audit log.");
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Payment review could not be completed.");
    } finally { setReviewBusy(false); }
  };
  const headingAction = kind === "System settings" ? null : kind === "Music library" ? <label className="button-primary upload-button"><Plus size={17} /> {page.action}<input type="file" accept="audio/*,.mp3,.aac,.wav,.m4a,.ogg" multiple onChange={event => { void uploadAudio(event.target.files); event.currentTarget.value = ""; }} /></label> : kind === "Reports" ? <div className="heading-actions"><button className="button-secondary" onClick={() => window.print()}>Save as PDF</button><button className="button-primary" onClick={() => exportCsv()}><Plus size={17} /> Export CSV</button></div> : <button className="button-primary" onClick={addRecord}><Plus size={17} /> {page.action}</button>;
  return <>
    <PageHeading eyebrow={page.eyebrow} title={page.title} description={page.description} action={headingAction} />
    {kind === "System settings" ? <SystemSettings configured={configured} notify={notifySettings} /> : <section className="panel table-panel"><div className="table-toolbar"><label className="table-search"><Search size={16} /><input value={search} onChange={e => { setSearch(e.target.value); setTablePage(0); }} placeholder={`Search ${kind.toLowerCase()}...`} /></label><div><button className="button-secondary" onClick={() => { setSearch(""); setStatusFilter("All statuses"); setTablePage(0); }}>Clear filters</button><label className="status-filter"><span>Status</span><select className="button-secondary" value={statusFilter} onChange={event => { setStatusFilter(event.target.value); setTablePage(0); }}><option>All statuses</option>{statusOptions.map(status => <option key={status}>{status}</option>)}</select></label></div></div><div className="table-scroll"><table><thead><tr>{page.headers.map(h => <th key={h}>{h}</th>)}</tr></thead><tbody>{displayedRows.length === 0 ? <tr><td colSpan={page.headers.length}><div className="table-empty"><strong>{search || statusFilter !== "All statuses" ? "No matching records" : `No ${kind.toLowerCase()} yet`}</strong><span>{search || statusFilter !== "All statuses" ? "Try changing your search or status filter." : "Create your first record to get started."}</span>{!search && statusFilter === "All statuses" && kind !== "Music library" && <button className="button-primary" onClick={() => void addRecord()}>{page.action}</button>}</div></td></tr> : displayedRows.map((row, i) => <tr key={`${row[0]}-${i}`}>{row.map((cell, j) => <td key={`${cell}-${j}`}>{j === 0 ? <EntityCell value={cell} /> : j === row.length - 2 ? <StatusCell value={cell} /> : j === row.length - 1 ? <button className="row-more" onClick={async () => { const payment = paymentByOrderCode.get(row[1]); if (kind === "Payments" && payment && cell === "Review") { setSelectedPayment(payment); setReviewMessage(""); return; } if (kind === "Activation codes" && configured && cell === "View") { const code = activationById.get(row[0].split("|")[3]); if (code) void dialogs.alert(`${code.businessName} · BRD-••••-••••-${code.codeHint} · ${code.status} · ${code.branchLimit} branches · ${code.durationMonths} months · redeem by ${new Date(code.redeemBy).toLocaleDateString("en-LK", { dateStyle: "medium", timeZone: "Asia/Colombo" })}`); return; } if (kind === "Activation codes" && configured && (cell === "Revoke" || cell === "Reinstate")) { const code = activationById.get(row[0].split("|")[3]); if (!code) return; const targetRevoked = cell === "Revoke"; if (!await dialogs.confirm(`${targetRevoked ? "Revoke" : "Reinstate"} the code ending ${code.codeHint} for ${code.businessName}?`)) return; void (async () => { const { error } = await createSupabaseBrowserClient().rpc("set_activation_code_revoked", { target_code: code.id, target_revoked: targetRevoked }); if (error) { setNotice(error.message); return; } const nextStatus = targetRevoked ? "Revoked" : Date.parse(code.redeemBy) <= Date.now() ? "Expired" : "Issued"; setActivationRecords(current => current?.map(item => item.id === code.id ? { ...item, status: nextStatus } : item) ?? null); setNotice(`Code ending ${code.codeHint} ${targetRevoked ? "revoked" : "reinstated"}.`); })(); return; } if (kind === "Subscriptions" && configured && cell === "View") { const subscription = subscriptionById.get(row[0].split("|")[3]); if (subscription) void dialogs.alert(`${subscription.businessName} · ${subscription.planName} · ${subscription.status} · ${subscription.activeBranchCount} of ${subscription.branchLimit} branches · Expires ${subscription.expiresAt ? new Date(subscription.expiresAt).toLocaleDateString("en-LK", { dateStyle: "medium", timeZone: "Asia/Colombo" }) : "not activated"}`); return; } if (kind === "Devices" && configured && cell === "Revoke") { const device = deviceByName.get(row[0].split("|")[3]); if (device && await dialogs.confirm(`Revoke ${device.name}? This disconnects the player until it is paired again.`)) { void (async () => { const { error } = await createSupabaseBrowserClient().rpc("revoke_branch_device", { target_device: device.id }); if (error) { setNotice("Device could not be revoked."); return; } setDeviceRecords(current => current?.map(item => item.id === device.id ? { ...item, status: "Revoked" } : item) ?? null); setNotice(`${device.name} revoked.`); })(); } return; } if (kind === "Branches" && configured) { const branch = branchByName.get(row[0].split("|")[1]); if (branch && await dialogs.confirm(`${branch.status === "active" ? "Deactivate" : "Activate"} ${branch.name}?`)) { const status = branch.status === "active" ? "inactive" : "active"; void (async () => { const { error } = await createSupabaseBrowserClient().from("branches").update({ status }).eq("id", branch.id); if (error) { setNotice("Branch status could not be changed."); return; } setBranchRecords(current => current?.map(item => item.id === branch.id ? { ...item, status } : item) ?? null); setNotice(`${branch.name} ${status}.`); })(); } return; } if (kind === "Businesses" && configured) { const business = businessRecords?.find(item => item.name === row[0].split("|")[1]); if (business && await dialogs.confirm(`${business.status === "active" ? "Suspend" : "Reactivate"} ${business.name}?`)) { const status = business.status === "active" ? "suspended" : "active"; void (async () => { const { error } = await createSupabaseBrowserClient().from("businesses").update({ status }).eq("id", business.id); if (error) { setNotice("Business status could not be changed."); return; } setBusinessRecords(current => current?.map(item => item.id === business.id ? { ...item, status } : item) ?? null); setNotice(`${business.name} ${status}.`); })(); } return; } if (kind === "Categories" && configured) { const category = categoryByName.get(row[0].split("|")[1]); if (category) { void (async () => { const nextActive = !category.is_active; const { error } = await createSupabaseBrowserClient().from("categories").update({ is_active: nextActive }).eq("id", category.id); if (error) { setNotice("Category status could not be changed."); return; } setCategoryRecords(current => current?.map(item => item.id === category.id ? { ...item, is_active: nextActive } : item) ?? null); setNotice(`${category.name} ${nextActive ? "activated" : "deactivated"}.`); })(); return; } } if (kind === "Subscription plans" && configured && cell === "Edit") { const plan = planByName.get(row[0].split("|")[0]); if (plan) { void (async () => { const values = await dialogs.form({ title: `Edit ${plan.name}`, description: "Update the branch allowance, billing period and monthly price.", confirmLabel: "Save plan", fields: [{ name: "name", label: "Plan name", value: plan.name }, { name: "branches", label: "Included branches", type: "number", value: String(plan.branch_limit), min: 1, step: 1 }, { name: "duration", label: "Duration in months", type: "number", value: String(plan.duration_months), min: 1, step: 1 }, { name: "price", label: "Monthly price in LKR", type: "number", value: String(plan.price_lkr), min: 0, step: 1 }] }); if (!values) return; const name = values.name; const branches = Number(values.branches); const duration = Number(values.duration); const price = Number(values.price); if (!name.trim() || ![branches, duration, price].every(Number.isFinite) || branches < 1 || duration < 1 || price < 0) { setNotice("Enter valid plan details."); return; } const { data, error } = await createSupabaseBrowserClient().from("subscription_plans").update({ name: name.trim(), branch_limit: Math.floor(branches), duration_months: Math.floor(duration), price_lkr: price }).eq("id", plan.id).select("id,name,duration_months,branch_limit,price_lkr,is_active").single(); if (error || !data) { setNotice("Plan could not be updated. Confirm its name and duration are unique."); return; } setPlanRecords(current => current?.map(item => item.id === plan.id ? data as PlanRecord : item) ?? null); setNotice("Subscription plan updated."); })(); return; } } if (cell === "Download") { exportCsv(`${row[0].split("|")[1]?.toLowerCase().replace(/\s+/g, "-") || "report"}.csv`); return; } setNotice(cell === "Review" ? "Connect Supabase to load payment submissions for review." : "Connect a backend to make this record available for editing."); }}>{cell === "More" ? <Ellipsis size={19} /> : cell}</button> : <span className={cell.startsWith("Rs.") ? "amount" : ""}>{cell}</span>}</td>)}</tr>)}</tbody></table></div><div className="table-footer"><span>Showing <strong>{filtered.length ? tablePage * pageSize + 1 : 0}–{Math.min((tablePage + 1) * pageSize, filtered.length)}</strong> of <strong>{filtered.length}</strong> results</span><div className="pagination"><button disabled={tablePage === 0} onClick={() => setTablePage(value => Math.max(0, value - 1))}>Previous</button><span className="page-number" aria-current="page">{tablePage + 1} / {pageCount}</span><button disabled={tablePage >= pageCount - 1} onClick={() => setTablePage(value => Math.min(pageCount - 1, value + 1))}>Next</button></div></div></section>}
    {kind === "Payments" && <div className="bottom-note"><span className="note-icon"><ShieldCheck size={15} /></span><span>Payment approvals are recorded in the administrator audit log.</span></div>}
    {issuedPairing && <div className="review-backdrop"><section className="review-dialog" role="dialog" aria-modal="true" aria-label="Device paired"><button className="review-close" onClick={() => setIssuedPairing(null)} aria-label="Close"><X size={18}/></button><span className="review-icon success"><Check size={19}/></span><span className="eyebrow">DEVICE PAIRED</span><h2>Pairing credential</h2><p>Copy this credential into the player once. The database stores only its hash, and this value will not be shown again.</p><div className="issued-code">{issuedPairing.credential}<button onClick={() => { void navigator.clipboard.writeText(issuedPairing.credential).then(() => setNotice("Device credential copied.")); }}><Copy size={13}/>Copy</button></div><a className="receipt-link" href={`/player/${encodeURIComponent(issuedPairing.deviceId)}`} target="_blank" rel="noreferrer">Open this device player <ArrowRight size={14}/></a><button className="button-primary review-primary" onClick={() => setIssuedPairing(null)}>Done</button></section></div>}
    {(selectedPayment || issuedCode) && <div className="review-backdrop"><section className="review-dialog" role="dialog" aria-modal="true" aria-label={issuedCode ? "Activation code issued" : "Review bank transfer"}>
      <button className="review-close" onClick={() => { setSelectedPayment(null); setIssuedCode(""); }} aria-label="Close"><X size={18}/></button>
      {issuedCode ? <><span className="review-icon success"><Check size={19}/></span><span className="eyebrow">PAYMENT APPROVED</span><h2>Activation code issued</h2><p>Share this single-use code with the business owner. It is shown only once.</p><div className="issued-code">{issuedCode}<button onClick={() => { void navigator.clipboard.writeText(issuedCode).then(() => setNotice("Activation code copied.")); }}><Copy size={13}/>Copy</button></div><button className="button-primary review-primary" onClick={() => setIssuedCode("")}>Done</button></> : selectedPayment && <><span className="eyebrow">BANK TRANSFER</span><h2>Review payment</h2><p>Confirm the bank deposit before approving the subscription.</p><div className="review-business"><span className="entity-avatar lavender">{selectedPayment.businessName.split(/\s+/).slice(0,2).map(word=>word[0]).join("").toUpperCase()}</span><span><strong>{selectedPayment.businessName}</strong><small>{selectedPayment.planName} · {selectedPayment.branchQuantity} branches · {selectedPayment.orderCode}</small></span></div><div className="review-details"><div><small>Amount transferred</small><strong>Rs. {selectedPayment.amount.toLocaleString("en-LK")}</strong></div><div><small>Transaction reference</small><strong>{selectedPayment.transactionReference}</strong></div><div><small>Submitted</small><strong>{selectedPayment.createdAt}</strong></div></div><label className="review-note-label">Internal review note<textarea value={reviewMessage} onChange={event => setReviewMessage(event.target.value)} placeholder="Optional note for the audit log" /></label>{selectedPayment.receiptKey ? receiptUrl ? <a className="receipt-link" href={receiptUrl} target="_blank" rel="noreferrer">View private bank receipt <ArrowRight size={14}/></a> : <span className="receipt-link muted">Preparing secure receipt link…</span> : <span className="receipt-link muted">No receipt file was attached.</span>}<div className="review-actions"><button className="button-secondary" disabled={reviewBusy} onClick={() => void submitPaymentReview(false)}>Reject payment</button><button className="button-primary" disabled={reviewBusy} onClick={() => void submitPaymentReview(true)}>{reviewBusy ? "Saving…" : "Approve & issue code"}</button></div></>}
    </section></div>}
    {notice && <div className="toast"><Check size={15} />{notice}</div>}
  </>;
}


function audioRow(asset: CachedAudioAsset): string[] {
  const duration = asset.durationSeconds == null ? "—" : `${Math.floor(asset.durationSeconds / 60)}:${String(asset.durationSeconds % 60).padStart(2, "0")}`;
  return [`♫|${asset.title}|${asset.artist}`, `${asset.mimeType.split("/")[1]?.toUpperCase() || "Audio"} · Local cache`, duration, "0", "Available", "More"];
}

function EntityCell({ value }: { value: string }) {
  const [avatar, title, subtitle] = value.split("|");
  return <div className="entity-cell"><span className={`entity-avatar ${avatar === "♫" || avatar === "◷" || avatar === "▤" ? "entity-symbol" : "lavender"}`}>{avatar === "♫" ? <Music2 size={17} /> : avatar === "◷" ? <Clock3 size={17} /> : avatar === "▤" ? <FileAudio size={17} /> : avatar}</span><span><strong>{title}</strong>{subtitle && <small>{subtitle}</small>}</span></div>;
}

function StatusCell({ value }: { value: string }) {
  let cls = "pill-gray";
  if (/active|online|approved|available|live|redeemed|growing/i.test(value)) cls = "pill-green";
  else if (/pending|payment due|attention|offline/i.test(value)) cls = "pill-amber";
  else if (/scheduled|issued/i.test(value)) cls = "pill-blue";
  return <span className={`pill ${cls}`}><i />{value}</span>;
}

export function Admin() {
  const [active, setActive] = useState("Overview");
  const [mobileMenu, setMobileMenu] = useState(false);
  const [toast, setToast] = useState("");
  const [adminIdentity, setAdminIdentity] = useState({ displayName: "Platform administrator", roleLabel: "Super administrator" });
  useEffect(() => {
    if (!isSupabaseConfigured()) { setAdminIdentity({ displayName: "Preview administrator", roleLabel: "Preview mode" }); return; }
    let current = true;
    void (async () => {
      try {
        const client = createSupabaseBrowserClient();
        const { data: { user } } = await client.auth.getUser();
        if (!current || !user) return;
        const { data: profile } = await client.from("profiles").select("display_name").eq("id", user.id).maybeSingle();
        if (current) setAdminIdentity({ displayName: profile?.display_name || user.email?.split("@")[0] || "Platform administrator", roleLabel: "Super administrator" });
      } catch { /* The server route already checks the platform role. */ }
    })();
    return () => { current = false; };
  }, []);
  const showToast = (message: string) => { setToast(message); window.setTimeout(() => setToast(""), 2500); };
  const specialContent = active === "Ad campaigns" || active === "Seasonal campaigns" ? <AdminCampaignManager /> : ["Announcements", "Hourly announcements", "Scheduled announcements"].includes(active) ? <AdminAnnouncementManager kind={active} /> : ["Analytics", "Reports"].includes(active) ? <ReportsDashboard /> : active === "Playlists" ? <AdminPlaylistManager /> : null;
  return <div className="app-shell"><Sidebar active={active} setActive={setActive} mobile={mobileMenu} close={() => setMobileMenu(false)} displayName={adminIdentity.displayName} roleLabel={adminIdentity.roleLabel} /><div className="main-area"><Header title={active} openMenu={() => setMobileMenu(true)} setActive={setActive} /><main className="content-area">{active === "Overview" ? <Overview setActive={setActive} /> : specialContent || <DataTable key={active} kind={active} />}</main><footer className="app-footer"><span>© 2026 Beluga Radio</span><span>Built for every branch to feel in sync.</span><span className="footer-links"><a href="mailto:support@businessradio.lk">Support</a></span></footer></div>{toast && <div className="toast"><Check size={16} />{toast}</div>}</div>;
}

export default function Home() { return <Admin />; }
