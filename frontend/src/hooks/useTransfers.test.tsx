import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useTransfers, type Transfer } from "./useTransfers";
import { TransfersProvider } from "./TransfersProvider";
import { TransferHistory } from "../components/SftpPanel/TransferHistory";

const mocks = vi.hoisted(() => ({
  listener: null as null | ((event: Partial<Transfer>) => void),
  snapshot: vi.fn(),
  clear: vi.fn(),
  clearListener: null as null | ((event: {sessionId: string; runtimeId?: string; revision: number}) => void),
  speedListener: null as null | ((event: {bytesPerSecond: number; revision: number}) => void),
  setSpeed: vi.fn(),
  pause: vi.fn(),
  resume: vi.fn(),
  cancel: vi.fn(),
  retry: vi.fn(),
}));

vi.mock("../../wailsjs/runtime/runtime", () => ({
  EventsOn: vi.fn((_name: string, listener: (event: Partial<Transfer>) => void) => {
    if (_name === "sftp:progress") mocks.listener = listener;
    else if (_name === "sftp:history-cleared") mocks.clearListener = listener;
    else if (_name === "sftp:speed-limit") mocks.speedListener = listener as unknown as typeof mocks.speedListener;
    return vi.fn();
  }),
}));

vi.mock("../../wailsjs/go/app/App", () => ({
  ClearTransferHistoryIfCurrent: mocks.clear,
  GetTransferSnapshot: mocks.snapshot,
  CancelTransfer: mocks.cancel,
  PauseTransfer: mocks.pause,
  ResumeTransfer: mocks.resume,
  RetryTransfer: mocks.retry,
  SetTransferSpeedLimit: mocks.setSpeed,
}));

const wrapper = ({ children }: { children: ReactNode }) => (
  <TransfersProvider>{children}</TransfersProvider>
);

