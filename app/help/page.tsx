import { redirect } from "next/navigation";

export default async function HelpPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string | string[] }>;
}) {
  const { q } = await searchParams;
  const query = typeof q === "string" ? q.trim().slice(0, 200) : "";

  redirect(
    query
      ? `/help/support?${new URLSearchParams({ q: query }).toString()}`
      : "/help/support",
  );
}
