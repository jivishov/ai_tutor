import { expect, test } from "@playwright/test";

test("pause and Enough for now remain optional, durable, and resumable from Study History", async ({ page }, testInfo) => {
  test.setTimeout(60_000);
  test.skip(testInfo.project.name !== "chromium-1024", "The canonical resume flow is exercised once; layout coverage runs across all configured tablet and laptop viewports.");
  const question = `History resume ${Date.now()}: Solve 2x + 5 = 17 and explain why each operation is valid.`;
  await page.goto("/");
  await page.getByRole("button", { name: "Help me learn this" }).click();
  await page.getByLabel("Question text").fill(question);
  await page.getByRole("button", { name: "Analyze question" }).click();
  await page.getByRole("button", { name: "Confirm and find a starting point" }).click();
  await page.getByRole("button", { name: /Classic Study/ }).click();
  await page.getByRole("button", { name: "Skip" }).click();
  await page.getByRole("button", { name: "Open the instructional route" }).click();
  await page.getByRole("button", { name: "Pause" }).click();
  await expect(page.getByRole("heading", { name: "Study paused at a durable waypoint." })).toBeVisible();

  await page.reload();
  const savedStudy = page.locator(".study-history li", { hasText: question });
  await expect(savedStudy.getByText("Paused", { exact: true })).toBeVisible();
  await expect(savedStudy.getByRole("button", { name: "Resume" })).toBeVisible();
  await savedStudy.getByRole("button", { name: "Resume" }).click();
  await expect(page.getByRole("heading", { name: "Study paused at a durable waypoint." })).toBeVisible();
  await page.getByRole("button", { name: "Resume study" }).click();
  await expect(page.getByRole("button", { name: "Enough for now" })).toBeVisible();
  await page.getByRole("button", { name: "Enough for now" }).click();
  await expect(page.getByRole("heading", { name: "Study paused at a durable waypoint." })).toBeVisible();
  await page.getByRole("button", { name: "Study History" }).click();
  await expect(page.locator(".study-history li", { hasText: question }).getByText("Paused", { exact: true })).toBeVisible();
  await expect(page.locator("main")).not.toContainText(/\bmastered\b|you must resume|continue now/i);
});

test("reset is explicit and returns the local study to a clean route", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "chromium-1024", "The destructive-control flow is exercised once.");
  const question = `History reset ${Date.now()}: Explain why equal operations preserve a linear equation.`;
  await page.goto("/");
  await page.getByRole("button", { name: "Help me learn this" }).click();
  await page.getByLabel("Question text").fill(question);
  await page.getByRole("button", { name: "Analyze question" }).click();
  await page.getByRole("button", { name: "Confirm and find a starting point" }).click();
  await page.getByRole("button", { name: "Study History" }).click();
  const savedStudy = page.locator(".study-history li", { hasText: question });
  await expect(savedStudy).toBeVisible();
  await savedStudy.getByRole("button", { name: "Reset" }).click();
  await expect(page.getByRole("dialog", { name: "Reset this study?" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Reset to a new route" })).toBeFocused();
  await page.getByRole("dialog", { name: "Reset this study?" }).press("Escape");
  await expect(page.getByRole("dialog", { name: "Reset this study?" })).toHaveCount(0);
  await expect(savedStudy.getByRole("button", { name: "Reset" })).toBeFocused();
  await savedStudy.getByRole("button", { name: "Reset" }).click();
  await page.getByRole("button", { name: "Reset to a new route" }).click();
  await expect(page.getByRole("status")).toContainText("reset to a clean local route");
  const resetStudy = page.locator(".study-history li").first();
  await expect(resetStudy.getByText("Active", { exact: true })).toBeVisible();
  await resetStudy.getByRole("button", { name: "Resume" }).click();
  await expect(page.getByRole("heading", { name: "What do you want help with?" })).toBeVisible();
});
