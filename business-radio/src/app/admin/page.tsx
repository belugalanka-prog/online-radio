import { redirect } from "next/navigation";
import { Admin } from "@/components/admin-dashboard";
import { SetupRequired } from "@/components/setup-required";
import { createSupabaseServerClient, isBusinessRadioConfigured } from "@/lib/supabase/server";

export default async function AdminPage() {
  if (!isBusinessRadioConfigured()) return <SetupRequired area="admin" />;
  const supabase = await createSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login?next=/admin");
  const { data: profile } = await supabase.from("profiles").select("platform_role").eq("id", user.id).maybeSingle();
  if (profile?.platform_role !== "super_admin") redirect("/business");
  return <Admin />;
}
