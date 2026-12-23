export const MODELS = [
  { id: "opus", name: "Opus" },
  { id: "sonnet", name: "Sonnet" },
  { id: "haiku", name: "Haiku" },
] as const;
export const EFFORTS = [
  { id: "low", name: "Low effort" },
  { id: "medium", name: "Medium effort" },
  { id: "high", name: "High effort" },
] as const;

export type AskModel = (typeof MODELS)[number]["id"];
export type AskEffort = (typeof EFFORTS)[number]["id"];

export interface AskSettings {
  /** The reader turned Ask on, having been told what it sends and where. */
  on: boolean;
  model: AskModel;
  effort: AskEffort;
}

export const DEFAULT_ASK: AskSettings = { on: false, model: "opus", effort: "high" };

export function decodeAskSettings(json: string | null): AskSettings {
  try {
    const o = JSON.parse(json ?? "null");
    return {
      on: o?.on === true,
      model: MODELS.find((m) => m.id === o?.model)?.id ?? DEFAULT_ASK.model,
      effort: EFFORTS.find((e) => e.id === o?.effort)?.id ?? DEFAULT_ASK.effort,
    };
  } catch {
    return DEFAULT_ASK;
  }
}
