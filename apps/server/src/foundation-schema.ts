import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

// Disposable migration probe only. Canonical study tables begin in Cycle 02.
export const foundationProbe = sqliteTable("foundation_probe", {
  id: integer("id").primaryKey(),
  createdAt: text("created_at").notNull()
});
