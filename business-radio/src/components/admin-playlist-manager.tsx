"use client";

import { useEffect, useMemo, useState } from "react";
import type { FormEvent } from "react";
import { createSupabaseBrowserClient, isSupabaseConfigured } from "@/lib/supabase/client";

type Playlist = { id: string; name: string; description: string | null; shuffle_enabled: boolean; repeat_mode: "off" | "playlist" | "track"; crossfade_seconds: number; default_volume: number; is_active: boolean; created_at: string };
type Track = { id: string; title: string; artist: string; category: string; categoryId: string | null };
type Category = { id: string; name: string };
type SmartRuleType = "time_range" | "category" | "business_type" | "occasion" | "seasonal";
type SmartRuleDraft = { rule_type: SmartRuleType; rule_config: Record<string, string>; weekdays: number[]; starts_on: string; ends_on: string; priority: number; is_active: boolean };
type SmartRuleRow = SmartRuleDraft & { id: string; playlist_id: string };
type FormValue = { id?: string; name: string; description: string; shuffle: boolean; repeat: "off" | "playlist" | "track"; crossfade: number; volume: number; tracks: string[]; rules: SmartRuleDraft[] };
const weekdays = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const empty = (): FormValue => ({ name: "", description: "", shuffle: false, repeat: "off", crossfade: 0, volume: 70, tracks: [], rules: [] });
const emptyRule = (type: SmartRuleType = "time_range"): SmartRuleDraft => ({
  rule_type: type,
  rule_config: type === "time_range" ? { start_time: "07:00", end_time: "11:00" } : {},
  weekdays: [0, 1, 2, 3, 4, 5, 6],
  starts_on: "",
  ends_on: "",
  priority: 50,
  is_active: true,
});

function dateValue(value: string | null) {
  return value ? value.slice(0, 10) : "";
}

