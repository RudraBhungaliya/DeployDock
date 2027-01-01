import Link from "next/link";
import Image from "next/image";
import { cn } from "@/lib/cn";

export function Logo({
  href = "/",
  className,
  showBeta = true,
}: {
  href?: string;
  className?: string;
  showBeta?: boolean;
}) {
  return (
    <Link
      href={href}
      aria-label="DeployDock home"
      className={cn("group inline-flex items-center gap-2.5 text-fg", className)}
    >
      <Image
        src="/brand/deploydock-mark.svg"
        width={34}
        height={34}
        alt=""
        aria-hidden="true"
        className="shrink-0 transition-transform duration-300 ease-smooth group-hover:-translate-y-0.5 motion-reduce:transform-none"
      />
      <span className="font-display text-[18px] font-bold tracking-[-0.02em]">
        Deploy<span className="text-brand">Dock</span>
      </span>
      {showBeta ? (
        <span className="mt-[-6px] rounded border border-line/10 px-1 py-px text-[13px] text-faint">
          beta
        </span>
      ) : null}
    </Link>
  );
}
