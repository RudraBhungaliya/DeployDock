"use client";

import * as React from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import {
  ArrowLeft,
  ArrowUpRight,
  GitBranch,
  Globe2,
  Lock,
  RefreshCw,
  RotateCw,
  Undo2,
  X,
} from "lucide-react";
import ProtectedRoute from "@/components/auth/protected-route";
import { AppShell } from "@/components/app/app-shell";
import { GitHubButton } from "@/components/auth/github-button";
import { ArchivedLog } from "@/components/app/archived-log";
import { ProjectSettings } from "@/components/app/project-settings";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { SegmentedTabs } from "@/components/ui/tabs";
import { LogStream } from "@/components/app/log-stream";
import { StatusBadge } from "@/components/ui/badge";
import { Button, buttonStyles } from "@/components/ui/button";
import {
  cancelDeployment,
  fetchDeploymentLogs,
  getDeployment,
  getProject,
  listDeployments,
  previewUrl,
  projectUrl,
  promoteDeployment,
  redeploy as triggerRedeploy,
  repoPath,
  APP_DOMAIN,
  connectRepositories,
  setAutomaticDeploys,
  type Deployment,
  type Project,
} from "@/lib/api";
import { absoluteTime, duration, relativeTime, shortId } from "@/lib/format";
import { cn } from "@/lib/cn";
import { mergeDeployments, selectDeployment } from "@/lib/deployment-history";

const ACTIVE = new Set(["BUILDING", "PENDING"]);

