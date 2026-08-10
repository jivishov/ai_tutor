import { access, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import type { PrivateFileSystem } from "./ports.js";

export class NodePrivateFileSystem implements PrivateFileSystem {
  async write(path: string, bytes: Uint8Array): Promise<void> { await writeFile(path, bytes, { flag: "wx" }); }
  async read(path: string): Promise<Uint8Array> { return readFile(path); }
  async remove(path: string): Promise<void> { await rm(path, { force: true }); }
  async exists(path: string): Promise<boolean> { try { await access(path); return true; } catch { return false; } }
  async ensureDirectory(path: string): Promise<void> { await mkdir(path, { recursive: true }); }
}
