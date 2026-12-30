"use client";

import * as React from "react";
import { Check, Copy, Download, Search } from "lucide-react";
import { filterLog } from "@/lib/build-log";
import { cn } from "@/lib/cn";

const tool =
  "inline-flex items-center gap-1.5 rounded border border-white/[0.1] px-2 py-1 font-mono text-[10px] text-faint transition-colors hover:text-fg";

export function ArchivedLog({ text, fileName }: { text: string; fileName: string }) {
  const [query, setQuery] = React.useState("");
  const [copied, setCopied] = React.useState(false);
  const [copyError, setCopyError] = React.useState(false);
  const search = React.useDeferredValue(query);
  const lines = React.useMemo(() => filterLog(text, search), [text, search]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopyError(false);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      setCopyError(true);
    }
  };
  const download = () => {
    const url = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = fileName;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b border-white/[0.07] px-3.5 py-2">
        <label className="flex min-w-[140px] flex-1 items-center gap-2 text-faint">
          <Search className="h-3 w-3 shrink-0" />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Filter lines"
            aria-label="Filter log lines"
            className="h-6 w-full bg-transparent font-mono text-[11px] text-fg placeholder:text-faint focus:outline-none"
          />
        </label>
        {search.trim() ? (
          <span role="status" className="font-mono text-[10px] text-faint">
            {lines.length} {lines.length === 1 ? "line" : "lines"}
          </span>
        ) : null}
        <button type="button" onClick={() => void copy()} className={tool}>
          {copied ? <Check className="h-2.5 w-2.5" /> : <Copy className="h-2.5 w-2.5" />}
          {copied ? "copied" : "copy"}
        </button>
        <button type="button" onClick={download} className={tool}>
          <Download className="h-2.5 w-2.5" />
          download
        </button>
      </div>
      {copyError ? (
        <p role="alert" className="border-b border-warn/20 px-3.5 py-2 text-[12px] text-warn">
          Copying was blocked by the browser. Download the log instead.
        </p>
      ) : null}
      <div className="max-h-[60vh] min-h-[280px] flex-1 overflow-y-auto bg-black/45 p-3.5 font-mono text-[11.5px] leading-[1.75]">
        {lines.length ? (
          lines.map((line) => (
            <div
              key={line.number}
              className={cn(
                "min-h-[1.75em] whitespace-pre-wrap break-words",
                line.level === "error" ? "text-danger" : line.level === "warn" ? "text-warn" : "text-dim",
              )}
            >
              {line.text}
            </div>
          ))
        ) : (
          <p className="text-faint">No lines match “{search}”.</p>
        )}
      </div>
    </div>
  );
}
