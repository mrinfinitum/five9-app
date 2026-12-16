"use client";

import { X } from "lucide-react";
import { useEffect, useRef } from "react";

/** True when any field inside has been changed from how it started (typed text, a choice, a file). */
function hasEdits(root: HTMLElement) {
  for (const el of root.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>("input, textarea, select")) {
    if (el instanceof HTMLSelectElement) {
      if ([...el.options].some((o) => o.selected !== o.defaultSelected)) return true;
    } else if (el.type === "checkbox" || el.type === "radio") {
      if ((el as HTMLInputElement).checked !== (el as HTMLInputElement).defaultChecked) return true;
    } else if (el.type === "file") {
      if ((el as HTMLInputElement).files?.length) return true;
    } else if (!["hidden", "button", "submit", "reset"].includes(el.type) && el.value !== el.defaultValue) {
      return true;
    }
  }
  return false;
}

/**
 * Native <dialog> modal with a focus trap. Escape and a click on the backdrop close
 * it, except while a form inside has unsaved edits (then only the X or a Cancel
 * button does), so a stray key or click can't throw away what someone typed.
 */
export function Dialog({
  title,
  onClose,
  children,
  header,
  size = "md",
}: {
  title: string;
  onClose: () => void;
  children: React.ReactNode;
  header?: React.ReactNode;
  size?: "sm" | "md" | "xl";
}) {
  const ref = useRef<HTMLDialogElement>(null);
  // A click counts as a backdrop click only if the press also started on the backdrop:
  // selecting text and letting go outside the panel fires a click on the dialog itself.
  const pressedBackdrop = useRef(false);
  const dismiss = () => {
    if (ref.current && hasEdits(ref.current)) return;
    onClose();
  };

  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  const width = size === "sm" ? "w-[min(94vw,28rem)]" : size === "md" ? "w-[min(94vw,40rem)]" : "w-[min(96vw,72rem)]";

  return (
    <dialog
      aria-label={title}
      className={`m-auto max-h-[92vh] ${width} overflow-hidden rounded-xl border border-line bg-panel p-0 text-neutral-100 shadow-2xl backdrop:bg-black/70`}
      onCancel={(e) => {
        e.preventDefault();
        dismiss();
      }}
      onClick={(e) => {
        if (e.target === ref.current && pressedBackdrop.current) dismiss();
        pressedBackdrop.current = false;
      }}
      onPointerDown={(e) => {
        pressedBackdrop.current = e.target === ref.current;
      }}
      ref={ref}
    >
      <div className="flex max-h-[92vh] flex-col">
        <div className="flex items-start gap-3 border-b border-line px-5 py-4">
          <div className="min-w-0 flex-1">{header ?? <h2 className="text-lg font-bold text-white">{title}</h2>}</div>
          {/* autoFocus keeps the browser from focusing (and outlining) the first field when the dialog opens. */}
          <button aria-label="Close" autoFocus className="rounded-md p-1.5 text-muted hover:bg-panel-2 hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-brand" onClick={onClose} type="button">
            <X className="h-5 w-5" />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
      </div>
    </dialog>
  );
}

export function ConfirmDialog({
  title,
  body,
  confirmLabel,
  cancelLabel = "Cancel",
  busy = false,
  danger = false,
  onConfirm,
  onCancel,
}: {
  title: string;
  body: React.ReactNode;
  confirmLabel: string;
  cancelLabel?: string;
  busy?: boolean;
  danger?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <Dialog onClose={() => !busy && onCancel()} size="sm" title={title}>
      <div className="space-y-3 p-5 text-sm text-neutral-300">{body}</div>
      <div className="flex justify-end gap-2 border-t border-line px-5 py-4">
        <button className="btn-ghost" disabled={busy} onClick={onCancel} type="button">{cancelLabel}</button>
        <button className={danger ? "btn-danger" : "btn-primary"} disabled={busy} onClick={onConfirm} type="button">{confirmLabel}</button>
      </div>
    </Dialog>
  );
}
