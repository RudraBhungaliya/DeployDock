"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Logo } from "@/components/site/logo";
import { clearSession, consumeDestination, userFromToken } from "@/lib/session";

export default function AuthCallbackPage() {
  const router = useRouter();
  const [message, setMessage] = useState("Finishing sign in…");
  const processed = useRef(false);

  useEffect(() => {
    if (processed.current) return;
    processed.current = true;
    // Older API versions send the token in the query string.
    const token =
      new URLSearchParams(window.location.hash.slice(1)).get("token") ||
      new URLSearchParams(window.location.search).get("token");
    window.history.replaceState(null, "", "/auth/callback");
    if (!token) {
      router.replace("/login?error=No%20token%20received");
      return;
    }

    try {
      const user = userFromToken(token);
      localStorage.setItem("token", token);
      localStorage.setItem("user", JSON.stringify(user));
      setMessage("Opening your workspace…");
      window.location.replace(consumeDestination());
    } catch {
      clearSession();
      setMessage("That sign-in link was not valid.");
      router.replace("/login?error=Callback%20failed");
    }
  }, [router]);

  return (
    <div className="grid min-h-screen place-items-center bg-ink px-6">
      <div className="w-full max-w-sm rounded-xl border border-white/[0.08] bg-panel p-8 text-center">
        <div className="flex justify-center">
          <Logo href="/" showBeta={false} />
        </div>
        <div className="mt-8 flex items-center justify-center gap-3 text-[13px] text-dim">
          <span className="h-4 w-4 animate-spin rounded-full border border-white/25 border-t-transparent" />
          {message}
        </div>
        <p className="mt-6 font-mono text-[10px] uppercase tracking-[0.14em] text-faint">
          GitHub OAuth
        </p>
      </div>
    </div>
  );
}
