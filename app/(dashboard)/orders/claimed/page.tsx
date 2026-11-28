import { redirect } from "next/navigation";

/** The Claimed page is now the Completed page (claimed orders are listed there). */
export default async function ClaimedOrdersPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(await searchParams)) {
    if (typeof value === "string") params.set(key, value);
  }
  const query = params.toString();
  redirect(query ? `/orders/completed?${query}` : "/orders/completed");
}
