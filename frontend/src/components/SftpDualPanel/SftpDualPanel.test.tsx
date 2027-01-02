import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { types } from "../../../wailsjs/go/models";
import type { Tab } from "../../types";
import { SftpDualPanel as DualPane } from "./SftpDualPanel";
import { useRemoteDirectory } from "./useDirectoryPane";

function SftpDualPanel(props: Omit<React.ComponentProps<typeof DualPane>, "remote">) {
  const remote = useRemoteDirectory(props.active?.id || "", props.onNotify);
  return <DualPane {...props} remote={remote} />;
}

const mocks = vi.hoisted(() => ({
  localHomeDir: vi.fn(() => Promise.resolve("/home/alice")),
  listLocalDir: vi.fn((dir: string) => Promise.resolve([
    new types.LocalFile({ name: "alpha.txt", path: `${dir}/alpha.txt`, size: 512, isDir: false }),
    new types.LocalFile({ name: "beta.log", path: `${dir}/beta.log`, size: 2048, isDir: false }),
    new types.LocalFile({ name: "docs", path: `${dir}/docs`, size: 0, isDir: true }),
  ])),
  listRemoteDir: vi.fn((_id: string, dir: string) => Promise.resolve([
    new types.RemoteFile({ name: "app.conf", path: `${dir === "/" ? "" : dir}/app.conf`, size: 256, isDir: false }),
    new types.RemoteFile({ name: "var", path: `${dir === "/" ? "" : dir}/var`, size: 0, isDir: true }),
  ])),
  transfer: vi.fn(() => Promise.resolve()),
  compress: vi.fn(),
  extract: vi.fn(),
  preview: vi.fn(),
  apply: vi.fn(),
  createRemoteDir: vi.fn(() => Promise.resolve()),
  deleteRemoteFile: vi.fn(() => Promise.resolve()),
  compare: vi.fn(() => Promise.resolve({ local: "local-v1", remote: "remote-v1" })),
}));

vi.mock("../../../wailsjs/go/app/App", () => ({
  LocalHomeDir: mocks.localHomeDir,
  ListLocalDir: mocks.listLocalDir,
  ListRemoteDir: mocks.listRemoteDir,
  TransferPlannedFile: mocks.transfer,
  CompareSftpTextFiles: mocks.compare,
  CreateRemoteDir: mocks.createRemoteDir,
  CompressRemoteEntries: mocks.compress,
  ExtractRemoteArchive: mocks.extract,
  PreviewRemoteArchiveMerge: mocks.preview,
  ApplyRemoteArchiveMerge: mocks.apply,
  DeleteRemoteFile: mocks.deleteRemoteFile,
}));

