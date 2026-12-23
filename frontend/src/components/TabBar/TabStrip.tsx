import { Children, useRef, type CSSProperties, type ReactNode } from "react";
import { useActiveIndicator } from "../../hooks/useActiveIndicator";

export function TabStrip({ children, activeTab, orderKey, pinned, onlyPinned }: {
  children: ReactNode; activeTab: string; orderKey: string; pinned?: boolean; onlyPinned?: boolean;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const indicator = useActiveIndicator(hostRef, ".tab-active", `${activeTab}:${orderKey}`);

  return <div className={`tabs-region${pinned ? " tabs-pinned-region" : ""}${onlyPinned ? " tabs-pinned-only" : ""}`} style={{ "--tab-slot-count": Children.count(children) } as CSSProperties}>
    <div className="tabs-scroll" ref={hostRef} data-pinned={pinned ? "true" : "false"} data-indicator-ready={indicator.ready}>
      {children}
      {indicator.ready && (
        <span className="tab-indicator-track" aria-hidden="true">
          <span className={indicator.animated ? "tab-indicator sliding-indicator-animated" : "tab-indicator"} style={indicator.style} />
        </span>
      )}
    </div>
  </div>;
}
