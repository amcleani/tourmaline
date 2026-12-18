import { useEffect, useRef } from "react";
import { desktopLibrary, isTauri, libraryChanged, setLibrarySync, vaultStoreFs } from "../platform";
import { desktopExports, setSharedExports } from "../vault/exportRecords";
import { DesktopSync } from "./desktopSync";
import { ExportStore } from "./exportStore";
import { VaultLibrary } from "./vaultLibrary";

/**
 * Looked at again this long after the window gets focus: the app just left
 * may still be writing what was being typed there.
 */
const SECOND_LOOK_MS = 1500;

/**
 * Desktop app: shares the annotations of papers in the chosen vault with the
 * Obsidian plugin (desktopSync.ts) - the open papers' (`workIds`) when the
 * window gets focus, each paper's when it is opened (useAnnotations asks,
 * through the platform) and after every change made here. Also what was
 * last exported of them (exportRecords.ts). Nothing without a vault.
 */
export function useVaultSync(vault: string | null, workIds: readonly string[], report: (message: string) => void) {
  const open = useRef(workIds);
  open.current = workIds;
  useEffect(() => {
    if (!vault || !isTauri()) return;
    const store = new VaultLibrary(vaultStoreFs(vault), Date.now, report);
    const sync = new DesktopSync(store, desktopLibrary(vault), { onChange: libraryChanged, report });
    setLibrarySync(sync);
    setSharedExports(desktopExports(new ExportStore(vaultStoreFs(vault), Date.now, report), sync, report));
    const look = () => void sync.refresh(open.current);
    look();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onFocus = () => {
      look();
      clearTimeout(timer);
      timer = setTimeout(look, SECOND_LOOK_MS);
    };
    // Going to Obsidian: it looks as soon as it has focus.
    const onBlur = () => void sync.flush();
    window.addEventListener("focus", onFocus);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("blur", onBlur);
      clearTimeout(timer);
      setLibrarySync(null);
      setSharedExports(null);
      sync.stop();
    };
  }, [vault, report]);
}
