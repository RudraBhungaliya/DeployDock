"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Check, Copy, Plus, Trash2, Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Field, Input } from "@/components/ui/field";
import {
  addDomain,
  APP_DOMAIN,
  deleteProject,
  listBranches,
  listDomains,
  removeDomain,
  repoPath,
  updateEnvironment,
  updateProject,
  verifyDomain,
  type CustomDomain,
  type Project,
} from "@/lib/api";
import { cn } from "@/lib/cn";
import { environmentIssue, validSourcePath } from "@/lib/deployment-form";

const mono = "font-mono text-[12px]";

function Section({ title, description, danger, children }: { title: string; description: string; danger?: boolean; children: React.ReactNode }) {
  return (
    <section className={cn("rounded-xl border bg-panel/60 p-5", danger ? "border-danger/25" : "border-white/[0.08]")}>
      <h2 className="text-[15px] font-medium">{title}</h2>
      <p className="mt-1 text-[12.5px] leading-relaxed text-faint">{description}</p>
      <div className="mt-5">{children}</div>
    </section>
  );
}

function Outcome({ error, saved }: { error: string; saved: boolean }) {
  if (error) return <p role="alert" className="text-[12.5px] text-danger">{error}</p>;
  return <p role="status" className="text-[12.5px] text-mint">{saved ? "Saved. Redeploy to use the new values." : ""}</p>;
}

const formFrom = (project: Project) => ({
  branch: project.branch || "main",
  sourceDir: project.sourceDir || "",
  deploymentTarget: project.deploymentTarget || "auto",
  installCommand: project.installCommand || "",
  buildCommand: project.buildCommand || "",
  startCommand: project.startCommand || "",
  outputDir: project.outputDir || "",
  watchPaths: (project.watchPaths || []).join(", "),
});

function BuildSettings({ project, onSaved }: { project: Project; onSaved: (project: Project) => void }) {
  // The page refreshes the project while this form is open. Compare with the
  // values last saved here so that a refresh never discards typing.
  const [saved, setSaved] = React.useState(() => formFrom(project));
  const [form, setForm] = React.useState(saved);
  const [branches, setBranches] = React.useState<string[]>([]);
  const [busy, setBusy] = React.useState(false);
  const [done, setDone] = React.useState(false);
  const [error, setError] = React.useState("");
  const changed = JSON.stringify(form) !== JSON.stringify(saved);
  const pathError = validSourcePath(form.sourceDir) ? "" : "Use a relative folder path inside the repository.";

  React.useEffect(() => {
    const [owner, repo] = repoPath(project.gitUrl).split("/");
    const controller = new AbortController();
    // Suggestions only; a branch can still be typed if GitHub is unavailable.
    listBranches(owner, repo, controller.signal).then(setBranches).catch(() => {});
    return () => controller.abort();
  }, [project.gitUrl]);

  const field = (name: keyof typeof form) => ({
    id: `setting-${name}`,
    value: form[name],
    onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
      setDone(false);
      setForm((current) => ({ ...current, [name]: event.target.value }));
    },
  });

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!changed || pathError || busy) return;
    setBusy(true);
    setError("");
    setDone(false);
    try {
      const next = await updateProject(project.slug, {
        ...form,
        branch: form.branch.trim(),
        watchPaths: form.watchPaths.split(",").map((path) => path.trim()).filter(Boolean),
      });
      setSaved(formFrom(next));
      setForm(formFrom(next));
      setDone(true);
      onSaved(next);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not save settings");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Section title="Build settings" description="Used by the next deployment. The live site does not change until that build succeeds.">
      <form onSubmit={(event) => void save(event)}>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Branch" htmlFor="setting-branch" hint="Pushes to this branch deploy automatically when enabled.">
            <Input {...field("branch")} list="project-branches" required className={mono} />
            <datalist id="project-branches">{branches.map((branch) => <option key={branch} value={branch} />)}</datalist>
          </Field>
          <Field label="Source folder" htmlFor="setting-sourceDir" error={pathError || undefined} hint="Leave empty for the repository root.">
            <Input {...field("sourceDir")} placeholder="apps/web" className={mono} />
          </Field>
          <Field label="Deployment target" htmlFor="setting-deploymentTarget">
            <select {...field("deploymentTarget")} className="h-10 w-full rounded-lg border border-white/[0.09] bg-panel px-3 text-[13px] text-fg">
              <option value="auto">Automatic</option>
              <option value="nextjs-web">Next.js Web Function</option>
              <option value="nodejs-web">Node.js server</option>
              <option value="static">Static website</option>
            </select>
          </Field>
          <Field label="Output directory" htmlFor="setting-outputDir">
            <Input {...field("outputDir")} placeholder="Automatic" className={mono} />
          </Field>
          <Field label="Install command" htmlFor="setting-installCommand">
            <Input {...field("installCommand")} placeholder="Automatic" className={mono} />
          </Field>
          <Field label="Build command" htmlFor="setting-buildCommand">
            <Input {...field("buildCommand")} placeholder="Automatic" className={mono} />
          </Field>
          <Field label="Node start command" htmlFor="setting-startCommand">
            <Input {...field("startCommand")} placeholder="node dist/server.js" className={mono} />
          </Field>
          <Field label="Additional watched paths" htmlFor="setting-watchPaths" hint="Separate repository paths with commas.">
            <Input {...field("watchPaths")} placeholder="shared, config/site.json" className={mono} />
          </Field>
        </div>
        <div className="mt-5 flex items-center justify-between gap-4">
          <Outcome error={error} saved={done && !changed} />
          <Button type="submit" size="sm" loading={busy} disabled={!changed || Boolean(pathError)}>Save settings</Button>
        </div>
      </form>
    </Section>
  );
}

