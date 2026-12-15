import { useEffect, useRef, useState } from "react";
import { chooseExportFile, exportFileKey, forgetExportFile, getState } from "../platform";

/**
 * The file the open paper exports to (phase 13), kept by the Rust side:
 * a path, null for none (its literature note), or undefined while it is
 * being read. `choose` and `forget` change it for a paper; the open one's
 * shows at once, another's is read when it is opened again.
 */
export function useExportFile(activeWork: string | null) {
  const [known, setKnown] = useState<{ workId: string; path: string | null } | null>(null);
  const active = useRef(activeWork);
  active.current = activeWork;
  useEffect(() => {
    if (!activeWork) return;
    let stale = false;
    getState(exportFileKey(activeWork))
      .then((path) => !stale && setKnown({ workId: activeWork, path: path || null }))
      .catch((e) => console.error("Could not read where the paper exports", e));
    return () => {
      stale = true;
    };
  }, [activeWork]);

  /** Asks where `workId` exports (a Save dialog); the path, or null if cancelled. */
  const choose = async (workId: string, suggestedName: string, folder: string | null): Promise<string | null> => {
    const path = await chooseExportFile(workId, suggestedName, folder);
    if (path && active.current === workId) setKnown({ workId, path });
    return path;
  };

  /** `workId` exports to its literature note again. */
  const forget = async (workId: string): Promise<void> => {
    await forgetExportFile(workId);
    if (active.current === workId) setKnown({ workId, path: null });
  };

  const path = activeWork && known?.workId === activeWork ? known.path : undefined;
  return { path, choose, forget };
}
