import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { types } from "../../../wailsjs/go/models";
import type { Tab } from "../../types";
import { FleetOverview } from "./FleetOverview";

type EventCb = (payload?: unknown) => void;

const mocks = vi.hoisted(() => ({
  getLatestMetrics: vi.fn((id: string) => Promise.resolve(new types.Metrics({
    sessionId: id,
    online: true,
    os: id === "s1" ? "windows" : "ubuntu",
    cpuPercent: id === "s1" ? 24 : 82,
    memoryPercent: id === "s1" ? 40 : 91,
    diskPercent: 55,
    memoryTotalMb: 8192,
    probeHistory: [{ at: "2026-12-12T00:00:00Z", method: "icmp", state: "reply", rttMs: id === "s1" ? 12 : 48 }],
    updatedAt: "2026-12-12T00:00:00Z",
  }))),
  listeners: new Map<string, Set<EventCb>>(),
}));

vi.mock("../../../wailsjs/go/app/App", () => ({
  GetLatestMetrics: mocks.getLatestMetrics,
}));

vi.mock("../../../wailsjs/runtime/runtime", () => ({
  EventsOn: vi.fn((event: string, cb: EventCb) => {
    const set = mocks.listeners.get(event) || new Set<EventCb>();
    set.add(cb);
    mocks.listeners.set(event, set);
    return () => { set.delete(cb); };
  }),
}));

describe("FleetOverview", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.listeners.clear();
  });

  it("displays live per-host CPU/MEM/Disk metrics and wires quick focus/SFTP/Monitor actions", async () => {
    const tabs: Tab[] = [
      { id: "s1", profileId: "p1", title: "web-01", state: "connected" },
      { id: "s2", profileId: "p2", title: "db-01", state: "connected" },
    ];
    const onFocusTab = vi.fn();
    const onOpenSftp = vi.fn();
    const onOpenMonitor = vi.fn();

    render(
      <FleetOverview
        tabs={tabs}
        activeTabId="s1"
        locale="en"
        onFocusTab={onFocusTab}
        onOpenSftp={onOpenSftp}
        onOpenMonitor={onOpenMonitor}
      />,
    );

    expect(await screen.findByText("24%")).toBeInTheDocument();
    expect(document.querySelector('[data-os="windows"]')).toBeInTheDocument();
    expect(screen.getByText("82%")).toBeInTheDocument();
    expect(screen.getByText("91%")).toBeInTheDocument();

    // Live monitor:update refreshes a host card in place.
    act(() => {
      for (const cb of mocks.listeners.get("monitor:update") || []) {
        cb(new types.Metrics({
          sessionId: "s1",
          online: true,
          cpuPercent: 67,
          memoryPercent: 45,
          diskPercent: 55,
          memoryTotalMb: 8192,
          updatedAt: "2026-12-12T00:00:05Z",
        }));
      }
    });
    expect(screen.getByText("67%")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Switch to terminal db-01" }));
    fireEvent.click(screen.getByRole("button", { name: "Open SFTP window db-01" }));
    fireEvent.click(screen.getByRole("button", { name: "Open Monitor window db-01" }));
    expect(onFocusTab).toHaveBeenCalledWith("s2");
    expect(onOpenSftp).toHaveBeenCalledWith(tabs[1]);
    expect(onOpenMonitor).toHaveBeenCalledWith(tabs[1]);
  });
});
