import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { types } from "../../../wailsjs/go/models";
import type { AppContextMenu } from "../../hooks/useTerminal";
import { SftpPanel } from "./SftpPanel";

const mocks = vi.hoisted(() => ({ extract: vi.fn(), preview: vi.fn(), apply: vi.fn(), rename: vi.fn() }));
vi.mock("../../../wailsjs/go/app/App", () => ({
  RenameRemoteFile: mocks.rename,
  ExtractRemoteArchive: mocks.extract,
  PreviewRemoteArchiveMerge: mocks.preview,
  ApplyRemoteArchiveMerge: mocks.apply,
}));
vi.mock("../../../wailsjs/runtime/runtime", () => ({ EventsOn: () => vi.fn() }));

const setMenu = vi.fn<(menu: AppContextMenu | null) => void>();
const refresh = vi.fn();
const notify = vi.fn();

function panel(id: string) {
  const file = new types.RemoteFile({ name: "release.zip", path: "releases/release.zip", size: 1024, isDir: false });
  return <SftpPanel standalone active={{ type: "ssh", id, profileId: "p1", title: "server", state: "connected" }}
    path="releases" files={[file]} busy={false} locale="en" onNotify={notify} onRefresh={refresh} setCtxMenu={setMenu} />;
}

function extractAction() {
  fireEvent.contextMenu(screen.getByTitle("releases/release.zip"));
  const menu = setMenu.mock.lastCall?.[0];
  const action = menu?.items.find(item => item.label === "Extract to a new folder")?.action;
  if (!action) throw new Error("missing extract action");
  return action;
}

beforeEach(() => { vi.clearAllMocks(); });

it("shows the actual directory when Tab leaves an unsubmitted location", () => {
  render(panel("s1"));
  const address = screen.getByLabelText("Folder path");
  const go = screen.getByRole("button", { name: "Refresh" });
  fireEvent.change(address, { target: { value: "releases/other" } });
  expect(go).toHaveAccessibleName("Go to folder");
  fireEvent.blur(address, { relatedTarget: go });
  expect(address).toHaveValue("releases/other");
  fireEvent.blur(go, { relatedTarget: screen.getByLabelText("Filter files…") });
  expect(address).toHaveValue("releases");
  expect(go).toHaveAccessibleName("Refresh");
  expect(refresh).not.toHaveBeenCalled();
});

it("does not send a late edit refresh to the active server after leaving the file drawer", async () => {
  let finish!: () => void;
  mocks.rename.mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve; }));
  const { unmount } = render(panel("s1"));
  const list = screen.getByRole("grid");
  fireEvent.keyDown(list, { key: "Home" });
  fireEvent.keyDown(list, { key: "F2" });
  const name = within(screen.getByRole("dialog")).getByRole("textbox");
  fireEvent.change(name, { target: { value: "update.zip" } });
  fireEvent.keyDown(name, { key: "Enter" });
  expect(mocks.rename).toHaveBeenCalledOnce();
  unmount();
  render(panel("s2"));
  await act(async () => finish());
  expect(refresh).not.toHaveBeenCalled();
});

