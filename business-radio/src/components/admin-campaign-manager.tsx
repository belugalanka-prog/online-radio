"use client";

import { useEffect, useMemo, useState } from "react";
import { createSupabaseBrowserClient, isSupabaseConfigured } from "@/lib/supabase/client";

type Branch = { id: string; name: string; business_id: string; business_name: string };
type Asset = { id: string; title: string; duration_seconds: number | null };
type Campaign = {
  id: string; name: string; advertiser_name: string; audio_asset_id: string; status: string; starts_at: string; ends_at: string; priority: number; daily_play_limit: number | null;
  campaign_branches: { branch_id: string }[]; campaign_businesses: { business_id: string }[];
  ad_schedules: { schedule_type: string; interval_value: number | null; fixed_time: string | null; weekdays: number[]; operating_start: string | null; operating_end: string | null }[];
};
type FormValue = {
  id?: string; name: string; advertiser: string; assetId: string; startsAt: string; endsAt: string; priority: number; dailyLimit: string; status: string;
  businessIds: string[]; branchIds: string[]; scheduleType: "after_songs" | "after_minutes" | "fixed_time"; interval: number; fixedTime: string; weekdays: number[]; operatingStart: string; operatingEnd: string;
};
function toDateTimeLocal(value: string | number | Date) { const date = new Date(value); return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16); }
const initialForm = (): FormValue => ({ name: "", advertiser: "", assetId: "", startsAt: toDateTimeLocal(Date.now() - 60000), endsAt: toDateTimeLocal(Date.now() + 30 * 86400000), priority: 50, dailyLimit: "", status: "scheduled", businessIds: [], branchIds: [], scheduleType: "after_songs", interval: 5, fixedTime: "12:00", weekdays: [0,1,2,3,4,5,6], operatingStart: "09:00", operatingEnd: "21:00" });
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

async function digest(file: File) {
  const result = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
  return Array.from(new Uint8Array(result), value => value.toString(16).padStart(2, "0")).join("");
}
async function duration(file: File) {
  return new Promise<number | null>(resolve => {
    const audio = document.createElement("audio"); const url = URL.createObjectURL(file); audio.preload = "metadata";
    audio.onloadedmetadata = () => { URL.revokeObjectURL(url); resolve(Number.isFinite(audio.duration) ? Math.round(audio.duration) : null); };
    audio.onerror = () => { URL.revokeObjectURL(url); resolve(null); }; audio.src = url;
  });
}

