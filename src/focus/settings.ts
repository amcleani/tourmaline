import type { StepUnit } from "./steps";

/** Where on the window's height the current step is kept. */
export const EYE_HEIGHTS = [
  { value: 0.2, label: "Near the top" },
  { value: 0.35, label: "Upper third" },
  { value: 0.5, label: "Middle" },
] as const;

export const STEP_UNITS: { value: StepUnit; label: string }[] = [
  { value: 1, label: "1 line" },
  { value: 2, label: "2 lines" },
  { value: 3, label: "3 lines" },
  { value: "sentence", label: "Sentence" },
];

export interface FocusSettings {
  unit: StepUnit;
  eye: number;
}

export const DEFAULT_FOCUS_SETTINGS: FocusSettings = { unit: 1, eye: 0.35 };

/** Settings as they were saved; a value that isn't one of the choices becomes the default. */
export function readFocusSettings(saved: unknown): FocusSettings {
  const v = (saved && typeof saved === "object" ? saved : {}) as { unit?: unknown; eye?: unknown };
  return {
    unit: STEP_UNITS.find((u) => u.value === v.unit)?.value ?? DEFAULT_FOCUS_SETTINGS.unit,
    eye: EYE_HEIGHTS.find((h) => h.value === v.eye)?.value ?? DEFAULT_FOCUS_SETTINGS.eye,
  };
}

/** The choice after the current one, round and round (the commands that change a setting). */
export function nextChoice<T>(choices: readonly { value: T; label: string }[], current: unknown): { value: T; label: string } {
  return choices[(choices.findIndex((c) => c.value === current) + 1) % choices.length];
}

/** What is said when the column switch of a paper changes. */
export const columnsNotice = (on: boolean) =>
  on ? "Columns are detected in this paper" : "Columns are ignored in this paper: each line is read straight across";
