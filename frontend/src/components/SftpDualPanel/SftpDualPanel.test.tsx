import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { types } from "../../../wailsjs/go/models";
import type { Tab } from "../../types";
import { SftpDualPanel } from "./SftpDualPanel";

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
  uploadFile: vi.fn(() => Promise.resolve()),
  downloadFile: vi.fn(() => Promise.resolve()),
  compress: vi.fn(),
  createRemoteDir: vi.fn(() => Promise.resolve()),
  deleteRemoteFile: vi.fn(() => Promise.resolve()),
}));

vi.mock("../../../wailsjs/go/app/App", () => ({
  LocalHomeDir: mocks.localHomeDir,
  ListLocalDir: mocks.listLocalDir,
  ListRemoteDir: mocks.listRemoteDir,
  UploadFileWithPolicy: mocks.uploadFile,
  DownloadFileWithPolicy: mocks.downloadFile,
  CreateRemoteDir: mocks.createRemoteDir,
  CompressRemoteEntries: mocks.compress,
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
    expect(mocks.uploadFile).toHaveBeenCalledWith("s1", "/home/alice/alpha.txt", "/alpha.txt", false);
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
    expect(mocks.uploadFile).toHaveBeenCalledTimes(2);
    expect(mocks.uploadFile).toHaveBeenNthCalledWith(1, "s1", "/home/alpha.txt", "/alpha.txt", false);
    expect(mocks.uploadFile).toHaveBeenNthCalledWith(2, "s1", "/home/beta.log", "/beta.log", false);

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
