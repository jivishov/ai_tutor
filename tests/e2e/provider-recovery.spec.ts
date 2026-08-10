import { expect, test } from "@playwright/test";

test("provider events converge through long-lived SSE and the complete sanitized snapshot", async ({ page }) => {
  const created = page.waitForResponse((response) => response.request().method() === "POST" && new URL(response.url()).pathname === "/api/studies");
  await page.goto("/");
  await page.getByRole("button", { name: "Help me learn this" }).click();
  const study = await (await created).json() as { studyId: string };

  await page.evaluate((studyId) => {
    const state = { events: [] as string[], source: new EventSource(`/api/studies/${studyId}/events?after=0`) };
    for (const kind of ["domain", "provider_job", "snapshot"]) state.source.addEventListener(kind, () => state.events.push(kind));
    (window as typeof window & { atlasProviderStream?: typeof state }).atlasProviderStream = state;
  }, study.studyId);

  await page.getByLabel("Question text").fill("Solve 2x + 5 = 17 and explain why each reversible operation preserves equality.");
  await page.getByRole("button", { name: "Analyze question" }).click();
  await expect(page.getByRole("heading", { name: "Check what the source says." })).toBeVisible();
  await expect.poll(() => page.evaluate(() => (window as typeof window & { atlasProviderStream?: { events: string[] } }).atlasProviderStream?.events ?? []))
    .toEqual(expect.arrayContaining(["domain", "provider_job"]));

  const snapshotResponse = await page.request.get(`/api/studies/${study.studyId}/snapshot`);
  expect(snapshotResponse.ok()).toBe(true);
  const snapshot = await snapshotResponse.json() as {
    studyId: string;
    latestEventId: number;
    jobs: Array<{ status: string }>;
    recovery: { recovery: { jobs: Array<{ status: string }> } };
  };
  expect(snapshot.studyId).toBe(study.studyId);
  expect(snapshot.latestEventId).toBeGreaterThan(0);
  expect(snapshot.jobs).toEqual(snapshot.recovery.recovery.jobs);
  expect(snapshot.jobs.at(-1)?.status).toBe("succeeded");
  expect(JSON.stringify(snapshot)).not.toMatch(/input_json|output_json|authorization_json|nonce|api.?key|local_path|sha256|provider_file_id|credential_fingerprint|answer_key|private_rubric/i);

  await page.evaluate(() => (window as typeof window & { atlasProviderStream?: { source: EventSource } }).atlasProviderStream?.source.close());
});
