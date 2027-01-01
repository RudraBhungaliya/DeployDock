import Link from "next/link";
import { ArrowDown, ArrowUpRight, Check } from "lucide-react";
import { Reveal } from "@/components/motion/reveal";
import { BuildPreview } from "@/components/landing/build-preview";
import { buttonStyles } from "@/components/ui/button";

const facts = ["GitHub sign-in", "Live build output", "TLS project URLs"];

export function Hero() {
  return (
    <section aria-labelledby="hero-title" className="relative isolate overflow-hidden pb-20 pt-32 sm:pb-28 sm:pt-40">
      <div
        aria-hidden
        className="absolute inset-0 -z-10 bg-blueprint [mask-image:radial-gradient(60%_60%_at_50%_30%,black,transparent)]"
      />
      <div className="mx-auto w-full max-w-[1240px] px-5 sm:px-8">
        <Reveal y={10} className="mx-auto flex max-w-[860px] flex-col items-center text-center">
          <h1
            id="hero-title"
            className="text-[clamp(2.75rem,8vw,6rem)] font-semibold leading-none tracking-[-0.045em] text-fg"
          >
            Your repo in.
            <br />
            <span className="text-brand">A live site out.</span>
          </h1>

          <p className="mt-7 max-w-[54ch] text-[17px] leading-8 text-dim">
            DeployDock clones your repository, detects the framework, builds it
            on Fargate and serves the output from the edge. Pick a folder,
            watch it compile, keep the subdomain.
          </p>

          <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
            <Link href="/launch" className={buttonStyles("primary", "lg", "group")}>
              Deploy a repository
              <ArrowUpRight className="h-4 w-4 transition-transform duration-300 ease-smooth group-hover:-translate-y-0.5 group-hover:translate-x-0.5" />
            </Link>
            <a href="#workflow" className={buttonStyles("secondary", "lg", "group")}>
              See the pipeline
              <ArrowDown className="h-3.5 w-3.5 transition-transform group-hover:translate-y-0.5 motion-reduce:transform-none" />
            </a>
          </div>

          <ul aria-label="Platform essentials" className="mt-7 flex flex-wrap justify-center gap-x-6 gap-y-2 text-sm text-dim">
            {facts.map((fact) => (
              <li key={fact} className="flex items-center gap-1.5">
                <Check aria-hidden className="h-3.5 w-3.5 text-accent" />
                {fact}
              </li>
            ))}
          </ul>
        </Reveal>

        <Reveal delay={0.12} y={12} className="mx-auto mt-14 max-w-[920px] sm:mt-16">
          <BuildPreview />
        </Reveal>
      </div>
    </section>
  );
}