export function AdminCampaignManager() {
  const configured = isSupabaseConfigured();
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [branches, setBranches] = useState<Branch[]>([]);
  const [businesses, setBusinesses] = useState<{ id: string; name: string }[]>([]);
  const [assets, setAssets] = useState<Asset[]>([]);
  const [value, setValue] = useState<FormValue>(initialForm);
  const [file, setFile] = useState<File | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [search, setSearch] = useState("");

  const reload = async () => {
    if (!configured) { setLoading(false); return; }
    const client = createSupabaseBrowserClient();
    const [{ data: campaignRows, error: campaignError }, { data: branchRows, error: branchError }, { data: businessRows, error: businessError }, { data: assetRows, error: assetError }] = await Promise.all([
      client.from("ad_campaigns").select("id,name,advertiser_name,audio_asset_id,status,starts_at,ends_at,priority,daily_play_limit,campaign_branches(branch_id),campaign_businesses(business_id),ad_schedules(schedule_type,interval_value,fixed_time,weekdays,operating_start,operating_end)").order("created_at", { ascending: false }),
      client.from("branches").select("id,name,business_id,businesses(name)").eq("status", "active").order("name"),
      client.from("businesses").select("id,name").eq("status", "active").order("name"),
      client.from("audio_assets").select("id,title,duration_seconds").eq("asset_kind", "advertisement").eq("is_active", true).order("title"),
    ]);
    if (campaignError || branchError || businessError || assetError) throw campaignError || branchError || businessError || assetError;
    const bRows = (branchRows ?? []) as unknown as Array<{ id: string; name: string; business_id: string; businesses: { name: string } | { name: string }[] | null }>;
    setBranches(bRows.map(row => ({ id: row.id, name: row.name, business_id: row.business_id, business_name: (Array.isArray(row.businesses) ? row.businesses[0] : row.businesses)?.name || "Business" })));
    setBusinesses((businessRows ?? []) as { id: string; name: string }[]);
    setAssets((assetRows ?? []) as Asset[]);
    setCampaigns((campaignRows ?? []) as unknown as Campaign[]);
  };
  useEffect(() => {
    let current = true;
    void reload().catch(error => { if (current) setNotice(error instanceof Error ? error.message : "Campaigns could not be loaded."); }).finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
  }, [configured]);
  const visibleCampaigns = useMemo(() => campaigns.filter(campaign => `${campaign.name} ${campaign.advertiser_name}`.toLowerCase().includes(search.toLowerCase())), [campaigns, search]);
  const update = <K extends keyof FormValue>(key: K, next: FormValue[K]) => setValue(current => ({ ...current, [key]: next }));
  const toggle = (key: "businessIds" | "branchIds", id: string) => update(key, value[key].includes(id) ? value[key].filter(item => item !== id) : [...value[key], id]);
  const openNew = () => { setValue(initialForm()); setFile(null); setShowForm(true); };
  const openEdit = (campaign: Campaign) => {
    const schedule = campaign.ad_schedules?.[0];
    setValue({ id: campaign.id, name: campaign.name, advertiser: campaign.advertiser_name, assetId: campaign.audio_asset_id, startsAt: toDateTimeLocal(campaign.starts_at), endsAt: toDateTimeLocal(campaign.ends_at), priority: campaign.priority, dailyLimit: campaign.daily_play_limit ? String(campaign.daily_play_limit) : "", status: campaign.status, businessIds: campaign.campaign_businesses.map(target => target.business_id), branchIds: campaign.campaign_branches.map(target => target.branch_id), scheduleType: (schedule?.schedule_type as FormValue["scheduleType"]) || "after_songs", interval: schedule?.interval_value || 5, fixedTime: schedule?.fixed_time?.slice(0,5) || "12:00", weekdays: schedule?.weekdays || [0,1,2,3,4,5,6], operatingStart: schedule?.operating_start?.slice(0,5) || "09:00", operatingEnd: schedule?.operating_end?.slice(0,5) || "21:00" });
    setFile(null); setShowForm(true);
  };
  const uploadFile = async () => {
    if (!file) return value.assetId;
    if (file.size > 100 * 1024 * 1024) throw new Error("Advertisement audio must be 100 MB or smaller.");
    if (!file.type.startsWith("audio/") && !/\.(mp3|aac|wav|m4a|ogg)$/i.test(file.name)) throw new Error("Choose an MP3, AAC, WAV, M4A or OGG audio file.");
    const client = createSupabaseBrowserClient();
    const { data: { user }, error: userError } = await client.auth.getUser();
    if (userError || !user) throw new Error("Sign in again before uploading audio.");
    const id = crypto.randomUUID(); const cleanName = file.name.replace(/[^a-zA-Z0-9._-]/g, "_"); const storageKey = `advertisements/${id}-${cleanName}`;
    const [checksum, seconds] = await Promise.all([digest(file), duration(file)]);
    const { error: uploadError } = await client.storage.from("business-radio-audio").upload(storageKey, file, { contentType: file.type || "audio/mpeg", upsert: false });
    if (uploadError) throw new Error(`Audio upload failed: ${uploadError.message}`);
    const { data, error } = await client.from("audio_assets").insert({ title: file.name.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " "), artist: value.advertiser.trim() || "Advertisement", storage_key: storageKey, mime_type: file.type || "audio/mpeg", file_size: file.size, duration_seconds: seconds, checksum_sha256: checksum, asset_kind: "advertisement", uploaded_by: user.id }).select("id,title,duration_seconds").single();
    if (error || !data) { await client.storage.from("business-radio-audio").remove([storageKey]); throw new Error(error?.message || "Advertisement details could not be saved."); }
    setAssets(current => [...current, data as Asset]);
    return data.id as string;
  };
  const save = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault(); setBusy(true);
    try {
      const assetId = await uploadFile();
      if (!assetId) throw new Error("Upload or select advertisement audio first.");
      if (!value.businessIds.length && !value.branchIds.length) throw new Error("Select at least one business or branch target.");
      const { error } = await createSupabaseBrowserClient().rpc("save_ad_campaign", {
        target_campaign: value.id || null, target_name: value.name.trim(), target_advertiser: value.advertiser.trim(), target_audio_asset: assetId,
        target_starts_at: new Date(value.startsAt).toISOString(), target_ends_at: new Date(value.endsAt).toISOString(), target_priority: value.priority,
        target_daily_limit: value.dailyLimit ? Number(value.dailyLimit) : null, target_status: value.status,
        target_business_ids: value.businessIds, target_branch_ids: value.branchIds, target_schedule_type: value.scheduleType,
        target_interval: value.scheduleType === "fixed_time" ? null : value.interval, target_fixed_time: value.scheduleType === "fixed_time" ? value.fixedTime : null,
        target_weekdays: value.weekdays, target_operating_start: value.operatingStart || null, target_operating_end: value.operatingEnd || null,
      });
      if (error) throw error;
      await reload(); setShowForm(false); setNotice("Campaign saved. The player will apply its target, schedule and daily limit on sync.");
    } catch (error) { setNotice(error instanceof Error ? error.message : "Campaign could not be saved."); }
    finally { setBusy(false); }
  };
  const setStatus = async (campaign: Campaign, status: string) => {
    const { error } = await createSupabaseBrowserClient().rpc("set_ad_campaign_status", { target_campaign: campaign.id, target_status: status });
    if (error) { setNotice(error.message); return; }
    setCampaigns(current => current.map(item => item.id === campaign.id ? { ...item, status } : item));
  };
  const scheduleLabel = (campaign: Campaign) => {
    const schedule = campaign.ad_schedules?.[0];
    if (!schedule) return "No schedule";
    return schedule.schedule_type === "fixed_time" ? `At ${schedule.fixed_time?.slice(0,5) || "fixed time"}` : `Every ${schedule.interval_value} ${schedule.schedule_type === "after_songs" ? "songs" : "minutes"}`;
  };
  return <>
    <div className="page-heading"><div><div className="eyebrow">ADVERTISING</div><h1>Ad campaigns</h1><p>Schedule centrally managed audio across selected businesses and branches.</p></div><div className="heading-action"><button className="button-primary" onClick={openNew}>Create campaign</button></div></div>
    {!configured && <div className="branch-loading">Connect Supabase to save campaigns. Preview mode does not publish ads to a player.</div>}
    <section className="panel table-panel"><div className="table-toolbar"><label className="table-search"><input value={search} onChange={event => setSearch(event.target.value)} placeholder="Search campaigns or advertisers" /></label><span>{visibleCampaigns.length} campaigns</span></div>
      {loading ? <div className="branch-loading">Loading campaigns…</div> : <div className="table-scroll"><table><thead><tr><th>CAMPAIGN</th><th>ADVERTISER</th><th>SCHEDULE</th><th>TARGETS</th><th>RUN PERIOD</th><th>STATUS</th><th>ACTIONS</th></tr></thead><tbody>{visibleCampaigns.map(campaign => {
        const targetedBranches = branches.filter(branch => campaign.campaign_branches.some(target => target.branch_id === branch.id) || campaign.campaign_businesses.some(target => target.business_id === branch.business_id));
        const status = new Date(campaign.ends_at) <= new Date() ? "expired" : new Date(campaign.starts_at) > new Date() && campaign.status === "active" ? "scheduled" : campaign.status;
        return <tr key={campaign.id}><td><strong>{campaign.name}</strong></td><td>{campaign.advertiser_name}</td><td>{scheduleLabel(campaign)}</td><td>{targetedBranches.length ? `${targetedBranches.length} active branches` : "No active targets"}</td><td>{new Date(campaign.starts_at).toLocaleDateString()} – {new Date(campaign.ends_at).toLocaleDateString()}</td><td><span className={`pill ${status === "active" ? "pill-green" : status === "paused" ? "pill-amber" : "pill-blue"}`}>{status}</span></td><td><button className="text-link" onClick={() => openEdit(campaign)}>Edit</button> <button className="text-link" disabled={status === "expired"} onClick={() => void setStatus(campaign, campaign.status === "paused" ? "active" : "paused")}>{campaign.status === "paused" ? "Resume" : "Pause"}</button></td></tr>;
      })}{!visibleCampaigns.length && <tr><td colSpan={7}>No campaigns yet. Create one and target at least one branch.</td></tr>}</tbody></table></div>}
    </section>
    {showForm && <div className="review-backdrop"><form className="review-dialog campaign-editor" onSubmit={event => void save(event)}><button className="review-close" type="button" onClick={() => setShowForm(false)} aria-label="Close">×</button><span className="eyebrow">CAMPAIGN SETUP</span><h2>{value.id ? "Edit campaign" : "Create an ad campaign"}</h2><label className="review-note-label">Campaign name<input value={value.name} onChange={event => update("name", event.target.value)} required maxLength={120}/></label><label className="review-note-label">Advertiser/business name<input value={value.advertiser} onChange={event => update("advertiser", event.target.value)} required maxLength={120}/></label><label className="review-note-label">Advertisement audio<select value={file ? "new-file" : value.assetId} onChange={event => { if (event.target.value !== "new-file") { setFile(null); update("assetId", event.target.value); } }} required><option value="">Select an uploaded advertisement</option>{assets.map(asset => <option key={asset.id} value={asset.id}>{asset.title}{asset.duration_seconds ? ` · ${Math.floor(asset.duration_seconds / 60)}:${String(asset.duration_seconds % 60).padStart(2,"0")}` : ""}</option>)}{file && <option value="new-file">{file.name} · pending upload</option>}</select><input type="file" accept="audio/*,.mp3,.aac,.wav,.m4a,.ogg" onChange={event => { setFile(event.target.files?.[0] || null); update("assetId", ""); }}/><small>New audio is stored privately and requires an active subscription for device delivery.</small></label>
      <div className="settings-fields"><label className="review-note-label">Starts<input type="datetime-local" value={value.startsAt} onChange={event => update("startsAt", event.target.value)} required/></label><label className="review-note-label">Ends<input type="datetime-local" value={value.endsAt} onChange={event => update("endsAt", event.target.value)} required/></label><label className="review-note-label">Priority (1–100)<input type="number" min="1" max="100" value={value.priority} onChange={event => update("priority", Number(event.target.value))}/></label><label className="review-note-label">Daily play limit<input type="number" min="1" value={value.dailyLimit} onChange={event => update("dailyLimit", event.target.value)} placeholder="Unlimited"/></label><label className="review-note-label">Schedule<select value={value.scheduleType} onChange={event => update("scheduleType", event.target.value as FormValue["scheduleType"])}><option value="after_songs">After a number of songs</option><option value="after_minutes">After a number of minutes</option><option value="fixed_time">At a fixed time</option></select></label>{value.scheduleType === "fixed_time" ? <label className="review-note-label">Local playback time<input type="time" value={value.fixedTime} onChange={event => update("fixedTime", event.target.value)} required/></label> : <label className="review-note-label">Interval ({value.scheduleType === "after_songs" ? "songs" : "minutes"})<input type="number" min="1" max="1000" value={value.interval} onChange={event => update("interval", Number(event.target.value))} required/></label>}<label className="review-note-label">Operating window start<input type="time" value={value.operatingStart} onChange={event => update("operatingStart", event.target.value)}/></label><label className="review-note-label">Operating window end<input type="time" value={value.operatingEnd} onChange={event => update("operatingEnd", event.target.value)}/></label><label className="review-note-label">Status<select value={value.status} onChange={event => update("status", event.target.value)}><option value="draft">Draft</option><option value="scheduled">Scheduled</option><option value="active">Active</option><option value="paused">Paused</option></select></label></div>
      <fieldset className="target-picker"><legend>Days of week</legend>{DAYS.map((day,index) => <label key={day}><input type="checkbox" checked={value.weekdays.includes(index)} onChange={() => update("weekdays", value.weekdays.includes(index) ? value.weekdays.filter(item => item !== index) : [...value.weekdays,index])}/>{day}</label>)}</fieldset>
      <fieldset className="target-picker"><legend>Target businesses</legend>{businesses.map(business => <label key={business.id}><input type="checkbox" checked={value.businessIds.includes(business.id)} onChange={() => toggle("businessIds", business.id)}/>{business.name}</label>)}{!businesses.length && <small>No active businesses are available.</small>}</fieldset>
      <fieldset className="target-picker"><legend>Additional target branches</legend>{branches.map(branch => <label key={branch.id}><input type="checkbox" checked={value.branchIds.includes(branch.id)} onChange={() => toggle("branchIds", branch.id)}/>{branch.name} · {branch.business_name}</label>)}{!branches.length && <small>No active branches are available.</small>}</fieldset>
      <div className="review-actions"><button type="button" className="button-secondary" disabled={busy} onClick={() => setShowForm(false)}>Cancel</button><button className="button-primary" disabled={busy || !configured}>{busy ? "Saving…" : "Save campaign"}</button></div>
    </form></div>}
    {notice && <div className="toast">{notice}</div>}
  </>;
}
