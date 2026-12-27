import { act, renderHook } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { types } from "../../../wailsjs/go/models";
import { useTransferQueue } from "./useTransferQueue";

const mocks = vi.hoisted(() => ({ transfer: vi.fn(), listLocalDir: vi.fn(), windows: vi.fn() }));
vi.mock("../../../wailsjs/go/app/App", () => ({ TransferPlannedFile: mocks.transfer, ListLocalDir: mocks.listLocalDir }));
vi.mock("../../utils/clipboard", () => ({ isWindowsPlatform: mocks.windows }));
const version = { size: 16, modTime: "2026-09-04T09:02:31.1234567+08:00" };
const file = (name: string, dir = "/local") => new types.LocalFile({ name, path: dir + "/" + name, ...version, isDir: false });
const plan = (direction: string, name: string) => ({ direction, name, localDir: "/local", remoteDir: "/remote", source: version });
function pane(path: string, files = [] as types.LocalFile[]) {
  return { ready: true, path, files, refresh: vi.fn(), isCurrent: vi.fn(() => true) };
}
beforeEach(() => {
  mocks.windows.mockReturnValue(false);
  mocks.transfer.mockReset().mockResolvedValue(undefined);
  mocks.listLocalDir.mockReset();
});

it("checks Windows download conflicts without changing the requested spelling or replacing directories", async () => {
  mocks.windows.mockReturnValue(true);
  const folder = file("Docs");
  folder.isDir = true;
  const local = pane("C:\\Downloads", [folder, file("readme.md")]);
  const remote = pane("/remote");
  const { result } = renderHook(() => useTransferQueue("s1", local, remote, "en", vi.fn()));
  let completion!: Promise<void>;
  act(() => { completion = result.current.run("download", [file("DOCS", "/remote"), file("README.md", "/remote")]); });
  expect(result.current.conflict?.destination.name).toBe("readme.md");
  expect(mocks.transfer).not.toHaveBeenCalled();
  await act(async () => { result.current.resolveConflict(true); await completion; });
  expect(mocks.transfer).toHaveBeenCalledExactlyOnceWith("s1", { ...plan("download", "README.md"), localDir: "C:\\Downloads", destination: version });
  expect(result.current.batch).toMatchObject({ completed: 2, succeeded: 1, failures: [{ file: { name: "DOCS" } }] });
});

it("prompts only for earlier successful downloads and keeps the undecided file when stopping", async () => {
  mocks.windows.mockReturnValue(true);
  mocks.transfer.mockRejectedValueOnce(new Error("network lost"));
  mocks.listLocalDir.mockResolvedValueOnce([new types.LocalFile({ ...file("Readme"), path: "C:\\Downloads\\Readme" })]);
  const local = pane("C:\\Downloads"), remote = pane("/remote");
  const { result } = renderHook(() => useTransferQueue("s1", local, remote, "en", vi.fn()));
  let completion!: Promise<void>;
  await act(async () => {
    completion = result.current.run("download", ["README", "Readme", "readme", "other"].map(name => file(name, "/remote")));
  });
  expect(mocks.transfer).toHaveBeenCalledTimes(2);
  expect(mocks.listLocalDir).toHaveBeenCalledExactlyOnceWith("C:\\Downloads");
  expect(result.current.conflict).toMatchObject({
    file: { name: "readme" }, destination: { name: "Readme", path: "C:\\Downloads\\Readme" },
  });
  await act(async () => { result.current.stopPending(); await completion; });
  expect(result.current.batch).toMatchObject({ completed: 2, succeeded: 1, stopped: true, pendingFiles: ["readme", "other"] });
  expect(mocks.transfer).toHaveBeenCalledTimes(2);
});

it("keeps remote uploads and non-Windows downloads case-sensitive", async () => {
  const local = pane("/local", [file("readme")]), remote = pane("/remote", [file("readme", "/remote")]);
  const { result } = renderHook(() => useTransferQueue("s1", local, remote, "en", vi.fn()));
  await act(() => result.current.run("download", [file("README", "/remote")]));
  expect(mocks.transfer).toHaveBeenCalledExactlyOnceWith("s1", plan("download", "README"));
  mocks.windows.mockReturnValue(true);
  await act(() => result.current.run("upload", [file("README")]));
  expect(mocks.transfer).toHaveBeenLastCalledWith("s1", plan("upload", "README"));
});

it("continues after failures and retries only failed files at the original location", async () => {
  const local = pane("/local"), remote = pane("/remote"), notify = vi.fn();
  mocks.transfer.mockRejectedValueOnce(new Error("network lost"));
  const { result, rerender } = renderHook(({ target }) => useTransferQueue("s1", local, target, "en", notify), { initialProps: { target: remote } });
  await act(() => result.current.run("upload", [file("a"), file("b")]));
  expect(mocks.transfer.mock.calls).toEqual([["s1", plan("upload", "a")], ["s1", plan("upload", "b")]]);
  expect(result.current.batch).toMatchObject({ completed: 2, succeeded: 1, running: false, failures: [{ error: "Error: network lost" }] });
  expect(remote.refresh).toHaveBeenCalledOnce();
  rerender({ target: { ...remote, path: "/elsewhere" } });
  expect(result.current.canRetryFailures).toBe(false);
  act(() => result.current.retryFailures());
  expect(mocks.transfer).toHaveBeenCalledTimes(2);
  rerender({ target: remote });
  await act(async () => result.current.retryFailures());
  expect(mocks.transfer).toHaveBeenCalledTimes(3);
  expect(mocks.transfer).toHaveBeenLastCalledWith("s1", plan("upload", "a"));
});

