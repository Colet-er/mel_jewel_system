import { notFound } from "next/navigation";
import { getCurrentProfile } from "@/lib/supabase/auth";
import { isDeveloperEmail } from "@/lib/auth/developer";
import { StatusOrdersView } from "@/components/orders/status-orders-view";

export const metadata = { title: "Completed" };

/**
 * Final transaction records: fully paid orders marked Completed and claimed
 * Branch Collect orders (COD). Visible to the owner (and the developer
 * account) only, like the former Claimed page.
 */
export default async function CompletedOrdersPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { user, profile } = await getCurrentProfile();
  const canView =
    profile?.role === "owner" || profile?.role === "developer" || isDeveloperEmail(user.email);
  if (!canView) notFound();

  return <StatusOrdersView kind="completed" searchParams={searchParams} />;
}
