import { StatusOrdersView } from "@/components/orders/status-orders-view";

export const metadata = { title: "Branch Collect" };

/** BRANCH COLLECT stage: shipped orders with a balance. The only action is Claimed. */
export default async function BranchCollectPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  return <StatusOrdersView kind="branch_collect" searchParams={searchParams} />;
}
