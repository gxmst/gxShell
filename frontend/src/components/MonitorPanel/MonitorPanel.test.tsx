import { act, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { types } from "../../../wailsjs/go/models";
import type { Tab } from "../../types";
import { MonitorPanel } from "./MonitorPanel";

type MetricsListener = (data: types.Metrics) => void;

const metricsMock = vi.hoisted(() => ({
  getLatestMetrics: vi.fn(),
  listeners: new Set<MetricsListener>(),
}));

vi.mock("../../../wailsjs/go/app/App", () => ({
  GetLatestMetrics: metricsMock.getLatestMetrics,
}));

vi.mock("../../../wailsjs/runtime/runtime", () => ({
  EventsOn: vi.fn((event: string, cb: MetricsListener) => {
    if (event === "monitor:update") metricsMock.listeners.add(cb);
    return () => { metricsMock.listeners.delete(cb); };
  }),
}));

function sampleMetrics() {
  return new types.Metrics({
    sessionId: "s-1",
    online: true,
    host: "prod-api.internal",
    os: "linux",
    uptime: "12d 4h",
    cpuPercent: 28.4,
    cpuCount: 8,
    memoryPercent: 64.2,
    memoryUsedMb: 10240,
    memoryTotalMb: 16384,
    diskPercent: 45,
    diskUsed: "45 GB",
    diskTotal: "100 GB",
    loadAverage: "0.42 0.38 0.31",
    networkRxPerSec: 128000,
    networkTxPerSec: 64000,
    latencyMs: 14,
    topProcesses: [
      { pid: "1042", user: "ops", command: "nginx: worker", cpu: 12.3, memory: 4.5 },
    ],
  });
}

describe("MonitorPanel standalone dashboard", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    metricsMock.listeners.clear();
    metricsMock.getLatestMetrics.mockResolvedValue(sampleMetrics());
  });

  it("renders the multi-card standalone dashboard and keeps rows non-clickable without handlers", async () => {
    const active = { id: "s-1", profileId: "p-1", title: "prod-api", state: "connected" } as Tab;
    const { container } = render(
      <MonitorPanel active={active} locale="en" standalone onStart={vi.fn()} />,
    );

    expect(await screen.findByText("System resources")).toBeInTheDocument();
    expect(screen.getByText("Network & latency")).toBeInTheDocument();
    expect(screen.getByText("Top processes")).toBeInTheDocument();
    expect(screen.getByText("nginx: worker")).toBeInTheDocument();
    expect(screen.getByText("1042")).toBeInTheDocument();
    expect(container.querySelector(".monitor-standalone")).not.toBeNull();
    expect(container.querySelectorAll(".metric-row-clickable")).toHaveLength(0);
    expect(container.querySelectorAll(".mini-metric-clickable")).toHaveLength(0);
    expect(container.querySelectorAll("button.monitor-reading")).toHaveLength(0);
  });

  it("applies clickable row and network metric classes when drill-down handlers are wired", async () => {
    const active = { id: "s-1", profileId: "p-1", title: "prod-api", state: "connected" } as Tab;
    const { container } = render(
      <MonitorPanel
        active={active}
        locale="en"
        standalone
        onStart={vi.fn()}
        onCpuClick={vi.fn()}
        onMemClick={vi.fn()}
        onDiskClick={vi.fn()}
        onNetworkClick={vi.fn()}
      />,
    );

    expect(await screen.findByText("System resources")).toBeInTheDocument();
    expect(container.querySelectorAll(".metric-row-clickable")).toHaveLength(3);
    expect(container.querySelectorAll(".mini-metric-clickable")).toHaveLength(2);
    expect(container.querySelectorAll("button.monitor-reading")).toHaveLength(1);
  });

  it("renders live Sparkline trend charts in standalone mode once two samples arrive", async () => {
    const active = { id: "s-1", profileId: "p-1", title: "prod-api", state: "connected" } as Tab;
    const { container } = render(
      <MonitorPanel active={active} locale="en" standalone onStart={vi.fn()} />,
    );

    expect(await screen.findByText("CPU trend")).toBeInTheDocument();
    expect(container.querySelectorAll(".monitor-trend-spark")).toHaveLength(0);

    act(() => {
      const tick1 = new types.Metrics({ ...sampleMetrics(), updatedAt: "2026-12-12T00:00:05Z", cpuPercent: 25, memoryPercent: 60 });
      const tick2 = new types.Metrics({ ...sampleMetrics(), updatedAt: "2026-12-12T00:00:10Z", cpuPercent: 42, memoryPercent: 63 });
      for (const listener of metricsMock.listeners) {
        listener(tick1);
        listener(tick2);
      }
    });

    expect(container.querySelectorAll(".monitor-trend-spark")).toHaveLength(4);
    expect(container.querySelectorAll(".monitor-trend-spark path")).toHaveLength(4);
  });

  it("shows the actual collection error instead of labeling every failure as Linux-only", async () => {
    metricsMock.getLatestMetrics.mockResolvedValue(new types.Metrics({
      sessionId: "s-1", error: "connection timed out", updatedAt: "2026-12-12T00:00:05Z",
    }));
    const active = { id: "s-1", profileId: "p-1", title: "prod-api", state: "connected" } as Tab;
    render(<MonitorPanel active={active} locale="en" standalone onStart={vi.fn()} />);
    expect(await screen.findByText("Monitor request failed: connection timed out")).toBeInTheDocument();
    expect(screen.queryByText("Monitor requires a Linux remote host")).not.toBeInTheDocument();
    expect(screen.queryByText("System resources")).not.toBeInTheDocument();
    expect(screen.getByText("No metrics are available. Start monitoring again to retry.")).toBeInTheDocument();
  });
});
