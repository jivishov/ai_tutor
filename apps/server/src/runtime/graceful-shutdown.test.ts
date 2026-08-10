import { describe, expect, it, vi } from "vitest";
import { createGracefulShutdown } from "./graceful-shutdown.js";

describe("graceful shutdown", () => {
  it("closes once when signals race", async () => {
    const close = vi.fn(async () => undefined);
    const shutdown = createGracefulShutdown({ close });
    const first = shutdown("SIGINT");
    const second = shutdown("SIGTERM");
    expect(second).toBe(first);
    await first;
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("reports a bounded close failure", async () => {
    const onFailure = vi.fn();
    const shutdown = createGracefulShutdown({ close: () => new Promise(() => undefined) }, { timeoutMs: 5, onFailure });
    await expect(shutdown("SIGTERM")).rejects.toThrow("graceful_shutdown_timeout");
    expect(onFailure).toHaveBeenCalledTimes(1);
  });
});
