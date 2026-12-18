import type { ExportQuestion } from "../vault/runExport";
import { ConfirmDialog } from "./ConfirmDialog";
import { ExportPreviewDialog } from "./ExportPreviewDialog";

interface Props {
  question: ExportQuestion;
  onAnswer: (goOn: boolean) => void;
  /** Another way out (Stop exporting, during Export all). */
  extra?: { label: string; onClick: () => void };
}

// What an export asks before it writes (runExport's `ask`): whether to
// replace edits made inside Tourmaline's section, and what will change.
export function ExportQuestionDialog({ question: q, onAnswer, extra }: Props) {
  if (q.kind === "preview") {
    return (
      <ExportPreviewDialog
        plan={q.plan}
        path={q.path}
        selected={q.selected}
        onExport={() => onAnswer(true)}
        onCancel={() => onAnswer(false)}
        extra={extra}
      />
    );
  }
  const one = q.blocks?.length === 1;
  return (
    <ConfirmDialog
      title="Replace your edits?"
      confirmLabel="Replace"
      danger
      onConfirm={() => onAnswer(true)}
      onCancel={() => onAnswer(false)}
      extra={extra}
    >
      {q.blocks ? (
        <p>
          {one ? "A highlight you are exporting was" : `${q.blocks.length} of the highlights you are exporting were`} edited in{" "}
          <code>{q.path}</code> since Tourmaline last wrote {one ? "it" : "them"}. Exporting replaces {one ? "it" : "them"} with how{" "}
          {one ? "it is" : "they are"} in Tourmaline; the rest of the section stays as it is.
        </p>
      ) : (
        <p>
          The Tourmaline section of <code>{q.path}</code> has been edited since Tourmaline last wrote it. Exporting replaces the whole
          section with the annotations as they are in Tourmaline.
        </p>
      )}
      <p className="muted">
        The section is everything between <code>%% tourmaline:begin %%</code> and <code>%% tourmaline:end %%</code>; the rest of the
        note is never changed. To keep what you wrote there, cancel and move it out of the section first.
      </p>
    </ConfirmDialog>
  );
}
