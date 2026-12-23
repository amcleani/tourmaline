import type { RightPanel } from "../app/session";

export const RIGHT_PANELS: Record<RightPanel, string> = { annotations: "Annotations", ask: "Ask" };
const ORDER = Object.keys(RIGHT_PANELS) as RightPanel[];

/** The tabs over the panel on the right. The commands Show or hide annotations / Ask do the same. */
export function PanelTabs({ panel, onPanel }: { panel: RightPanel; onPanel: (panel: RightPanel) => void }) {
  return (
    <div
      className="panel-tabs"
      role="tablist"
      aria-label="Side panel"
      onKeyDown={(e) => {
        if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
        e.preventDefault();
        const next = ORDER[(ORDER.indexOf(panel) + (e.key === "ArrowRight" ? 1 : ORDER.length - 1)) % ORDER.length];
        onPanel(next);
        e.currentTarget.querySelector<HTMLElement>(`#panel-tab-${next}`)?.focus();
      }}
    >
      {ORDER.map((p) => (
        <button
          key={p}
          id={`panel-tab-${p}`}
          type="button"
          role="tab"
          aria-selected={p === panel}
          aria-controls={p === panel ? `panel-${p}` : undefined}
          tabIndex={p === panel ? 0 : -1}
          onClick={() => onPanel(p)}
        >
          {RIGHT_PANELS[p]}
        </button>
      ))}
    </div>
  );
}
