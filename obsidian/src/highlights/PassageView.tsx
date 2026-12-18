import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { cropScale, cropWidth } from "./crop";
import type { Passage, PassagePart, PassageSource } from "./passage";

/** How far outside the note's view an embed is drawn already. */
const AHEAD = "400px";
/** The note's width changes many times while it is dragged: drawn again once it stays. */
const SETTLE_MS = 200;
/** Enough of a quote to tell what it is, read out. */
const MAX_QUOTE = 300;
/** For paper: about as wide as its text in CSS pixels, at 300 dpi. (The window it is laid out in has another width.) */
const PRINT = { width: 720, pixelRatio: 3 };

const shortened = (text: string) => (text.length > MAX_QUOTE ? `${text.slice(0, MAX_QUOTE)}…` : text);

/**
 * `![[x.pdf#hl=…]]` in a note: only the highlighted passage, as wide as the
 * note, as pictures of its parts with the highlight over them. Read and
 * drawn once it is about to be seen. The whole of it is a link to the place
 * in the PDF. `onPrinted`: it is being printed, so it is drawn at once, and
 * this says that all there is to see is there.
 */
export function PassageView({
  source,
  name,
  onOpen,
  onPrinted,
}: {
  source: PassageSource;
  name: string;
  onOpen: () => void;
  onPrinted?: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const printing = !!onPrinted;
  const [near, setNear] = useState(printing);
  const [width, setWidth] = useState(0);
  const [read, setRead] = useState<{ passage: Passage | null } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (printing) return;
    const el = box.current!;
    // Its own window's (a pop-out has its own).
    const Observer = (el.ownerDocument.defaultView as (Window & typeof globalThis) | null)?.IntersectionObserver;
    if (!Observer) return setNear(true);
    const observer = new Observer(
      (entries) => {
        if (!entries.some((e) => e.isIntersecting)) return;
        observer.disconnect();
        setNear(true);
      },
      // (What scrolls the note may be around another note that embeds it, or
      // a canvas: the margin is for whatever scrolls it.)
      { rootMargin: AHEAD, scrollMargin: AHEAD },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [printing]);

  useLayoutEffect(() => {
    const el = box.current!;
    const measure = () => el.clientWidth > 0 && setWidth(el.clientWidth);
    measure();
    // (Its own window's: another one's sleeps while that is covered or minimised.)
    const Observer = (el.ownerDocument.defaultView as (Window & typeof globalThis) | null)?.ResizeObserver;
    if (!Observer) return;
    const observer = new Observer(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!near) return;
    let cancelled = false;
    let latest = 0;
    const load = () => {
      const run = ++latest;
      source.read().then(
        (passage) => {
          if (cancelled || run !== latest) return;
          setError(null);
          setRead({ passage });
        },
        (err: unknown) => !cancelled && run === latest && setError(err instanceof Error ? err.message : String(err)),
      );
    };
    load();
    const unsubscribe = source.onChange(load);
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [near, source]);

  const passage = read?.passage;
  const parts = passage?.parts ?? [];
  const scale = cropScale(parts, printing ? PRINT.width : width);
  const problem = error
    ? `This highlight could not be shown: ${error}`
    : read && !passage
      ? `This highlight isn't in ${name} (any more).`
      : passage && parts.length === 0
        ? `This highlight wasn't found in this version of ${name}.`
        : null;
  const label = passage
    ? `${passage.kind === "area" ? "Area" : "Highlight"} in ${name}, page ${passage.pageLabel}${passage.quote ? `: ${shortened(passage.quote)}` : ""}`
    : `Highlight in ${name}`;

  const printed = useRef(onPrinted);
  printed.current = onPrinted;
  const done = useRef(new Set<PassagePart>());
  const count = parts.length;
  const onPart = useCallback(
    (part: PassagePart) => {
      done.current.add(part);
      if (done.current.size >= count) printed.current?.();
    },
    [count],
  );
  useEffect(() => {
    if (problem) printed.current?.();
  }, [problem]);

  return (
    <div
      ref={box}
      className="tourmaline-passage"
      role="link"
      tabIndex={0}
      aria-label={problem ? `${problem} Open ${name}` : label}
      onClick={(e) => {
        e.stopPropagation();
        onOpen();
      }}
      onKeyDown={(e) => {
        if (e.key !== "Enter") return;
        // Not the note editor's around it.
        e.preventDefault();
        e.stopPropagation();
        onOpen();
      }}
    >
      {problem ? (
        <p className="tourmaline-passage-problem">{problem}</p>
      ) : parts.length === 0 || (width === 0 && !printing) ? (
        <p className="tourmaline-passage-problem">{label}</p>
      ) : (
        parts.map((part, i) => (
          <Part
            key={i}
            source={source}
            part={part}
            passage={passage!}
            width={cropWidth(part, parts)}
            scale={scale}
            pixelRatio={printing ? PRINT.pixelRatio : undefined}
            onDone={onPart}
          />
        ))
      )}
    </div>
  );
}

function Part({
  source,
  part,
  passage,
  width,
  scale,
  pixelRatio,
  onDone,
}: {
  source: PassageSource;
  part: PassagePart;
  passage: Passage;
  /** In the note (CSS); its height follows. */
  width: { width: string; maxWidth: number };
  /** CSS pixels per point it is drawn for. */
  scale: number;
  /** The window's, unless given. */
  pixelRatio?: number;
  /** It is drawn, or can't be. */
  onDone: (part: PassagePart) => void;
}) {
  const holder = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState(false);
  const { crop } = part;
  const drawnFor = useRef<typeof crop | null>(null);
  useEffect(() => {
    const el = holder.current!;
    let cancelled = false;
    const draw = () =>
      source.draw(crop, scale * (pixelRatio ?? (el.ownerDocument.defaultView?.devicePixelRatio || 1))).then(
        (canvas) => {
          if (cancelled) return;
          drawnFor.current = crop;
          setFailed(false);
          // (In place of the one before, which shows, stretched, until now.)
          el.replaceChildren(canvas);
          onDone(part);
        },
        (err) => {
          if (cancelled) return;
          console.error("Tourmaline: could not draw a highlight", err);
          setFailed(true);
          onDone(part);
        },
      );
    const timer = setTimeout(() => void draw(), drawnFor.current === crop ? SETTLE_MS : 0);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [source, part, crop, scale, pixelRatio, onDone]);
  return (
    <div className="tourmaline-passage-part" style={{ ...width, aspectRatio: `${part.width} / ${part.height}` }}>
      <div ref={holder} className="tourmaline-passage-page" aria-hidden="true" />
      {failed && <p className="tourmaline-passage-problem">The passage could not be drawn.</p>}
      <div className="mark-layer" aria-hidden="true">
        {part.marks.map((m, i) => (
          <div
            key={i}
            className={`mark mark-${passage.kind}`}
            style={{ left: `${m.left}%`, top: `${m.top}%`, width: `${m.width}%`, height: `${m.height}%`, ["--mark-colour" as string]: passage.colour }}
          />
        ))}
      </div>
    </div>
  );
}
