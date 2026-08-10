import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { createDatabase } from "./db.js";

describe("SQLite foundation", () => {
  it("enables foreign keys, a bounded busy timeout, and secure deletion", () => {
    const { sqlite } = createDatabase();
    expect(sqlite.pragma("journal_mode", { simple: true })).toBe("memory");
    expect(sqlite.pragma("foreign_keys", { simple: true })).toBe(1);
    expect(sqlite.pragma("busy_timeout", { simple: true })).toBe(5_000);
    expect(sqlite.pragma("secure_delete", { simple: true })).toBe(1);
    sqlite.close();
  });

  it("uses WAL for a file-backed runtime archive", async () => {
    const root = await mkdtemp(join(tmpdir(), "atlas-wal-"));
    const { sqlite } = createDatabase(resolve(root, "atlas.db"));
    expect(sqlite.pragma("journal_mode", { simple: true })).toBe("wal");
    sqlite.close();
  });
});
