import { useLayoutEffect, useRef } from "react";
import { setIcon } from "obsidian";

/** One of Obsidian's (Lucide) icons. */
export function Icon({ name }: { name: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    if (ref.current) setIcon(ref.current, name);
  }, [name]);
  return <span ref={ref} className="tourmaline-icon" aria-hidden="true" />;
}
