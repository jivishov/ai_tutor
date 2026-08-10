import { adoptArchive } from "./data-adoption.js";

const sourceIndex = process.argv.indexOf("--source");
const source = sourceIndex >= 0 ? process.argv[sourceIndex + 1] : undefined;
if (!source) {
  process.stderr.write("Usage: pnpm data:adopt -- --source <archive-directory-or-atlas.db>\n");
  process.exitCode = 2;
} else {
  try {
    const result = await adoptArchive({ source });
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : "data_adoption_failed"}\n`);
    process.exitCode = 1;
  }
}
