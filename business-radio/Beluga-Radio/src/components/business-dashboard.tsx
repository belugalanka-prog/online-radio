"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Activity, ArrowRight, AudioLines, Bell, Building2, ChevronDown, Clock3, Headphones, MoreHorizontal, Music2, Plus, Radio, Search, Settings2, Volume2 } from "lucide-react";
import { createSupabaseBrowserClient, isSupabaseConfigured } from "@/lib/supabase/client";
import { isHeartbeatRecent, normalizeHeartbeatSeconds } from "@/lib/device-status";
import { useAppDialogs } from "@/components/app-dialogs";

const initialBranches = [
  { name: "Colombo 01", address: "12 Galle Road, Colombo 03", timezone: "Asia/Colombo", playlist: "Sunday mornings", device: "Online", track: "Golden Hour · JVKE", color: "lavender" },
  { name: "Galle Fort", address: "34 Lighthouse Street, Galle", timezone: "Asia/Colombo", playlist: "Golden hour", device: "Online", track: "Put Your Records On · Corinne Bailey Rae", color: "mint" },
  { name: "Kandy City", address: "88 Dalada Veediya, Kandy", timezone: "Asia/Colombo", playlist: "Café classics", device: "Online", track: "Sunset Lover · Petit Biscuit", color: "peach" },
  { name: "Matara", address: "25 Anagarika Dharmapala Mawatha", timezone: "Asia/Colombo", playlist: "Calm days", device: "Offline", track: "Last seen 10:42 AM", color: "blue" },
];

type BranchCardData = (typeof initialBranches)[number] & { id?: string; playerDeviceId?: string; volume?: number; offlineCacheHours?: number; announcementBehavior?: "song_boundary" | "interrupt" };
type PlaylistCardData = { id?: string; branchId?: string; name: string; tracks: number; branches: number; editable?: boolean };
type LibraryTrackCard = { id: string; title: string; artist: string; category: string };
type SubscriptionPlan = { id: string; name: string; branch_limit: number; price_lkr: number | string; duration_months: number };
type BankInstructions = { bank_name?: string; account_name?: string; account_number?: string; branch?: string; instructions?: string };

const initialPlaylists: PlaylistCardData[] = [
  { name: "Sunday mornings", tracks: 32, branches: 4 },
  { name: "Golden hour", tracks: 48, branches: 3 },
  { name: "Café classics", tracks: 64, branches: 2 },
];

type PlaybackReportRow = { event_kind: string; event_status: string; branch_id: string; branch_name: string; business_id: string; business_name: string; device_name: string; track_title: string | null; campaign_name: string | null; announcement_title: string | null; started_at: string; completed_at: string | null; recorded_offline: boolean };
type BusinessDashboardProps = { businessId: string; assignedBranchIds?: string[]; managedBranchIds?: string[]; canManageBusiness: boolean; canManageBilling: boolean; displayName: string; roleLabel: string };