it("keeps the edited name in place on failure and submits just once per attempt", async () => {
  let reject!: (reason: Error) => void;
  mocks.rename.mockReturnValueOnce(new Promise((_, fail) => { reject = fail; })).mockResolvedValueOnce(undefined);
  render(panel("s1"));
  const list = screen.getByRole("grid");
  fireEvent.keyDown(list, { key: "End" });
  expect(screen.getByRole("row")).toHaveAttribute("aria-selected", "true");
  fireEvent.keyDown(list, { key: "F2" });
  const dialog = within(screen.getByRole("dialog"));
  const name = dialog.getByRole("textbox");
  expect(name).toHaveValue("release.zip");
  fireEvent.change(name, { target: { value: "updated.zip" } });
  fireEvent.keyDown(name, { key: "Enter", isComposing: true });
  expect(mocks.rename).not.toHaveBeenCalled();
  fireEvent.keyDown(name, { key: "Enter" });
  fireEvent.keyDown(name, { key: "Enter" });
  expect(mocks.rename).toHaveBeenCalledExactlyOnceWith("s1", "releases/release.zip", "releases/updated.zip");
  expect(dialog.getByRole("button", { name: "Cancel" })).toBeDisabled();
  await act(async () => reject(new Error("Already exists")));
  expect(name).toHaveValue("updated.zip");
  expect(name).toHaveAccessibleDescription("Already exists");
  expect(name).toHaveFocus();
  expect(refresh).not.toHaveBeenCalled();
  fireEvent.change(name, { target: { value: "retry.zip" } });
  expect(dialog.queryByRole("alert")).toBeNull();
  await act(async () => fireEvent.click(dialog.getByRole("button", { name: "Rename file" })));
  expect(refresh).toHaveBeenCalledExactlyOnceWith("releases");
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("keeps the extraction error visible and refreshes only after the new folder is published", async () => {
  mocks.extract.mockRejectedValueOnce(new Error("archive could not be read")).mockResolvedValueOnce(undefined);
  render(panel("s1"));
  act(extractAction());
  const dialog = within(screen.getByRole("dialog"));
  expect(dialog.getByRole("textbox")).toHaveValue("release");
  await act(async () => fireEvent.click(dialog.getByRole("button", { name: "Extract" })));
  expect(mocks.extract).toHaveBeenCalledExactlyOnceWith("s1", "releases/release.zip", "releases/release");
  expect(dialog.getByRole("alert")).toHaveTextContent("archive could not be read");
  expect(refresh).not.toHaveBeenCalled();
  expect(notify).not.toHaveBeenCalled();
  fireEvent.change(dialog.getByRole("textbox"), { target: { value: "release copy" } });
  await act(async () => fireEvent.click(dialog.getByRole("button", { name: "Extract" })));
  expect(mocks.extract).toHaveBeenLastCalledWith("s1", "releases/release.zip", "releases/release copy");
  expect(refresh).toHaveBeenCalledExactlyOnceWith("releases");
  expect(notify).toHaveBeenCalledExactlyOnceWith("Extracted release.zip to releases/release copy", "success");
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("ignores an archive menu from the previous terminal even at the same path", () => {
  const { rerender } = render(panel("s1"));
  const extract = extractAction();
  rerender(panel("s2"));
  act(extract);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(mocks.extract).not.toHaveBeenCalled();
});

it("previews the archive's own directory and submits only explicit replacement and rename choices", async () => {
  mocks.preview.mockResolvedValueOnce({ version: "v1", total: 5, conflicts: [
    { path: "etc/app.ini", canReplace: true },
    { path: "etc/old.ini", canReplace: true },
    { path: "docs", canReplace: false },
  ] });
  mocks.apply.mockRejectedValueOnce(new Error("GX_EXTRACT_EXISTS: releases/docs copy"))
    .mockResolvedValueOnce({ written: 4, skipped: 1, failed: 0, errors: [] });
  render(panel("s1"));
  act(extractAction());
  const dialog = within(screen.getByRole("dialog"));
  expect(mocks.preview).not.toHaveBeenCalled();
  fireEvent.change(dialog.getByRole("textbox"), { target: { value: "new-folder" } });
  await act(async () => fireEvent.click(dialog.getByRole("button", { name: "Preview merge here" })));
  expect(mocks.preview).toHaveBeenCalledExactlyOnceWith("s1", "releases/release.zip");
  expect(dialog.getByText("Merge release.zip into releases.")).toBeVisible();
  expect(dialog.getByRole("status")).toHaveTextContent("Archive entries (5) · Conflicts (3)");
  expect(dialog.getAllByRole("combobox").map(select => (select as HTMLSelectElement).value)).toEqual(["skip", "skip", "skip"]);
  const protectedPath = dialog.getByRole("combobox", { name: "docs" });
  expect(within(protectedPath).queryByRole("option", { name: "Replace" })).toBeNull();
  fireEvent.change(dialog.getByRole("combobox", { name: "etc/app.ini" }), { target: { value: "replace" } });
  fireEvent.change(protectedPath, { target: { value: "rename" } });
  const field = dialog.getByRole("textbox", { name: "New name for docs" });
  const submit = dialog.getByRole("button", { name: "Confirm replacement (1)" });
  for (const invalid of ["", "..", "docs", "../copy", "dir\\file"]) {
    fireEvent.change(field, { target: { value: invalid } });
    expect(submit).toBeDisabled();
  }
  expect(mocks.apply).not.toHaveBeenCalled();
  fireEvent.change(field, { target: { value: "docs copy" } });
  await act(async () => fireEvent.click(submit));
  expect(dialog.getByRole("alert")).toHaveTextContent("releases/docs copy already exists");
  expect(refresh).not.toHaveBeenCalled();
  fireEvent.change(field, { target: { value: "docs copy 2" } });
  await act(async () => fireEvent.click(submit));
  expect(mocks.apply).toHaveBeenLastCalledWith("s1", "releases/release.zip", "v1", [
    { path: "etc/app.ini", action: "replace" },
    { path: "etc/old.ini", action: "skip" },
    { path: "docs", action: "rename", name: "docs copy 2" },
  ]);
  expect(mocks.extract).not.toHaveBeenCalled();
  expect(refresh).toHaveBeenCalledExactlyOnceWith("releases");
  expect(notify).toHaveBeenCalledExactlyOnceWith("4 written · 1 skipped · 0 failed", "info");
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("drops all replacement decisions when the archive or its destination changes", async () => {
  const conflicts = [{ path: "app.ini", canReplace: true }];
  mocks.preview.mockRejectedValueOnce(new Error("Unable to read archive"))
    .mockResolvedValueOnce({ version: "initial", total: 2, conflicts })
    .mockResolvedValueOnce({ version: "updated", total: 3, conflicts });
  mocks.apply.mockRejectedValueOnce(new Error("GX_EXTRACT_CHANGED: app.ini"))
    .mockResolvedValueOnce({ written: 2, skipped: 1, failed: 0, errors: [] });
  render(panel("s1"));
  act(extractAction());
  const dialog = within(screen.getByRole("dialog"));
  const click = (name: string) => act(async () => fireEvent.click(dialog.getByRole("button", { name })));
  await click("Preview merge here");
  expect(dialog.getByRole("alert")).toHaveTextContent("Unable to read archive");
  await click("Preview merge here");
  fireEvent.change(dialog.getByRole("combobox"), { target: { value: "replace" } });
  await click("Confirm replacement (1)");
  expect(dialog.getByRole("alert")).toHaveTextContent("Preview the merge again");
  expect(dialog.queryByRole("combobox")).toBeNull();
  expect(refresh).not.toHaveBeenCalled();
  await click("Preview merge here");
  expect(dialog.getByRole("combobox")).toHaveValue("skip");
  await click("Merge");
  expect(mocks.apply).toHaveBeenLastCalledWith("s1", "releases/release.zip", "updated", [{ path: "app.ini", action: "skip" }]);
  expect(refresh).toHaveBeenCalledOnce();
});

it("allows closing during a preview and ignores a late result", async () => {
  let finish!: () => void;
  mocks.preview.mockReturnValueOnce(new Promise(resolve => {
    finish = () => resolve({ version: "old", total: 2, conflicts: [] });
  }));
  render(panel("s1"));
  act(extractAction());
  fireEvent.click(screen.getByRole("button", { name: "Preview merge here" }));
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  act(extractAction());
  await act(async () => finish());
  expect(within(screen.getByRole("dialog")).getByRole("textbox")).toHaveValue("release");
  expect(mocks.apply).not.toHaveBeenCalled();
  expect(refresh).not.toHaveBeenCalled();
});
