"use client";

import { useEffect, useState } from "react";
import { createSupabaseBrowserClient, isSupabaseConfigured } from "@/lib/supabase/client";

type Branch = { id: string; name: string; business: string };
type Announcement = { id: string; title: string; announcement_kind: string; language: string; voice: string; timezone: string; schedule_type: string; schedule_config: Record<string, unknown>; priority: number; interrupt_playback: boolean; starts_at: string | null; ends_at: string | null; is_active: boolean; announcement_asset_id: string | null; announcement_targets: { branch_id: string }[]; announcement_assets: { audio_asset_id: string; audio_assets: { title: string } | { title: string }[] | null } | { audio_asset_id: string; audio_assets: { title: string } | { title: string }[] | null }[] | null };
type AudioAsset = { id: string; title: string };
type FormState = { id?: string; title: string; kind: "hourly" | "special" | "emergency"; language: string; voice: string; timezone: string; scheduleType: "hourly" | "interval" | "selected_hours" | "custom_times"; selectedHours: number[]; customTimes: string; interval: number; weekdays:number[]; priority: number; interrupt: boolean; startsAt: string; endsAt: string; branchIds: string[]; assetId: string };
const makeForm = (): FormState => ({ title: "", kind: "hourly", language: "en", voice: "default", timezone: "Asia/Colombo", scheduleType: "hourly", selectedHours: Array.from({length: 24}, (_, i) => i), customTimes: "09:00, 12:00, 15:00", interval: 30, weekdays:[0,1,2,3,4,5,6], priority: 30, interrupt: false, startsAt: "", endsAt: "", branchIds: [], assetId: "" });
const WEEKDAYS=["Sun","Mon","Tue","Wed","Thu","Fri","Sat"];
function datetimeLocal(value:string){const date=new Date(value);return new Date(date.getTime()-date.getTimezoneOffset()*60000).toISOString().slice(0,16);}

async function fileDigest(file: File) { const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer()); return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2,"0")).join(""); }
async function audioDuration(file: File) { return new Promise<number | null>(resolve => { const audio = document.createElement("audio"); const url = URL.createObjectURL(file); audio.preload = "metadata"; audio.onloadedmetadata = () => { URL.revokeObjectURL(url); resolve(Number.isFinite(audio.duration) ? Math.round(audio.duration) : null); }; audio.onerror = () => { URL.revokeObjectURL(url); resolve(null); }; audio.src = url; }); }

