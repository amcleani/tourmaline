import type { DataAdapter } from "obsidian";

/**
 * The few file operations the vault store needs, with paths relative to the
 * vault. Obsidian's adapter reaches hidden folders (`.tourmaline/`), which
 * its Vault API leaves out; tests use an in-memory one.
 */
export interface StoreFs {
  /** Null if there is no such file. */
  read(path: string): Promise<string | null>;
  write(path: string, text: string): Promise<void>;
  readBinary(path: string): Promise<Uint8Array | null>;
  writeBinary(path: string, bytes: Uint8Array): Promise<void>;
  /** Last modification (Unix ms), null if there is no such file. */
  mtime(path: string): Promise<number | null>;
  /** The files directly in a folder (their paths), none if there is no such folder. */
  list(folder: string): Promise<string[]>;
  /** Creates a folder unless it exists. */
  mkdir(folder: string): Promise<void>;
  /** Moves a file (to set a damaged one aside). */
  rename(from: string, to: string): Promise<void>;
}

export function adapterFs(adapter: DataAdapter): StoreFs {
  return {
    read: async (path) => ((await adapter.exists(path)) ? adapter.read(path) : null),
    write: (path, text) => adapter.write(path, text),
    readBinary: async (path) => ((await adapter.exists(path)) ? new Uint8Array(await adapter.readBinary(path)) : null),
    writeBinary: (path, bytes) => adapter.writeBinary(path, bytes.slice().buffer),
    mtime: async (path) => {
      const stat = await adapter.stat(path);
      return stat?.type === "file" ? stat.mtime : null;
    },
    list: async (folder) => ((await adapter.exists(folder)) ? (await adapter.list(folder)).files : []),
    mkdir: async (folder) => {
      if (!(await adapter.exists(folder))) await adapter.mkdir(folder);
    },
    rename: (from, to) => adapter.rename(from, to),
  };
}