describe("TransfersProvider", () => {
  beforeEach(() => {
    mocks.listener = null;
    mocks.clearListener = null;
    mocks.speedListener = null;
    mocks.setSpeed.mockReset().mockResolvedValue(undefined);
    mocks.snapshot.mockReset().mockResolvedValue({revision: 0, events: []});
    mocks.clear.mockReset().mockResolvedValue(true);
    mocks.pause.mockReset().mockResolvedValue(true);
    mocks.resume.mockReset().mockResolvedValue(true);
    mocks.cancel.mockReset().mockResolvedValue(true);
    mocks.retry.mockReset().mockResolvedValue({});
  });

  it("keeps pause, speed and ETA state from lifecycle events", () => {
    const { result } = renderHook(() => useTransfers(), { wrapper });
    act(() => mocks.listener?.({
      jobId: "job-1",
      sessionId: "session-1",
      path: "/remote/file.bin",
      direction: "download",
      status: "paused",
      done: 512,
      total: 1024,
      speed: 128,
      eta: 4,
      paused: true,
      sourcePath: "/remote/file.bin",
      targetPath: "C:/local/file.bin",
    }));

    expect(result.current.transfers["job-1"]).toMatchObject({
      status: "paused",
      paused: true,
      speed: 128,
      eta: 4,
      sourcePath: "/remote/file.bin",
      targetPath: "C:/local/file.bin",
    });
  });

  it("keeps the latest shared speed limit when a snapshot races a newer window update", async () => {
    let finish!: (snapshot: unknown) => void;
    mocks.snapshot.mockReturnValue(new Promise(resolve => { finish = resolve; }));
    const { result } = renderHook(() => useTransfers(), { wrapper });
    act(() => mocks.speedListener?.({ bytesPerSecond: 1048576, revision: 2 }));
    await act(async () => finish({ revision: 0, events: [], speedLimit: 0, speedLimitRevision: 1 }));
    expect(result.current.speedLimit).toBe(1048576);
    act(() => mocks.speedListener?.({ bytesPerSecond: 0, revision: 1 }));
    expect(result.current.speedLimit).toBe(1048576);
    await act(async () => { expect(await result.current.setSpeedLimit(5242880)).toBe(true); });
    expect(mocks.setSpeed).toHaveBeenCalledWith(5242880);
    act(() => mocks.speedListener?.({ bytesPerSecond: 5242880, revision: 3 }));
    expect(result.current.speedLimit).toBe(5242880);
  });

  it("hydrates an already-paused job and applies clears and completions that raced startup", async () => {
    const job: Partial<Transfer> = { jobId: "a", sessionId: "one", path: "/a", direction: "download" };
    let finish!: (snapshot: { revision: number; events: Partial<Transfer>[] }) => void;
    mocks.snapshot.mockReturnValue(new Promise(resolve => { finish = resolve; }));
    const { result } = renderHook(() => useTransfers(), { wrapper });
    await act(async () => {
      mocks.clearListener?.({ sessionId: "one", revision: 5 });
      mocks.listener?.({ ...job, sequence: 3, revision: 4, status: "succeeded" });
      finish({ revision: 3, events: [{ ...job, status: "paused", sequence: 2, revision: 2 },
        { ...job, jobId: "b", sessionId: "two", status: "paused", sequence: 1, revision: 3 }] });
    });
    expect(result.current.transfers.a).toBeUndefined();
    expect(result.current.transfers.b.paused).toBe(true);
    expect(result.current.history).toHaveLength(0);
    act(() => mocks.listener?.({ ...job, jobId: "old", revision: 1, status: "succeeded" }));
    expect(result.current.history).toHaveLength(0);
  });

  it("blocks a retry without a live session, even with a previous overwrite decision", async () => {
    const { result } = renderHook(() => useTransfers(), { wrapper });
    act(() => mocks.listener?.({
      jobId: "job-2",
      sessionId: "session-2",
      path: "/remote/file.bin",
      direction: "download",
      status: "failed",
      sourcePath: "/remote/file.bin",
      targetPath: "C:/local/file.bin",
      overwrite: true,
      retryable: true,
      error: "network error",
    }));

    expect(result.current.history).toHaveLength(1);
    await act(async () => {
      expect(await result.current.retryTransfer(result.current.history[0])).toBe(false);
    });
    expect(mocks.retry).not.toHaveBeenCalled();
  });

  it("reviews a profile-only retry and never substitutes a sibling when the chosen terminal disconnects", async () => {
    const a = { id: "first", profileId: "one", title: "Office" };
    const b = { ...a, id: "second" };
    const panel = (sessions: typeof a[]) => (
      <TransfersProvider sessions={sessions}>
        <TransferHistory lang="en" sessionId="first" allowAll />
      </TransfersProvider>
    );
    const { rerender } = render(panel([a, b]));
    await act(async () => mocks.listener?.({
      jobId: "old", sessionId: "closed", profileId: "one", path: "/shared/report.csv",
      direction: "download", status: "failed", sourcePath: "/shared/report.csv",
      targetPath: "C:/reports/report.csv", error: "Connection closed", retryable: true,
    }));
    expect(screen.queryByTitle("Retry")).toBeNull();
    fireEvent.change(screen.getByLabelText("History scope"), { target: { value: "all" } });
    const retry = screen.getByTitle("Retry");
    fireEvent.click(retry);
    expect(mocks.retry).not.toHaveBeenCalled();
    expect(screen.getByText("C:/reports/report.csv")).toBeInTheDocument();
    const picker = screen.getByRole("combobox", { name: /Retry in terminal/ });
    fireEvent.change(picker, { target: { value: "second" } });
    rerender(panel([a]));
    expect(picker).toHaveValue("");
    expect(retry).toBeDisabled();
    fireEvent.click(retry);
    expect(mocks.retry).not.toHaveBeenCalled();
    fireEvent.change(picker, { target: { value: "first" } });
    await act(async () => fireEvent.click(retry));
    expect(mocks.retry).toHaveBeenCalledExactlyOnceWith("old", "first", true, "");
    expect(screen.getByText("Retry completed")).toBeInTheDocument();
  });

  it("finds older failures and clears the confirmed runtime only, fencing late completions", async () => {
    const job = (revision: number): Partial<Transfer> => ({
      jobId: `job-${revision}`, revision, sessionId: "old", runtimeId: "one", path: `/files/${revision}.txt`,
      direction: "upload", status: revision === 1 ? "failed" : "succeeded",
      error: revision === 1 ? "out of space" : undefined,
    });
    mocks.snapshot.mockResolvedValue({ revision: 25, events: Array.from({ length: 25 }, (_, i) => job(i + 1)) });
    render(<TransfersProvider><TransferHistory sessionId="new" runtimeId="one" lang="en" allowAll /></TransfersProvider>);
    await screen.findByText("25.txt");
    fireEvent.click(screen.getByTitle("Next page"));
    expect(screen.getByText("17.txt")).toBeInTheDocument();
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "space" } });
    fireEvent.click(screen.getByText("1.txt"));
    expect(screen.getByText("out of space")).toBeInTheDocument();
    fireEvent.click(screen.getByText("Clear"));
    expect(screen.getByRole("alert")).toHaveTextContent("25 records");
    act(() => mocks.listener?.({ ...job(26), sessionId: "new" }));
    expect(screen.queryByText("Confirm")).toBeNull();
    expect(mocks.clear).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("Cancel"));
    fireEvent.click(screen.getByText("Clear"));
    act(() => mocks.listener?.({ ...job(27), runtimeId: "two", sessionId: "sibling" }));
    fireEvent.click(screen.getByText("Confirm"));
    await waitFor(() => expect(mocks.clear).toHaveBeenCalledWith("new", "one", Array.from({ length: 26 }, (_, i) => 26 - i)));
    act(() => {
      mocks.clearListener?.({ sessionId: "new", runtimeId: "one", revision: 29 });
      mocks.listener?.(job(28));
      mocks.listener?.(job(30));
    });
    fireEvent.change(screen.getByLabelText("History scope"), { target: { value: "all" } });
    expect(screen.getByText("1–2 / 2")).toBeInTheDocument();
    expect(screen.getByText("27.txt")).toBeInTheDocument();
    expect(screen.getByText("30.txt")).toBeInTheDocument();
  });

  it("ignores out-of-order and post-terminal events", () => {
    const { result } = renderHook(() => useTransfers(), { wrapper });
    act(() => mocks.listener?.({
      jobId: "job-race", sessionId: "session-1", path: "/tmp/file",
      direction: "download", status: "progress", sequence: 1,
    }));
    act(() => mocks.listener?.({
      jobId: "job-race", sessionId: "session-1", path: "/tmp/file",
      direction: "download", status: "succeeded", sequence: 3,
    }));
    act(() => mocks.listener?.({
      jobId: "job-race", sessionId: "session-1", path: "/tmp/file",
      direction: "download", status: "paused", paused: true, sequence: 2,
    }));
    act(() => mocks.listener?.({
      jobId: "job-race", sessionId: "session-1", path: "/tmp/file",
      direction: "download", status: "progress", sequence: 4,
    }));

    expect(result.current.transfers["job-race"]).toBeUndefined();
    expect(result.current.history).toHaveLength(1);
    expect(result.current.history[0].status).toBe("succeeded");
  });

  it("retries against the current session for the same runtime and endpoint without reusing overwrite", async () => {
    const resolvingWrapper = ({ children }: { children: ReactNode }) => (
      <TransfersProvider sessions={[{ id: "session-new", runtimeId: "profile:one", title: "One", profileId: "one", endpointId: "same" }]}>
        {children}
      </TransfersProvider>
    );
    const { result } = renderHook(() => useTransfers(), { wrapper: resolvingWrapper });
    act(() => mocks.listener?.({
      jobId: "job-reconnect", sessionId: "session-old", runtimeId: "profile:one",
      endpointId: "same", overwrite: true,
      profileId: "one", path: "/remote/file.bin", direction: "download",
      status: "failed", sequence: 2, sourcePath: "/remote/file.bin",
      targetPath: "C:/local/file.bin", retryable: true,
    }));

    await act(async () => {
      expect(await result.current.retryTransfer(result.current.history[0])).toBe(true);
    });
    expect(mocks.retry).toHaveBeenCalledExactlyOnceWith("job-reconnect", "session-new", false, "");
  });

  it.each(["old-endpoint", undefined])("requires a terminal choice and fresh overwrite for historical endpoint %s", async endpointId => {
    const session = { id: "on-b", runtimeId: "profile:one", title: "Shared", profileId: "one", endpointId: "new-endpoint",
      host: "b.example", username: "ops", port: 2022 };
    mocks.snapshot.mockResolvedValue({ revision: 3, events: [{
      jobId: "old", sessionId: "on-a", profileId: "one", runtimeId: "profile:one", endpointId,
      host: "a.example", username: "ops", port: 22, path: "/shared/report.csv", overwrite: true,
      direction: "upload", status: "failed", sourcePath: "C:/report.csv", targetPath: "/shared/report.csv", retryable: true,
    }] });
    mocks.retry.mockResolvedValueOnce({ overwriteVersion: "first", size: 1024 })
      .mockResolvedValueOnce({ overwriteVersion: "second", size: 2048 });
    render(<TransfersProvider sessions={[session]}>
      <TransferHistory lang="en" sessionId={session.id} runtimeId={session.runtimeId} />
    </TransfersProvider>);
    const retry = await screen.findByTitle("Retry");
    fireEvent.click(retry);
    expect(retry).toBeDisabled();
    expect(mocks.retry).not.toHaveBeenCalled();
    expect(screen.getByTitle("ops@a.example:22 · on-a")).toBeInTheDocument();
    expect(screen.getByRole("option", { name: /ops@b.example:2022/ })).toBeInTheDocument();
    const picker = screen.getByRole("combobox", { name: /Retry in terminal/ });
    fireEvent.change(picker, { target: { value: session.id } });
    await act(async () => fireEvent.click(retry));
    expect(mocks.retry).toHaveBeenCalledExactlyOnceWith("old", session.id, true, "");
    expect(screen.getByRole("dialog")).toHaveTextContent("ops@b.example:2022");
    expect(screen.getByRole("dialog")).toHaveTextContent("C:/report.csv → /shared/report.csv");
    await act(async () => fireEvent.click(screen.getByText("Overwrite")));
    expect(mocks.retry).toHaveBeenLastCalledWith("old", session.id, true, "first");
    expect(screen.getByRole("dialog")).toHaveTextContent("destination changed again");
    await act(async () => fireEvent.click(screen.getByText("Overwrite")));
    expect(mocks.retry).toHaveBeenLastCalledWith("old", session.id, true, "second");
    expect(screen.getByText("Retry completed")).toBeInTheDocument();
  });

  it("reports destination read errors and dismisses stale confirmations after a history clear", async () => {
    const session = { id: "s1", runtimeId: "one", profileId: "one", title: "One", endpointId: "host-a" };
    render(<TransfersProvider sessions={[session]}>
      <TransferHistory lang="en" sessionId={session.id} />
    </TransfersProvider>);
    await act(async () => mocks.listener?.({
      jobId: "old", sessionId: "s1", runtimeId: "one", endpointId: "host-a", path: "/shared/report.csv",
      direction: "upload", status: "failed", revision: 1, sourcePath: "C:/report.csv", targetPath: "/shared/report.csv", retryable: true,
    }));
    mocks.retry.mockRejectedValueOnce(new Error("permission denied"))
      .mockResolvedValueOnce({ overwriteVersion: "first", size: 150 });
    await act(async () => fireEvent.click(screen.getByTitle("Retry")));
    expect(screen.getByText(/permission denied/)).toBeInTheDocument();
    await act(async () => fireEvent.click(screen.getByTitle("Retry")));
    expect(screen.getByRole("dialog")).toHaveTextContent("report.csv");
    act(() => mocks.clearListener?.({ sessionId: session.id, revision: 2 }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(mocks.retry).toHaveBeenCalledTimes(2);
  });

  it("binds the overwrite decision to the exact session that inspected the file", async () => {
    const panel = (id: string) => <TransfersProvider sessions={[{ id, runtimeId: "one", title: "One", profileId: "one", endpointId: "host-a" }]}>
      <TransferHistory lang="en" sessionId="" />
    </TransfersProvider>;
    mocks.retry.mockResolvedValue({ overwriteVersion: "verified", size: 1024 });
    const { rerender } = render(panel("session-1"));
    await act(async () => mocks.listener?.({
      jobId: "old", sessionId: "session-1", runtimeId: "one", endpointId: "host-a", path: "/shared/report.csv",
      direction: "download", status: "failed", sourcePath: "/shared/report.csv", targetPath: "C:/report.csv", retryable: true,
    }));
    await act(async () => fireEvent.click(screen.getByTitle("Retry")));
    rerender(panel("session-2"));
    await act(async () => fireEvent.click(screen.getByText("Overwrite")));
    expect(mocks.retry).toHaveBeenCalledExactlyOnceWith("old", "session-1", false, "");
    expect(screen.getByText(/Retry failed/)).toBeInTheDocument();
  });

  it("explains how to restart a transfer when the original source has changed", async () => {
    const session = { id: "s1", profileId: "one", title: "One", endpointId: "host-a" };
    mocks.retry.mockRejectedValueOnce(new Error("GX_RETRY_SOURCE_CHANGED: source file changed"));
    render(<TransfersProvider sessions={[session]}>
      <TransferHistory lang="zh-CN" sessionId={session.id} />
    </TransfersProvider>);
    await act(async () => mocks.listener?.({
      jobId: "old", sessionId: "s1", endpointId: "host-a", path: "/shared/report.csv",
      direction: "upload", status: "failed", sourcePath: "C:/report.csv", targetPath: "/shared/report.csv", retryable: true,
    }));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: /重试 report.csv/ })));
    expect(screen.getByText("源文件已变更，请在文件面板中重新选择并发起传输。")).toHaveAttribute("role", "status");
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
