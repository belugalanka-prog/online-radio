import { redirect } from "next/navigation";
import { BusinessDashboard } from "@/components/business-dashboard";
import { createSupabaseServerClient, isSupabaseServerConfigured } from "@/lib/supabase/server";

export default async function BusinessPage() {
  if (!isSupabaseServerConfigured()) return <BusinessDashboard businessId="" canManageBusiness canManageBilling displayName="Amaya Chen" roleLabel="Business owner" />;
  const supabase = await createSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login?next=/business");

  const { data: profile } = await supabase.from("profiles").select("platform_role,display_name").eq("id", user.id).maybeSingle();
  if (profile?.platform_role === "super_admin") redirect("/admin");
  const { data: businessMembership } = await supabase.from("business_members").select("business_id,role").eq("user_id", user.id).limit(1).maybeSingle();
  const { data: branchMemberships } = await supabase.from("branch_members").select("branch_id,role").eq("user_id", user.id);
  const branchIds = branchMemberships?.map(member => member.branch_id) ?? [];
  const { data: assignedBranches } = branchIds.length ? await supabase.from("branches").select("id,business_id").in("id", branchIds).limit(1) : { data: [] };
  const businessId = businessMembership?.business_id ?? assignedBranches?.[0]?.business_id;
  if (!businessId) {
    return <main className="access-required"><span className="brand-mark"><span>BR</span></span><h1>Your account is waiting for an invitation</h1><p>This sign-in is valid, but it is not assigned to a business or branch yet. Ask your platform administrator to add you.</p><a href="mailto:support@businessradio.lk">Contact support</a><form action="/auth/signout" method="post"><button>Sign out</button></form></main>;
  }
  const branchManager = branchMemberships?.some(member => member.role === "manager") ?? false;
  const managedBranchIds = branchMemberships?.filter(member => member.role === "manager").map(member => member.branch_id) ?? [];
  const businessAdmin = businessMembership?.role === "owner" || businessMembership?.role === "admin";
  return <BusinessDashboard businessId={businessId} assignedBranchIds={businessAdmin ? undefined : branchIds} managedBranchIds={managedBranchIds} canManageBusiness={businessAdmin} canManageBilling={businessMembership?.role === "owner"} displayName={profile?.display_name || user.email || "Business member"} roleLabel={businessMembership?.role === "owner" ? "Business owner" : businessMembership?.role === "admin" ? "Business administrator" : branchManager ? "Branch manager" : "Branch member"} />;
}