function EnvironmentSettings({ project, onSaved }: { project: Project; onSaved: (envKeys: string[]) => void }) {
  const keys = project.envKeys || [];
  const [removed, setRemoved] = React.useState<string[]>([]);
  const [rows, setRows] = React.useState<{ key: string; value: string }[]>([]);
  const [busy, setBusy] = React.useState(false);
  const [done, setDone] = React.useState(false);
  const [error, setError] = React.useState("");
  const issue = environmentIssue(rows);
  const additions = rows.filter((row) => row.key.trim());
  const changed = removed.length > 0 || additions.length > 0;

  const edit = (index: number, change: Partial<{ key: string; value: string }>) => {
    setDone(false);
    setRows((current) => current.map((row, position) => (position === index ? { ...row, ...change } : row)));
  };
  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!changed || issue || busy) return;
    setBusy(true);
    setError("");
    setDone(false);
    try {
      const next = await updateEnvironment(project.slug, {
        set: Object.fromEntries(additions.map((row) => [row.key.trim(), row.value])),
        remove: removed,
      });
      setRows([]);
      setRemoved([]);
      setDone(true);
      onSaved(next);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not save environment variables");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Section title="Environment variables" description="Available to the build and the running server. Saved values are never shown again; enter a new value to replace one.">
      <form onSubmit={(event) => void save(event)} className="space-y-2">
        {keys.length === 0 && rows.length === 0 ? <p className="text-[12.5px] text-faint">No variables are set.</p> : null}
        {keys.map((key) => {
          const removing = removed.includes(key);
          const replacing = additions.some((row) => row.key.trim() === key);
          return (
            <div key={key} className="flex items-center gap-2 rounded-lg border border-white/[0.07] px-3 py-1.5">
              <span className={cn("min-w-0 flex-1 truncate font-mono text-[12px]", removing ? "text-faint line-through" : "text-fg")}>{key}</span>
              <span className="font-mono text-[10px] text-faint">{removing ? "will be removed" : replacing ? "will be replaced" : "••••••••"}</span>
              {!removing && !replacing ? (
                <button type="button" className="px-2 py-1 text-[12px] text-dim hover:text-fg" aria-label={`Replace ${key}`} onClick={() => setRows((current) => [...current, { key, value: "" }])}>
                  Replace
                </button>
              ) : null}
              <button
                type="button"
                aria-label={removing ? `Keep ${key}` : `Remove ${key}`}
                className="grid h-8 w-8 place-items-center rounded text-faint hover:text-fg"
                onClick={() => {
                  setDone(false);
                  setRemoved((current) => (removing ? current.filter((item) => item !== key) : [...current, key]));
                  setRows((current) => current.filter((row) => row.key.trim() !== key));
                }}
              >
                {removing ? <Undo2 className="h-3.5 w-3.5" /> : <Trash2 className="h-3.5 w-3.5" />}
              </button>
            </div>
          );
        })}
        {rows.map((row, index) => (
          <div key={index} className="flex gap-2">
            <Input value={row.key} onChange={(event) => edit(index, { key: event.target.value })} placeholder="NAME" aria-label={`New variable ${index + 1} name`} autoCapitalize="none" spellCheck={false} className={mono} />
            <Input value={row.value} type="password" onChange={(event) => edit(index, { value: event.target.value })} placeholder="value" autoComplete="new-password" aria-label={`New variable ${index + 1} value`} className={mono} />
            <button type="button" aria-label={`Discard new variable ${index + 1}`} onClick={() => setRows((current) => current.filter((_, position) => position !== index))} className="grid h-10 w-10 shrink-0 place-items-center rounded-lg border border-white/[0.09] text-faint hover:text-danger">
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          </div>
        ))}
        <Button type="button" variant="secondary" size="sm" onClick={() => setRows((current) => [...current, { key: "", value: "" }])}>
          <Plus className="h-3 w-3" /> Add variable
        </Button>
        <div className="flex items-center justify-between gap-4 pt-3">
          <Outcome error={error || issue} saved={done && !changed} />
          <Button type="submit" size="sm" loading={busy} disabled={!changed || Boolean(issue)}>Save variables</Button>
        </div>
      </form>
    </Section>
  );
}

