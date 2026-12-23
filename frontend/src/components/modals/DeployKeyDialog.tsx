import { useEffect, useState } from "react";
import clsx from "clsx";
import { CheckCircle2, FolderOpen, KeyRound, Loader2, Upload } from "lucide-react";
import { DeployPublicKey, ListLocalPublicKeys, SelectPublicKey } from "../../../wailsjs/go/app/App";
import { types } from "../../../wailsjs/go/models";
import { t } from "../../i18n";
import { DialogHeader, ModalShell, Label } from "./ModalShell";

export function DeployKeyDialog({
  sessionId,
  hostTitle,
  profile,
  locale,
  onSwitchToKeyAuth,
  onNotify,
  onClose,
}: {
  sessionId: string;
  hostTitle: string;
  profile?: types.Profile;
  locale: string;
  onSwitchToKeyAuth?: (privateKeyPath: string) => void | Promise<void>;
  onNotify: (text: string, tone?: "info" | "error" | "success") => void;
  onClose: () => void;
}) {
  const [keys, setKeys] = useState<types.LocalPublicKey[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedPath, setSelectedPath] = useState("");
  const [customPath, setCustomPath] = useState("");
  const [deploying, setDeploying] = useState(false);
  const [deployed, setDeployed] = useState<{ status: string; path: string } | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let alive = true;
    ListLocalPublicKeys()
      .then((list) => {
        if (!alive) return;
        const items = list || [];
        setKeys(items);
        if (items.length > 0) setSelectedPath(items[0].path);
      })
      .catch((err) => {
        if (alive) setError(String(err));
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => { alive = false; };
  }, []);

  const targetPath = (customPath.trim() || selectedPath).trim();
  const canSwitchAuth = Boolean(
    deployed
    && profile
    && profile.authType === "password"
    && onSwitchToKeyAuth,
  );

  const deploy = async () => {
    if (!targetPath || deploying) return;
    setDeploying(true);
    setError("");
    try {
      const status = await DeployPublicKey(sessionId, targetPath);
      setDeployed({ status, path: targetPath });
      onNotify(
        status === "already_present" ? t(locale, "deployKeyAlreadyPresent") : t(locale, "deployKeySuccess"),
        "success",
      );
    } catch (err) {
      setError(String(err));
    } finally {
      setDeploying(false);
    }
  };

  const switchAuth = async () => {
    if (!deployed || !onSwitchToKeyAuth) return;
    const privPath = deployed.path.replace(/\.pub$/i, "");
    await onSwitchToKeyAuth(privPath);
    onClose();
  };

  return (
    <ModalShell onClose={onClose} ariaLabel={t(locale, "deployKeyTitle")}>
      <div className="deploy-key-dialog">
        <DialogHeader
          icon={<KeyRound size={15} />}
          title={t(locale, "deployKeyTitle")}
          description={t(locale, "deployKeySubtitle", { host: hostTitle })}
        />

        {loading ? (
          <div className="deploy-key-empty"><Loader2 size={14} className="animate-spin" /> {t(locale, "loading")}</div>
        ) : keys.length > 0 ? (
          <div className="deploy-key-list" role="radiogroup" aria-label={t(locale, "deployKeySelect")}>
            {keys.map((item) => {
              const active = !customPath.trim() && selectedPath === item.path;
              return (
                <button
                  key={item.path}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  className={clsx("deploy-key-card", active && "deploy-key-card-active")}
                  onClick={() => { setCustomPath(""); setSelectedPath(item.path); }}
                >
                  <div className="deploy-key-card-head">
                    <strong>{item.name}</strong>
                    <span className="deploy-key-type">{item.keyType}</span>
                  </div>
                  <code className="deploy-key-fp">{item.fingerprint}</code>
                  {item.comment && <small className="deploy-key-comment">{item.comment}</small>}
                </button>
              );
            })}
          </div>
        ) : (
          <div className="deploy-key-empty">{t(locale, "deployKeyNoneFound")}</div>
        )}

        <Label text={t(locale, "deployKeyCustomPath")}>
          <div className="flex gap-1">
            <input
              className="input compact-input font-mono flex-1 min-w-0"
              value={customPath}
              placeholder="~/.ssh/id_ed25519.pub"
              onChange={(e) => setCustomPath(e.target.value)}
            />
            <button
              type="button"
              className="icon-btn compact-icon"
              title={t(locale, "browse")}
              aria-label={t(locale, "browse")}
              onClick={async () => {
                try {
                  const chosen = await SelectPublicKey();
                  if (chosen) setCustomPath(chosen);
                } catch (err) {
                  setError(String(err));
                }
              }}
            >
              <FolderOpen size={13} />
            </button>
          </div>
        </Label>

        {error && <div className="profile-modal-error" role="alert">{error}</div>}

        {deployed && (
          <div className="deploy-key-success" role="status">
            <CheckCircle2 size={14} />
            <span>{deployed.status === "already_present" ? t(locale, "deployKeyAlreadyPresent") : t(locale, "deployKeySuccess")}</span>
            {canSwitchAuth && (
              <button type="button" className="btn-secondary deploy-key-switch-btn" onClick={() => { void switchAuth(); }}>
                {t(locale, "deployKeySwitchAuth")}
              </button>
            )}
          </div>
        )}

        <div className="dialog-footer">
          <button type="button" className="btn-secondary" onClick={onClose}>{t(locale, deployed ? "close" : "cancel")}</button>
          <button type="button" className="btn-primary" disabled={!targetPath || deploying} onClick={() => { void deploy(); }}>
            {deploying ? <Loader2 size={13} className="animate-spin" /> : <Upload size={13} />}
            <span>{t(locale, "deployKeyAction")}</span>
          </button>
        </div>
      </div>
    </ModalShell>
  );
}
