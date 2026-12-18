import type { ReaderPlace } from "./Reader";

const MAX_PLACES = 500;
/** Scrolling changes the place all the time; it's written at most this often (and when a PDF closes). */
const SAVE_DELAY_MS = 10_000;

/**
 * Where each PDF was left (by vault path), to open there again. Kept in the
 * plugin's data until annotations have their own store (14b).
 */
export class Places {
  private map: Map<string, ReaderPlace>;
  private timer: number | null = null;

  constructor(
    saved: Record<string, ReaderPlace> | undefined,
    private save: () => void,
  ) {
    this.map = new Map(Object.entries(saved ?? {}));
  }

  get(path: string): ReaderPlace | undefined {
    return this.map.get(path);
  }

  set(path: string, place: ReaderPlace) {
    // Most recent last, so the oldest go first when there are too many.
    this.map.delete(path);
    this.map.set(path, place);
    while (this.map.size > MAX_PLACES) this.map.delete(this.map.keys().next().value!);
    this.saveSoon();
  }

  /** A file moved: written at once, since the file is found by its new path from now on (also after a restart). */
  rename(from: string, to: string) {
    const place = this.map.get(from);
    if (!place) return;
    this.map.delete(from);
    this.map.set(to, place);
    this.saveSoon();
    this.flush();
  }

  delete(path: string) {
    if (this.map.delete(path)) this.saveSoon();
  }

  toJSON(): Record<string, ReaderPlace> {
    return Object.fromEntries(this.map);
  }

  /** Writes now anything waiting to be written. */
  flush() {
    if (this.timer === null) return;
    window.clearTimeout(this.timer);
    this.timer = null;
    this.save();
  }

  private saveSoon() {
    if (this.timer !== null) return;
    this.timer = window.setTimeout(() => {
      this.timer = null;
      this.save();
    }, SAVE_DELAY_MS);
  }
}
