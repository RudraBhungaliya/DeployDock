import Link from "next/link";
import { ArrowUpRight, Lock } from "lucide-react";
import { APP_DOMAIN, repoPath, type Project } from "@/lib/api";
import { relativeTime } from "@/lib/format";
import { StatusBadge } from "@/components/ui/badge";
import { Spotlight } from "@/components/motion/reveal";

export function ProjectCard({ project }: { project: Project }) {
  const repo = repoPath(project.gitUrl);

  return (
    <Spotlight className="rounded-xl border border-line/[0.08] bg-ink transition-colors duration-300 hover:border-accent">
      <Link
        href={`/project/${project.slug}`}
        className="flex h-full flex-col justify-between p-5"
        aria-label={`Open ${project.name || project.slug}`}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h3 className="truncate text-[15px] font-semibold tracking-[-0.01em] text-fg">
              {project.name || project.slug}
            </h3>
            <p className="mt-1 flex items-center gap-1.5 truncate font-mono text-[12px] text-faint">
              <span className="truncate">{repo}</span>
              {project.branch ? (
                <>
                  <span aria-hidden>·</span>
                  <span className="shrink-0 text-dim">{project.branch}</span>
                </>
              ) : null}
            </p>
          </div>
          {project.latest ? <StatusBadge status={project.latest.status} className="shrink-0 px-2 py-0.5" /> : <span className="grid h-6 w-6 shrink-0 place-items-center rounded-md border border-line/[0.08] text-faint transition-all duration-300 group-hover:border-line/20 group-hover:text-fg">
            <ArrowUpRight className="h-3 w-3" />
          </span>}
        </div>

        <p className="mt-4 truncate text-[13px] text-faint">{project.latest?.commitMessage || "\u00a0"}</p>
        <div className="mt-3 flex items-center justify-between gap-3 border-t border-line/[0.06] pt-3">
          <span className="flex min-w-0 items-center gap-1.5 font-mono text-[12px] text-dim">
            <Lock className="h-2.5 w-2.5 shrink-0 text-faint" />
            <span className="truncate">
              {project.currentDeployment
                ? `${project.slug}.${APP_DOMAIN}`
                : "No production deployment yet"}
            </span>
          </span>
          <span className="shrink-0 text-[13px] text-faint">
            {relativeTime(project.latest?.createdAt || project.createdAt)}
          </span>
        </div>
      </Link>
    </Spotlight>
  );
}
