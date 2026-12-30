import Link from "next/link";
import { buttonStyles } from "@/components/ui/button";

export const metadata = { title: "Page not found" };

export default function NotFound() {
  return (
    <main className="grid min-h-screen place-items-center px-6">
      <div className="max-w-sm text-center">
        <p className="font-mono text-[11px] text-accent">404</p>
        <h1 className="mt-2 text-[22px] font-medium">Page not found</h1>
        <p className="mt-2 text-[13px] text-dim">The address may be mistyped, or the page may have moved.</p>
        <div className="mt-6 flex justify-center gap-2">
          <Link href="/dashboard" className={buttonStyles("primary", "sm")}>Projects</Link>
          <Link href="/" className={buttonStyles("secondary", "sm")}>Homepage</Link>
        </div>
      </div>
    </main>
  );
}
