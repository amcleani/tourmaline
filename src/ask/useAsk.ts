import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { getState, setState } from "../platform";
import { askProcesses, askStatus, type AskStatus } from "../platform/ask";
import { Asker, type ChatKeeper } from "./asker";
import { decodeAskSettings, DEFAULT_ASK, type AskSettings } from "./settings";

const chatKey = (paper: string) => `ask.chat:${paper}`;
const chats: ChatKeeper = {
  load: (paper) => getState(chatKey(paper)),
  save: (paper, chat) => setState(chatKey(paper), chat),
};

/** The app's chats. */
export const useAsker = () => useMemo(() => new Asker(askProcesses(), undefined, chats), []);

/**
 * Ask for the whole app: its settings and whether it can work here.
 * `showing`: the panel is on screen. What commands need of the open paper's
 * chat is a plain value, so that the app doesn't render with every bit of an
 * answer: only the panel follows the chat itself (AskPanel).
 */
export function useAsk(asker: Asker, paper: string | null, showing: boolean) {
  const state = useSyncExternalStore(asker.subscribe, () => {
    const chat = paper ? asker.chat(paper) : null;
    return chat?.busy === "asking" ? "asking" : chat?.busy ? "busy" : chat?.messages.length ? "idle" : "none";
  });

  // An earlier session's chat, when the panel first shows the paper.
  useEffect(() => {
    if (showing && paper) void asker.open(paper);
  }, [asker, showing, paper]);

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
    /** The open paper's chat: being answered (or waiting for the reader to allow a change), idle, or none yet. */
    state,
    settings,
    change,
    status,
    checkAgain: useCallback(() => setChecks((n) => n + 1), []),
  };
}
