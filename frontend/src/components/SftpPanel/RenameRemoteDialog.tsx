import { RenameRemoteFile } from "../../../wailsjs/go/app/App";
import type { types } from "../../../wailsjs/go/models";
import { t } from "../../i18n";
import { joinRemotePath } from "../../utils/shellQuote";
import { baseNameLength } from "../../utils/textFiles";
import { TextInputDialog } from "../modals/TextInputDialog";

export function RenameRemoteDialog({ file, directory, sessionId, locale, onClose, onRenamed }: {
  file: Pick<types.RemoteFile, "name" | "path" | "isDir">;
  directory: string;
  sessionId: string;
  locale: string;
  onClose: () => void;
  onRenamed: () => void;
}) {
  return <TextInputDialog
    title={t(locale, "renameFile")}
    label={t(locale, "newName")}
    confirmText={t(locale, "renameFile")}
    initialValue={file.name}
    initialSelectionEnd={baseNameLength(file.name, file.isDir)}
    locale={locale}
    onClose={onClose}
    onSubmit={async name => {
      if (!name || name === "." || name === ".." || /[\/\0]/.test(name)) {
        throw new Error(t(locale, "sftpMergeInvalidName"));
      }
      if (name === file.name) return onClose();
      await RenameRemoteFile(sessionId, file.path, joinRemotePath(directory, name));
      onRenamed();
    }}
  />;
}
