"use client";

import * as React from "react";
import Link from "next/link";
import { Button, buttonStyles } from "@/components/ui/button";

export default function ErrorPage({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  React.useEffect(() => console.error(error), [error]);
  return (
    <main className="grid min-h-screen place-items-center px-6">
      <div className="max-w-sm text-center">
        <h1 className="text-[22px] font-medium">This page stopped working</h1>
        <p className="mt-2 text-[14px] leading-relaxed text-dim">
          Your deployments are not affected. Try again, or return to your projects.
        </p>
        <div className="mt-6 flex justify-center gap-2">
          <Button size="sm" onClick={reset}>Try again</Button>
          <Link href="/dashboard" className={buttonStyles("secondary", "sm")}>Projects</Link>
        </div>
      </div>
    </main>
  );
}
