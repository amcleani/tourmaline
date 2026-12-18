import type { StoreFs } from "../src/store/fs";

/** A vault in memory; each write gets a later mtime, like a disk. */
export class MemoryFs implements StoreFs {
  files = new Map<string, { data: string | Uint8Array; mtime: number }>();
  private tick = 1000;
  /** Runs after each text write (another program writing at the same moment). */
  afterWrite: ((path: string) => void) | null = null;
  async read(path: string) {
    const f = this.files.get(path);
    return f ? (f.data as string) : null;
  }
  async write(path: string, text: string) {
    this.files.set(path, { data: text, mtime: ++this.tick });
    this.afterWrite?.(path);
  }
  /** Writes as another program would (no hook). */
  external(path: string, text: string) {
    this.files.set(path, { data: text, mtime: ++this.tick });
  }
  async readBinary(path: string) {
    const f = this.files.get(path);
    return f ? (f.data as Uint8Array) : null;
  }
  async writeBinary(path: string, bytes: Uint8Array) {
    this.files.set(path, { data: bytes, mtime: ++this.tick });
  }
  async mtime(path: string) {
    return this.files.get(path)?.mtime ?? null;
  }
  async list(folder: string) {
    return [...this.files]
      .filter(([p]) => p.startsWith(`${folder}/`) && !p.slice(folder.length + 1).includes("/"))
      .map(([path, { mtime }]) => ({ path, mtime }));
  }
  async mkdir() {}
  async rename(from: string, to: string) {
    const f = this.files.get(from);
    if (!f) throw new Error(`no ${from}`);
    this.files.delete(from);
    this.files.set(to, f);
  }
}
