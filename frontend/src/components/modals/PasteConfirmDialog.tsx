import clsx from "clsx";
import { ClipboardPaste, Radio, ShieldAlert } from "lucide-react";
import type { TerminalPasteRequest } from "../../hooks/useTerminal";
import { t } from "../../i18n";
import { ModalShell, ModalDismissButton } from "./ModalShell";

export function PasteConfirmDialog({ request, language, onCancel, onConfirm }: {
  request: TerminalPasteRequest;
  language: string;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const lang = language;
  const isProd = Boolean(request.isProdTarget);
  const targetLabel = request.broadcastTargets > 1
    ? t(lang, "pasteBroadcastTargets", { count: String(request.broadcastTargets) })
    : request.targetName || t(lang, "pasteCurrentTarget");

  return (
    <ModalShell
      compact
      priority={60}
      dismissOnBackdrop={false}
      ariaLabel={isProd ? t(lang, "pasteProdConfirmTitle") : t(lang, "pasteConfirmTitle")}
      onClose={onCancel}
    >
      <div className={clsx("paste-confirm", isProd && "paste-confirm-prod")}>
        <div className="paste-confirm-heading">
          {isProd ? <ShieldAlert size={17} /> : <ClipboardPaste size={17} />}
          <div>
            <strong>{isProd ? t(lang, "pasteProdConfirmTitle") : t(lang, "pasteConfirmTitle")}</strong>
            <span>{isProd ? t(lang, "pasteProdConfirmHint") : t(lang, "pasteConfirmHint")}</span>
          </div>
        </div>
        <div className="paste-confirm-meta">
          <span>{t(lang, request.risk.lines === 1 ? "pasteLinesOne" : "pasteLinesMany", { count: String(request.risk.lines) })}</span>
          <span>{t(lang, "pasteCharCount", { count: String(request.risk.characters) })}</span>
          {request.broadcastTargets > 1 && <span className="paste-confirm-broadcast"><Radio size={12} /> {targetLabel}</span>}
        </div>
        {request.broadcastTargets <= 1 && <div className="paste-confirm-target">{targetLabel}</div>}
        <pre className="paste-confirm-preview">{request.risk.preview}</pre>
        <div className="dialog-footer">
          <ModalDismissButton className="btn-secondary">{t(lang, "cancel")}</ModalDismissButton>
          <button className={isProd ? "btn-danger" : "btn-primary"} onClick={onConfirm}><ClipboardPaste size={13} /> {t(lang, "pasteAnyway")}</button>
        </div>
      </div>
    </ModalShell>
  );
}
