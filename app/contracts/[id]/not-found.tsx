import Link from "next/link";
import { FileText } from "lucide-react";
import { Button } from "@/components/ui/button";

export default function ContractDetailNotFound() {
  return (
    <main className="mx-auto w-full max-w-4xl px-4 py-10 sm:px-6 lg:px-8">
      <div className="rounded-2xl border border-dashed border-zinc-300 p-12 text-center dark:border-zinc-700">
        <FileText className="mx-auto h-10 w-10 text-zinc-400" aria-hidden />
        <h1 className="mt-4 text-lg font-semibold text-zinc-900 dark:text-white">
          Contract not found
        </h1>
        <Button asChild className="mt-6">
          <Link href="/contracts">Back to contracts</Link>
        </Button>
      </div>
    </main>
  );
}
