"use client";

import { Breadcrumb, type BreadcrumbItem } from "@/components/common/breadcrumb";
import AccountSummaryCard from "@/components/dashboard/account-summary";

/**
 * The route lives at `/account-summary` but the user always arrives from the
 * dashboard sidebar, so the trail is spelled out rather than derived from the
 * URL segments.
 */
const BREADCRUMB_TRAIL: BreadcrumbItem[] = [
  { label: "Dashboard", href: "/dashboard" },
  { label: "Account Summary" },
];

/**
 * Renders the account summary card, sourcing the wallet address from the
 * WalletProvider context. Shows a "no wallet connected" message when the
 * user is disconnected. Only the truncated public address is ever displayed.
 */
export default function Page() {
  return (
    <>
      <div className="px-4 py-4 md:px-6 w-full max-w-screen-xl mx-auto">
        <Breadcrumb items={BREADCRUMB_TRAIL} />
      </div>
      <AccountSummaryCard />
    </>
  );
}
