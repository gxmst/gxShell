import { useEffect, useState } from "react";
import { AlertTriangle } from "lucide-react";
import { types } from "../../../wailsjs/go/models";
import { t } from "../../i18n";
import { cliTrustDeadline, formatCliTrustRemaining, isCliTrustActive } from "../../utils/cliTrust";

export function CliTrustIndicator({ profile, locale, revoking, onRevoke }: {
  profile: types.Profile;
  locale: string;
  revoking: boolean;
  onRevoke: (profileID: string) => void;
}) {
  const [now, setNow] = useState(Date.now);
  const active = isCliTrustActive(profile, now);
  const session = profile.cliTrustMode === "full-session";

  useEffect(() => {
    if (!active || session) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [active, session]);

  if (!active) return null;
  const remaining = formatCliTrustRemaining(cliTrustDeadline(profile) - now);
  const title = [
    session ? t(locale, "cliFullTrustSession") : t(locale, profile.cliTrustMode === "full" ? "cliFullTrustIndicator" : "cliTrustIndicator", { remaining }),
    t(locale, "cliTrustIndicatorAction"),
    t(locale, "cliTrustRunningJobsHint"),
  ].join("\n");

  return (
    <button
      type="button"
      className="server-cli-trust-indicator"
      title={title}
      aria-label={title}
      disabled={revoking}
      onDoubleClick={(event) => event.stopPropagation()}
      onClick={(event) => {
        event.stopPropagation();
        onRevoke(profile.id);
      }}
    >
      <AlertTriangle size={12} />
    </button>
  );
}
