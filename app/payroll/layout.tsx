import type React from "react";
import type { Metadata } from "next";
import AppLayout from "@/components/common/app-layout";
import { SidebarProvider } from "@/context/sidebar-context";
import { ScopedErrorBoundary } from "@/components/common/scoped-error-boundary";

export const metadata: Metadata = {
  title: "Payroll Agreements",
  description:
    "Create on-chain payroll agreements, manage employee rosters, and activate payroll.",
  robots: {
    index: false,
    follow: false,
  },
};

export default function PayrollLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <SidebarProvider>
      <AppLayout>
        <ScopedErrorBoundary
          scope="payroll"
          fallbackHref="/dashboard"
          fallbackLabel="Back to dashboard"
        >
          {children}
        </ScopedErrorBoundary>
      </AppLayout>
    </SidebarProvider>
  );
}