it("skips a conflict and continues the remaining files without granting overwrite", async () => {
  const local = pane("/local"), remote = pane("/remote", [file("a", "/remote")]);
  const { result } = renderHook(() => useTransferQueue("s1", local, remote, "en", vi.fn()));
  let completion!: Promise<void>;
  act(() => { completion = result.current.run("upload", [file("a"), file("b")]); });
  expect(result.current.conflict?.file.name).toBe("a");
  await act(async () => { result.current.resolveConflict(false); await completion; });
  expect(mocks.transfer).toHaveBeenCalledExactlyOnceWith("s1", plan("upload", "b"));
  expect(result.current.batch).toMatchObject({ completed: 2, skipped: 1, succeeded: 1 });
});

it("retains verified download digests across retry and requires a new review after a version change", async () => {
  const local = pane("/local", [file("a")]);
  const remote = pane("/remote", [file("a", "/remote")]);
  const notify = vi.fn();
  const checks = new Map([["a", { local: "local-v1", remote: "remote-v1" }]]);
  const { result, rerender } = renderHook(({ digests }) => useTransferQueue("s1", local, remote, "en", notify, digests),
    { initialProps: { digests: checks } });
  mocks.transfer.mockRejectedValueOnce(new Error("network lost"))
    .mockRejectedValueOnce(new Error("GX_PLAN_CHANGED: download target changed"));
  let completion!: Promise<void>;
  act(() => { completion = result.current.run("download", remote.files); });
  await act(async () => { result.current.resolveConflict(true); await completion; });
  expect(result.current.canRetryFailures).toBe(true);
  rerender({ digests: new Map() });
  act(() => result.current.retryFailures());
  expect(result.current.conflict?.destination.name).toBe("a");
  await act(async () => result.current.resolveConflict(true));
  const reviewed = {
    ...plan("download", "a"),
    source: { ...version, sha256: "remote-v1" },
    destination: { ...version, sha256: "local-v1" },
  };
  expect(mocks.transfer.mock.calls).toEqual([["s1", reviewed], ["s1", reviewed]]);
  expect(result.current.canRetryFailures).toBe(false);
  expect(notify).toHaveBeenLastCalledWith(expect.stringContaining("Refresh both directories"), "error");
  act(() => result.current.retryFailures());
  expect(result.current.conflict).toBeNull();
  expect(mocks.transfer).toHaveBeenCalledTimes(2);
});

it("pauses after the current file, preserves the confirmed path and can stop the pending queue", async () => {
  let complete!: () => void;
  mocks.transfer.mockReturnValueOnce(new Promise<void>(resolve => { complete = resolve; }));
  const local = pane("/local"), remote = pane("/remote");
  const { result, rerender } = renderHook(({ target }) => useTransferQueue("s1", local, target, "en", vi.fn()), { initialProps: { target: remote } });
  let completion!: Promise<void>;
  act(() => { completion = result.current.run("upload", [file("a"), file("b"), file("c")]); });
  act(() => result.current.togglePause());
  rerender({ target: { ...remote, path: "/new-path" } });
  await act(async () => complete());
  expect(mocks.transfer).toHaveBeenCalledTimes(1);
  expect(result.current.batch).toMatchObject({ paused: true, completed: 1, currentName: "" });
  await act(async () => { result.current.togglePause(); await completion; });
  expect(mocks.transfer.mock.calls.slice(1)).toEqual([["s1", plan("upload", "b")], ["s1", plan("upload", "c")]]);
  mocks.transfer.mockReturnValueOnce(new Promise<void>(resolve => { complete = resolve; }));
  act(() => { completion = result.current.run("upload", [file("d"), file("e")]); });
  act(() => result.current.stopPending());
  await act(async () => { complete(); await completion; });
  expect(result.current.batch).toMatchObject({ running: false, stopped: true, completed: 1 });
  expect(result.current.batch?.pendingFiles).toEqual(["e"]);
  expect(mocks.transfer).toHaveBeenCalledTimes(4);
});

it("abandons the old queue on session change without starting its pending files", async () => {
  let complete!: () => void;
  mocks.transfer.mockReturnValueOnce(new Promise<void>(resolve => { complete = resolve; }));
  const local = pane("C:\\Downloads"), remote = pane("/remote"), notify = vi.fn();
  const { result, rerender } = renderHook(({ id }) => useTransferQueue(id, local, remote, "en", notify), { initialProps: { id: "s1" } });
  let completion!: Promise<void>;
  act(() => { completion = result.current.run("download", [file("a", "/remote"), file("b", "/remote")]); });
  rerender({ id: "s2" });
  await act(async () => { complete(); await completion; });
  expect(mocks.transfer).toHaveBeenCalledExactlyOnceWith("s1", { ...plan("download", "a"), localDir: "C:\\Downloads" });
  expect(result.current.batch).toBeNull();
  expect(notify).not.toHaveBeenCalled();
});
