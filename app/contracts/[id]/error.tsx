"use client";

import { AlertCircle } from "lucide-react";
import { Button } from "@/components/ui/button";

export default function ContractDetailError({
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <main className="mx-auto w-full max-w-4xl px-4 py-10 sm:px-6 lg:px-8">
      <div role="alert" className="rounded-xl border border-red-500/30 bg-red-500/10 p-6">
        <div className="flex items-center gap-2 text-red-700 dark:text-red-300">
          <AlertCircle className="h-5 w-5" aria-hidden />
          <h1 className="font-semibold">Could not load this agreement</h1>
        </div>
        <Button type="button" variant="outline" className="mt-4" onClick={reset}>
          Retry
        </Button>
      </div>
    </main>
  );
}