export function BusinessDashboard({ businessId, assignedBranchIds, managedBranchIds = [], canManageBusiness, canManageBilling, displayName, roleLabel }: BusinessDashboardProps) {
  const dialogs = useAppDialogs();
  const [branches, setBranches] = useState<BranchCardData[]>(businessId ? [] : initialBranches);
  const [playlists, setPlaylists] = useState<PlaylistCardData[]>(businessId ? [] : initialPlaylists);
  const [availableTracks, setAvailableTracks] = useState<LibraryTrackCard[]>([]);
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [editingPlaylist, setEditingPlaylist] = useState<PlaylistCardData | null>(null);
  const [selectedTrackIds, setSelectedTrackIds] = useState<string[]>([]);
  const [savingPlaylist, setSavingPlaylist] = useState(false);
  const [notice, setNotice] = useState("");
  const [businessName, setBusinessName] = useState(businessId ? "Your business" : "Cinnamon & Co.");
  const [planName, setPlanName] = useState(businessId ? "Subscription" : "Business Plus");
  const [planPrice, setPlanPrice] = useState(businessId ? 0 : 9000);
  const [planDuration, setPlanDuration] = useState(1);
  const [subscriptionActive, setSubscriptionActive] = useState(!businessId);
  const [branchLimit, setBranchLimit] = useState(businessId ? 0 : 5);
  const [expiresAt, setExpiresAt] = useState(businessId ? "" : "December 12, 2026");
  const [loadingActual, setLoadingActual] = useState(Boolean(businessId));
  const [planOptions, setPlanOptions] = useState<SubscriptionPlan[]>([]);
  const [selectedPlanId, setSelectedPlanId] = useState("");
  const [selectedBranchQuantity, setSelectedBranchQuantity] = useState(1);
  const [bankInstructions, setBankInstructions] = useState<BankInstructions | null>(null);
  const [paymentFormOpen, setPaymentFormOpen] = useState(false);
  const [transactionReference, setTransactionReference] = useState("");
  const [receiptFile, setReceiptFile] = useState<File | null>(null);
  const [paymentSubmitting, setPaymentSubmitting] = useState(false);
  const [playbackReport, setPlaybackReport] = useState<PlaybackReportRow[]>([]);
  const [reportLoading, setReportLoading] = useState(Boolean(businessId));
  const canManageThisBranch = (branch: BranchCardData) => canManageBusiness || Boolean(branch.id && managedBranchIds.includes(branch.id));
  useEffect(() => {
    if (businessId) {
      let current = true;
      void (async () => {
        try {
          const client = createSupabaseBrowserClient();
          const [{ data: business }, { data: branchRows, error: branchError }, { data: playlistRows }, { data: subscription }, { data: planRows }, { data: platformSettings, error: platformSettingsError }] = await Promise.all([
            client.from("businesses").select("name,business_type").eq("id", businessId).maybeSingle(),
            (() => { let query = client.from("branches").select("id,name,address,timezone,status").eq("business_id", businessId).order("name"); if (assignedBranchIds !== undefined) query = query.in("id", assignedBranchIds); return query; })(),
            client.from("playlists").select("id,name,business_id,branch_id").eq("business_id", businessId).eq("is_active", true).order("name"),
            client.from("business_subscriptions").select("plan_id,branch_limit,starts_at,expires_at,subscription_plans(name,price_lkr,duration_months)").eq("business_id", businessId).eq("status", "active").lte("starts_at", new Date().toISOString()).gt("expires_at", new Date().toISOString()).order("expires_at", { ascending: false }).limit(1).maybeSingle(),
            client.from("subscription_plans").select("id,name,branch_limit,price_lkr,duration_months").eq("is_active", true).order("price_lkr"),
            client.from("system_settings").select("key,value").in("key", ["bank_transfer_instructions", "default_timezone", "announcement_behavior", "offline_cache_hours", "device_heartbeat_seconds"]),
          ]);
          if (branchError || platformSettingsError) throw branchError || platformSettingsError;
          const platformValues = new Map((platformSettings ?? []).map(row => [row.key, row.value]));
          const heartbeatSeconds = normalizeHeartbeatSeconds(platformValues.get("device_heartbeat_seconds"));
          const defaultOfflineHours = Math.min(168, Math.max(1, Number(platformValues.get("offline_cache_hours")) || 24));
          const defaultAnnouncementBehavior = platformValues.get("announcement_behavior") === "interrupt" ? "interrupt" : "song_boundary";
          const { data: globalPlaylistRows } = await client.from("playlists").select("id,name,business_id,branch_id").is("business_id", null).is("branch_id", null).eq("is_active", true).order("name");
          const actualBranches = (branchRows ?? []) as Array<{ id: string; name: string; address: string | null; timezone: string; status: string }>;
          const ids = actualBranches.map(branch => branch.id);
          const { data: branchPlaylistRows } = ids.length ? await client.from("playlists").select("id,name,business_id,branch_id").in("branch_id", ids).eq("is_active", true).order("name") : { data: [] };
          const allPlaylistRows = [...(playlistRows ?? []), ...(globalPlaylistRows ?? []), ...(branchPlaylistRows ?? [])];
          const playlistIds = allPlaylistRows.map(playlist => playlist.id);
          const [{ data: trackRows, error: trackError }, { data: playlistTrackRows }] = await Promise.all([
            client.from("tracks").select("id,categories(name),audio_assets!inner(title,artist,is_active)").eq("audio_assets.is_active", true).order("created_at"),
            playlistIds.length ? client.from("playlist_tracks").select("playlist_id,track_id").in("playlist_id", playlistIds) : Promise.resolve({ data: [] }),
          ]);
          if (trackError) throw trackError;
          const [{ data: settings }, { data: deviceRows }] = ids.length ? await Promise.all([
            client.from("branch_playback_settings").select("branch_id,playlist_id,volume,offline_cache_hours,announcement_behavior").in("branch_id", ids),
            client.from("devices").select("id,branch_id,status,last_heartbeat_at").in("branch_id", ids).neq("status", "revoked"),
          ]) : [{ data: [] }, { data: [] }];
          const playlistNames = new Map(allPlaylistRows.map(playlist => [playlist.id, playlist.name] as const));
          const trackCounts = new Map<string, number>();
          (playlistTrackRows ?? []).forEach(row => trackCounts.set(row.playlist_id, (trackCounts.get(row.playlist_id) ?? 0) + 1));
          const settingsByBranch = new Map((settings ?? []).map(setting => [setting.branch_id, setting] as const));
          const devicesByBranch = new Map((deviceRows ?? []).map(device => [device.branch_id, device] as const));
          const colors = ["lavender", "mint", "peach", "blue", "rose"];
          if (!current) return;
          setBusinessName(business?.name || "Your business");
          setBranches(actualBranches.map((branch, index) => {
            const device = devicesByBranch.get(branch.id);
            const onlineNow = isHeartbeatRecent(device?.last_heartbeat_at || null, Date.now(), heartbeatSeconds);
            const branchSettings = settingsByBranch.get(branch.id);
            const playlistId = branchSettings?.playlist_id;
            return { id: branch.id, playerDeviceId: device?.id, name: branch.name, address: branch.address || "Add a branch address", timezone: branch.timezone || "Asia/Colombo", playlist: playlistId ? playlistNames.get(playlistId) || "Playlist unavailable" : "Choose a playlist", device: device ? onlineNow ? "Online" : "Offline" : "Not paired", track: device ? onlineNow ? "Player connected" : "Last heartbeat received" : "Pair an audio player to get started", color: colors[index % colors.length], volume: branchSettings?.volume ?? 70, offlineCacheHours: branchSettings?.offline_cache_hours ?? defaultOfflineHours, announcementBehavior: branchSettings?.announcement_behavior ?? defaultAnnouncementBehavior };
          }));
          setPlaylists(allPlaylistRows.map(playlist => ({ id: playlist.id, branchId: playlist.branch_id || undefined, name: playlist.name, tracks: trackCounts.get(playlist.id) ?? 0, branches: (settings ?? []).filter(setting => setting.playlist_id === playlist.id).length, editable: Boolean(playlist.business_id && canManageBusiness) || Boolean(playlist.branch_id && (canManageBusiness || managedBranchIds.includes(playlist.branch_id))) })));
          setAvailableTracks(((trackRows ?? []) as Array<{ id: string; categories: { name: string } | { name: string }[] | null; audio_assets: { title: string; artist: string | null } | { title: string; artist: string | null }[] }>).map(row => {
            const audio = Array.isArray(row.audio_assets) ? row.audio_assets[0] : row.audio_assets;
            const category = Array.isArray(row.categories) ? row.categories[0] : row.categories;
            return { id: row.id, title: audio?.title || "Untitled track", artist: audio?.artist || "Unknown artist", category: category?.name || "Uncategorized" };
          }));
          const availablePlans = (planRows ?? []) as SubscriptionPlan[];
          setPlanOptions(availablePlans);
          setBankInstructions((platformValues.get("bank_transfer_instructions") ?? null) as BankInstructions | null);
          if (availablePlans.length) {
            setSelectedPlanId(subscription?.plan_id || availablePlans.find(plan => plan.branch_limit >= Math.max(actualBranches.length, 1))?.id || availablePlans[0].id);
            setSelectedBranchQuantity(Math.max(actualBranches.length, 1));
          }
          if (subscription) {
            setSubscriptionActive(true);
            const plan = Array.isArray(subscription.subscription_plans) ? subscription.subscription_plans[0] : subscription.subscription_plans;
            setPlanName(plan?.name || "Active plan");
            setPlanPrice(Number(plan?.price_lkr || 0));
            setPlanDuration(Number(plan?.duration_months || 1));
            setBranchLimit(subscription.branch_limit);
            if (subscription.expires_at) setExpiresAt(new Date(subscription.expires_at).toLocaleDateString("en-LK", { dateStyle: "long", timeZone: "Asia/Colombo" }));
          } else setSubscriptionActive(false);
        } catch {
          if (current) { setBranches([]); setNotice("Business data could not be loaded. Check your membership and Supabase policies."); }
        } finally { if (current) setLoadingActual(false); }
      })();
      return () => { current = false; };
    }
    try {
      const stored = window.localStorage.getItem("business-radio-demo-branches");
      if (stored) setBranches(JSON.parse(stored) as BranchCardData[]);
      const savedPlaylists = window.localStorage.getItem("business-radio-demo-playlists");
      if (savedPlaylists) setPlaylists(JSON.parse(savedPlaylists) as typeof initialPlaylists);
    } catch { /* Keep the preview branches if local storage is unavailable. */ }
  }, [businessId, assignedBranchIds, managedBranchIds, canManageBusiness]);
  useEffect(() => {
    if (!businessId || !isSupabaseConfigured()) { setReportLoading(false); return; }
    let current = true;
    const to = new Date(); const from = new Date(to.getTime() - 30 * 86400000);
    void Promise.resolve(createSupabaseBrowserClient().rpc("get_playback_summary", { target_from: from.toISOString(), target_to: to.toISOString() }))
      .then(({ data, error }) => {
        if (error) throw error;
        const rows = ((data ?? []) as PlaybackReportRow[]).filter(row => row.business_id === businessId && (assignedBranchIds === undefined || assignedBranchIds.includes(row.branch_id)));
        if (current) setPlaybackReport(rows);
      }).catch(() => { if (current) setNotice("Playback reports could not be loaded. Apply the reports migration and check membership access."); })
      .finally(() => { if (current) setReportLoading(false); });
    return () => { current = false; };
  }, [businessId, assignedBranchIds]);
  const redeemCode = async () => {
    const code = await dialogs.prompt("Activation code", "", { title: "Redeem activation code", description: "Enter the one-time code sent after your payment is approved.", placeholder: "BRD-XXXX-XXXX-XXXX" });
    if (!code?.trim()) return;
    if (!isSupabaseConfigured()) {
      setNotice("Connect Supabase to validate and redeem activation codes.");
      window.setTimeout(() => setNotice(""), 3500);
      return;
    }
    try {
      const client = createSupabaseBrowserClient();
      const { data, error } = await client.rpc("redeem_activation_code", { raw_code: code.trim() });
      if (error) throw error;
      if (data) {
        const { data: activeSubscription } = await client.from("business_subscriptions").select("plan_id,branch_limit,starts_at,expires_at,subscription_plans(name,price_lkr,duration_months)").eq("business_id", businessId).eq("status", "active").lte("starts_at", new Date().toISOString()).gt("expires_at", new Date().toISOString()).order("expires_at", { ascending: false }).limit(1).maybeSingle();
        setSubscriptionActive(Boolean(activeSubscription));
        if (activeSubscription) {
          const plan = Array.isArray(activeSubscription.subscription_plans) ? activeSubscription.subscription_plans[0] : activeSubscription.subscription_plans;
          setPlanName(plan?.name || "Active plan"); setPlanPrice(Number(plan?.price_lkr || 0)); setPlanDuration(Number(plan?.duration_months || 1)); setBranchLimit(activeSubscription.branch_limit);
          setExpiresAt(new Date(activeSubscription.expires_at).toLocaleDateString("en-LK", { dateStyle: "long", timeZone: "Asia/Colombo" }));
        }
        setNotice("Subscription activated. Your eligible branches are ready.");
      } else setNotice("That code could not be redeemed. Check it or contact your administrator.");
    } catch {
      setNotice("That code could not be redeemed. Check it or contact your administrator.");
    }
    window.setTimeout(() => setNotice(""), 4000);
  };
  const submitBankPayment = async () => {
    const plan = planOptions.find(option => option.id === selectedPlanId);
    if (!businessId || !plan) { setNotice("Choose an available subscription plan first."); return; }
    if (selectedBranchQuantity < branches.length || selectedBranchQuantity > plan.branch_limit) { setNotice(`Choose between ${branches.length} and ${plan.branch_limit} branches for this plan.`); return; }
    if (!transactionReference.trim()) { setNotice("Enter the bank transaction reference."); return; }
    if (!receiptFile) { setNotice("Attach your bank receipt to submit the transfer."); return; }
    if (receiptFile.size > 10 * 1024 * 1024) { setNotice("The receipt must be 10 MB or smaller."); return; }
    if (!/\.(pdf|png|jpe?g)$/i.test(receiptFile.name)) { setNotice("Use a PDF, PNG or JPG receipt."); return; }
    setPaymentSubmitting(true);
    try {
      const client = createSupabaseBrowserClient();
      const { data: { user }, error: userError } = await client.auth.getUser();
      if (userError || !user) throw new Error("Sign in again before submitting a payment.");
      const { data: orderId, error: orderError } = await client.rpc("create_subscription_order", { target_business: businessId, target_plan: plan.id, target_branch_quantity: selectedBranchQuantity });
      if (orderError || !orderId) throw new Error(orderError?.message || "A payment order could not be created. Check your subscription access.");
      const safeName = receiptFile.name.replace(/[^a-zA-Z0-9._-]/g, "_");
      const receiptKey = `${businessId}/${orderId}/${crypto.randomUUID()}-${safeName}`;
      const { error: uploadError } = await client.storage.from("bank-payment-receipts").upload(receiptKey, receiptFile, { contentType: receiptFile.type || "application/octet-stream", upsert: false });
      if (uploadError) throw new Error("The receipt upload failed. Check the private receipt bucket and try again.");
      const { error: paymentError } = await client.from("payments").insert({ order_id: orderId, transaction_reference: transactionReference.trim(), receipt_storage_key: receiptKey, submitted_by: user.id });
      if (paymentError) {
        await client.storage.from("bank-payment-receipts").remove([receiptKey]);
        throw new Error(paymentError.message.toLowerCase().includes("duplicate") ? "That transaction reference has already been submitted." : "The transfer could not be submitted. Check the transaction reference and try again.");
      }
      setPaymentFormOpen(false);
      setTransactionReference("");
      setReceiptFile(null);
      setNotice("Bank transfer submitted. Your administrator will verify the deposit.");
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Bank transfer could not be submitted.");
    } finally {
      setPaymentSubmitting(false);
      window.setTimeout(() => setNotice(""), 5000);
    }
  };
  const addBranch = async () => {
    if (!canManageBusiness) { setNotice("Only business owners and administrators can add branches."); return; }
    if (branches.length >= branchLimit) {
      setNotice(`All ${branchLimit} branch spaces in your plan are in use.`);
      window.setTimeout(() => setNotice(""), 3000);
      return;
    }
    const values = await dialogs.form({ title: "Add a branch", description: `You can manage up to ${branchLimit} branches on your current plan.`, confirmLabel: "Add branch", fields: [
      { name: "name", label: "Branch name", placeholder: "Colombo Fort", required: true },
      { name: "address", label: "Street address", placeholder: "Optional", required: false },
    ] });
    if (!values?.name.trim()) return;
    const name = values.name;
    const address = values.address.trim() || "Add a branch address";
    if (businessId) {
      const client = createSupabaseBrowserClient();
      const { data: settings, error: settingsError } = await client.from("system_settings").select("key,value").in("key", ["default_timezone", "announcement_behavior", "offline_cache_hours"]);
      if (settingsError) { setNotice("Platform playback defaults could not be loaded. Try again or contact your administrator."); window.setTimeout(() => setNotice(""), 3500); return; }
      const defaults = new Map((settings ?? []).map(row => [row.key, row.value]));
      const timezone = String(defaults.get("default_timezone") || "Asia/Colombo");
      const behavior = defaults.get("announcement_behavior") === "interrupt" ? "interrupt" : "song_boundary";
      const offlineHours = Math.min(168, Math.max(1, Number(defaults.get("offline_cache_hours") || 24)));
      const { data, error } = await client.from("branches").insert({ business_id: businessId, name: name.trim(), address, timezone }).select("id,name,address").single();
      if (error) { setNotice(error.message.includes("branch limit") ? "Your active subscription branch limit has been reached." : "Branch could not be added. Check your subscription and permissions."); window.setTimeout(() => setNotice(""), 3500); return; }
      const { error: playbackError } = await client.from("branch_playback_settings").upsert({ branch_id: data.id, volume: 70, offline_cache_hours: offlineHours, announcement_behavior: behavior }, { onConflict: "branch_id" });
      const nextBranches = [...branches, { id: data.id, name: data.name, address: data.address || "Add a branch address", timezone, playlist: "Choose a playlist", device: "Not paired", track: "Pair an audio player to get started", color: "rose" }];
      setBranches(nextBranches);
      setNotice(playbackError ? `${name.trim()} was added, but its playback defaults could not be applied.` : `${name.trim()} has been added.`);
      window.setTimeout(() => setNotice(""), 2500);
      return;
    }
    const nextBranches = [...branches, { name: name.trim(), address, timezone: "Asia/Colombo", playlist: "Choose a playlist", device: "Not paired", track: "Pair an audio player to get started", color: "rose" }];
    setBranches(nextBranches);
    try { window.localStorage.setItem("business-radio-demo-branches", JSON.stringify(nextBranches)); } catch { /* Preview still works for this session. */ }
    setNotice(`${name.trim()} has been added`);
    window.setTimeout(() => setNotice(""), 2500);
  };
  const createPlaylist = async () => {
    if (!canManageBusiness) { setNotice("Ask a business owner to create a shared playlist."); return; }
    const name = await dialogs.prompt("Playlist name", "", { title: "Create a playlist", description: "Give this collection a name your branch team will recognize.", placeholder: "Lunch service" });
    if (!name?.trim()) return;
    if (businessId) {
      const client = createSupabaseBrowserClient();
      const { data, error } = await client.from("playlists").insert({ business_id: businessId, name: name.trim() }).select("id,name").single();
      if (error) { setNotice("Playlist could not be created. Check the account permissions."); window.setTimeout(() => setNotice(""), 3000); return; }
      setPlaylists(current => [...current, { id: data.id, name: data.name, tracks: 0, branches: 0, editable: true }]);
      setNotice(`${data.name} playlist created. Add music from the available library next.`);
      window.setTimeout(() => setNotice(""), 3000);
      return;
    }
    const next = [...playlists, { name: name.trim(), tracks: 0, branches: 0, editable: true }];
    setPlaylists(next);
    try { window.localStorage.setItem("business-radio-demo-playlists", JSON.stringify(next)); } catch { /* Keep changes for this session. */ }
    setNotice(`${name.trim()} playlist created. Add music from the available library next.`);
    window.setTimeout(() => setNotice(""), 3000);
  };
  const createBranchPlaylist = async (branch: BranchCardData) => {
    if (!businessId || !branch.id || !canManageThisBranch(branch)) { setNotice("You do not have access to create a playlist for this branch."); window.setTimeout(() => setNotice(""), 2500); return; }
    const name = await dialogs.prompt("Playlist name", "", { title: `Playlist for ${branch.name}`, description: "This playlist will be assigned to this branch.", placeholder: "Morning service" });
    if (!name?.trim()) return;
    const client = createSupabaseBrowserClient();
    const { data, error } = await client.from("playlists").insert({ branch_id: branch.id, name: name.trim() }).select("id,name,branch_id").single();
    if (error || !data) { setNotice("Branch playlist could not be created. Check your access to this branch."); window.setTimeout(() => setNotice(""), 3000); return; }
    const { error: assignError } = await client.from("branch_playback_settings").upsert({ branch_id: branch.id, playlist_id: data.id }, { onConflict: "branch_id" });
    if (assignError) { setNotice("Playlist created, but it could not be assigned to this branch."); window.setTimeout(() => setNotice(""), 3000); return; }
    setPlaylists(current => [...current, { id: data.id, branchId: branch.id, name: data.name, tracks: 0, branches: 1, editable: true }]);
    setBranches(current => current.map(item => item.id === branch.id ? { ...item, playlist: data.name } : item));
    setNotice(`${data.name} is assigned to ${branch.name}. Add tracks from the music library.`);
    window.setTimeout(() => setNotice(""), 3500);
  };
  const editBranch = async (branch: BranchCardData) => {
    if (!businessId || !branch.id || !canManageBusiness) return;
    const values = await dialogs.form({ title: `Edit ${branch.name}`, description: "Update the branch name, address and local time zone.", confirmLabel: "Save changes", fields: [
      { name: "name", label: "Branch name", value: branch.name, required: true },
      { name: "address", label: "Street address", value: branch.address === "Add a branch address" ? "" : branch.address, required: false },
      { name: "timezone", label: "Time zone", value: branch.timezone || "Asia/Colombo", placeholder: "Asia/Colombo", required: true },
    ] });
    if (!values?.name.trim() || !values.timezone.trim()) return;
    const name = values.name; const address = values.address; const timezone = values.timezone;
    const { error } = await createSupabaseBrowserClient().from("branches").update({ name: name.trim(), address: address.trim() || null, timezone: timezone.trim() }).eq("id", branch.id).eq("business_id", businessId);
    if (error) { setNotice("Branch details could not be updated. Check that the timezone is a valid IANA name."); window.setTimeout(() => setNotice(""), 3000); return; }
    setBranches(current => current.map(item => item.id === branch.id ? { ...item, name: name.trim(), address: address.trim() || "Add a branch address", timezone: timezone.trim() } : item));
    setNotice(`${name.trim()} branch details updated.`); window.setTimeout(() => setNotice(""), 3000);
  };
  const copyPlaylistToBranch = async (branch: BranchCardData) => {
    if (!businessId || !branch.id || !canManageBusiness) return;
    const sources = playlists.filter(item => item.id && item.tracks > 0);
    if (!sources.length) { setNotice("Add tracks to a playlist before copying it to a branch."); window.setTimeout(() => setNotice(""), 2500); return; }
    const values = await dialogs.form({ title: `Copy a playlist to ${branch.name}`, description: "Choose a playlist with tracks, then give the branch its own copy.", confirmLabel: "Copy playlist", fields: [
      { name: "sourceId", label: "Source playlist", type: "select", required: true, options: sources.map(item => ({ value: item.id as string, label: `${item.name} · ${item.tracks} tracks${item.branchId ? ` · ${branches.find(candidate => candidate.id === item.branchId)?.name || "Branch playlist"}` : " · Shared"}` })) },
      { name: "name", label: "Name the copy", placeholder: `${branch.name} playlist`, required: true },
    ] });
    const source = values ? sources.find(item => item.id === values.sourceId) : null;
    if (!source?.id) return;
    const name = values?.name;
    if (!name?.trim()) return;
    const client = createSupabaseBrowserClient();
    const [{ data: sourceSettings }, { data: sourceTracks, error: tracksError }] = await Promise.all([
      client.from("playlists").select("description,shuffle_enabled,repeat_mode,crossfade_seconds,default_volume").eq("id", source.id).maybeSingle(),
      client.from("playlist_tracks").select("track_id").eq("playlist_id", source.id).order("position"),
    ]);
    if (tracksError) { setNotice("Source playlist tracks could not be loaded."); return; }
    const { data: copy, error: createError } = await client.from("playlists").insert({ branch_id: branch.id, name: name.trim(), description: sourceSettings?.description, shuffle_enabled: sourceSettings?.shuffle_enabled ?? false, repeat_mode: sourceSettings?.repeat_mode ?? "off", crossfade_seconds: sourceSettings?.crossfade_seconds ?? 0, default_volume: sourceSettings?.default_volume ?? 70 }).select("id,name,branch_id").single();
    if (createError || !copy) { setNotice("Playlist copy could not be created. Check branch access."); return; }
    const trackIds = (sourceTracks ?? []).map(row => row.track_id);
    const { error: saveError } = await client.rpc("save_business_playlist_tracks", { target_playlist: copy.id, target_track_ids: trackIds });
    if (saveError) {
      await client.from("playlists").delete().eq("id", copy.id);
      setNotice("Playlist tracks could not be copied. Check the available music library."); return;
    }
    const { error: assignError } = await client.from("branch_playback_settings").upsert({ branch_id: branch.id, playlist_id: copy.id }, { onConflict: "branch_id" });
    if (assignError) { setNotice("Playlist was copied, but it could not be assigned to the branch."); return; }
    setPlaylists(current => [...current, { id: copy.id, branchId: branch.id, name: copy.name, tracks: trackIds.length, branches: 1, editable: true }]);
    setBranches(current => current.map(item => item.id === branch.id ? { ...item, playlist: copy.name } : item));
    setNotice(`${copy.name} copied and assigned to ${branch.name}.`); window.setTimeout(() => setNotice(""), 3500);
  };
  const openPlaylistEditor = async (playlist: PlaylistCardData) => {
    if (!businessId || !playlist.id || !playlist.editable) {
      setNotice("Create a business playlist to edit its track list.");
      window.setTimeout(() => setNotice(""), 2500);
      return;
    }
    const { data, error } = await createSupabaseBrowserClient().from("playlist_tracks").select("track_id").eq("playlist_id", playlist.id).order("position");
    if (error) { setNotice("Playlist tracks could not be loaded."); window.setTimeout(() => setNotice(""), 2500); return; }
    setSelectedTrackIds((data ?? []).map(row => row.track_id));
    setEditingPlaylist(playlist);
  };
  const savePlaylistTracks = async () => {
    if (!editingPlaylist?.id) return;
    setSavingPlaylist(true);
    const { error } = await createSupabaseBrowserClient().rpc("save_business_playlist_tracks", { target_playlist: editingPlaylist.id, target_track_ids: selectedTrackIds });
    setSavingPlaylist(false);
    if (error) { setNotice("Playlist changes could not be saved. Check your playlist access and active music library."); window.setTimeout(() => setNotice(""), 3000); return; }
    setPlaylists(current => current.map(playlist => playlist.id === editingPlaylist.id ? { ...playlist, tracks: selectedTrackIds.length } : playlist));
    setEditingPlaylist(null);
    setNotice(`${editingPlaylist.name} now has ${selectedTrackIds.length} track${selectedTrackIds.length === 1 ? "" : "s"}.`);
    window.setTimeout(() => setNotice(""), 3000);
  };
  const assignPlaylist = async (index: number) => {
    if (!canManageThisBranch(branches[index])) { setNotice("You do not have access to change this branch playlist."); window.setTimeout(() => setNotice(""), 2500); return; }
    const values = await dialogs.form({ title: `Choose music for ${branches[index].name}`, description: "Select the playlist this branch should play.", confirmLabel: "Assign playlist", fields: [
      { name: "playlist", label: "Playlist", type: "select", required: true, options: playlists.map(playlist => ({ value: playlist.id || playlist.name, label: playlist.name })) },
    ] });
    if (!values) return;
    const selectedPlaylist = playlists.find(playlist => (playlist.id || playlist.name) === values.playlist);
    if (!selectedPlaylist) return;
    const choice = selectedPlaylist.name;
    if (businessId && branches[index].id && selectedPlaylist) {
      const client = createSupabaseBrowserClient();
      const { data: availablePlaylists } = selectedPlaylist.id ? { data: [{ id: selectedPlaylist.id }] } : await client.from("playlists").select("id,name").eq("name", selectedPlaylist.name).eq("is_active", true).limit(1);
      const playlistId = availablePlaylists?.[0]?.id;
      if (!playlistId) { setNotice("That playlist is not available to this branch."); window.setTimeout(() => setNotice(""), 2500); return; }
      const { error } = await client.from("branch_playback_settings").upsert({ branch_id: branches[index].id, playlist_id: playlistId }, { onConflict: "branch_id" });
      if (error) { setNotice("Playlist assignment could not be saved."); window.setTimeout(() => setNotice(""), 2500); return; }
      setPlaylists(current => current.map(item => item.name === selectedPlaylist.name ? { ...item, branches: item.branches + 1 } : item));
    }
    const next = branches.map((branch, branchIndex) => branchIndex === index ? { ...branch, playlist: choice.trim() } : branch);
    setBranches(next);
    if (!businessId) try { window.localStorage.setItem("business-radio-demo-branches", JSON.stringify(next)); } catch { /* Keep changes for this session. */ }
  };
  const assignManager = async (branch: BranchCardData) => {
    if (!businessId || !branch.id || !canManageBusiness) return;
    const email = await dialogs.prompt("Manager sign-in email", "", { title: `Assign a manager to ${branch.name}`, description: "The manager needs to register with Beluga Radio before you assign them.", type: "email", placeholder: "manager@example.com" });
    if (!email?.trim()) return;
    const { error } = await createSupabaseBrowserClient().rpc("assign_branch_member_by_email", { target_branch: branch.id, target_email: email.trim(), target_role: "manager" });
    if (error) { setNotice(error.message); window.setTimeout(() => setNotice(""), 4000); return; }
    setNotice(`${email.trim()} can now manage ${branch.name}.`); window.setTimeout(() => setNotice(""), 3500);
  };
  const removeManager = async (branch: BranchCardData) => {
    if (!businessId || !branch.id || !canManageBusiness) return;
    const email = await dialogs.prompt("Manager sign-in email", "", { title: `Remove a manager from ${branch.name}`, description: "Enter the registered email address of the manager to remove.", type: "email", placeholder: "manager@example.com" });
    if (!email?.trim()) return;
    const { error } = await createSupabaseBrowserClient().rpc("remove_branch_manager_by_email", { target_branch: branch.id, target_email: email.trim() });
    if (error) { setNotice(error.message); window.setTimeout(() => setNotice(""), 4000); return; }
    setNotice(`${email.trim()} no longer manages ${branch.name}.`); window.setTimeout(() => setNotice(""), 3500);
  };
  const editPlaybackSettings = async (branch: BranchCardData) => {
    if (!businessId || !branch.id || !canManageThisBranch(branch)) return;
    const initialBehavior = branch.announcementBehavior || "song_boundary";
    const values = await dialogs.form({ title: `Player settings · ${branch.name}`, description: "Set volume, offline access and announcement behavior for this branch.", confirmLabel: "Save settings", fields: [
      { name: "volume", label: "Player volume (0–100)", type: "number", value: String(branch.volume ?? 70), min: 0, max: 100, required: true },
      { name: "offlineHours", label: "Offline authorization (hours)", type: "number", value: String(branch.offlineCacheHours ?? 24), min: 1, max: 168, required: true },
      { name: "behavior", label: "Announcement playback", type: "select", value: initialBehavior, required: true, options: [{ value: "song_boundary", label: "After the current song" }, { value: "interrupt", label: "Interrupt playback" }] },
    ] });
    if (!values) return;
    const volume = Number(values.volume); const offlineHours = Number(values.offlineHours);
    const behavior = values.behavior as "song_boundary" | "interrupt";
    if (!Number.isFinite(volume) || volume < 0 || volume > 100) { setNotice("Volume must be between 0 and 100."); return; }
    if (!Number.isInteger(offlineHours) || offlineHours < 1 || offlineHours > 168) { setNotice("Offline authorization must be between 1 and 168 hours."); return; }
    const { error } = await createSupabaseBrowserClient().from("branch_playback_settings").upsert({ branch_id: branch.id, playlist_id: playlists.find(item => item.name === branch.playlist)?.id || null, volume: Math.floor(volume), offline_cache_hours: Math.floor(offlineHours), announcement_behavior: behavior }, { onConflict: "branch_id" });
    if (error) { setNotice("Playback settings could not be saved. Check branch manager access."); return; }
    setBranches(current => current.map(item => item.id === branch.id ? { ...item, volume: Math.floor(volume), offlineCacheHours: Math.floor(offlineHours), announcementBehavior: behavior } : item));
    setNotice(`Playback settings updated for ${branch.name}.`); window.setTimeout(() => setNotice(""), 3000);
  };
  const listeningHours = playbackReport.filter(row => row.event_kind === "music" && row.event_status === "completed" && row.completed_at).reduce((total, row) => total + Math.max(0, new Date(row.completed_at!).getTime() - new Date(row.started_at).getTime()) / 3600000, 0);
  const completedAdPlays = playbackReport.filter(row => row.event_kind === "advertisement" && row.event_status === "completed").length;
  const branchActivity = branches.map(branch => ({ branch, plays: playbackReport.filter(row => row.branch_id === branch.id && row.event_status === "completed").length })).sort((a,b) => b.plays - a.plays);
  const exportPlaybackReport = () => {
    const columns: (keyof PlaybackReportRow)[] = ["started_at","business_name","branch_name","device_name","event_kind","track_title","campaign_name","announcement_title","event_status","completed_at","recorded_offline"];
    const quote = (value: unknown) => `"${String(value ?? "").replaceAll('"','""')}"`;
    const csv = [columns.join(","), ...playbackReport.map(row => columns.map(column => quote(row[column])).join(","))].join("\r\n");
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" })); const anchor = document.createElement("a"); anchor.href = url; anchor.download = `${businessName.toLowerCase().replace(/[^a-z0-9]+/g,"-")}-playback-report.csv`; anchor.click(); window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const selectedPlan = planOptions.find(plan => plan.id === selectedPlanId);
  return <div className="business-shell">
    <header className="business-topbar"><Link className="brand" href="/"><span className="brand-mark"><AudioLines size={20} /></span><span>Beluga<span className="brand-light"> Radio</span></span></Link><nav><a className="active" href="#locations">Locations</a><a href="#music">Music & playlists</a>{canManageBilling && <a href="#billing">Billing</a>}</nav><div className="business-user"><span className="icon-button" aria-label="Notifications are not available yet"><Bell size={18} /></span><span className="profile-avatar">{displayName.split(/\s+/).slice(0,2).map(word=>word[0]).join("").toUpperCase()}</span><span><strong>{displayName}</strong><small>{roleLabel}</small></span><ChevronDown size={15} /><form action="/auth/signout" method="post"><button className="sign-out-inline">Sign out</button></form></div></header>
    <main className="business-content">
      <div className="business-breadcrumb"><span>My business</span><span>/</span><strong>{businessName}</strong></div>
      <div className="business-heading"><div><span className="eyebrow">BUSINESS OVERVIEW</span><h1>Good morning, {displayName.split(" ")[0]} <span>☀️</span></h1><p>Your music is flowing across {branches.length} branches. Here’s your business at a glance.</p></div>{canManageBusiness && <button className="button-primary" onClick={() => void addBranch()}><Plus size={17} /> Add a branch</button>}</div>
      <div className="business-alert"><span className="alert-spark"><Activity size={17} /></span><span><strong>{loadingActual ? "Loading your branch activity…" : branches.some(branch => branch.device === "Offline") ? "A player needs attention." : "All branches are playing smoothly."}</strong> {!loadingActual && `${branches.filter(branch => branch.device === "Online").length} players online${branches.some(branch => branch.device === "Offline") ? ` · ${branches.filter(branch => branch.device === "Offline").length} needs attention` : ""}.`}</span><a href="#locations">Check player status <ArrowRight size={14} /></a></div>
      <section className="business-stats"><div className="business-stat"><span className="stat-icon lavender"><Building2 size={18} /></span><small>Active branches</small><strong>{loadingActual ? "—" : branches.length} <em>of {branchLimit} included</em></strong></div><div className="business-stat"><span className="stat-icon mint"><Radio size={18} /></span><small>Players online</small><strong>{loadingActual ? "—" : branches.filter(branch => branch.device === "Online").length} <em>of {branches.length} devices</em></strong></div><div className="business-stat"><span className="stat-icon peach"><AudioLines size={18} /></span><small>Listening hours</small><strong>{reportLoading ? "—" : listeningHours.toFixed(1)} <em>last 30 days</em></strong></div><div className="business-stat"><span className="stat-icon blue"><Bell size={18} /></span><small>Completed ad plays</small><strong>{reportLoading ? "—" : completedAdPlays.toLocaleString()} <em>last 30 days</em></strong></div></section>
      <div className="business-section-heading" id="locations"><div><h2>Your branches</h2><p>Each location has its own player and playlist.</p></div>{canManageBusiness && <button className="button-secondary" onClick={() => void createPlaylist()}><Settings2 size={15} /> Create playlist</button>}</div>
      {loadingActual ? <div className="branch-loading">Loading branches from your account…</div> : <section className="branch-grid">{branches.map((b, i) => <article className="branch-card" key={b.id || `${b.name}-${i}`}><div className="branch-card-top"><span className={`branch-mark ${b.color}`}><Building2 size={18} /></span>{canManageThisBranch(b) && <button className="icon-button" onClick={() => void createBranchPlaylist(b)} aria-label={`Create a playlist for ${b.name}`} title="Create branch playlist"><MoreHorizontal size={19} /></button>}</div><h3>{b.name}</h3><p className="branch-address">{b.address}<small>{b.timezone || "Asia/Colombo"}</small></p><div className="branch-playlist"><span className="playlist-cover"><Music2 size={17} /></span><span><small>NOW PLAYING FROM</small><strong>{b.playlist}</strong></span>{canManageThisBranch(b) && <button aria-label="Assign playlist" onClick={() => void assignPlaylist(i)}><ArrowRight size={15} /></button>}</div><div className="branch-now"><span className={`status-dot ${b.device === "Online" ? "online" : "offline"}`} /><span>{b.track}</span></div>{canManageThisBranch(b) && <div className="branch-admin-actions"><button onClick={() => void editPlaybackSettings(b)}>Playback settings</button>{canManageBusiness && <><button onClick={() => void assignManager(b)}>Assign manager</button><button onClick={() => void removeManager(b)}>Remove manager</button><button onClick={() => void editBranch(b)}>Edit branch</button><button onClick={() => void copyPlaylistToBranch(b)}>Copy playlist here</button></>}</div>}<div className="branch-card-footer"><span className={`device-state ${b.device === "Online" ? "state-online" : "state-offline"}`}><i />{b.device === "Online" ? "Player online" : b.device === "Offline" ? "Player offline" : b.device}</span><Link href={`/player/${encodeURIComponent(b.playerDeviceId || b.id || "demo-device")}`}>Open player <ArrowRight size={14} /></Link></div></article>)}</section>}
      <div className="business-lower-grid">
        <section className="panel business-panel" id="music"><div className="panel-header"><div><h2>Music & playlists</h2><p>Made for your stores, from your available music.</p></div><button className="text-link" onClick={() => setLibraryOpen(true)}>Browse library <ArrowRight size={15} /></button></div><div className="playlist-cards">{playlists.slice(0, 6).map((playlist, index) => <button className="playlist-card" key={`${playlist.id || "demo"}-${playlist.name}-${index}`} onClick={() => { if (playlist.editable) void openPlaylistEditor(playlist); else { setNotice("Create a business playlist to edit its track list."); window.setTimeout(() => setNotice(""), 2500); } }}><span className={`playlist-art art-${["one", "two", "three"][index % 3]}`}><Music2 size={22} /></span><strong>{playlist.name}</strong><small>{playlist.tracks} tracks · {playlist.branches} branches</small></button>)}</div></section>
        {canManageBilling ? <section className="panel billing-panel" id="billing"><div className="panel-header"><div><h2>Your subscription</h2><p>{planName} · {planDuration === 12 ? "billed yearly" : "billed monthly"}</p></div><span className={`pill ${subscriptionActive ? "pill-green" : "pill-amber"}`}><i />{subscriptionActive ? "Active" : "Not active"}</span></div><div className="billing-amount">Rs. {planPrice.toLocaleString("en-LK")} <small>/ {planDuration === 12 ? "year" : "month"}</small></div><div className="billing-meta"><span>Next renewal</span><strong>{expiresAt || "Not active"}</strong></div><div className="billing-meta"><span>Branches included</span><strong>{loadingActual ? "—" : `${branches.length} of ${branchLimit} used`}</strong></div><button className="button-secondary full-button" onClick={redeemCode}>Redeem activation code <ArrowRight size={14} /></button><button className="button-secondary full-button" onClick={() => setPaymentFormOpen(true)}>Renew or change plan <ArrowRight size={14} /></button></section> : <section className="panel billing-panel"><div className="panel-header"><div><h2>Branch playback</h2><p>Manage assigned branch playlists above.</p></div><span className="stat-icon mint"><Radio size={18}/></span></div><div className="billing-amount">{branches.length} <small>assigned locations</small></div><div className="billing-meta"><span>Access role</span><strong>{roleLabel}</strong></div><div className="billing-meta"><span>Playlist access</span><strong>Assigned branches only</strong></div></section>}
      </div>
      <section className="panel business-report-panel"><div className="panel-header"><div><h2>Playback reports</h2><p>Actual synchronized history for the last 30 days.</p></div><div className="heading-actions"><button className="button-secondary" onClick={() => window.print()}>Save PDF</button><button className="button-primary" onClick={exportPlaybackReport}>Export CSV</button></div></div>{reportLoading ? <div className="branch-loading">Loading playback history…</div> : <><div className="branch-activity-grid">{branchActivity.map(({branch,plays})=><div key={branch.id||branch.name}><span>{branch.name}</span><strong>{plays} completed plays</strong></div>)}</div><div className="table-scroll"><table><thead><tr><th>TIME</th><th>BRANCH</th><th>PLAYBACK</th><th>STATUS</th><th>OFFLINE</th></tr></thead><tbody>{playbackReport.slice(0,30).map((row,index)=><tr key={`${row.branch_id}-${row.started_at}-${index}`}><td>{new Date(row.started_at).toLocaleString("en-LK",{dateStyle:"medium",timeStyle:"short",timeZone:"Asia/Colombo"})}</td><td>{row.branch_name}</td><td>{row.event_kind==="advertisement"?row.campaign_name||"Advertisement":row.event_kind==="announcement"?row.announcement_title||"Announcement":row.track_title||"Music"}</td><td>{row.event_status}</td><td>{row.recorded_offline?"Yes":"No"}</td></tr>)}{!playbackReport.length&&<tr><td colSpan={5}>No playback history is available yet.</td></tr>}</tbody></table></div></>}</section>
      <footer className="business-footer"><span>© 2026 Beluga Radio</span><span>Asia/Colombo · Local time <Clock3 size={13} /></span><Link href={`/player/${encodeURIComponent(branches[0]?.playerDeviceId || branches[0]?.id || "demo-device")}`}>Open audio player <ArrowRight size={14} /></Link></footer>
    </main>{libraryOpen && <div className="review-backdrop"><section className="review-dialog playlist-editor" role="dialog" aria-modal="true" aria-label="Music library"><button className="review-close" onClick={() => setLibraryOpen(false)} aria-label="Close library"><ChevronDown size={18}/></button><span className="eyebrow">AVAILABLE MUSIC</span><h2>Music library</h2><p>{availableTracks.length ? `${availableTracks.length} active tracks are available to your business.` : "There are no active tracks in the shared library yet."}</p><div className="playlist-track-list">{availableTracks.length ? availableTracks.map(track => <div key={track.id}><span><strong>{track.title}</strong><small>{track.artist} · {track.category}</small></span></div>) : <div className="branch-loading">Your administrator can add tracks in the Music library.</div>}</div><div className="review-actions"><button className="button-primary" onClick={() => setLibraryOpen(false)}>Done</button></div></section></div>}{editingPlaylist && <div className="review-backdrop"><section className="review-dialog playlist-editor" role="dialog" aria-modal="true" aria-label={`Edit ${editingPlaylist.name}`}><button className="review-close" onClick={() => setEditingPlaylist(null)} aria-label="Close"><ChevronDown size={18}/></button><span className="eyebrow">BRANCH PLAYLIST</span><h2>Edit {editingPlaylist.name}</h2><p>Select active tracks from the platform library. Selection order sets playback order.</p><div className="playlist-track-list">{availableTracks.length ? availableTracks.map(track => <label key={track.id}><input type="checkbox" checked={selectedTrackIds.includes(track.id)} onChange={() => setSelectedTrackIds(current => current.includes(track.id) ? current.filter(id => id !== track.id) : [...current, track.id])}/><span><strong>{track.title}</strong><small>{track.artist} · {track.category}</small></span></label>) : <div className="branch-loading">No active central tracks are available yet.</div>}</div><div className="review-actions"><button className="button-secondary" disabled={savingPlaylist} onClick={() => setEditingPlaylist(null)}>Cancel</button><button className="button-primary" disabled={savingPlaylist || !availableTracks.length} onClick={() => void savePlaylistTracks()}>{savingPlaylist ? "Saving…" : `Save ${selectedTrackIds.length} tracks`}</button></div></section></div>}{paymentFormOpen && <div className="review-backdrop"><form className="review-dialog payment-dialog" onSubmit={event => { event.preventDefault(); void submitBankPayment(); }}><button className="review-close" type="button" onClick={() => setPaymentFormOpen(false)} aria-label="Close"><ChevronDown size={18}/></button><span className="eyebrow">BANK TRANSFER</span><h2>Renew your subscription</h2><p>Create an order, transfer the amount to the configured bank account and attach your receipt.</p><div className="bank-instructions"><strong>{bankInstructions?.bank_name || "Bank account details"}</strong><span>{bankInstructions?.account_name || "Account name not configured"}</span><span>{bankInstructions?.account_number || "Ask your platform administrator for the account number."}</span>{bankInstructions?.branch && <span>{bankInstructions.branch}</span>}{bankInstructions?.instructions && <small>{bankInstructions.instructions}</small>}</div><label className="review-note-label">Subscription plan<select value={selectedPlanId} required onChange={event => { setSelectedPlanId(event.target.value); const plan = planOptions.find(option => option.id === event.target.value); if (plan) setSelectedBranchQuantity(Math.max(branches.length, Math.min(plan.branch_limit, selectedBranchQuantity))); }}><option value="" disabled>Select a plan</option>{planOptions.map(plan => <option key={plan.id} value={plan.id}>{plan.name} · {plan.branch_limit} branches · Rs. {Number(plan.price_lkr).toLocaleString("en-LK")}</option>)}</select></label><label className="review-note-label">Branch quantity<input type="number" min={Math.max(1, branches.length)} max={selectedPlan?.branch_limit || 1} value={selectedBranchQuantity} onChange={event => setSelectedBranchQuantity(Number(event.target.value))}/></label><div className="payment-total"><span>Amount due</span><strong>Rs. {Number(selectedPlan?.price_lkr || 0).toLocaleString("en-LK")}</strong></div><label className="review-note-label">Bank transaction reference<input value={transactionReference} onChange={event => setTransactionReference(event.target.value)} required placeholder="Enter the reference shown by your bank"/></label><label className="review-note-label">Bank receipt<input type="file" accept="application/pdf,image/png,image/jpeg,.pdf,.png,.jpg,.jpeg" onChange={event => setReceiptFile(event.target.files?.[0] || null)} required/><small>PDF, PNG or JPG · maximum 10 MB</small></label><div className="review-actions"><button type="button" className="button-secondary" disabled={paymentSubmitting} onClick={() => setPaymentFormOpen(false)}>Cancel</button><button className="button-primary" disabled={paymentSubmitting || !planOptions.length}>{paymentSubmitting ? "Submitting…" : "Submit bank transfer"}</button></div><small className="payment-footnote">Your subscription updates after an administrator verifies the deposit.</small></form></div>}{notice && <div className="toast">{notice}</div>}
  </div>;
}
