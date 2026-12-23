import { useEffect, useRef, useState } from "react";
import { CompressRemoteEntries } from "../../../wailsjs/go/app/App";
import { t } from "../../i18n";
import type { Toast } from "../../types";
import { ConfirmDialog } from "./ConfirmDialog";
import { TextInputDialog } from "./TextInputDialog";

type Props = {
  sessionId: string;
  directory: string;
  names: string[];
  locale: string;
  onNotify: (text: string, tone?: Toast["tone"]) => void;
  onClose: () => void;
  onRefresh: () => void;
};

export function CompressRemoteDialog({ sessionId, directory, names, locale, onNotify, onClose, onRefresh }: Props) {
  const [request] = useState(() => ({ sessionId, directory, names }));
  const [conflict, setConflict] = useState<{ name: string; path: string }>();
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  if (sessionId !== request.sessionId || directory !== request.directory) return null;
  const compress = async (name: string, overwrite: boolean) => {
    if (pending.current || !mounted.current) return;
    pending.current = true;
    setBusy(true);
    try {
      const dest = await CompressRemoteEntries(request.sessionId, request.directory, request.names, name, overwrite);
      if (!mounted.current) return;
      onNotify(t(locale, "sftpCompressed", { name: dest.split("/").pop() || dest }), "success");
      onClose();
      onRefresh();
    } catch (err) {
      if (!mounted.current) return;
      const message = err instanceof Error ? err.message : String(err);
      const path = message.match(/^GX_ARCHIVE_EXISTS: ([\s\S]+)$/)?.[1];
      if (!overwrite && path) setConflict({ name, path });
      else onNotify(message, "error");
    } finally {
      pending.current = false;
      if (mounted.current) setBusy(false);
    }
  };

  if (conflict) return (
    <ConfirmDialog
      locale={locale}
      title={t(locale, "overwriteTitle")}
      body={t(locale, "overwriteBody", { names: conflict.path })}
      confirmText={t(locale, "overwriteConfirm")}
      onClose={onClose}
      onConfirm={() => compress(conflict.name, true)}
    />
  );
  return (
    <TextInputDialog
      title={t(locale, "sftpCompressAction")}
      label={t(locale, "sftpArchiveName")}
      initialValue={request.names.length === 1 ? request.names[0] + ".tar.gz" : "archive.tar.gz"}
      confirmText={t(locale, "sftpCompressConfirm")}
      locale={locale}
      busy={busy}
      onSubmit={name => void compress(name, false)}
      onClose={onClose}
    />
  );
}
