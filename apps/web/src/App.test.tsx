// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import * as axeCore from "axe-core";
import { App } from "./App.js";

afterEach(cleanup);

describe("foundation shell", () => {
  it("presents the required primary action for the construct-specific learner flow", () => {
    render(<App />);
    expect(screen.getByRole("button", { name: "Help me learn this" })).toHaveProperty("disabled", false);
    expect(screen.getByRole("main")).toBeInstanceOf(HTMLElement);
  });

  it("has no detectable axe violations", async () => {
    render(<App />);
    const results = await axeCore.run(document.body, { rules: { "color-contrast": { enabled: false } } });
    expect(results.violations).toEqual([]);
  });
});
