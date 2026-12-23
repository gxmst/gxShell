import { act, renderHook } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { types } from "../../../wailsjs/go/models";
import { useTransferQueue } from "./useTransferQueue";

const mocks = vi.hoisted(() => ({ upload: vi.fn(), download: vi.fn() }));
vi.mock("../../../wailsjs/go/app/App", () => ({ UploadFileWithPolicy: mocks.upload, DownloadFileWithPolicy: mocks.download }));
const file = (name: string, dir = "/local") => new types.LocalFile({ name, path: dir + "/" + name, size: 16, isDir: false });
function pane(path: string, files = [] as types.LocalFile[]) {
  return { ready: true, path, files, refresh: vi.fn(), isCurrent: vi.fn(() => true) };
}
beforeEach(() => { mocks.upload.mockReset().mockResolvedValue(undefined); mocks.download.mockReset().mockResolvedValue(undefined); });

it("continues after failures and retries only failed files at the original location", async () => {
  const local = pane("/local"), remote = pane("/remote"), notify = vi.fn();
  mocks.upload.mockRejectedValueOnce(new Error("network lost"));
  const { result, rerender } = renderHook(({ target }) => useTransferQueue("s1", local, target, "en", notify), { initialProps: { target: remote } });
  await act(() => result.current.run("upload", [file("a"), file("b")]));
  expect(mocks.upload.mock.calls).toEqual([["s1", "/local/a", "/remote/a", false], ["s1", "/local/b", "/remote/b", false]]);
  expect(result.current.batch).toMatchObject({ completed: 2, succeeded: 1, running: false, failures: [{ error: "Error: network lost" }] });
  expect(remote.refresh).toHaveBeenCalledOnce();
  rerender({ target: { ...remote, path: "/elsewhere" } });
  expect(result.current.canRetryFailures).toBe(false);
  act(() => result.current.retryFailures());
  expect(mocks.upload).toHaveBeenCalledTimes(2);
  rerender({ target: remote });
  await act(async () => result.current.retryFailures());
  expect(mocks.upload).toHaveBeenCalledTimes(3);
  expect(mocks.upload).toHaveBeenLastCalledWith("s1", "/local/a", "/remote/a", false);
});

it("skips a conflict and continues the remaining files without granting overwrite", async () => {
  const local = pane("/local"), remote = pane("/remote", [file("a", "/remote")]);
  const { result } = renderHook(() => useTransferQueue("s1", local, remote, "en", vi.fn()));
  let completion!: Promise<void>;
  act(() => { completion = result.current.run("upload", [file("a"), file("b")]); });
  expect(result.current.conflict?.file.name).toBe("a");
  await act(async () => { result.current.resolveConflict(false); await completion; });
  expect(mocks.upload).toHaveBeenCalledExactlyOnceWith("s1", "/local/b", "/remote/b", false);
  expect(result.current.batch).toMatchObject({ completed: 2, skipped: 1, succeeded: 1 });
});

it("pauses after the current file, preserves the confirmed path and can stop the pending queue", async () => {
  let complete!: () => void;
  mocks.upload.mockReturnValueOnce(new Promise<void>(resolve => { complete = resolve; }));
  const local = pane("/local"), remote = pane("/remote");
  const { result, rerender } = renderHook(({ target }) => useTransferQueue("s1", local, target, "en", vi.fn()), { initialProps: { target: remote } });
  let completion!: Promise<void>;
  act(() => { completion = result.current.run("upload", [file("a"), file("b"), file("c")]); });
  act(() => result.current.togglePause());
  rerender({ target: { ...remote, path: "/new-path" } });
  await act(async () => complete());
  expect(mocks.upload).toHaveBeenCalledTimes(1);
  expect(result.current.batch).toMatchObject({ paused: true, completed: 1, currentName: "" });
  await act(async () => { result.current.togglePause(); await completion; });
  expect(mocks.upload.mock.calls.slice(1)).toEqual([["s1", "/local/b", "/remote/b", false], ["s1", "/local/c", "/remote/c", false]]);
  mocks.upload.mockReturnValueOnce(new Promise<void>(resolve => { complete = resolve; }));
  act(() => { completion = result.current.run("upload", [file("d"), file("e")]); });
  act(() => result.current.stopPending());
  await act(async () => { complete(); await completion; });
  expect(result.current.batch).toMatchObject({ running: false, stopped: true, completed: 1 });
  expect(mocks.upload).toHaveBeenCalledTimes(4);
});

it("abandons the old queue on session change without starting its pending files", async () => {
  let complete!: () => void;
  mocks.download.mockReturnValueOnce(new Promise<void>(resolve => { complete = resolve; }));
  const local = pane("C:\\Downloads"), remote = pane("/remote"), notify = vi.fn();
  const { result, rerender } = renderHook(({ id }) => useTransferQueue(id, local, remote, "en", notify), { initialProps: { id: "s1" } });
  let completion!: Promise<void>;
  act(() => { completion = result.current.run("download", [file("a", "/remote"), file("b", "/remote")]); });
  rerender({ id: "s2" });
  await act(async () => { complete(); await completion; });
  expect(mocks.download).toHaveBeenCalledExactlyOnceWith("s1", "/remote/a", "C:\\Downloads\\a", false);
  expect(result.current.batch).toBeNull();
  expect(notify).not.toHaveBeenCalled();
});