export function AdminAnnouncementManager({ kind: pageKind = "Announcements" }: { kind?: string }) {
  const configured = isSupabaseConfigured();
  const [rows, setRows] = useState<Announcement[]>([]);
  const [branches, setBranches] = useState<Branch[]>([]);
  const [assets, setAssets] = useState<AudioAsset[]>([]);
  const [form, setForm] = useState<FormState>(makeForm);
  const [file, setFile] = useState<File | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState("");
  const [search, setSearch] = useState("");
  const isHourlyOnly = pageKind === "Hourly announcements";

  const reload = async () => {
    if (!configured) return;
    const client = createSupabaseBrowserClient();
    const [{ data: scheduleRows, error: scheduleError }, { data: branchRows, error: branchError }, { data: assetRows, error: assetError }] = await Promise.all([
      client.from("announcement_schedules").select("id,title,announcement_kind,language,voice,timezone,schedule_type,schedule_config,priority,interrupt_playback,starts_at,ends_at,is_active,announcement_asset_id,announcement_targets(branch_id),announcement_assets(audio_asset_id,audio_assets(title))").order("created_at", { ascending: false }),
      client.from("branches").select("id,name,businesses(name)").eq("status", "active").order("name"),
      client.from("audio_assets").select("id,title").eq("asset_kind", "announcement").eq("is_active", true).order("title"),
    ]);
    if (scheduleError || branchError || assetError) throw scheduleError || branchError || assetError;
    const branchData = (branchRows ?? []) as unknown as Array<{ id: string; name: string; businesses: { name: string } | { name: string }[] | null }>;
    setBranches(branchData.map(row => ({ id: row.id, name: row.name, business: (Array.isArray(row.businesses) ? row.businesses[0] : row.businesses)?.name || "Business" })));
    setRows((scheduleRows ?? []) as unknown as Announcement[]); setAssets((assetRows ?? []) as AudioAsset[]);
  };
  useEffect(() => { let current = true; void reload().catch(error => { if (current) setNotice(error instanceof Error ? error.message : "Announcements could not be loaded."); }).finally(() => { if (current) setLoading(false); }); return () => { current = false; }; }, [configured]);
  const update = <K extends keyof FormState>(key: K, value: FormState[K]) => setForm(current => ({...current, [key]: value}));
  const toggleBranch = (id: string) => update("branchIds", form.branchIds.includes(id) ? form.branchIds.filter(value => value !== id) : [...form.branchIds,id]);
  const openNew = () => { setForm(makeForm()); setFile(null); setOpen(true); };
  const openEdit = (row: Announcement) => {
    const config = row.schedule_config || {};
    const audioRelation = Array.isArray(row.announcement_assets) ? row.announcement_assets[0] : row.announcement_assets;
    setForm({ id: row.id, title: row.title, kind: row.announcement_kind as FormState["kind"], language: row.language, voice: row.voice||"default", timezone: row.timezone, scheduleType: row.schedule_type as FormState["scheduleType"], selectedHours: Array.isArray(config.selected_hours) ? config.selected_hours as number[] : Array.from({length:24},(_,i)=>i), customTimes: Array.isArray(config.custom_times) ? (config.custom_times as string[]).join(", ") : "09:00, 12:00, 15:00", interval: Number(config.interval_minutes || 30), weekdays:Array.isArray(config.weekdays)?config.weekdays as number[]:[0,1,2,3,4,5,6], priority: row.priority, interrupt: row.interrupt_playback, startsAt: row.starts_at ? datetimeLocal(row.starts_at) : "", endsAt: row.ends_at ? datetimeLocal(row.ends_at) : "", branchIds: row.announcement_targets.map(target=>target.branch_id), assetId: audioRelation?.audio_asset_id || "" });
    setFile(null); setOpen(true);
  };
  const uploadRecording = async () => {
    if (!file) return form.assetId || null;
    if (file.size > 100 * 1024 * 1024) throw new Error("Announcement audio must be 100 MB or smaller.");
    if (!file.type.startsWith("audio/") && !/\.(mp3|aac|wav|m4a|ogg)$/i.test(file.name)) throw new Error("Choose an MP3, AAC, WAV, M4A or OGG recording.");
    const client = createSupabaseBrowserClient(); const { data: { user }, error: userError } = await client.auth.getUser();
    if (userError || !user) throw new Error("Sign in again before uploading audio.");
    const id = crypto.randomUUID(); const key = `announcements/${id}-${file.name.replace(/[^a-zA-Z0-9._-]/g,"_")}`;
    const [checksum, seconds] = await Promise.all([fileDigest(file), audioDuration(file)]);
    const { error: uploadError } = await client.storage.from("business-radio-audio").upload(key,file,{contentType:file.type||"audio/mpeg",upsert:false});
    if (uploadError) throw new Error(`Recording upload failed: ${uploadError.message}`);
    const { data, error } = await client.from("audio_assets").insert({ title:file.name.replace(/\.[^.]+$/,"").replace(/[_-]+/g," "),artist:form.title.trim()||"Announcement",storage_key:key,mime_type:file.type||"audio/mpeg",file_size:file.size,duration_seconds:seconds,checksum_sha256:checksum,asset_kind:"announcement",uploaded_by:user.id }).select("id,title").single();
    if (error || !data) { await client.storage.from("business-radio-audio").remove([key]); throw new Error(error?.message||"Announcement metadata could not be saved."); }
    setAssets(current=>[...current,data as AudioAsset]); return data.id as string;
  };
  const save = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault(); setBusy(true);
    try {
      if (!form.branchIds.length) throw new Error("Choose at least one target branch.");
      const assetId = await uploadRecording();
      if (form.kind !== "hourly" && !assetId) throw new Error("Special and emergency announcements require an audio recording.");
      if (form.kind === "hourly" && form.language !== "en" && !assetId) throw new Error("Browser-generated time speech is currently English. Add a pre-recorded file for Sinhala or Tamil announcements.");
      const config: Record<string,unknown> = { weekdays:form.weekdays };
      if (form.scheduleType === "selected_hours") config.selected_hours=form.selectedHours;
      if (form.scheduleType === "custom_times") config.custom_times=form.customTimes.split(",").map(value=>value.trim()).filter(value=>/^([01]\d|2[0-3]):[0-5]\d$/.test(value));
      if (form.scheduleType === "interval") config.interval_minutes=form.interval;
      if (form.scheduleType === "hourly") config.minute=0;
      if (form.scheduleType === "custom_times" && !(config.custom_times as string[]).length) throw new Error("Enter one or more custom times in HH:MM format.");
      const { error } = await createSupabaseBrowserClient().rpc("save_announcement_schedule", {
        target_schedule:form.id||null,target_title:form.title.trim(),target_asset:assetId,target_kind:form.kind,target_language:form.language.trim()||"en",target_voice:form.voice.trim()||"default",target_timezone:form.timezone.trim()||"Asia/Colombo",target_schedule_type:form.scheduleType,target_config:config,target_priority:form.priority,target_interrupt:form.interrupt,target_starts_at:form.startsAt?new Date(form.startsAt).toISOString():null,target_ends_at:form.endsAt?new Date(form.endsAt).toISOString():null,target_branch_ids:form.branchIds,
      });
      if(error) throw error;
      await reload(); setOpen(false); setNotice("Announcement saved. Target players will receive it on their next sync.");
    } catch(error) { setNotice(error instanceof Error?error.message:"Announcement could not be saved."); }
    finally { setBusy(false); }
  };
  const toggleActive = async (row:Announcement) => { const {error}=await createSupabaseBrowserClient().rpc("set_announcement_schedule_active",{target_schedule:row.id,target_active:!row.is_active}); if(error){setNotice(error.message);return;} setRows(current=>current.map(item=>item.id===row.id?{...item,is_active:!item.is_active}:item)); };
  const visible=rows.filter(row=>(!isHourlyOnly||row.announcement_kind==="hourly")&&`${row.title} ${row.announcement_kind} ${row.language}`.toLowerCase().includes(search.toLowerCase()));
  return <>
    <div className="page-heading"><div><div className="eyebrow">AUDIO MESSAGES</div><h1>{isHourlyOnly?"Hourly announcements":"Announcements"}</h1><p>Schedule branch-targeted hourly, special and emergency messages by local time.</p></div><div className="heading-action"><button className="button-primary" onClick={openNew}>Create announcement</button></div></div>
    {!configured&&<div className="branch-loading">Connect Supabase to publish scheduled announcements.</div>}
    <section className="panel table-panel"><div className="table-toolbar"><label className="table-search"><input value={search} onChange={event=>setSearch(event.target.value)} placeholder="Search announcements"/></label><span>{visible.length} schedules</span></div>{loading?<div className="branch-loading">Loading schedules…</div>:<div className="table-scroll"><table><thead><tr><th>ANNOUNCEMENT</th><th>TYPE / LANGUAGE</th><th>SCHEDULE</th><th>PRIORITY</th><th>TARGETS</th><th>PLAYBACK</th><th>STATUS</th><th>ACTIONS</th></tr></thead><tbody>{visible.map(row=>{const relation=Array.isArray(row.announcement_assets)?row.announcement_assets[0]:row.announcement_assets;const asset=relation?.audio_assets;return <tr key={row.id}><td><strong>{row.title}</strong><small>{Array.isArray(asset)?asset[0]?.title:asset?.title||"Browser generated voice"}</small></td><td>{row.announcement_kind} · {row.language.toUpperCase()}</td><td>{row.schedule_type.replaceAll("_"," ")}</td><td>{row.priority}</td><td>{row.announcement_targets.length} branches</td><td>{row.interrupt_playback?"Interrupt":"Song boundary"}</td><td><span className={`pill ${row.is_active?"pill-green":"pill-amber"}`}>{row.is_active?"Active":"Paused"}</span></td><td><button className="text-link" onClick={()=>openEdit(row)}>Edit</button> <button className="text-link" onClick={()=>void toggleActive(row)}>{row.is_active?"Pause":"Resume"}</button></td></tr>})}{!visible.length&&<tr><td colSpan={8}>No announcement schedules yet.</td></tr>}</tbody></table></div>}</section>
    {open&&<div className="review-backdrop"><form className="review-dialog campaign-editor" onSubmit={event=>void save(event)}><button className="review-close" type="button" onClick={()=>setOpen(false)} aria-label="Close">×</button><span className="eyebrow">SCHEDULED AUDIO</span><h2>{form.id?"Edit announcement":"Create announcement"}</h2><label className="review-note-label">Announcement title<input value={form.title} onChange={event=>update("title",event.target.value)} required maxLength={120}/></label><div className="settings-fields"><label className="review-note-label">Type<select value={form.kind} onChange={event=>update("kind",event.target.value as FormState["kind"])}><option value="hourly">Hourly time announcement</option><option value="special">Special announcement</option><option value="emergency">Emergency announcement</option></select></label><label className="review-note-label">Schedule<select value={form.scheduleType} onChange={event=>update("scheduleType",event.target.value as FormState["scheduleType"])}><option value="hourly">Every hour</option><option value="interval">Every 30 minutes / interval</option><option value="selected_hours">Selected hours</option><option value="custom_times">Custom times</option></select></label><label className="review-note-label">Language<select value={form.language} onChange={event=>update("language",event.target.value)}><option value="en">English</option><option value="si">Sinhala</option><option value="ta">Tamil</option></select></label><label className="review-note-label">Voice name<input value={form.voice} onChange={event=>update("voice",event.target.value)} placeholder="default"/></label><label className="review-note-label">Timezone<input value={form.timezone} onChange={event=>update("timezone",event.target.value)} required placeholder="Asia/Colombo"/></label><label className="review-note-label">Priority (1–100)<input type="number" min="1" max="100" value={form.priority} onChange={event=>update("priority",Number(event.target.value))}/></label><label className="review-note-label">Start date/time<input type="datetime-local" value={form.startsAt} onChange={event=>update("startsAt",event.target.value)}/></label><label className="review-note-label">End date/time<input type="datetime-local" value={form.endsAt} onChange={event=>update("endsAt",event.target.value)}/></label>{form.scheduleType==="interval"&&<label className="review-note-label">Interval minutes<input type="number" min="1" max="1440" value={form.interval} onChange={event=>update("interval",Number(event.target.value))}/></label>}{form.scheduleType==="custom_times"&&<label className="review-note-label">Times (HH:MM, comma separated)<input value={form.customTimes} onChange={event=>update("customTimes",event.target.value)} placeholder="09:00, 12:30, 16:00"/></label>}</div>
      {form.scheduleType==="selected_hours"&&<fieldset className="target-picker"><legend>Selected local hours</legend>{Array.from({length:24},(_,hour)=><label key={hour}><input type="checkbox" checked={form.selectedHours.includes(hour)} onChange={()=>update("selectedHours",form.selectedHours.includes(hour)?form.selectedHours.filter(value=>value!==hour):[...form.selectedHours,hour])}/>{String(hour).padStart(2,"0")}:00</label>)}</fieldset>}
      <fieldset className="target-picker"><legend>Days of week</legend>{WEEKDAYS.map((day,index)=><label key={day}><input type="checkbox" checked={form.weekdays.includes(index)} onChange={()=>update("weekdays",form.weekdays.includes(index)?form.weekdays.filter(value=>value!==index):[...form.weekdays,index])}/>{day}</label>)}</fieldset>
      <label className="review-note-label">Pre-recorded audio<select value={file?"new-file":form.assetId} onChange={event=>{if(event.target.value!=="new-file"){setFile(null);update("assetId",event.target.value);}}} required={!file&&form.kind!=="hourly"&&!form.assetId}><option value="">{form.kind==="hourly"?"Use generated speech (optional recording)":"Choose a recording"}</option>{assets.map(asset=><option key={asset.id} value={asset.id}>{asset.title}</option>)}{file&&<option value="new-file">{file.name} · pending upload</option>}</select><input type="file" accept="audio/*,.mp3,.aac,.wav,.m4a,.ogg" onChange={event=>{setFile(event.target.files?.[0]||null);update("assetId","");}}/><small>For recordings that name a specific time, create a schedule for each time. Browser-generated time speech is English; use recordings for Sinhala or Tamil.</small></label>
      <label className="review-note-label"><span><input type="checkbox" checked={form.interrupt} onChange={event=>update("interrupt",event.target.checked)}/> Interrupt current playback (emergency use)</span></label>
      <fieldset className="target-picker"><legend>Target branches</legend>{branches.map(branch=><label key={branch.id}><input type="checkbox" checked={form.branchIds.includes(branch.id)} onChange={()=>toggleBranch(branch.id)}/>{branch.name} · {branch.business}</label>)}{!branches.length&&<small>No active branches available.</small>}</fieldset>
      <div className="review-actions"><button type="button" className="button-secondary" disabled={busy} onClick={()=>setOpen(false)}>Cancel</button><button className="button-primary" disabled={busy||!configured}>{busy?"Saving…":"Save schedule"}</button></div>
    </form></div>}{notice&&<div className="toast">{notice}</div>}
  </>;
}
