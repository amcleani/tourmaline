import { useCallback, useEffect, useRef, useState } from "react";
import { getState, isTauri, savedVault, setState, vaultStoreFs } from "../platform";
import { ownSettings, parseSettings, sameSettings, settingsText, type SharedSettings } from "../store/exportData";
import { ExportStore } from "../store/exportStore";
import { DEFAULT_EXPORT_SETTINGS, type ExportSettings } from "./export";

// Where they are in app state:
// - `export.settings:<vault>`: a vault's, "" if it has none (the defaults).
//   Missing: this app hasn't had that vault yet.
// - `export.settings` (and `.modified`): the last saved here, whichever
//   vault was chosen: used without a vault, and to start a vault with none.
const LAST = "export.settings";
const LAST_MODIFIED = "export.settings.modified";
/** Set once the settings from before each vault had its own were given to the vault chosen then. */
const SPLIT = "export.settings.by-vault";

/** (Windows paths: case and the slashes' direction don't matter.) */
const vaultKey = (vault: string) => `${LAST}:${vault.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase()}`;

/** Settings that start a vault which has none: any the user saved for it, even long ago, count more. */
const STARTING = 1;

const lastSaved = async () => ownSettings(await getState(LAST), await getState(LAST_MODIFIED));

/** A vault's settings as this app has them: undefined if it hasn't had the vault yet, null if there are none. */
async function keptFor(vault: string): Promise<SharedSettings | null | undefined> {
  const text = await getState(vaultKey(vault));
  if (text === null) return undefined;
  try {
    return text ? parseSettings(text) : null;
  } catch {
    return undefined; // Damaged: as if it were new here.
  }
}
const keepFor = (vault: string, settings: SharedSettings | null) => setState(vaultKey(vault), settings ? settingsText(settings) : "");

/**
 * There used to be one set of settings for all vaults. It stays with the
 * vault chosen then (read from app state, so before another can be chosen).
 */
async function splitByVault() {
  if ((await getState(SPLIT)) !== null) return;
  const vault = await savedVault();
  if (vault && (await keptFor(vault)) === undefined) await keepFor(vault, await lastSaved());
  await setState(SPLIT, "1");
}

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

interface Loaded {
  vault: string | null;
  settings: ExportSettings;
  /** Why they aren't known; the defaults mustn't stand in for the vault's. */
  problem: string | null;
}

/**
 * The desktop app's export settings (Export › Export settings): each vault
 * has its own, shared with the Obsidian plugin while the vault is chosen
 * (the later saved count in both) and looked at again when the window gets
 * focus. Choosing a vault never changes the ones it has. While `problem`
 * isn't null they aren't known, so nothing may be exported with them or
 * saved over them.
 */
export function useExportSettings(vault: string | null, report: (message: string) => void) {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  /** One at a time: a save mustn't be undone by a look begun before it. */
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const run = useCallback(<T,>(task: () => Promise<T>): Promise<T> => {
    const next = queue.current.then(task, task);
    queue.current = next.catch(() => undefined);
    return next;
  }, []);

  /** What was last said to be wrong with sharing: a lasting problem is reported once, not at every focus. */
  const reported = useRef<string | null>(null);
  const failed = useCallback(
    (vaultPath: string, e: unknown): string => {
      const message = `Could not share the export settings with the vault: ${errorText(e)}`;
      const problem = `${vaultPath}\n${message}`;
      if (reported.current !== problem) report(message);
      reported.current = problem;
      return message;
    },
    [report],
  );

  /** Makes this app's settings and the vault's into one. */
  const exchange = useCallback(
    async (at: string | null) => {
      await splitByVault();
      const show = (settings: ExportSettings, problem: string | null = null) =>
        setLoaded((before) =>
          before && before.vault === at && before.problem === problem && sameSettings(before.settings, settings) ? before : { vault: at, settings, problem },
        );
      if (!at || !isTauri()) return show((await lastSaved())?.settings ?? DEFAULT_EXPORT_SETTINGS);
      const kept = await keptFor(at);
      let merged = kept ?? null;
      try {
        const store = new ExportStore(vaultStoreFs(at), Date.now, report);
        merged = await store.exchangeSettings(merged);
        if (!merged && kept === undefined) {
          const last = await lastSaved();
          if (last) merged = await store.exchangeSettings({ settings: last.settings, modified: STARTING });
        }
        reported.current = null;
      } catch (e) {
        const message = failed(at, e);
        // Its settings were never read here.
        if (kept === undefined) return show(DEFAULT_EXPORT_SETTINGS, message);
      }
      if (merged !== kept) await keepFor(at, merged);
      show(merged?.settings ?? DEFAULT_EXPORT_SETTINGS);
    },
    [report, failed],
  );

  useEffect(() => {
    const look = () => void run(() => exchange(vault)).catch((e) => console.error("Could not load the export settings", e));
    look();
    window.addEventListener("focus", look);
    return () => window.removeEventListener("focus", look);
  }, [vault, run, exchange]);

  const save = useCallback(
    (settings: ExportSettings) => {
      setLoaded({ vault, settings, problem: null });
      return run(async () => {
        const after = (before: SharedSettings | null | undefined) => Math.max(Date.now(), (before?.modified ?? 0) + 1);
        const modified = after(await lastSaved());
        await setState(LAST, JSON.stringify(settings));
        await setState(LAST_MODIFIED, String(modified));
        if (!vault) return;
        const before = await keptFor(vault);
        let saved: SharedSettings = { settings, modified: after(before) };
        if (isTauri()) {
          try {
            saved = await new ExportStore(vaultStoreFs(vault), Date.now, report).saveSettings(settings, before ?? null);
            reported.current = null;
          } catch (e) {
            // This app has them; the vault gets them when it can be written.
            failed(vault, e);
          }
        }
        await keepFor(vault, saved);
      });
    },
    [vault, run, report, failed],
  );

  const current = loaded?.vault === vault ? loaded : null;
  return {
    settings: (current ?? loaded)?.settings ?? DEFAULT_EXPORT_SETTINGS,
    problem: current ? current.problem : "The export settings are still being read; try again in a moment.",
    save,
  };
}
