import Link from "next/link";
import { ArrowUpRight, Check } from "lucide-react";
import { buttonStyles } from "@/components/ui/button";

const included = [
  "Next.js server rendering and API routes",
  "Static websites and supported frontend builds",
  "Live logs with replay history",
  "A subdomain per project with TLS",
  "Monorepo folder targeting",
  "Manual redeploys and GitHub webhooks where permitted",
];

export function Pricing() {
  return (
    <section id="access" className="relative py-24 sm:py-32">
      <div className="mx-auto w-full max-w-[1240px] px-5 sm:px-8">
        <div className="overflow-hidden rounded-2xl border border-line/[0.08] bg-panel">
          <div className="grid md:grid-cols-[1fr_1fr]">
            <div className="relative border-b border-line/[0.07] p-7 sm:p-9 md:border-b-0 md:border-r">
              <h2 className="max-w-[16ch] text-[clamp(2.1rem,4vw,3.25rem)] font-semibold leading-[1.05] tracking-[-0.04em]">
                Start with your GitHub account.
              </h2>
              <p className="mt-4 max-w-[38ch] text-sm leading-relaxed text-dim">
                Connect your account, pick an app folder, and review the
                detected build settings before you start a deployment.
              </p>

              <Link
                href="/register"
                className={buttonStyles("primary", "lg", "mt-6 w-fit")}
              >
                Continue with GitHub
                <ArrowUpRight className="h-4 w-4" />
              </Link>
              <p className="mt-3 text-[13px] text-faint">
                GitHub sign-in · public and private repositories
              </p>
            </div>

            <div className="p-7 sm:p-9">
              <p className="label-mono">Included</p>
              <ul className="mt-5 space-y-0">
                {included.map((item) => (
                  <li
                    key={item}
                    className="flex items-center gap-3 border-b border-line/[0.06] py-3 text-[14px] text-dim last:border-b-0"
                  >
                    <span className="grid h-4 w-4 shrink-0 place-items-center rounded-full bg-accent">
                      <Check className="h-2.5 w-2.5 text-black" />
                    </span>
                    {item}
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