function PreviewSettings({ project, onSaved }: { project: Project; onSaved: (project: Project) => void }) {
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState("");
  const toggle = async () => {
    setBusy(true);
    setError("");
    try {
      onSaved(await updateProject(project.slug, { previewBranches: !project.previewBranches }));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not save settings");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Section title="Branch previews" description={`Builds every push to branches other than ${project.branch || "main"} at its own address, with the same environment variables. The live site does not change. Deleting a branch removes its previews.`}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-[12.5px] text-dim">{project.previewBranches ? "Previews are on." : "Previews are off."}</p>
        <Button variant="secondary" size="sm" loading={busy} onClick={() => void toggle()}>{project.previewBranches ? "Turn off previews" : "Turn on previews"}</Button>
      </div>
      {!project.githubInstallationId ? <p className="mt-2 text-[12px] text-faint">Connect the repository first. Previews start from GitHub pushes.</p> : null}
      {error ? <p role="alert" className="mt-2 text-[12.5px] text-danger">{error}</p> : null}
    </Section>
  );
}

function DnsRecord({ type, name, value }: { type: string; name: string; value: string }) {
  const [copied, setCopied] = React.useState(false);
  const copy = () => navigator.clipboard.writeText(value).then(() => {
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1600);
  }).catch(() => {});
  return (
    <div className="grid grid-cols-[48px_minmax(0,1fr)_32px] items-center gap-2 font-mono text-[11.5px]">
      <span className="text-faint">{type}</span>
      <span className="min-w-0">
        <span className="block break-all text-dim">{name}</span>
        <span className="block break-all text-fg">{value}</span>
      </span>
      <button type="button" onClick={() => void copy()} aria-label={`Copy ${type} value for ${name}`} className="grid h-8 w-8 place-items-center rounded text-faint hover:text-fg">
        {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
      </button>
    </div>
  );
}

function DomainSettings({ slug }: { slug: string }) {
  const [state, setState] = React.useState<{ target: string | null; domains: CustomDomain[] } | null>(null);
  const [name, setName] = React.useState("");
  const [busy, setBusy] = React.useState("");
  const [error, setError] = React.useState("");

  const load = React.useCallback(async (signal?: AbortSignal) => {
    try {
      setState(await listDomains(slug, signal));
      setError("");
    } catch (cause) {
      if (!signal?.aborted) setError(cause instanceof Error ? cause.message : "Could not load domains");
    }
  }, [slug]);
  React.useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const run = async (key: string, action: () => Promise<(domains: CustomDomain[]) => CustomDomain[]>) => {
    if (busy) return;
    setBusy(key);
    setError("");
    try {
      const change = await action();
      setState((current) => (current ? { ...current, domains: change(current.domains) } : current));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not update domains");
    } finally {
      setBusy("");
    }
  };
  const add = (event: React.FormEvent) => {
    event.preventDefault();
    if (!name.trim()) return;
    void run("add", async () => {
      const domain = await addDomain(slug, name.trim());
      setName("");
      return (domains) => [...domains, domain];
    });
  };
  const target = state?.target;

  return (
    <Section title="Custom domains" description="Serve the live site from a domain you own. Certificates are issued automatically on the first visit.">
      {state?.domains.length ? (
        <ul className="mb-4 space-y-2">
          {state.domains.map((domain) => (
            <li key={domain.name} className="rounded-lg border border-white/[0.07] p-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="min-w-0 flex-1 break-all font-mono text-[12.5px]">{domain.name}</span>
                <span className={cn("text-[11.5px]", domain.verifiedAt ? "text-mint" : "text-warn")}>{domain.verifiedAt ? "Verified" : "Waiting for DNS"}</span>
                {!domain.verifiedAt ? (
                  <Button variant="secondary" size="sm" loading={busy === `verify:${domain.name}`} disabled={Boolean(busy)} onClick={() => void run(`verify:${domain.name}`, async () => {
                    const next = await verifyDomain(slug, domain.name);
                    return (domains) => domains.map((item) => (item.name === next.name ? next : item));
                  })}>Verify</Button>
                ) : null}
                <Button variant="ghost" size="sm" loading={busy === `remove:${domain.name}`} disabled={Boolean(busy)} aria-label={`Remove ${domain.name}`} onClick={() => void run(`remove:${domain.name}`, async () => {
                  await removeDomain(slug, domain.name);
                  return (domains) => domains.filter((item) => item.name !== domain.name);
                })}>Remove</Button>
              </div>
              {!domain.verifiedAt ? (
                <div className="mt-3 space-y-2 border-t border-white/[0.07] pt-3">
                  <p className="text-[12px] text-faint">Add both records at your DNS provider, then select Verify. A root domain needs a provider that supports ALIAS or CNAME flattening.</p>
                  <DnsRecord type="TXT" name={domain.record.name} value={domain.record.value} />
                  {target ? <DnsRecord type="CNAME" name={domain.name} value={target} /> : null}
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      {target ? (
        <form onSubmit={add} className="flex gap-2">
          <Input value={name} onChange={(event) => setName(event.target.value)} placeholder="www.example.com" aria-label="Domain" autoCapitalize="none" spellCheck={false} className={mono} />
          <Button type="submit" size="sm" className="h-10 shrink-0" loading={busy === "add"} disabled={!name.trim() || Boolean(busy)}>Add domain</Button>
        </form>
      ) : state ? <p className="text-[12.5px] text-faint">Custom domains are not enabled on this installation.</p>
        : !error ? <p className="text-[12.5px] text-faint">Loading domains…</p> : null}
      {error ? (
        <p role="alert" className="mt-3 text-[12.5px] text-danger">
          {error} {!state ? <button type="button" className="underline" onClick={() => void load()}>Retry</button> : null}
        </p>
      ) : null}
    </Section>
  );
}

export function ProjectSettings({ project, onChange }: { project: Project; onChange: (change: Partial<Project>) => void }) {
  const router = useRouter();
  const [deleting, setDeleting] = React.useState(false);
  const close = React.useCallback(() => setDeleting(false), []);

  return (
    <div className="space-y-4">
      <BuildSettings project={project} onSaved={onChange} />
      <EnvironmentSettings project={project} onSaved={(envKeys) => onChange({ envKeys })} />
      <PreviewSettings project={project} onSaved={onChange} />
      <DomainSettings slug={project.slug} />
      <Section danger title="Delete project" description="Takes the site offline immediately and permanently removes its deployments, logs and settings. The GitHub repository is not affected.">
        <Button variant="danger" size="sm" onClick={() => setDeleting(true)}>Delete project</Button>
      </Section>
      {deleting ? (
        <ConfirmDialog
          title={`Delete ${project.slug}?`}
          confirmLabel="Delete project"
          danger
          phrase={project.slug}
          onClose={close}
          onConfirm={async () => {
            await deleteProject(project.slug);
            router.replace("/dashboard");
          }}
        >
          <p><span className="font-mono text-fg">{project.slug}.{APP_DOMAIN}</span> stops working straight away. This cannot be undone.</p>
        </ConfirmDialog>
      ) : null}
    </div>
  );
}
