'use client';

import { type ReactNode, useEffect, useRef } from 'react';
import { Button } from './Button';

/**
 * "Are you sure?" for the few things that cannot be taken back.
 *
 * The browser's own modal `<dialog>`: it traps focus, Escape cancels, and the
 * rest of the page is inert while it is open, which a hand-rolled overlay gets
 * wrong somewhere. Focus starts on Cancel, so an Enter pressed out of habit
 * does nothing destructive.
 */
export function ConfirmDialog({
  open,
  title,
  children,
  confirmLabel,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  title: string;
  children?: ReactNode;
  confirmLabel: string;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (open && !element.open) {
      // The first control, Cancel, takes focus as the dialog opens.
      element.showModal();
    } else if (!open && element.open) {
      element.close();
    }
  }, [open]);

  return (
    <dialog
      aria-labelledby="confirm-dialog-title"
      className="m-auto w-[min(420px,calc(100vw-2rem))] rounded-xl border border-border-subtle bg-surface-raised p-0 text-primary shadow-xl backdrop:bg-overlay"
      // Escape and the browser's own close both arrive here.
      onCancel={(event) => {
        event.preventDefault();
        onCancel();
      }}
      ref={dialog}
    >
      <div className="flex flex-col gap-2 p-5">
        <h2 className="font-bold text-lg" id="confirm-dialog-title">
          {title}
        </h2>
        {children ? <div className="text-base text-secondary">{children}</div> : null}
      </div>
      <div className="flex justify-end gap-2 border-border-subtle border-t px-5 py-3">
        <Button onClick={onCancel} variant="secondary">
          Cancel
        </Button>
        <Button onClick={onConfirm} variant="danger">
          {confirmLabel}
        </Button>
      </div>
    </dialog>
  );
}
