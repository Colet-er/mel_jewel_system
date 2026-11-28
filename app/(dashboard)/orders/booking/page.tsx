import { StatusOrdersView } from "@/components/orders/status-orders-view";

export const metadata = { title: "Booked" };

/** BOOKED: orders booked in LBC (booking ref saved). Mark as Shipped asks for the tracking no. */
export default function BookingOrdersPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  return <StatusOrdersView kind="booked" searchParams={searchParams} />;
}
