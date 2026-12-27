import { Funnel, FunnelX } from "lucide-react";
import type { ReactNode } from "react";
import { t } from "../../i18n";

export function HostScopeButton({ host, scope, selected, onChange, lang, children }: {
  host: string;
  scope: string;
  selected: boolean;
  onChange: (scope: string) => void;
  lang: string;
  children?: ReactNode;
}) {
  const label = t(lang, "tabsOnlyHost", { host });
  return (
    <button
      type="button"
      className="tab-host-toggle"
      aria-label={label}
      aria-pressed={selected}
      title={selected ? t(lang, "tabsClearHost", { host }) : label}
      onClick={() => onChange(selected ? "" : scope)}
    >
      {selected ? <FunnelX size={13} /> : <Funnel size={13} />}
      {children}
    </button>
  );
}
