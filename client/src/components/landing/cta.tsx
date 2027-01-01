import Link from "next/link";
import { ArrowUpRight } from "lucide-react";
import { Reveal } from "@/components/motion/reveal";
import { buttonStyles } from "@/components/ui/button";

export function Cta() {
  return (
    <section aria-labelledby="closing-title" className="bg-accent text-black">
      <div className="mx-auto w-full max-w-[1240px] px-5 py-20 sm:px-8 sm:py-28">
        <Reveal y={10} className="grid items-end gap-10 lg:grid-cols-[minmax(0,1fr)_auto] lg:gap-16">
          <div>
            <h2 id="closing-title" className="text-[clamp(2.5rem,6vw,5rem)] font-semibold leading-none tracking-[-0.045em]">
              Put it online tonight.
            </h2>
            <p className="mt-6 max-w-[54ch] text-base font-medium leading-7">
              Connect GitHub, pick the folder that holds your app, and follow
              the build from the first install command to the final health
              check.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
            <Link
              href="/register"
              className={buttonStyles("primary", "lg", "group bg-black text-white hover:bg-black/80 focus-visible:outline-black")}
            >
              Start deploying
              <ArrowUpRight className="h-4 w-4 transition-transform duration-300 ease-smooth group-hover:-translate-y-0.5 group-hover:translate-x-0.5" />
            </Link>
            <Link
              href="/login"
              className="inline-flex min-h-11 items-center rounded text-[15px] font-semibold underline-offset-4 hover:underline focus-visible:outline-black"
            >
              Sign in
            </Link>
          </div>
        </Reveal>
      </div>
    </section>
  );
}
