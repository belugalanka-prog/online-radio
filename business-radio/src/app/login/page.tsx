"use client";

import Link from "next/link";
import { useState } from "react";
import type { FormEvent } from "react";
import { AudioLines, ArrowRight, Eye, EyeOff, LockKeyhole, Mail } from "lucide-react";
import { createSupabaseBrowserClient, isSupabaseConfigured } from "@/lib/supabase/client";

export default function LoginPage() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const configured = isSupabaseConfigured();

  async function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setMessage("");
    if (!configured) { setMessage("Sign-in is not connected yet. Add the Supabase settings in Vercel and redeploy."); return; }
    setBusy(true);
    try {
      const client = createSupabaseBrowserClient();
      const { error } = await client.auth.signInWithPassword({ email, password });
      if (error) throw error;
      const next = new URLSearchParams(window.location.search).get("next");
      const safeNext = next && next.startsWith("/") && !next.startsWith("//") && !next.includes("\\") ? next : "/admin";
      window.location.assign(safeNext);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Sign in could not be completed.");
      setBusy(false);
    }
  }

  return <main className="login-shell"><section className="login-art"><Link className="login-brand" href="/"><span className="brand-mark"><AudioLines size={20}/></span><span>business<span className="brand-light">radio</span></span></Link><div className="login-art-copy"><span className="login-kicker"><i/> AUDIO MANAGEMENT, IN SYNC</span><h1>Every branch<br/>has a soundtrack.</h1><p>One calm place to manage the music, ads and announcements your customers hear every day.</p><div className="login-wave"><span/><span/><span/><span/><span/><span/><span/><span/><span/><span/><span/><span/><span/><span/><span/><span/><span/><span/><span/><span/><span/><span/><span/><span/><span/><span/><span/><span/><span/><span/><span/><span/><span/><span/><span/><span/><span/><span/><span/></div><div className="login-art-foot"><span>DESIGNED FOR MULTI-BRANCH TEAMS</span><strong>Music, ads &amp; announcements</strong></div></div><div className="login-art-bottom">Thoughtfully built for the places people love to visit.</div></section><section className="login-form-side"><div className="login-form-wrap"><span className="eyebrow">WELCOME BACK</span><h2>Sign in to your account</h2><p className="login-subtitle">Enter your details to continue to Business Radio.</p><form onSubmit={signIn}><label className="login-label">Email address<div className="login-input"><Mail size={16}/><input type="email" required autoComplete="email" placeholder="you@business.com" value={email} onChange={event => setEmail(event.target.value)}/></div></label><label className="login-label">Password<div className="login-input"><LockKeyhole size={16}/><input type={showPassword ? "text" : "password"} required autoComplete="current-password" placeholder="Enter your password" value={password} onChange={event => setPassword(event.target.value)}/><button type="button" aria-label={showPassword ? "Hide password" : "Show password"} onClick={() => setShowPassword(value => !value)}>{showPassword ? <EyeOff size={16}/> : <Eye size={16}/>}</button></div></label><div className="login-options"><label><input type="checkbox"/> Remember me</label><button type="button" onClick={() => setMessage("Contact your platform administrator to reset your password.")}>Forgot password?</button></div><button className="button-primary login-submit" type="submit" disabled={busy}>{busy ? "Signing in…" : "Sign in"}<ArrowRight size={16}/></button>{message && <div className="login-message" role="status">{message}</div>}</form><div className="login-secure"><LockKeyhole size={14}/>Your account is protected with secure authentication.</div><div className="login-help">Need an account? <Link href="/register">Create an account</Link></div></div><footer className="login-footer"><span>© 2026 Business Radio</span><span>Privacy <i>·</i> Terms</span></footer></section></main>;
}
