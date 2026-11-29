import { AudioLines, CheckCircle2, Database, ExternalLink, ShieldCheck } from "lucide-react";

export function SetupRequired({ area }: { area: "admin" | "business" }) {
  return <main className="setup-shell">
    <section className="setup-card">
      <div className="brand"><span className="brand-mark"><AudioLines size={20}/></span><span>business<span className="brand-light">radio</span></span></div>
      <span className="setup-kicker"><Database size={15}/> FIRST-TIME SETUP</span>
      <h1>Connect your radio platform</h1>
      <p className="setup-intro">This {area} workspace needs its Supabase connection before it can show real accounts or save changes. Add the settings in Vercel, then redeploy.</p>
      <div className="setup-steps">
        <div><span><CheckCircle2 size={17}/></span><section><strong>Add the Vercel environment variables</strong><p><code>NEXT_PUBLIC_SUPABASE_URL</code>, <code>NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY</code>, and <code>SUPABASE_SERVICE_ROLE_KEY</code>. Keep the service role key private and server-only.</p></section></div>
        <div><span><CheckCircle2 size={17}/></span><section><strong>Apply the database migrations</strong><p>Run migration files <code>001</code> through <code>004</code> in order against the same Supabase project.</p></section></div>
        <div><span><CheckCircle2 size={17}/></span><section><strong>Deploy again and sign in</strong><p>Redeploy on Vercel after adding the variables. Admin and business workspaces will then use live database records.</p></section></div>
      </div>
      <div className="setup-note"><ShieldCheck size={18}/><span>Preview records are disabled here so sample data cannot be mistaken for live business information.</span></div>
      <div className="setup-actions"><a className="button-primary" href="https://vercel.com/dashboard" target="_blank" rel="noreferrer">Open Vercel settings <ExternalLink size={15}/></a><a className="button-secondary" href="mailto:support@businessradio.lk">Contact support</a></div>
    </section>
  </main>;
}
