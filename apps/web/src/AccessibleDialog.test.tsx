// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import { useState } from "react";
import { AccessibleDialog } from "./AccessibleDialog.js";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("AccessibleDialog", () => {
  it("traps focus, closes on Escape, and restores the invoking control", async () => {
    function Harness() {
      const [open, setOpen] = useState(false);
      return <><button type="button" onClick={() => setOpen(true)}>Open workflow dialog</button>{open ? <AccessibleDialog title="Exact operation" description={<p>Review this operation.</p>} onClose={() => setOpen(false)}><button type="button">Cancel operation</button><button type="button">Confirm operation</button></AccessibleDialog> : null}</>;
    }

    render(<Harness />);
    const trigger = screen.getByRole("button", { name: "Open workflow dialog" });
    trigger.focus();
    fireEvent.click(trigger);
    const first = screen.getByRole("button", { name: "Cancel operation" });
    const last = screen.getByRole("button", { name: "Confirm operation" });
    await waitFor(() => expect(first).toHaveFocus());

    fireEvent.keyDown(first, { key: "Tab", shiftKey: true });
    expect(last).toHaveFocus();
    fireEvent.keyDown(last, { key: "Tab" });
    expect(first).toHaveFocus();
    fireEvent.keyDown(first, { key: "Escape" });

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(trigger).toHaveFocus());
  });

  it("blocks Escape and backdrop dismissal while an operation is pending", () => {
    const onClose = vi.fn();
    const { container } = render(<AccessibleDialog title="Pending operation" description="Saving" pending onClose={onClose}><button type="button">Keep waiting</button></AccessibleDialog>);
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    fireEvent.mouseDown(container.querySelector(".dialog-backdrop")!);
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toHaveAttribute("aria-busy", "true");
  });
});
