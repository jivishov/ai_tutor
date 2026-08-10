import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { checkpointAndTruncateWal, createDatabase } from "./db.js";
import { selectRuntimeArchive } from "./runtime/archive-selection.js";
import { resolveDataPaths, verifyPrivateDataAccess } from "./runtime/data-paths.js";

const paths = resolveDataPaths({ environment: process.env });
const selection = await selectRuntimeArchive({ paths });
if (selection.status === "blocked") throw new Error(selection.reason ?? "runtime_archive_not_ready");

await verifyPrivateDataAccess(paths);
const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const { sqlite, db } = createDatabase(paths.databaseFile);
try {
  migrate(db, { migrationsFolder: resolve(appRoot, "drizzle") });
  checkpointAndTruncateWal(sqlite);
} finally {
  sqlite.close();
}
