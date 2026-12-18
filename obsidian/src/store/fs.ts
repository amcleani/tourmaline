import type { DataAdapter } from "obsidian";
import type { StoreFs } from "../../../src/store/fs";

/** The vault store's files through Obsidian's adapter, which reaches hidden folders (its Vault API leaves them out). */
export function adapterFs(adapter: DataAdapter): StoreFs {
  const mtime = async (path: string) => {
    const stat = await adapter.stat(path);
    return stat?.type === "file" ? stat.mtime : null;
  };
  return {
    read: async (path) => ((await adapter.exists(path)) ? adapter.read(path) : null),
    write: (path, text) => adapter.write(path, text),
    readBinary: async (path) => ((await adapter.exists(path)) ? new Uint8Array(await adapter.readBinary(path)) : null),
    writeBinary: (path, bytes) => adapter.writeBinary(path, bytes.slice().buffer),
    mtime,
    list: async (folder) => {
      if (!(await adapter.exists(folder))) return [];
      const files = await Promise.all((await adapter.list(folder)).files.map(async (path) => ({ path, mtime: await mtime(path) })));
      return files.filter((f): f is { path: string; mtime: number } => f.mtime !== null);
    },
    mkdir: async (folder) => {
      if (!(await adapter.exists(folder))) await adapter.mkdir(folder);
    },
    rename: (from, to) => adapter.rename(from, to),
  };
}
