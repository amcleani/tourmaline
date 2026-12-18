/**
 * The few file operations the vault store needs, with paths relative to the
 * vault (`.tourmaline/…`): Obsidian's adapter in the plugin
 * (obsidian/src/store/fs.ts), Rust commands in the desktop app
 * (`vaultStoreFs` in platform/index.ts); tests use an in-memory one.
 */
export interface StoreFs {
  /** Null if there is no such file. */
  read(path: string): Promise<string | null>;
  write(path: string, text: string): Promise<void>;
  readBinary(path: string): Promise<Uint8Array | null>;
  writeBinary(path: string, bytes: Uint8Array): Promise<void>;
  /** Last modification (Unix ms), null if there is no such file. */
  mtime(path: string): Promise<number | null>;
  /** The files directly in a folder, none if there is no such folder. */
  list(folder: string): Promise<{ path: string; mtime: number }[]>;
  /** Creates a folder unless it exists. */
  mkdir(folder: string): Promise<void>;
  /** Moves a file (to set a damaged one aside). */
  rename(from: string, to: string): Promise<void>;
}