function ProjectBody() {
  const params = useParams<{ slug: string }>();
  const slug = params.slug;

  const [project, setProject] = React.useState<Project | null>(null);
  const [deployments, setDeployments] = React.useState<Deployment[]>([]);
  const [selectedId, setSelectedId] = React.useState<string | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState("");
  const [connectionError, setConnectionError] = React.useState("");

  const [logs, setLogs] = React.useState("");
  const [logsLoading, setLogsLoading] = React.useState(false);
  const [logsError, setLogsError] = React.useState("");
  const [logsRetry, setLogsRetry] = React.useState(0);
  const [redeploying, setRedeploying] = React.useState(false);
  const [tab, setTab] = React.useState<"deployments" | "settings">("deployments");
  const [cursor, setCursor] = React.useState<string | null | undefined>(undefined);
  const [loadingMore, setLoadingMore] = React.useState(false);
  const [action, setAction] = React.useState<{ kind: "cancel" | "promote"; deployment: Deployment } | null>(null);
  const closeAction = React.useCallback(() => setAction(null), []);
  const linkChecked = React.useRef(false);
  const [connecting, setConnecting] = React.useState(false);
  const [updatingAutomation, setUpdatingAutomation] = React.useState(false);
  const redeployLock = React.useRef(false);
  const loadSequence = React.useRef(0);

  const load = React.useCallback(
    async (signal?: AbortSignal, selectLatest = false) => {
      const sequence = ++loadSequence.current;
      try {
        const [nextProject, page] = await Promise.all([
          getProject(slug, signal),
          listDeployments(slug, signal),
        ]);
        if (signal?.aborted || sequence !== loadSequence.current) return;
        const requested = new URLSearchParams(window.location.search).get("deployment");
        let incoming = page.deployments;
        // A link from GitHub can point at a build older than the first page.
        if (requested && !linkChecked.current && !incoming.some(item => item._id === requested)) {
          const linked = await getDeployment(slug, requested, signal).catch(() => null);
          if (signal?.aborted || sequence !== loadSequence.current) return;
          if (linked) incoming = [...incoming, linked];
        }
        linkChecked.current = true;
        setProject(nextProject);
        // Refreshes cover the newest page; older pages already loaded stay.
        setDeployments(current => mergeDeployments(current, incoming));
        setCursor(current => (current === undefined ? page.nextCursor : current));
        setSelectedId(current => {
          // An older build that is selected is kept even though it is not in this page.
          if (current && !selectLatest) return current;
          return selectDeployment(incoming, current, requested, selectLatest);
        });
        setError("");
      } catch (cause) {
        if (signal?.aborted || sequence !== loadSequence.current) return;
        setError(
          cause instanceof Error
            ? cause.message
            : "Could not load this project",
        );
      } finally {
        if (!signal?.aborted && sequence === loadSequence.current)
          setLoading(false);
      }
    },
    [slug],
  );

  React.useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  React.useEffect(() => {
    setConnectionError(new URLSearchParams(window.location.search).get("githubError") || "");
  }, []);

  const selected = deployments.find((item) => item._id === selectedId) ?? null;
  const live = selected ? ACTIVE.has(selected.status) : false;
  const active = deployments.some((item) => ACTIVE.has(item.status));
  // Branch previews build beside production and never block it.
  const releasing = deployments.some((item) => ACTIVE.has(item.status) && item.trigger !== "preview");
  const selectedUrl = selected ? previewUrl(slug, selected) : null;
  const deploymentId = selected?._id;

  // Push builds can arrive while the page is idle. Poll slowly between builds
  // and refresh when the user returns, without overlapping requests.
  React.useEffect(() => {
    const controller = new AbortController();
    let refreshing = false;
    const refresh = () => {
      if (document.hidden || refreshing || controller.signal.aborted) return;
      refreshing = true;
      void load(controller.signal).finally(() => { refreshing = false; });
    };
    const timer = window.setInterval(refresh, active ? 5000 : 15000);
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("focus", refresh);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("focus", refresh);
      controller.abort();
    };
  }, [active, load]);

  // Finished deployments read their archived log, retrying while it uploads.
  React.useEffect(() => {
    setLogsError("");
    if (!deploymentId || live) {
      setLogs("");
      setLogsLoading(false);
      return;
    }

    const controller = new AbortController();
    setLogsLoading(true);
    setLogs("");

    const run = async () => {
      for (let attempt = 0; attempt < 3; attempt += 1) {
        try {
          const data = await fetchDeploymentLogs(
            slug,
            deploymentId,
            controller.signal,
          );
          if (controller.signal.aborted) return;
          if (data.pending && attempt < 2) {
            await new Promise((resolve) => window.setTimeout(resolve, 1500));
            if (controller.signal.aborted) return;
            continue;
          }
          if (data.pending)
            throw new Error(
              "The log archive is still being saved. Try loading it again shortly.",
            );
          if (!controller.signal.aborted)
            setLogs(data.logs || "No output was recorded for this build.");
          break;
        } catch (cause) {
          if (controller.signal.aborted) return;
          if (attempt === 2) {
            setLogsError(
              cause instanceof Error
                ? cause.message
                : "Could not load the archived log.",
            );
          }
        }
      }
      if (!controller.signal.aborted) setLogsLoading(false);
    };

    void run();
    return () => {
      controller.abort();
    };
  }, [deploymentId, live, slug, logsRetry]);

  const onRedeploy = async () => {
    if (redeployLock.current || releasing) return;
    redeployLock.current = true;
    setRedeploying(true);
    try {
      await triggerRedeploy(slug);
      await load(undefined, true);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not redeploy");
    } finally {
      setRedeploying(false);
      redeployLock.current = false;
    }
  };

  const loadMore = async () => {
    if (!cursor || loadingMore) return;
    setLoadingMore(true);
    try {
      const page = await listDeployments(slug, undefined, cursor);
      setDeployments(current => mergeDeployments(current, page.deployments));
      setCursor(page.nextCursor);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not load older deployments");
    } finally {
      setLoadingMore(false);
    }
  };

  const rollback = action?.kind === "promote" && Boolean(
    deployments.find(item => item._id === project?.currentDeployment && item.createdAt > action.deployment.createdAt),
  );
  const runAction = async () => {
    if (!action) return;
    if (action.kind === "cancel") await cancelDeployment(slug, action.deployment._id);
    else await promoteDeployment(slug, action.deployment._id);
    setAction(null);
    await load();
  };

  if (loading) {
    return (
      <div className="space-y-4">
        <div className="h-8 w-56 animate-pulse rounded bg-white/[0.04]" />
        <div className="h-4 w-80 animate-pulse rounded bg-white/[0.03]" />
        <div className="mt-6 grid gap-4 lg:grid-cols-[280px_1fr]">
          <div className="h-72 animate-pulse rounded-xl border border-white/[0.06] bg-panel/40" />
          <div className="h-72 animate-pulse rounded-xl border border-white/[0.06] bg-panel/40" />
        </div>
      </div>
    );
  }

  if (!project) {
    return (
      <div className="rounded-xl border border-danger/25 bg-danger/[0.05] p-6">
        <p className="text-sm text-danger">
          {error || "This project could not be found."}
        </p>
        <div className="mt-4 flex gap-2">
          <Button variant="secondary" size="sm" onClick={() => void load()}>
            <RefreshCw className="h-3.5 w-3.5" />
            Retry
          </Button>
          <Link href="/dashboard" className={buttonStyles("ghost", "sm")}>
            Back to projects
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div>
      <Link
        href="/dashboard"
        className="inline-flex items-center gap-1.5 text-[12px] text-faint transition-colors hover:text-fg"
      >
        <ArrowLeft className="h-3.5 w-3.5" />
        Projects
      </Link>

      <div className="mt-5 flex flex-col gap-5 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-[26px] font-medium leading-tight tracking-[-0.03em]">
              {project.name || project.slug}
            </h1>
            {selected ? <StatusBadge status={selected.status} /> : null}
          </div>

          <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[12px] text-faint">
            {project.currentDeployment ? (
              <a
                href={projectUrl(project.slug)}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1.5 font-mono text-[11.5px] text-dim hover:text-fg"
              >
                <Lock className="h-3 w-3 text-white/30" />
                {project.slug}.{APP_DOMAIN}
                <ArrowUpRight className="h-3 w-3" />
              </a>
            ) : (
              <span className="font-mono text-[11.5px] text-faint">
                No production deployment yet
              </span>
            )}
            <a
              href={project.gitUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1.5 font-mono text-[11.5px] hover:text-dim"
            >
              <Globe2 className="h-3 w-3" />
              {repoPath(project.gitUrl)}
            </a>
            {project.branch ? (
              <span className="inline-flex items-center gap-1.5 font-mono text-[11.5px]">
                <GitBranch className="h-3 w-3" />
                {project.branch}
              </span>
            ) : null}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {project.currentDeployment ? (
            <a
              href={projectUrl(project.slug)}
              target="_blank"
              rel="noreferrer"
              className={buttonStyles("secondary", "md")}
            >
              Visit site
              <ArrowUpRight className="h-3.5 w-3.5" />
            </a>
          ) : null}
          <Button
            size="md"
            onClick={() => void onRedeploy()}
            loading={redeploying}
            disabled={releasing}
          >
            <RotateCw className="h-3.5 w-3.5" />
            {releasing ? "Build in progress" : "Redeploy"}
          </Button>
        </div>
      </div>

      {!project.githubInstallationId ? (
        <div className="mt-5 flex flex-col gap-3 rounded-lg border border-accent/20 p-4 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-[12px] leading-5 text-dim">Connect this repository to enable builds and push deployments with access limited to your selected repositories.</p>
          {project.githubSignInRequired ? <GitHubButton label="Update GitHub connection" /> : <Button variant="secondary" size="sm" loading={connecting} onClick={() => {
            setConnecting(true);
            void connectRepositories(project.slug).then(({ url }) => window.location.assign(url)).catch(cause => {
              setError(cause instanceof Error ? cause.message : "Could not connect repository");
              setConnecting(false);
            });
          }}>Connect repository</Button>}
        </div>
      ) : null}

      {project.githubInstallationId ? (
        <div className="mt-5 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-white/[0.09] p-4">
          <p className="text-[12px] text-dim">Automatic deployments: {project.autoDeploy ? `on for ${project.branch || "main"}` : "paused"}</p>
          <Button variant="secondary" size="sm" loading={updatingAutomation} onClick={() => {
            setUpdatingAutomation(true);
            void setAutomaticDeploys(project.slug, !project.autoDeploy).then(({ autoDeploy }) => setProject(current => current ? { ...current, autoDeploy } : current)).catch(cause => {
              setError(cause instanceof Error ? cause.message : "Could not update automatic deployments");
            }).finally(() => setUpdatingAutomation(false));
          }}>{project.autoDeploy ? "Pause automatic deploys" : "Enable automatic deploys"}</Button>
        </div>
      ) : null}

      {error || connectionError ? (
        <p
          role="alert"
          className="mt-5 rounded-lg border border-danger/25 bg-danger/[0.05] p-3 text-[13px] text-danger"
        >
          {error || connectionError}
        </p>
      ) : null}
      {selected?.failureReason ? (
        <p
          role={selected.status === "CANCELLED" ? "status" : "alert"}
          className={cn(
            "mt-5 rounded-lg border p-3 text-[13px]",
            selected.status === "CANCELLED" ? "border-white/[0.1] text-dim" : "border-danger/25 text-danger",
          )}
        >
          {selected.failureReason}
        </p>
      ) : null}
      <SegmentedTabs
        className="mt-6 sm:w-[280px]"
        idPrefix="project"
        value={tab}
        onChange={setTab}
        options={[{ value: "deployments", label: "Deployments" }, { value: "settings", label: "Settings" }]}
      />
      {tab === "settings" ? (
        <div className="mt-4 max-w-[860px]">
          <ProjectSettings project={project} onChange={change => setProject(current => current ? { ...current, ...change } : current)} />
        </div>
      ) : <>
      <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {[
          { label: "Folder", value: project.sourceDir || "/" },
          { label: "Build", value: project.buildCommand || "default" },
          { label: "Output", value: project.outputDir || "default" },
          { label: "Created", value: absoluteTime(project.createdAt) },
        ].map((item) => (
          <div
            key={item.label}
            className="rounded-lg border border-white/[0.07] bg-panel/50 px-3 py-2.5"
          >
            <p className="font-mono text-[9.5px] uppercase tracking-[0.14em] text-faint">
              {item.label}
            </p>
            <p className="mt-1 truncate font-mono text-[11.5px] text-dim">
              {item.value}
            </p>
          </div>
        ))}
      </div>

      <div className="mt-4 grid items-start gap-4 lg:grid-cols-[270px_minmax(0,1fr)]">
        <div className="rounded-xl border border-white/[0.08] bg-panel/60">
          <div className="flex items-center justify-between border-b border-white/[0.07] px-3.5 py-2.5">
            <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-faint">
              Deployments
            </span>
            <span className="font-mono text-[10px] text-faint">
              {deployments.length}{cursor ? "+" : ""}
            </span>
          </div>

          {deployments.length === 0 ? (
            <p className="px-3.5 py-8 text-center text-[12px] text-faint">
              No builds yet. Redeploy to create the first one.
            </p>
          ) : (
            <div className="max-h-[420px] space-y-0.5 overflow-y-auto p-1.5">
              {deployments.map((deployment) => {
                const isSelected = deployment._id === selectedId;
                return (
                  <button
                    key={deployment._id}
                    type="button"
                    onClick={() => setSelectedId(deployment._id)}
                    aria-pressed={isSelected}
                    className={cn(
                      "relative flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-2 text-left transition-colors",
                      isSelected ? "bg-white/[0.06]" : "hover:bg-white/[0.03]",
                    )}
                  >
                    <span
                      aria-hidden
                      className={cn(
                        "absolute left-0 top-1/2 h-4 w-[2px] -translate-y-1/2 rounded-full bg-accent transition-opacity",
                        isSelected ? "opacity-100" : "opacity-0",
                      )}
                    />
                    <span className="min-w-0">
                      <span className="block truncate text-[12px] text-dim">
                        {deployment.commitMessage || `Build #${shortId(deployment._id)}`}
                      </span>
                      <span className="mt-0.5 block truncate font-mono text-[10px] text-faint">
                        {deployment.commitHash ? `${deployment.commitHash.slice(0, 7)} · ` : ""}{relativeTime(deployment.createdAt)}
                        {deployment._id === project.currentDeployment ? <span className="text-mint"> · live</span> : null}
                        {deployment.trigger === "preview" ? ` · ${deployment.branch}` : null}
                      </span>
                    </span>
                    <StatusBadge
                      status={deployment.status}
                      className="shrink-0 scale-90 px-2 py-0.5"
                    />
                  </button>
                );
              })}
              {cursor ? (
                <Button variant="ghost" size="sm" className="w-full" loading={loadingMore} onClick={() => void loadMore()}>
                  Load older deployments
                </Button>
              ) : null}
            </div>
          )}
        </div>

        <div className="flex min-h-[420px] flex-col overflow-hidden rounded-xl border border-white/[0.08] bg-panel/60">
          {selected ? (
            <>
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.07] px-3.5 py-2.5">
                <div className="flex items-center gap-2.5">
                  <span className="font-mono text-[11px] text-fg">
                    build #{shortId(selected._id)}
                  </span>
                  <span className="font-mono text-[10px] text-faint">
                    {[
                      absoluteTime(selected.createdAt),
                      selected.trigger === "preview" ? `preview of ${selected.branch}` : selected.trigger === "push" ? "from a push" : "started manually",
                      duration(selected.startedAt, selected.finishedAt),
                    ].filter(Boolean).join(" · ")}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  {selectedUrl ? (
                    <a href={selectedUrl} target="_blank" rel="noreferrer" className={buttonStyles("ghost", "sm")}>
                      Open this version <ArrowUpRight className="h-3 w-3" />
                    </a>
                  ) : null}
                  {live ? (
                    <Button variant="danger" size="sm" onClick={() => setAction({ kind: "cancel", deployment: selected })}>
                      <X className="h-3 w-3" /> Cancel build
                    </Button>
                  ) : selected.status === "SUCCESS" && selected._id !== project.currentDeployment ? (
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={releasing || Boolean(selected.prunedAt)}
                      title={selected.prunedAt ? "The files for this deployment were removed" : releasing ? "Wait for the current build or cancel it" : undefined}
                      onClick={() => setAction({ kind: "promote", deployment: selected })}
                    >
                      <Undo2 className="h-3 w-3" /> Make live
                    </Button>
                  ) : null}
                </div>
              </div>

              {logsError ? (
                <p
                  role="alert"
                  className="border-b border-warn/20 p-3 text-[12px] text-warn"
                >
                  {logsError}{" "}
                  <button
                    type="button"
                    className="underline"
                    onClick={() => setLogsRetry((value) => value + 1)}
                  >
                    Reload logs
                  </button>
                </p>
              ) : null}
              {live ? (
                <LogStream slug={slug} deploymentId={selected._id} />
              ) : logs ? (
                <ArchivedLog key={selected._id} text={logs} fileName={`${slug}-${shortId(selected._id)}.log`} />
              ) : logsLoading ? (
                <div className="flex items-center gap-2.5 p-3.5 font-mono text-[11.5px] text-faint">
                  <span className="h-3.5 w-3.5 animate-spin rounded-full border border-white/25 border-t-transparent" />
                  Retrieving the archived log…
                </div>
              ) : null}
            </>
          ) : (
            <div className="grid flex-1 place-items-center px-6 text-center">
              <div>
                <p className="text-[13px] text-dim">
                  Select a deployment to read its output.
                </p>
                <p className="mt-1 font-mono text-[10px] uppercase tracking-[0.14em] text-faint">
                  Archived logs replay in full
                </p>
              </div>
            </div>
          )}
        </div>
      </div>
      </>}
      {action ? (
        <ConfirmDialog
          title={action.kind === "cancel" ? "Cancel this build?" : "Make this deployment live?"}
          confirmLabel={action.kind === "cancel" ? "Cancel build" : "Make live"}
          danger={action.kind === "cancel"}
          onClose={closeAction}
          onConfirm={runAction}
        >
          {action.kind === "cancel" ? (
            <p>The build stops and its output is discarded. {project.currentDeployment ? "Your live site does not change." : ""}</p>
          ) : (
            <>
              <p>Visitors get this version within a few seconds. Nothing is rebuilt, so it keeps the settings and variables it was built with.</p>
              {rollback && project.autoDeploy ? <p>Automatic deployments will be paused so that the next push does not undo this. You can enable them again at any time.</p> : null}
            </>
          )}
        </ConfirmDialog>
      ) : null}
    </div>
  );
}

export default function ProjectPage() {
  const { slug } = useParams<{ slug: string }>();
  return (
    <ProtectedRoute>
      <AppShell>
        <ProjectBody key={slug} />
      </AppShell>
    </ProtectedRoute>
  );
}