describe("SftpDualPanel full-featured dual-pane operations", () => {
  const activeTab = { id: "s1", profileId: "p1", title: "prod", state: "connected" } as Tab;

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("renders a bounded slice of a large directory and keeps original selection indices across pages", async () => {
    mocks.listLocalDir.mockResolvedValueOnce(Array.from({ length: 10000 }, (_, index) =>
      new types.LocalFile({ name: `file-${index}`, path: `/file-${index}`, size: index, isDir: false })));
    render(<SftpDualPanel active={activeTab} locale="en" standalone onNotify={vi.fn()} />);
    const list = screen.getByRole("listbox", { name: "Local" });
    await within(list).findByText("file-0");
    expect(within(list).getAllByRole("option").length).toBeLessThan(40);
    fireEvent.keyDown(list, { key: "End" });
    expect(within(list).getByRole("option", { selected: true })).toHaveTextContent("file-9999");
    fireEvent.keyDown(list, { key: "ArrowUp", shiftKey: true });
    expect(within(list).getAllByRole("option", { selected: true })).toHaveLength(2);
    fireEvent.keyDown(list, { key: "Home", ctrlKey: true });
    expect(within(list).getByText("file-0")).toBeVisible();
    expect(screen.getByText("2 selected")).toBeVisible();
    fireEvent.change(screen.getByLabelText("Local Filter files…"), { target: { value: "file-9998" } });
    expect(within(list).getByRole("option", { selected: true })).toHaveTextContent("file-9998");
    expect(screen.getByText("1 selected")).toBeVisible();
  });

  it("keeps the current view and surviving selections during a refresh, then resets on navigation", async () => {
    const files = Array.from({ length: 1000 }, (_, index) => new types.RemoteFile({
      name: "log-" + index, path: "/log-" + index, size: index, isDir: false,
    }));
    mocks.listRemoteDir.mockResolvedValueOnce(files);
    render(<SftpDualPanel active={activeTab} locale="en" standalone onNotify={vi.fn()} />);
    const list = screen.getByRole("listbox", { name: "Remote" });
    await within(list).findByText("log-0");
    fireEvent.keyDown(list, { key: "End" });
    fireEvent.keyDown(list, { key: "ArrowUp", shiftKey: true });
    const top = list.scrollTop;
    expect(top).toBeGreaterThan(0);
    let finish!: (files: types.RemoteFile[]) => void;
    mocks.listRemoteDir.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    fireEvent.click(screen.getByRole("button", { name: "Remote Refresh" }));
    expect(list).toHaveAttribute("aria-busy", "true");
    expect(within(list).getByText("log-998")).toBeVisible();
    fireEvent.click(within(list).getByText("log-997"));
    await act(async () => finish(files.slice(1, -1)));
    expect(list.scrollTop).toBe(top);
    const selected = within(list).getByRole("option", { selected: true });
    expect(selected).toHaveAccessibleName("log-998");
    expect(list).toHaveAttribute("aria-activedescendant", selected.id);
    const path = screen.getByDisplayValue("/");
    fireEvent.change(path, { target: { value: "/next" } });
    fireEvent.keyDown(path, { key: "Enter" });
    await within(list).findByText("app.conf");
    expect(list.scrollTop).toBe(0);
    expect(within(list).queryByRole("option", { selected: true })).toBeNull();
  });

  it("requires explicit confirmation before replacing a remote archive", async () => {
    mocks.compress.mockRejectedValueOnce(new Error("GX_ARCHIVE_EXISTS: /app.conf.tar.gz"))
      .mockResolvedValueOnce("/app.conf.tar.gz");
    const notify = vi.fn();
    render(<SftpDualPanel active={activeTab} locale="en" onNotify={notify} />);
    fireEvent.click(await screen.findByText("app.conf"));
    fireEvent.click(screen.getByRole("button", { name: "Compress to .tar.gz" }));
    fireEvent.click(screen.getByRole("button", { name: "Compress" }));
    const overwrite = await screen.findByRole("button", { name: "Overwrite" });
    expect(screen.getByRole("dialog")).toHaveTextContent("/app.conf.tar.gz");
    expect(mocks.compress).toHaveBeenCalledExactlyOnceWith("s1", "/", ["app.conf"], "app.conf.tar.gz", false);
    await act(async () => fireEvent.click(overwrite));
    expect(mocks.compress).toHaveBeenLastCalledWith("s1", "/", ["app.conf"], "app.conf.tar.gz", true);
    expect(notify).toHaveBeenCalledWith("Created archive app.conf.tar.gz", "success");
  });

  it("reports text content checks and marks equal-size files with different content", async () => {
    const matchingLocalListing = [new types.LocalFile({
      name: "settings.txt", path: "/home/alice/settings.txt", size: 4, isDir: false,
    })];
    mocks.listLocalDir.mockResolvedValueOnce(matchingLocalListing).mockResolvedValueOnce([...matchingLocalListing]);
    mocks.listRemoteDir.mockResolvedValueOnce([new types.RemoteFile({
      name: "settings.txt", path: "/settings.txt", size: 4, isDir: false,
    })]);
    const notify = vi.fn();
    render(<SftpDualPanel active={activeTab} locale="en" onNotify={notify} />);
    await screen.findAllByText("settings.txt");
    fireEvent.click(screen.getByRole("button", { name: "Highlight directory differences" }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Verify same-size text files by content" }));
    });
    expect(mocks.compare).toHaveBeenCalledWith("s1", "/home/alice", "/", "settings.txt", 4);
    expect(screen.getAllByText("Diff")).toHaveLength(2);
    expect(notify).toHaveBeenCalledWith("Verified 1 files · 0 unavailable", "info");
    mocks.compare.mockRejectedValueOnce(new Error("File is no longer readable"));
    fireEvent.click(screen.getByRole("button", { name: "Verify same-size text files by content" }));
    expect(await screen.findAllByText("Unknown")).toHaveLength(2);
    expect(notify).toHaveBeenCalledWith("Verified 0 files · 1 unavailable", "warning");
    fireEvent.click(screen.getByRole("button", { name: "Verify same-size text files by content" }));
    expect(await screen.findAllByText("Diff")).toHaveLength(2);
    fireEvent.click(screen.getAllByRole("button", { name: "Refresh" })[0]);
    expect(await screen.findAllByText("Unknown")).toHaveLength(2);
  });

  it("bounds simultaneous document reads and ignores a check superseded by refresh", async () => {
    const files = Array.from({ length: 40 }, (_, n) => ({ name: n + ".txt", path: "/" + n + ".txt", size: 4, isDir: false }));
    const remote = files.map(file => new types.RemoteFile(file));
    mocks.listLocalDir.mockResolvedValueOnce(files.map(file => new types.LocalFile(file)));
    mocks.listRemoteDir.mockResolvedValueOnce(remote).mockResolvedValueOnce([...remote]);
    let finish!: () => void;
    mocks.compare.mockReturnValueOnce(new Promise(resolve => {
      finish = () => resolve({ local: "late", remote: "old" });
    }));
    const notify = vi.fn();
    render(<SftpDualPanel active={activeTab} locale="en" onNotify={notify} />);
    await screen.findAllByText("0.txt");
    fireEvent.click(screen.getByRole("button", { name: "Highlight directory differences" }));
    const verify = screen.getByRole("button", { name: "Verify same-size text files by content" });
    fireEvent.click(verify);
    expect(verify).toBeDisabled();
    const started = mocks.compare.mock.calls.length;
    expect(started).toBeGreaterThan(0);
    expect(started).toBeLessThanOrEqual(3);
    fireEvent.click(screen.getByRole("button", { name: "Remote Refresh" }));
    await waitFor(() => expect(verify).toBeEnabled());
    await act(async () => finish());
    expect(mocks.compare).toHaveBeenCalledTimes(started);
    expect(screen.queryByText("Diff")).not.toBeInTheDocument();
    expect(notify).not.toHaveBeenCalled();
  });

  it("keeps successful comparisons and sends both reviewed versions for overwrite", async () => {
    const localTime = "2026-03-12T11:11:11.1234567Z";
    const remoteTime = "2026-03-12T11:11:11Z";
    const files = ["image.bin", "settings.txt"].map(name => ({ name, size: 4, isDir: false }));
    mocks.listLocalDir.mockResolvedValueOnce(files.map(file => new types.LocalFile({
      ...file, path: "/home/alice/" + file.name, modTime: localTime,
    })));
    mocks.listRemoteDir.mockResolvedValueOnce(files.map(file => new types.RemoteFile({
      ...file, path: "/" + file.name, modTime: remoteTime,
    })));
    mocks.compare.mockRejectedValueOnce(new Error("invalid text file comparison"));
    const notify = vi.fn();
    render(<SftpDualPanel active={activeTab} locale="en" onNotify={notify} />);
    const local = within(screen.getByRole("listbox", { name: "Local" }));
    fireEvent.click(await local.findByText("settings.txt"));
    fireEvent.click(screen.getByRole("button", { name: "Highlight directory differences" }));
    fireEvent.click(screen.getByRole("button", { name: "Verify same-size text files by content" }));
    expect(await local.findByText("Diff")).toBeVisible();
    expect(notify).toHaveBeenCalledWith("Verified 1 files · 1 unavailable", "warning");
    fireEvent.click(screen.getByRole("button", { name: "Upload" }));
    expect(mocks.transfer).not.toHaveBeenCalled();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Overwrite" })));
    expect(mocks.transfer).toHaveBeenCalledExactlyOnceWith("s1", {
      direction: "upload", localDir: "/home/alice", remoteDir: "/", name: "settings.txt",
      source: { size: 4, modTime: localTime, sha256: "local-v1" },
      destination: { size: 4, modTime: remoteTime, sha256: "remote-v1" },
    });
  });

  it("requires a fresh decision for the new destination after a rejected download", async () => {
    const name = "settings.txt";
    const first = { size: 4, modTime: "2026-03-12T11:11:11.1234567Z" };
    const changed = { size: 9, modTime: "2026-03-12T11:11:11.1234568Z" };
    const source = { size: 8, modTime: "2026-03-11T09:00:00Z" };
    const local = { name, path: "/home/alice/settings.txt", isDir: false };
    const remote = new types.RemoteFile({ name, path: "/settings.txt", isDir: false, ...source });
    mocks.listLocalDir.mockResolvedValueOnce([new types.LocalFile({ ...local, ...first })])
      .mockResolvedValueOnce([new types.LocalFile({ ...local, ...changed })]);
    mocks.listRemoteDir.mockResolvedValueOnce([remote]).mockResolvedValueOnce([remote]);
    mocks.transfer.mockRejectedValueOnce(new Error("GX_PLAN_CHANGED: destination changed"));
    const notify = vi.fn();
    render(<SftpDualPanel active={activeTab} locale="en" onNotify={notify} />);
    const download = async () => {
      const remoteList = within(screen.getByRole("listbox", { name: "Remote" }));
      fireEvent.click(await remoteList.findByText(name));
      fireEvent.click(screen.getByRole("button", { name: "Download" }));
      const dialog = within(screen.getByRole("dialog"));
      await act(async () => fireEvent.click(dialog.getByRole("button", { name: "Overwrite" })));
    };
    await download();
    expect(notify).toHaveBeenCalledWith(expect.stringContaining("Refresh both directories"), "error");
    expect(screen.queryByRole("button", { name: "Retry failed files" })).toBeNull();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
      fireEvent.click(screen.getByRole("button", { name: "Remote Refresh" }));
    });
    expect(mocks.transfer).toHaveBeenCalledTimes(1);
    await download();
    const plan = { direction: "download", localDir: "/home/alice", remoteDir: "/", name, source };
    expect(mocks.transfer).toHaveBeenNthCalledWith(1, "s1", { ...plan, destination: first });
    expect(mocks.transfer).toHaveBeenNthCalledWith(2, "s1", { ...plan, destination: changed });
    expect(notify).toHaveBeenLastCalledWith("Downloaded 1 files", "success");
  });

  it("extracts to a new sibling folder, and lets the user rename it after a conflict", async () => {
    mocks.listRemoteDir.mockResolvedValueOnce([new types.RemoteFile({
      name: "daily.tar.gz", path: "/backup/daily.tar.gz", size: 1500, isDir: false,
    })]);
    mocks.extract.mockRejectedValueOnce(new Error("GX_EXTRACT_EXISTS: /backup/daily")).mockResolvedValueOnce(undefined);
    const notify = vi.fn();
    render(<SftpDualPanel active={activeTab} locale="en" standalone onNotify={notify} />);
    fireEvent.click(await screen.findByText("daily.tar.gz"));
    fireEvent.click(screen.getByRole("button", { name: "Extract to a new folder" }));
    const field = within(screen.getByRole("dialog")).getByRole("textbox");
    expect(field).toHaveValue("daily");
    fireEvent.change(field, { target: { value: ".." } });
    fireEvent.click(screen.getByRole("button", { name: "Extract" }));
    expect(mocks.extract).not.toHaveBeenCalled();
    fireEvent.change(field, { target: { value: "daily" } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Extract" })));
    expect(mocks.extract).toHaveBeenCalledExactlyOnceWith("s1", "/backup/daily.tar.gz", "/backup/daily");
    expect(screen.getByRole("alert")).toHaveTextContent("/backup/daily already exists");
    expect(notify).not.toHaveBeenCalled();
    fireEvent.change(field, { target: { value: "daily copy" } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Extract" })));
    expect(mocks.extract).toHaveBeenLastCalledWith("s1", "/backup/daily.tar.gz", "/backup/daily copy");
    expect(notify).toHaveBeenCalledExactlyOnceWith("Extracted daily.tar.gz to /backup/daily copy", "success");
  });

  it("refreshes the listing and keeps partial merge errors visible without replaying the request", async () => {
    mocks.listRemoteDir.mockResolvedValueOnce([new types.RemoteFile({
      name: "export.zip", path: "/export.zip", size: 1500, isDir: false,
    })]);
    mocks.preview.mockResolvedValueOnce({ version: "version", total: 3, conflicts: [{ path: "old.txt", canReplace: true }] });
    let finish!: () => void;
    mocks.apply.mockReturnValueOnce(new Promise(resolve => {
      finish = () => resolve({ written: 1, skipped: 1, failed: 1, errors: ["data/locked.txt: permission denied"] });
    }));
    const notify = vi.fn();
    render(<SftpDualPanel standalone active={activeTab} locale="zh-CN" onNotify={notify} />);
    fireEvent.click(await screen.findByText("export.zip"));
    fireEvent.click(screen.getByRole("button", { name: "解压到新目录" }));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "预览合并到当前目录" })));
    expect(mocks.preview).toHaveBeenCalledExactlyOnceWith("s1", "/export.zip");
    fireEvent.click(screen.getByRole("button", { name: "合并" }));
    expect(mocks.apply).toHaveBeenCalledExactlyOnceWith("s1", "/export.zip", "version", [{ path: "old.txt", action: "skip" }]);
    expect(screen.getByRole("button", { name: "取消" })).toBeDisabled();
    await act(async () => finish());
    expect(mocks.listRemoteDir.mock.calls).toEqual([["s1", "/"], ["s1", "/"]]);
    const summary = "已写入 1 项，跳过 1 项，失败 1 项";
    expect(notify).toHaveBeenCalledExactlyOnceWith(summary, "error");
    const dialog = within(screen.getByRole("dialog"));
    expect(dialog.getByRole("alert")).toHaveTextContent(summary);
    expect(dialog.getByRole("alert")).toHaveTextContent("data/locked.txt: permission denied");
    expect(dialog.queryByRole("button", { name: "合并" })).toBeNull();
    fireEvent.click(dialog.getByRole("button", { name: "关闭" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("ignores a late merge result after switching terminals even at the same path", async () => {
    mocks.listRemoteDir.mockResolvedValueOnce([new types.RemoteFile({
      name: "export.zip", path: "/export.zip", size: 1500, isDir: false,
    })]);
    mocks.preview.mockResolvedValueOnce({ version: "version", total: 2, conflicts: [] });
    let finish!: () => void;
    mocks.apply.mockReturnValueOnce(new Promise(resolve => {
      finish = () => resolve({ written: 2, skipped: 0, failed: 0, errors: [] });
    }));
    const notify = vi.fn();
    const panel = (id: string) => <SftpDualPanel standalone active={{ ...activeTab, id }} locale="en" onNotify={notify} />;
    const { rerender } = render(panel("s1"));
    fireEvent.click(await screen.findByText("export.zip"));
    fireEvent.click(screen.getByRole("button", { name: "Extract to a new folder" }));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Preview merge here" })));
    fireEvent.click(screen.getByRole("button", { name: "Merge" }));
    expect(mocks.apply).toHaveBeenCalledExactlyOnceWith("s1", "/export.zip", "version", []);
    rerender(panel("s2"));
    await act(async () => finish());
    expect(mocks.listRemoteDir.mock.calls).toEqual([["s1", "/"], ["s2", "/"]]);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(notify).not.toHaveBeenCalled();
  });

  it("ignores a late extraction result when the user switches sessions", async () => {
    mocks.listRemoteDir.mockResolvedValueOnce([new types.RemoteFile({
      name: "export.zip", path: "/export.zip", size: 1500, isDir: false,
    })]);
    let finish!: () => void;
    mocks.extract.mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve; }));
    const notify = vi.fn();
    const panel = (id: string) => <SftpDualPanel standalone active={{ ...activeTab, id }} locale="en" onNotify={notify} />;
    const { rerender } = render(panel("s1"));
    fireEvent.click(await screen.findByText("export.zip"));
    fireEvent.click(screen.getByRole("button", { name: "Extract to a new folder" }));
    fireEvent.click(screen.getByRole("button", { name: "Extract" }));
    rerender(panel("s2"));
    await act(async () => finish());
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(notify).not.toHaveBeenCalled();
    expect(mocks.extract).toHaveBeenCalledExactlyOnceWith("s1", "/export.zip", "/export");
  });

  it("dismisses a late archive conflict after changing sessions", async () => {
    let reject!: (error: Error) => void;
    mocks.compress.mockReturnValueOnce(new Promise((_, fail) => { reject = fail; }));
    const panel = (id: string) => <SftpDualPanel active={{ ...activeTab, id }} locale="en" onNotify={vi.fn()} />;
    const { rerender } = render(panel("s1"));
    fireEvent.click(await screen.findByText("app.conf"));
    fireEvent.click(screen.getByRole("button", { name: "Compress to .tar.gz" }));
    fireEvent.click(screen.getByRole("button", { name: "Compress" }));
    rerender(panel("s2"));
    await act(async () => reject(new Error("GX_ARCHIVE_EXISTS: /app.conf.tar.gz")));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(mocks.compress).toHaveBeenCalledTimes(1);
  });

  it("removes hidden remote files from batch operations even when the filter is cleared", async () => {
    render(<SftpDualPanel active={activeTab} locale="en" standalone onNotify={vi.fn()} />);
    fireEvent.click(await screen.findByText("app.conf"));
    const filter = screen.getByLabelText("Remote Filter files…");
    const remove = screen.getByRole("button", { name: "Delete" });
    expect(remove).toBeEnabled();
    fireEvent.change(filter, { target: { value: "var" } });
    expect(remove).toBeDisabled();
    fireEvent.change(filter, { target: { value: "" } });
    expect(remove).toBeDisabled();
    expect(screen.getByRole("button", { name: "Download" })).toBeDisabled();
  });

  it("distinguishes an unavailable initial folder from an empty listing and retries the affected side", async () => {
    mocks.localHomeDir.mockRejectedValueOnce(new Error("Cannot find home"));
    mocks.listRemoteDir.mockRejectedValueOnce(new Error("Host unavailable"));
    const notify = vi.fn();
    render(<SftpDualPanel active={activeTab} locale="en" standalone onNotify={notify} />);
    const remoteError = await screen.findByText("Error: Host unavailable");
    const localError = await screen.findByText("Error: Cannot find home");
    expect(screen.queryByText("Directory is empty")).toBeNull();
    expect(notify).not.toHaveBeenCalled();
    fireEvent.click(within(remoteError.closest<HTMLElement>('[role="alert"]')!).getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("app.conf")).toBeVisible();
    expect(localError).toBeVisible();
    fireEvent.click(within(localError.closest<HTMLElement>('[role="alert"]')!).getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("alpha.txt")).toBeVisible();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("keeps both listings on the last successful path and blocks actions on draft paths", async () => {
    const notify = vi.fn();
    render(<SftpDualPanel active={activeTab} locale="en" standalone onNotify={notify} />);
    fireEvent.click(await screen.findByText("alpha.txt"));
    fireEvent.click(await screen.findByText("app.conf"));
    const remotePath = screen.getByDisplayValue("/");
    const localPath = screen.getByDisplayValue("/home/alice");
    const upload = screen.getByRole("button", { name: "Upload" });
    const remove = screen.getByRole("button", { name: "Delete" });
    fireEvent.change(remotePath, { target: { value: "/var" } });
    expect(upload).toBeDisabled();
    expect(remove).toBeDisabled();
    expect(screen.getByRole("button", { name: "New folder" })).toBeDisabled();
    mocks.listRemoteDir.mockRejectedValueOnce(new Error("remote unavailable"));
    await act(async () => { fireEvent.keyDown(remotePath, { key: "Enter" }); });
    expect(mocks.listRemoteDir).toHaveBeenLastCalledWith("s1", "/var");
    expect(remotePath).toHaveValue("/");
    expect(remove).toBeEnabled();
    mocks.listLocalDir.mockRejectedValueOnce(new Error("local unavailable"));
    fireEvent.change(localPath, { target: { value: "/other" } });
    expect(screen.getByRole("button", { name: "Download" })).toBeDisabled();
    await act(async () => { fireEvent.keyDown(localPath, { key: "Enter" }); });
    expect(localPath).toHaveValue("/home/alice");
    expect(notify).toHaveBeenCalledTimes(2);
    await act(async () => { fireEvent.click(upload); });
    expect(mocks.transfer).toHaveBeenCalledWith("s1", {
      direction: "upload", localDir: "/home/alice", remoteDir: "/", name: "alpha.txt", source: { size: 512 },
    });
  });

  it("ignores a late directory error after a newer navigation succeeds", async () => {
    const notify = vi.fn();
    render(<SftpDualPanel active={activeTab} locale="en" onNotify={notify} />);
    const directory = await screen.findByText("var");
    const path = screen.getByDisplayValue("/");
    let reject!: (error: Error) => void;
    mocks.listRemoteDir.mockReturnValueOnce(new Promise((_, fail) => { reject = fail; }));
    fireEvent.doubleClick(directory);
    expect(path).toHaveValue("/var");
    fireEvent.change(path, { target: { value: "/newer" } });
    await act(async () => { fireEvent.keyDown(path, { key: "Enter" }); });
    await act(async () => { reject(new Error("old request")); });
    expect(path).toHaveValue("/newer");
    expect(notify).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("app.conf"));
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(screen.getByRole("dialog")).toHaveTextContent("/newer/app.conf");
  });

  it("supports parent navigation, independent filter, multi-select batch upload, remote mkdir, and remote delete", async () => {
    const onNotify = vi.fn();
    render(<SftpDualPanel active={activeTab} locale="en" standalone onNotify={onNotify} />);

    expect(await screen.findByText("alpha.txt")).toBeInTheDocument();
    expect(await screen.findByText("app.conf")).toBeInTheDocument();

    // Parent directory button on local pane navigates up from /home/alice -> /home
    fireEvent.click(screen.getByRole("button", { name: "Parent directory" }));
    await waitFor(() => expect(mocks.listLocalDir).toHaveBeenCalledWith("/home"));

    // Filter local pane
    const localFilter = screen.getByLabelText("Local Filter files…");
    fireEvent.change(localFilter, { target: { value: "beta" } });
    expect(screen.queryByText("alpha.txt")).not.toBeInTheDocument();
    expect(screen.getByText("beta.log")).toBeInTheDocument();
    fireEvent.change(localFilter, { target: { value: "" } });

    // Multi-select two local files with Ctrl+Click and batch upload
    fireEvent.click(screen.getByText("alpha.txt"));
    fireEvent.click(screen.getByText("beta.log"), { ctrlKey: true });
    expect(screen.getByText("2 selected")).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Upload" }));
    });
    expect(mocks.transfer).toHaveBeenCalledTimes(2);
    const upload = { direction: "upload", localDir: "/home", remoteDir: "/" };
    expect(mocks.transfer).toHaveBeenNthCalledWith(1, "s1", { ...upload, name: "alpha.txt", source: { size: 512 } });
    expect(mocks.transfer).toHaveBeenNthCalledWith(2, "s1", { ...upload, name: "beta.log", source: { size: 2048 } });

    // Remote New Folder
    fireEvent.click(screen.getByRole("button", { name: "New folder" }));
    const dialog = screen.getByRole("dialog");
    fireEvent.change(within(dialog).getByRole("textbox"), { target: { value: "releases" } });
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: "Create" }));
    });
    expect(mocks.createRemoteDir).toHaveBeenCalledWith("s1", "/releases");

    // Remote Delete with confirmation
    fireEvent.click(screen.getByText("app.conf"));
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    const confirmDialog = screen.getByRole("dialog");
    await act(async () => {
      fireEvent.click(within(confirmDialog).getByRole("button", { name: "Delete" }));
    });
    expect(mocks.deleteRemoteFile).toHaveBeenCalledWith("s1", "/app.conf");
  });
});
