import { redirect } from "next/navigation";
import { Admin } from "@/components/admin-dashboard";
import { createSupabaseServerClient, isSupabaseServerConfigured } from "@/lib/supabase/server";

export default async function AdminPage() {
  if (!isSupabaseServerConfigured()) return <Admin />;
  const supabase = await createSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login?next=/admin");
  const { data: profile } = await supabase.from("profiles").select("platform_role").eq("id", user.id).maybeSingle();
  if (profile?.platform_role !== "super_admin") redirect("/business");
  return <Admin />;
}
