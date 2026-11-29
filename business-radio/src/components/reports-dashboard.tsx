"use client";

import { useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import { Activity, AudioLines, Building2, Radio } from "lucide-react";
import { createSupabaseBrowserClient, isSupabaseConfigured } from "@/lib/supabase/client";
import { isHeartbeatRecent, normalizeHeartbeatSeconds } from "@/lib/device-status";

type PlaybackRow = { event_kind: string; event_status: string; branch_id: string; branch_name: string; business_id: string; business_name: string; device_id: string; device_name: string; track_id: string | null; track_title: string | null; campaign_id: string | null; campaign_name: string | null; announcement_schedule_id: string | null; announcement_title: string | null; started_at: string; completed_at: string | null; recorded_offline: boolean };
type Metric = { label: string; value: string; detail: string; icon: ReactNode; tone: string };

function downloadCsv(rows: PlaybackRow[]) {
  const columns: (keyof PlaybackRow)[] = ["started_at","business_name","branch_name","device_name","event_kind","track_title","campaign_name","announcement_title","event_status","completed_at","recorded_offline"];
  const quote = (value: unknown) => `"${String(value ?? "").replaceAll('"','""')}"`;
  const data = [columns.join(","), ...rows.map(row => columns.map(column => quote(row[column])).join(","))].join("\r\n");
  const url = URL.createObjectURL(new Blob([data], {type:"text/csv;charset=utf-8"})); const anchor = document.createElement("a"); anchor.href=url; anchor.download="business-radio-playback-report.csv"; anchor.click(); window.setTimeout(()=>URL.revokeObjectURL(url),1000);
}

export function ReportsDashboard() {
  const configured = isSupabaseConfigured();
  const [rows,setRows]=useState<PlaybackRow[]>([]); const [businessCount,setBusinessCount]=useState(0); const [branchCount,setBranchCount]=useState(0); const [onlineCount,setOnlineCount]=useState(0); const [offlineCount,setOfflineCount]=useState(0); const [revenue,setRevenue]=useState(0); const [pendingPayments,setPendingPayments]=useState(0); const [expiredSubscriptions,setExpiredSubscriptions]=useState(0); const [heartbeatSeconds,setHeartbeatSeconds]=useState(60); const [loading,setLoading]=useState(true); const [notice,setNotice]=useState(""); const [days,setDays]=useState(30);
  useEffect(()=>{
    if(!configured){setLoading(false);return;}
    let current=true;
    void(async()=>{
      try{
        const client=createSupabaseBrowserClient(); const to=new Date(); const from=new Date(to.getTime()-days*86400000); const localParts=new Intl.DateTimeFormat("en",{timeZone:"Asia/Colombo",year:"numeric",month:"2-digit"}).formatToParts(to); const year=Number(localParts.find(part=>part.type==="year")?.value); const month=Number(localParts.find(part=>part.type==="month")?.value); const monthStart=new Date(Date.UTC(year,month-1,1)-330*60000).toISOString();
        const [{data:eventRows,error:eventError},{count:businessCount,error:businessError},{count:branchCount,error:branchError},{data:devices,error:deviceError},{data:payments,error:paymentError},{count:expiredCount,error:expiredError},{count:expiredMarked,error:expiredMarkedError},{data:heartbeatSetting,error:heartbeatError},{count:pendingCount,error:pendingError}]=await Promise.all([
          client.rpc("get_playback_summary",{target_from:from.toISOString(),target_to:to.toISOString()}),
          client.from("businesses").select("id",{count:"exact",head:true}),
          client.from("branches").select("id",{count:"exact",head:true}).eq("status","active"),
          client.from("devices").select("last_heartbeat_at,status").neq("status","revoked"),
          client.from("payments").select("order_id,subscription_orders!inner(amount_lkr)").eq("status","approved").gte("reviewed_at",monthStart),
          client.from("business_subscriptions").select("id",{count:"exact",head:true}).eq("status","active").lte("expires_at",to.toISOString()),
          client.from("business_subscriptions").select("id",{count:"exact",head:true}).eq("status","expired"),
          client.from("system_settings").select("value").eq("key","device_heartbeat_seconds").maybeSingle(),
          client.from("payments").select("id",{count:"exact",head:true}).eq("status","pending"),
        ]);
        const failure=eventError||businessError||branchError||deviceError||paymentError||expiredError||expiredMarkedError||heartbeatError||pendingError;if(failure)throw failure;
        if(!current)return;
        setRows((eventRows??[]) as PlaybackRow[]);setBusinessCount(businessCount??0);setBranchCount(branchCount??0);
        const configuredHeartbeat=normalizeHeartbeatSeconds(heartbeatSetting?.value);setHeartbeatSeconds(configuredHeartbeat);
        const deviceRows=(devices??[]) as Array<{last_heartbeat_at:string|null;status:string}>;const now=Date.now();setOnlineCount(deviceRows.filter(row=>row.status==="active"&&isHeartbeatRecent(row.last_heartbeat_at,now,configuredHeartbeat)).length);setOfflineCount(deviceRows.filter(row=>row.status==="active"&&!isHeartbeatRecent(row.last_heartbeat_at,now,configuredHeartbeat)).length);
        setRevenue(((payments??[]) as unknown as Array<{subscription_orders:{amount_lkr:number|string}|{amount_lkr:number|string}[]}>).reduce((total,row)=>{const order=Array.isArray(row.subscription_orders)?row.subscription_orders[0]:row.subscription_orders;return total+Number(order?.amount_lkr||0);},0));setPendingPayments(pendingCount??0);setExpiredSubscriptions((expiredCount??0)+(expiredMarked??0));
      }catch(error){if(current)setNotice(error instanceof Error?error.message:"Reports could not be loaded. Apply the reporting migration and verify access.");}
      finally{if(current)setLoading(false);}
    })();
    return()=>{current=false;};
  },[configured,days]);
  const completedAds=rows.filter(row=>row.event_kind==="advertisement"&&row.event_status==="completed").length;
  const musicPlays=rows.filter(row=>row.event_kind==="music"&&row.event_status==="completed").length;
  const totalMinutes=rows.filter(row=>row.event_status==="completed"&&row.completed_at).reduce((total,row)=>total+Math.max(0,(new Date(row.completed_at!).getTime()-new Date(row.started_at).getTime())/60000),0);
  const topTracks=useMemo(()=>{const counts=new Map<string,number>();rows.filter(row=>row.event_kind==="music"&&row.event_status==="completed").forEach(row=>counts.set(row.track_title||"Unknown track",(counts.get(row.track_title||"Unknown track")||0)+1));return [...counts].sort((a,b)=>b[1]-a[1]).slice(0,8);},[rows]);
  const metrics:Metric[]=[{label:"Registered businesses",value:String(businessCount),detail:"All customer accounts",icon:<Building2 size={17}/>,tone:"lavender"},{label:"Active branches",value:String(branchCount),detail:"Across all businesses",icon:<Radio size={17}/>,tone:"mint"},{label:"Ad plays completed",value:completedAds.toLocaleString(),detail:`In the last ${days} days`,icon:<AudioLines size={17}/>,tone:"peach"},{label:"Playback hours",value:(totalMinutes/60).toFixed(1),detail:`${musicPlays.toLocaleString()} completed music events`,icon:<Activity size={17}/>,tone:"blue"}];
  return <>
    <div className="page-heading"><div><div className="eyebrow">PLATFORM INTELLIGENCE</div><h1>Analytics & reports</h1><p>Playback proof, device health, billing totals and tenant activity.</p></div><div className="heading-action"><select className="select-button" value={days} onChange={event=>setDays(Number(event.target.value))}><option value={7}>Last 7 days</option><option value={30}>Last 30 days</option><option value={90}>Last 90 days</option></select><button className="button-secondary" onClick={()=>window.print()}>Save PDF</button><button className="button-primary" onClick={()=>downloadCsv(rows)}>Export playback CSV</button></div></div>
    {!configured&&<div className="branch-loading">Connect Supabase to replace preview metrics with live reports.</div>}
    <section className="stats-grid report-stats">{metrics.map(metric=><article className="stat-card" key={metric.label}><div className="stat-top"><span>{metric.label}</span><span className={`stat-icon ${metric.tone}`}>{metric.icon}</span></div><strong className="stat-value">{loading||!configured||notice?"—":metric.value}</strong><div className="stat-foot"><span>{metric.detail}</span></div></article>)}</section>
    <section className="stats-grid report-stats-secondary"><article className="stat-card"><div className="stat-top"><span>Online devices</span><span className="stat-icon mint"><Radio size={17}/></span></div><strong className="stat-value">{loading||!configured||notice?"—":onlineCount}</strong><div className="stat-foot">Seen within {heartbeatSeconds*2} seconds</div></article><article className="stat-card"><div className="stat-top"><span>Offline devices</span><span className="stat-icon peach"><Radio size={17}/></span></div><strong className="stat-value">{loading||!configured||notice?"—":offlineCount}</strong><div className="stat-foot">Active devices without a recent heartbeat</div></article><article className="stat-card"><div className="stat-top"><span>Approved revenue this month</span><span className="stat-icon lavender"><Activity size={17}/></span></div><strong className="stat-value">{loading||!configured||notice?"—":"Rs. "+revenue.toLocaleString("en-LK")}</strong><div className="stat-foot">From approved bank transfers</div></article><article className="stat-card"><div className="stat-top"><span>Pending / expired</span><span className="stat-icon blue"><AudioLines size={17}/></span></div><strong className="stat-value">{loading||!configured||notice?"—":`${pendingPayments} / ${expiredSubscriptions}`}</strong><div className="stat-foot">Payments awaiting review / expired subscriptions</div></article></section>
    <div className="dashboard-grid report-grid"><section className="panel"><div className="panel-header"><div><h2>Most played music</h2><p>Completed playback events in the selected period.</p></div></div><div className="report-rank-list">{topTracks.map(([name,count],index)=><div key={name}><span>{String(index+1).padStart(2,"0")}</span><strong>{name}</strong><i style={{width:`${Math.max(5,count/(topTracks[0]?.[1]||1)*100)}%`}}/><b>{count}</b></div>)}{!topTracks.length&&<p className="branch-loading">No completed music plays were recorded during this period.</p>}</div></section><section className="panel"><div className="panel-header"><div><h2>Completed advertisement plays</h2><p>Proof-of-play counted only after completion.</p></div><strong>{completedAds.toLocaleString()}</strong></div><div className="campaign-list">{rows.filter(row=>row.event_kind==="advertisement").slice(0,8).map((row,index)=><div className="campaign-row" key={`${row.device_id}-${row.started_at}-${index}`}><span className="campaign-icon peach"><AudioLines size={16}/></span><div className="campaign-info"><div className="campaign-title"><strong>{row.campaign_name||"Advertisement"}</strong><span className={`pill ${row.event_status==="completed"?"pill-green":"pill-amber"}`}>{row.event_status}</span></div><small>{row.business_name} · {row.branch_name} · {new Date(row.started_at).toLocaleString("en-LK",{dateStyle:"medium",timeStyle:"short",timeZone:"Asia/Colombo"})}</small></div></div>)}{!rows.some(row=>row.event_kind==="advertisement")&&<p className="branch-loading">No advertisement events were found.</p>}</div></section></div>
    <section className="panel report-event-panel"><div className="panel-header"><div><h2>Playback event history</h2><p>{rows.length.toLocaleString()} synchronized records · includes offline playback</p></div></div><div className="table-scroll"><table><thead><tr><th>TIME</th><th>BUSINESS / BRANCH</th><th>DEVICE</th><th>PLAYBACK</th><th>STATUS</th><th>OFFLINE</th></tr></thead><tbody>{rows.slice(0,100).map((row,index)=><tr key={`${row.device_id}-${row.started_at}-${index}`}><td>{new Date(row.started_at).toLocaleString("en-LK",{dateStyle:"medium",timeStyle:"short",timeZone:"Asia/Colombo"})}</td><td>{row.business_name} · {row.branch_name}</td><td>{row.device_name}</td><td>{row.event_kind==="advertisement"?row.campaign_name||"Advertisement":row.event_kind==="announcement"?row.announcement_title||"Announcement":row.track_title||"Music"}</td><td>{row.event_status}</td><td>{row.recorded_offline?"Yes":"No"}</td></tr>)}{!rows.length&&<tr><td colSpan={6}>No playback events are available for this period.</td></tr>}</tbody></table></div></section>
    {notice&&<div className="toast">{notice}</div>}
  </>;
}
