import { isAbsolute, relative, resolve } from "node:path";
import type Database from "better-sqlite3";
import type { PrivateFileSystem } from "../infrastructure/ports.js";
import type { ResolvedDataPaths } from "../runtime/data-paths.js";

export interface StudyPrivateFileStore {
  removeAll(studyId: string): Promise<number>;
}

export class RegisteredPrivateDataFileStore implements StudyPrivateFileStore {
  constructor(
    private readonly sqlite: Database.Database,
    private readonly files: PrivateFileSystem,
    private readonly paths: ResolvedDataPaths
  ) {}

  async removeAll(studyId: string): Promise<number> {
    const rows = this.sqlite.prepare("SELECT id, local_path FROM private_data_files WHERE study_id = ? ORDER BY created_at, id").all(studyId) as Array<{ id: string; local_path: string }>;
    for (const row of rows) {
      if (!this.isPrivatePath(row.local_path)) throw new Error("registered_private_path_outside_data_root");
      await this.files.remove(row.local_path);
      this.sqlite.prepare("DELETE FROM private_data_files WHERE id = ? AND study_id = ?").run(row.id, studyId);
    }
    return rows.length;
  }

  private isPrivatePath(path: string): boolean {
    return [this.paths.temporaryDirectory, this.paths.diagnosticsDirectory].some((root) => isWithin(root, path));
  }
}

export const noPrivateDataFiles: StudyPrivateFileStore = Object.freeze({ async removeAll() { return 0; } });

function isWithin(root: string, candidate: string): boolean {
  const path = relative(resolve(root), resolve(candidate));
  return path.length > 0 && !path.startsWith("..") && !isAbsolute(path);
}
