"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import { Button } from "./button";
import { Input } from "./field";
import { useModalFocus } from "./use-modal-focus";

/** Asks before an action with consequences. `phrase` must be typed to continue. */
export function ConfirmDialog({
  title,
  children,
  confirmLabel,
  danger,
  phrase,
  onConfirm,
  onClose,
}: {
  title: string;
  children: React.ReactNode;
  confirmLabel: string;
  danger?: boolean;
  phrase?: string;
  onConfirm: () => Promise<void>;
  onClose: () => void;
}) {
  const root = React.useRef<HTMLDivElement>(null);
  const titleId = React.useId();
  const [typed, setTyped] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState("");
  useModalFocus(true, root);

  React.useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !busy) onClose();
    };
    document.addEventListener("keydown", onKey);
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = previous;
    };
  }, [busy, onClose]);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy || (phrase && typed !== phrase)) return;
    setBusy(true);
    setError("");
    try {
      await onConfirm();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "That did not work. Try again.");
      setBusy(false);
    }
  };

  return createPortal(
    <div className="fixed inset-0 z-[80] grid place-items-center overflow-y-auto p-4">
      <div aria-hidden className="fixed inset-0 bg-black/70 backdrop-blur-sm" onClick={() => !busy && onClose()} />
      <div
        ref={root}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="relative w-full max-w-[440px] rounded-xl border border-white/[0.1] bg-raised p-5 shadow-lift"
      >
        <form onSubmit={(event) => void submit(event)}>
          <h2 id={titleId} className="text-[16px] font-medium">{title}</h2>
          <div className="mt-2 space-y-2 text-[13px] leading-relaxed text-dim">{children}</div>
          {phrase ? (
            <label className="mt-4 block text-[12px] text-dim">
              Type <span className="font-mono text-fg">{phrase}</span> to confirm
              <Input
                value={typed}
                onChange={(event) => setTyped(event.target.value)}
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                className="mt-2 font-mono text-[12.5px]"
              />
            </label>
          ) : null}
          {error ? <p role="alert" className="mt-3 text-[12px] text-danger">{error}</p> : null}
          <div className="mt-5 flex justify-end gap-2">
            <Button type="button" variant="ghost" size="sm" onClick={onClose} disabled={busy}>
              Keep as is
            </Button>
            <Button type="submit" variant={danger ? "danger" : "primary"} size="sm" loading={busy} disabled={Boolean(phrase && typed !== phrase)}>
              {confirmLabel}
            </Button>
          </div>
        </form>
      </div>
    </div>,
    document.body,
  );
}