export function AdminPlaylistManager() {
  const configured = isSupabaseConfigured();
  const [playlists, setPlaylists] = useState<Playlist[]>([]);
  const [tracks, setTracks] = useState<Track[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [rulesByPlaylist, setRulesByPlaylist] = useState<Record<string, SmartRuleDraft[]>>({});
  const [form, setForm] = useState<FormValue>(empty);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [search, setSearch] = useState("");

  const reload = async () => {
    if (!configured) return;
    const client = createSupabaseBrowserClient();
    const [{ data: playlistRows, error: playlistError }, { data: trackRows, error: trackError }, { data: categoryRows, error: categoryError }] = await Promise.all([
      client.from("playlists").select("id,name,description,shuffle_enabled,repeat_mode,crossfade_seconds,default_volume,is_active,created_at").is("business_id", null).is("branch_id", null).order("name"),
      client.from("tracks").select("id,category_id,categories(name),audio_assets!inner(title,artist,is_active)").eq("audio_assets.is_active", true).order("created_at"),
      client.from("categories").select("id,name").eq("is_active", true).order("name"),
    ]);
    if (playlistError || trackError || categoryError) throw playlistError || trackError || categoryError;
    const audioRows = (trackRows ?? []) as unknown as Array<{ id: string; category_id: string | null; categories: { name: string } | { name: string }[] | null; audio_assets: { title: string; artist: string | null } | { title: string; artist: string | null }[] }>;
    setTracks(audioRows.map(row => {
      const audio = Array.isArray(row.audio_assets) ? row.audio_assets[0] : row.audio_assets;
      const category = Array.isArray(row.categories) ? row.categories[0] : row.categories;
      return { id: row.id, title: audio?.title || "Untitled track", artist: audio?.artist || "Unknown artist", category: category?.name || "Uncategorized", categoryId: row.category_id };
    }));
    setCategories((categoryRows ?? []) as Category[]);
    const lists = (playlistRows ?? []) as Playlist[];
    setPlaylists(lists);
    if (!lists.length) { setCounts({}); setRulesByPlaylist({}); return; }
    const ids = lists.map(row => row.id);
    const [{ data: assigned, error: assignedError }, { data: playlistTracks, error: playlistTrackError }, { data: ruleRows, error: ruleError }] = await Promise.all([
      client.from("branch_playback_settings").select("playlist_id").in("playlist_id", ids),
      client.from("playlist_tracks").select("playlist_id").in("playlist_id", ids),
      client.from("smart_playlist_rules").select("id,playlist_id,rule_type,rule_config,weekdays,starts_on,ends_on,priority,is_active").in("playlist_id", ids).order("priority", { ascending: false }),
    ]);
    if (assignedError || playlistTrackError || ruleError) throw assignedError || playlistTrackError || ruleError;
    const next: Record<string, number> = {};
    (assigned ?? []).forEach(row => { next[row.playlist_id] = (next[row.playlist_id] || 0) + 1; });
    (playlistTracks ?? []).forEach(row => { next["tracks:" + row.playlist_id] = (next["tracks:" + row.playlist_id] || 0) + 1; });
    setCounts(next);
    const grouped: Record<string, SmartRuleDraft[]> = {};
    for (const row of (ruleRows ?? []) as unknown as SmartRuleRow[]) {
      (grouped[row.playlist_id] ||= []).push({
        rule_type: row.rule_type,
        rule_config: row.rule_config || {},
        weekdays: row.weekdays || [0, 1, 2, 3, 4, 5, 6],
        starts_on: dateValue(row.starts_on),
        ends_on: dateValue(row.ends_on),
        priority: row.priority || 50,
        is_active: row.is_active,
      });
    }
    setRulesByPlaylist(grouped);
  };

  useEffect(() => {
    let current = true;
    void reload().catch(error => { if (current) setNotice(error instanceof Error ? error.message : "Global playlists could not be loaded."); }).finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
  }, [configured]);

  const visible = useMemo(() => playlists.filter(row => row.name.toLowerCase().includes(search.toLowerCase())), [playlists, search]);
  const update = <K extends keyof FormValue>(key: K, value: FormValue[K]) => setForm(current => ({ ...current, [key]: value }));
  const openNew = () => { setForm(empty()); setOpen(true); };
  const edit = (row: Playlist) => {
    setForm({ id: row.id, name: row.name, description: row.description || "", shuffle: row.shuffle_enabled, repeat: row.repeat_mode, crossfade: row.crossfade_seconds, volume: row.default_volume, tracks: [], rules: rulesByPlaylist[row.id] || [] });
    void createSupabaseBrowserClient().from("playlist_tracks").select("track_id").eq("playlist_id", row.id).order("position").then(({ data, error }) => {
      if (error) { setNotice("Playlist tracks could not be loaded."); return; }
      setForm(current => current.id === row.id ? { ...current, tracks: (data ?? []).map(item => item.track_id) } : current);
    });
    setOpen(true);
  };
  const addRule = () => update("rules", [...form.rules, emptyRule()]);
  const updateRule = (index: number, changes: Partial<SmartRuleDraft>) => setForm(current => ({ ...current, rules: current.rules.map((rule, i) => i === index ? { ...rule, ...changes } : rule) }));
  const updateRuleConfig = (index: number, key: string, value: string) => setForm(current => ({ ...current, rules: current.rules.map((rule, i) => i === index ? { ...rule, rule_config: { ...rule.rule_config, [key]: value } } : rule) }));
  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setBusy(true);
    try {
      if (form.rules.some(rule => !rule.weekdays.length)) throw new Error("Choose at least one weekday for each smart rule.");
      if (form.rules.some(rule => rule.rule_type === "time_range" && rule.rule_config.start_time === rule.rule_config.end_time)) throw new Error("Choose different start and end times for each time-range rule.");
      if (form.rules.some(rule => (rule.rule_type === "occasion" || rule.rule_type === "seasonal") && !rule.starts_on && !rule.ends_on)) throw new Error("Occasion and seasonal rules need a start date, an end date, or both.");
      const client = createSupabaseBrowserClient();
      let id = form.id;
      const playlistValues = { name: form.name.trim(), description: form.description.trim() || null, shuffle_enabled: form.shuffle, repeat_mode: form.repeat, crossfade_seconds: form.crossfade, default_volume: form.volume };
      if (id) {
        const { error } = await client.from("playlists").update(playlistValues).eq("id", id);
        if (error) throw error;
      } else {
        const { data, error } = await client.from("playlists").insert(playlistValues).select("id").single();
        if (error || !data) throw error || new Error("Playlist could not be created.");
        id = data.id;
      }
      const { error: trackError } = await client.rpc("save_business_playlist_tracks", { target_playlist: id, target_track_ids: form.tracks });
      if (trackError) throw trackError;
      const rules = form.rules.map(rule => ({ rule_type: rule.rule_type, rule_config: rule.rule_config, weekdays: rule.weekdays, starts_on: rule.starts_on || null, ends_on: rule.ends_on || null, priority: rule.priority, is_active: rule.is_active }));
      const { error: ruleError } = await client.rpc("save_global_playlist_rules", { target_playlist: id, target_rules: rules });
      if (ruleError) throw ruleError;
      await reload();
      setOpen(false);
      setNotice("Global playlist saved.");
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Playlist could not be saved.");
    } finally { setBusy(false); }
  };

  const toggle = async (row: Playlist) => {
    const { error } = await createSupabaseBrowserClient().from("playlists").update({ is_active: !row.is_active }).eq("id", row.id);
    if (error) { setNotice("Playlist status could not be changed."); return; }
    setPlaylists(current => current.map(item => item.id === row.id ? { ...item, is_active: !item.is_active } : item));
  };

  return <>
    <div className="page-heading"><div><div className="eyebrow">PLATFORM MUSIC</div><h1>Global playlists</h1><p>Build reusable playlists that businesses can assign to eligible branches, with smart rules for time, category, business type and seasonal dates.</p></div><div className="heading-action"><button className="button-primary" onClick={openNew}>Create global playlist</button></div></div>
    {!configured && <div className="branch-loading">Connect Supabase to manage shared playlists.</div>}
    {notice && <div className="branch-loading">{notice}</div>}
    <section className="panel table-panel">
      <div className="table-toolbar"><label className="table-search"><input value={search} onChange={event => setSearch(event.target.value)} placeholder="Search playlists" /></label><span>{visible.length} playlists</span></div>
      {loading ? <div className="branch-loading">Loading playlists…</div> : <div className="table-scroll"><table><thead><tr><th>PLAYLIST</th><th>TRACKS</th><th>BRANCHES USING IT</th><th>PLAYBACK</th><th>SMART RULES</th><th>STATUS</th><th>ACTIONS</th></tr></thead><tbody>
        {visible.map(row => <tr key={row.id}><td><strong>{row.name}</strong><small>{row.description || "Global playlist"}</small></td><td>{counts["tracks:" + row.id] ?? "—"}</td><td>{counts[row.id] ?? 0}</td><td>{row.shuffle_enabled ? "Shuffle · " : "In order · "}{row.repeat_mode} · {row.crossfade_seconds}s fade</td><td>{(rulesByPlaylist[row.id] || []).filter(rule => rule.is_active).length} active</td><td><span className={"pill " + (row.is_active ? "pill-green" : "pill-amber")}>{row.is_active ? "Active" : "Inactive"}</span></td><td><button className="text-link" onClick={() => edit(row)}>Edit</button> <button className="text-link" onClick={() => void toggle(row)}>{row.is_active ? "Deactivate" : "Activate"}</button></td></tr>)}
        {!visible.length && <tr><td colSpan={7}>No global playlists yet.</td></tr>}
      </tbody></table></div>}
    </section>
    {open && <div className="review-backdrop"><form className="review-dialog playlist-admin-editor" onSubmit={event => void save(event)}>
      <button className="review-close" type="button" onClick={() => setOpen(false)} aria-label="Close">×</button><span className="eyebrow">SHARED PLAYLIST</span><h2>{form.id ? "Edit global playlist" : "Create global playlist"}</h2>
      <label className="review-note-label">Playlist name<input value={form.name} onChange={event => update("name", event.target.value)} required maxLength={100} /></label>
      <label className="review-note-label">Description<textarea value={form.description} onChange={event => update("description", event.target.value)} maxLength={500} /></label>
      <div className="settings-fields"><label className="review-note-label">Repeat mode<select value={form.repeat} onChange={event => update("repeat", event.target.value as FormValue["repeat"])}><option value="off">Off</option><option value="playlist">Repeat playlist</option><option value="track">Repeat track</option></select></label><label className="review-note-label">Track transition fade seconds<input type="number" min="0" max="20" value={form.crossfade} onChange={event => update("crossfade", Number(event.target.value))} /></label><label className="review-note-label">Default volume<input type="number" min="0" max="100" value={form.volume} onChange={event => update("volume", Number(event.target.value))} /></label><label className="review-note-label"><span><input type="checkbox" checked={form.shuffle} onChange={event => update("shuffle", event.target.checked)} /> Shuffle track order</span></label></div>
      <div className="smart-rule-intro"><strong>Smart playlist rules</strong><p>When a rule matches, this global playlist takes priority over the branch playlist. Highest rule priority wins. If no rules match, the assigned branch playlist continues. Category rules limit this playlist to the selected category.</p></div>
      {form.rules.map((rule, index) => <fieldset className="smart-rule-card" key={index}>
        <legend>Rule {index + 1}</legend>
        <div className="settings-fields"><label className="review-note-label">Rule type<select value={rule.rule_type} onChange={event => { const type = event.target.value as SmartRuleType; updateRule(index, { ...emptyRule(type), is_active: rule.is_active, priority: rule.priority, weekdays: rule.weekdays, starts_on: rule.starts_on, ends_on: rule.ends_on }); }}><option value="time_range">Time of day</option><option value="category">Music category</option><option value="business_type">Business type</option><option value="occasion">Special occasion</option><option value="seasonal">Seasonal period</option></select></label>
          {rule.rule_type === "time_range" && <><label className="review-note-label">Start time<input type="time" value={rule.rule_config.start_time || "07:00"} onChange={event => updateRuleConfig(index, "start_time", event.target.value)} required /></label><label className="review-note-label">End time<input type="time" value={rule.rule_config.end_time || "11:00"} onChange={event => updateRuleConfig(index, "end_time", event.target.value)} required /></label></>}
          {rule.rule_type === "category" && <label className="review-note-label">Category<select value={rule.rule_config.category_id || ""} onChange={event => updateRuleConfig(index, "category_id", event.target.value)} required><option value="">Select a category</option>{categories.map(category => <option key={category.id} value={category.id}>{category.name}</option>)}</select></label>}
          {rule.rule_type === "business_type" && <label className="review-note-label">Business type<input value={rule.rule_config.business_type || ""} onChange={event => updateRuleConfig(index, "business_type", event.target.value)} placeholder="Retail, cafe, pharmacy…" required /></label>}
          {(rule.rule_type === "occasion" || rule.rule_type === "seasonal") && <label className="review-note-label">{rule.rule_type === "occasion" ? "Occasion name" : "Season name"}<input value={rule.rule_config.name || ""} onChange={event => updateRuleConfig(index, "name", event.target.value)} placeholder={rule.rule_type === "occasion" ? "New Year" : "Festive season"} required /></label>}
          <label className="review-note-label">Priority (1–100)<input type="number" min="1" max="100" value={rule.priority} onChange={event => updateRule(index, { priority: Number(event.target.value) })} required /></label>
          <label className="review-note-label">Starts on {(rule.rule_type === "occasion" || rule.rule_type === "seasonal") ? "(optional if end date is set)" : "(optional)"}<input type="date" value={rule.starts_on} onChange={event => updateRule(index, { starts_on: event.target.value })} /></label>
          <label className="review-note-label">Ends on {(rule.rule_type === "occasion" || rule.rule_type === "seasonal") ? "(optional if start date is set)" : "(optional)"}<input type="date" value={rule.ends_on} onChange={event => updateRule(index, { ends_on: event.target.value })} /></label>
        </div>
        <div className="rule-weekdays"><span>Days</span>{weekdays.map((day, dayIndex) => <label key={day}><input type="checkbox" checked={rule.weekdays.includes(dayIndex)} onChange={() => { const next = rule.weekdays.includes(dayIndex) ? rule.weekdays.filter(value => value !== dayIndex) : [...rule.weekdays, dayIndex]; updateRule(index, { weekdays: next }); }} />{day}</label>)}<label className="rule-active"><input type="checkbox" checked={rule.is_active} onChange={event => updateRule(index, { is_active: event.target.checked })} />Enabled</label><button className="text-link" type="button" onClick={() => update("rules", form.rules.filter((_, i) => i !== index))}>Remove rule</button></div>
      </fieldset>)}
      <button className="button-secondary" type="button" onClick={addRule}>Add smart rule</button>
      <div className="playlist-track-list">{tracks.map(track => <label key={track.id}><input type="checkbox" checked={form.tracks.includes(track.id)} onChange={() => update("tracks", form.tracks.includes(track.id) ? form.tracks.filter(id => id !== track.id) : [...form.tracks, track.id])} /><span><strong>{track.title}</strong><small>{track.artist} · {track.category}</small></span></label>)}{!tracks.length && <div className="branch-loading">Upload and categorize music before building a playlist.</div>}</div>
      <p className="payment-footnote">The browser player applies shuffle, repeat, branch volume and fades each track in and out for the configured transition duration.</p>
      <div className="review-actions"><button className="button-secondary" type="button" disabled={busy} onClick={() => setOpen(false)}>Cancel</button><button className="button-primary" disabled={busy || !configured}>{busy ? "Saving…" : "Save playlist"}</button></div>
    </form></div>}
  </>;
}
