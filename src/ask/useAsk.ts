import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { getState, setState } from "../platform";
import { askProcesses, askStatus, type AskStatus } from "../platform/ask";
import { Asker, EMPTY_CHAT } from "./asker";
import { decodeAskSettings, DEFAULT_ASK, type AskSettings } from "./settings";

/** Ask for the whole app: its settings, whether it can work here, and the chats. `showing`: the panel is on screen. */
export function useAsk(paper: string | null, showing: boolean) {
  const asker = useMemo(() => new Asker(askProcesses()), []);
  useSyncExternalStore(asker.subscribe, asker.getVersion);

  const [settings, setSettings] = useState<AskSettings | null>(null);
  useEffect(() => {
    getState("ask.settings")
      .then((json) => setSettings(decodeAskSettings(json)))
      .catch((e) => {
        console.error("Could not load Ask's settings", e);
        setSettings(DEFAULT_ASK);
      });
  }, []);
  const change = useCallback((next: AskSettings) => {
    setSettings(next);
    setState("ask.settings", JSON.stringify(next)).catch((e) => console.error("Could not save Ask's settings", e));
  }, []);

  // Looked at when the panel first shows with Ask on, and on Check again.
  const [status, setStatus] = useState<AskStatus | null>(null);
  const [checks, setChecks] = useState(0);
  const on = showing && settings?.on === true;
  const ready = status !== null && status.problem === null;
  useEffect(() => {
    if (!on || ready) return;
    let current = true;
    setStatus(null);
    askStatus()
      .catch((e): AskStatus => ({ problem: "failed", version: null, plan: null, method: null, detail: String(e) }))
      .then((s) => current && setStatus(s));
    return () => {
      current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `ready` only skips a needless check
  }, [on, checks]);

  return {
    asker,
    chat: paper ? asker.chat(paper) : EMPTY_CHAT,
    limits: asker.limits,
    settings,
    change,
    status,
    checkAgain: useCallback(() => setChecks((n) => n + 1), []),
  };
}
