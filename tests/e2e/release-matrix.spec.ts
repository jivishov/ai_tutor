import { expect, test, type Page } from "@playwright/test";

test.describe.configure({ timeout: 90_000 });

test("Cycle 19 preserves one parent-owned task across Classic, Outline, Flow, and Atlas at every supported viewport", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openClassicDiagnostic(page);
  const response = page.getByLabel("Your answer");
  const draft = "This draft remains parent-owned across every presentation surface.";
  await response.fill(draft);
  await expectNoPageAxisOverflow(page);

  await selectViewWithKeyboard(page, "Outline");
  await expect(page.getByRole("button", { name: "Outline", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByLabel("Your answer")).toHaveValue(draft);
  await expectNoPageAxisOverflow(page);

  await selectViewWithKeyboard(page, "Flow");
  await expect(page.locator('.flow-journey[data-reduced-motion="true"]')).toBeVisible();
  await expect(page.getByLabel("Your answer")).toHaveValue(draft);
  await expectNoPageAxisOverflow(page);

  await selectViewWithKeyboard(page, "Atlas");
  await expect(page.locator("[data-atlas-overview-ready]")).toBeVisible();
  await page.getByRole("button", { name: "More" }).click();
  await expect(page.getByRole("group", { name: "Return to canonical study surface" })).toBeVisible();
  await expectNoPageAxisOverflow(page);

  await page.getByRole("group", { name: "Return to canonical study surface" }).getByRole("button", { name: "Classic" }).click();
  await expect(page.getByRole("heading", { name: "Quick question" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Classic", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByLabel("Your answer")).toHaveValue(draft);
  await expectNoPageAxisOverflow(page);
});

test("Cycle 19 keeps all four surfaces reachable at actual Chromium 200% page scale", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "chromium-768", "The literal 200% browser-scale matrix runs once at the supported 768 px floor.");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openClassicDiagnostic(page);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setPageScaleFactor", { pageScaleFactor: 2 });
  expect(await page.evaluate(() => visualViewport?.scale ?? 1)).toBeGreaterThanOrEqual(2);

  await selectViewWithKeyboard(page, "Outline");
  await expect(page.getByRole("button", { name: "Outline", exact: true })).toHaveAttribute("aria-pressed", "true");
  await selectViewWithKeyboard(page, "Flow");
  await expect(page.locator(".flow-journey")).toBeVisible();
  await selectViewWithKeyboard(page, "Atlas");
  await expect(page.locator("[data-atlas-overview-ready]")).toBeVisible();
  await page.getByRole("button", { name: "More" }).click();
  await expect(page.getByRole("button", { name: "Current work" })).toBeVisible();
  await expectNoHorizontalOverflow(page);
});

async function openClassicDiagnostic(page: Page): Promise<void> {
  await page.goto("/");
  await page.getByRole("button", { name: "Help me learn this" }).click();
  await page.getByLabel("Question text").fill("Solve 2x + 5 = 17 and explain why each operation is valid.");
  await page.getByRole("button", { name: "Analyze question" }).click();
  await page.getByRole("button", { name: "Confirm and find a starting point" }).click();
  await page.getByRole("button", { name: /Classic Study/ }).click();
  await expect(page.getByRole("heading", { name: "Quick question" })).toBeVisible();
}

async function selectViewWithKeyboard(page: Page, name: "Outline" | "Flow" | "Atlas"): Promise<void> {
  const control = page.getByRole("button", { name, exact: true });
  await control.press("Enter");
}

async function expectNoPageAxisOverflow(page: Page): Promise<void> {
  const measurements = await page.evaluate(() => {
    const root = document.documentElement;
    const body = document.body;
    const workspace = document.querySelector<HTMLElement>(".learning-workspace");
    const footer = document.querySelector<HTMLElement>("footer");
    const pieces = Object.fromEntries([".workspace-heading", ".diagnostic-layout", ".diagnostic-card", ".probe-prompt", ".stacked-field", ".diagnostic-actions"].map((selector) => {
      const element = document.querySelector<HTMLElement>(selector);
      const rect = element?.getBoundingClientRect();
      return [selector, rect ? { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right, width: rect.width, height: rect.height } : null];
    }));
    const horizontalOffenders = [...document.querySelectorAll<HTMLElement>("body *")].flatMap((element) => {
      const rect = element.getBoundingClientRect();
      return rect.left < -1 || rect.right > root.clientWidth + 1 ? [{ tag: element.tagName.toLowerCase(), className: element.getAttribute("class") ?? "", left: rect.left, right: rect.right, width: rect.width }] : [];
    }).slice(0, 12);
    return {
      horizontal: root.scrollWidth > root.clientWidth + 1,
      vertical: root.scrollHeight > root.clientHeight + 1,
      root: { clientWidth: root.clientWidth, scrollWidth: root.scrollWidth, clientHeight: root.clientHeight, scrollHeight: root.scrollHeight },
      body: { clientHeight: body.clientHeight, scrollHeight: body.scrollHeight },
      workspace: workspace ? { top: workspace.getBoundingClientRect().top, bottom: workspace.getBoundingClientRect().bottom, height: workspace.getBoundingClientRect().height } : null,
      footer: footer ? { top: footer.getBoundingClientRect().top, bottom: footer.getBoundingClientRect().bottom, height: footer.getBoundingClientRect().height } : null,
      pieces,
      horizontalOffenders
    };
  });
  expect(measurements, JSON.stringify(measurements, null, 2)).toMatchObject({ horizontal: false, vertical: false });
}

async function expectNoHorizontalOverflow(page: Page): Promise<void> {
  expect(await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1)).toBe(false);
}
