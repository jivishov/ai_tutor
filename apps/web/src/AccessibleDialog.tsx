import { useEffect, useId, useRef, type KeyboardEvent, type ReactNode, type RefObject } from "react";

export function AccessibleDialog(props: {
  title: string;
  description: ReactNode;
  eyebrow?: string;
  children: ReactNode;
  onClose: () => void;
  pending?: boolean;
  initialFocusRef?: RefObject<HTMLElement | null>;
  className?: string;
}) {
  const titleId = useId();
  const descriptionId = useId();
  const dialogRef = useRef<HTMLElement>(null);
  const restoreRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    restoreRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const frame = requestAnimationFrame(() => {
      const target = props.initialFocusRef?.current ?? focusable(dialogRef.current)[0] ?? dialogRef.current;
      target?.focus({ preventScroll: true });
    });
    return () => {
      cancelAnimationFrame(frame);
      requestAnimationFrame(() => restoreRef.current?.isConnected && restoreRef.current.focus({ preventScroll: true }));
    };
  }, [props.initialFocusRef]);

  function onKeyDown(event: KeyboardEvent<HTMLElement>): void {
    if (event.key === "Escape") {
      event.preventDefault();
      if (!props.pending) props.onClose();
      return;
    }
    if (event.key !== "Tab") return;
    const controls = focusable(dialogRef.current);
    if (!controls.length) {
      event.preventDefault();
      dialogRef.current?.focus();
      return;
    }
    const first = controls[0]!;
    const last = controls.at(-1)!;
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  return (
    <div className="dialog-backdrop" role="presentation" onMouseDown={(event) => {
      if (event.target === event.currentTarget && !props.pending) props.onClose();
    }}>
      <section
        ref={dialogRef}
        className={`settings-dialog ${props.className ?? ""}`.trim()}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
        aria-busy={props.pending || undefined}
        tabIndex={-1}
        onKeyDown={onKeyDown}
      >
        <header><div>{props.eyebrow ? <p className="eyebrow">{props.eyebrow}</p> : null}<h2 id={titleId}>{props.title}</h2></div></header>
        <div id={descriptionId}>{props.description}</div>
        {props.children}
      </section>
    </div>
  );
}

function focusable(root: HTMLElement | null): HTMLElement[] {
  return [...(root?.querySelectorAll<HTMLElement>("button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href], [tabindex]:not([tabindex='-1'])") ?? [])]
    .filter((element) => !element.hasAttribute("hidden") && element.getAttribute("aria-hidden") !== "true");
}
