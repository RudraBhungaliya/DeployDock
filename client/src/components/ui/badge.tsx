import type { DeploymentStatus } from "@/lib/api";
import { cn } from "@/lib/cn";

const statusStyles: Record<DeploymentStatus, { dot: string; text: string; label: string }> = {
  PENDING: { dot: "bg-accent/50", text: "text-dim", label: "Queued" },
  BUILDING: { dot: "bg-accent", text: "text-accent", label: "Building" },
  SUCCESS: { dot: "bg-success", text: "text-success", label: "Ready" },
  FAILED: { dot: "bg-danger", text: "text-danger", label: "Failed" },
  CANCELLED: { dot: "bg-line/30", text: "text-faint", label: "Cancelled" },
};

export function StatusBadge({ status, className }: { status: DeploymentStatus; className?: string }) {
  const style = statusStyles[status] ?? statusStyles.PENDING;
  const live = status === "BUILDING";

  return (
    <span
      className={cn(
        "inline-flex items-center gap-2 rounded-full border border-line/[0.09] bg-line/[0.03] px-2.5 py-1 text-[12px] font-medium",
        style.text,
        className
      )}
    >
      <span className="relative flex h-1.5 w-1.5">
        {live ? <span className={cn("absolute inset-0 animate-pulse-ring rounded-full", style.dot)} /> : null}
        <span className={cn("relative h-1.5 w-1.5 rounded-full", style.dot)} />
      </span>
      {style.label}
    </span>
  );
}

export function Pill({
  children,
  className,
  tone = "neutral",
}: {
  children: React.ReactNode;
  className?: string;
  tone?: "neutral" | "accent" | "danger" | "warn" | "success";
}) {
  const tones = {
    neutral: "border-line/[0.1] bg-line/[0.03] text-dim",
    accent: "border-accent/25 bg-accent/10 text-accent",
    danger: "border-danger/25 bg-danger/10 text-danger",
    warn: "border-warn/25 bg-warn/10 text-warn",
    success: "border-success/25 bg-success/10 text-success",
  } as const;

  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[13px]",
        tones[tone],
        className
      )}
    >
      {children}
    </span>
  );
}
