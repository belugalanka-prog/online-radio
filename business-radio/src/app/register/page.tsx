"use client";

import Link from "next/link";
import { useState } from "react";
import type { FormEvent } from "react";
import { AudioLines, ArrowRight, LockKeyhole, Mail, UserRound } from "lucide-react";
import { createSupabaseBrowserClient, isSupabaseConfigured } from "@/lib/supabase/client";

export default function RegisterPage() {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [submitted, setSubmitted] = useState(false);

  async function register(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setMessage("");
    if (!isSupabaseConfigured()) { setMessage("Connect Supabase in .env.local before creating an account."); return; }
    setBusy(true);
    try {
      const client = createSupabaseBrowserClient();
      const { data, error } = await client.auth.signUp({
        email: email.trim(),
        password,
        options: { data: { full_name: name.trim() }, emailRedirectTo: new URL("/business", window.location.origin).toString() },
      });
      if (error) throw error;
      if (data.session) { window.location.assign("/business"); return; }
      setSubmitted(true);
      setMessage("If this address can be registered, Supabase will send a confirmation email. Confirm it, then sign in.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Account registration could not be completed.");
    } finally { setBusy(false); }
  }

  return <main className="login-shell"><section className="login-art"><Link className="login-brand" href="/"><span className="brand-mark"><AudioLines size={20}/></span><span>business<span className="brand-light">radio</span></span></Link><div className="login-art-copy"><span className="login-kicker"><i/> AUDIO MANAGEMENT, IN SYNC</span><h1>One account.<br/>Every branch.</h1><p>Create your sign-in first. A platform administrator can then connect your business and branches.</p><div className="login-wave"><span/><span/><span/><span/><span/><span/><span/><span/><span/><span/><span/><span/><span/><span/><span/><span/><span/><span/><span/><span/><span/><span/><span/><span/><span/><span/><span/><span/><span/><span/><span/><span/><span/><span/><span/><span/><span/><span/><span/></div></div><div className="login-art-bottom">Thoughtfully built for the places people love to visit.</div></section><section className="login-form-side"><div className="login-form-wrap"><span className="eyebrow">GET STARTED</span><h2>Create your account</h2><p className="login-subtitle">Register with the email your administrator will use to add your business.</p><form onSubmit={register}><label className="login-label">Full name<div className="login-input"><UserRound size={16}/><input required autoComplete="name" maxLength={120} placeholder="Your name" value={name} onChange={event=>setName(event.target.value)}/></div></label><label className="login-label">Email address<div className="login-input"><Mail size={16}/><input type="email" required autoComplete="email" placeholder="you@business.com" value={email} onChange={event=>setEmail(event.target.value)}/></div></label><label className="login-label">Password<div className="login-input"><LockKeyhole size={16}/><input type="password" required minLength={8} autoComplete="new-password" placeholder="At least 8 characters" value={password} onChange={event=>setPassword(event.target.value)}/></div></label><button className="button-primary login-submit" type="submit" disabled={busy||submitted}>{busy?"Creating account…":"Create account"}<ArrowRight size={16}/></button>{message&&<div className="login-message" role="status">{message}</div>}</form><div className="login-secure"><LockKeyhole size={14}/>Your account is protected with secure authentication.</div><div className="login-help">Already registered? <Link href="/login">Sign in</Link></div></div><footer className="login-footer"><span>© 2026 Business Radio</span><span>Privacy <i>·</i> Terms</span></footer></section></main>;
}
