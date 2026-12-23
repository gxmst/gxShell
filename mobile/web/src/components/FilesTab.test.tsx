// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, MobileApiError, type RemoteFile, type SessionInfo } from "../api";
import { FilesTab } from "./FilesTab";

const a: SessionInfo = { id: "a", generation: 1, profileId: "first", name: "Alpha", state: "connected", cols: 80, rows: 24, startedAt: "" };
const b: SessionInfo = { ...a, id: "b", profileId: "second", name: "Bravo" };
const file: RemoteFile = { name: "notes", path: "/notes", isDir: false, isLink: false, size: 5, modTime: "", mode: "", permissions: "" };
const original = { path: "/notes", version: "v1", content: "one\r\ntwo\r\n", size: 10, binary: false };
const props = { locale: "en" as const, visible: true, onRunInTerminal: vi.fn(), onGoHosts: vi.fn(), notify: vi.fn() };
const view = (session?: SessionInfo) => <FilesTab {...props} activeSession={session} />;

beforeEach(() => {
  vi.spyOn(api, "sftpList").mockResolvedValue({ path: "/", files: [file] });
  vi.spyOn(api, "sftpRead").mockResolvedValue(original);
  vi.spyOn(api, "sftpWrite").mockResolvedValue({ version: "v2", ok: true });
  vi.spyOn(api, "sftpDelete").mockResolvedValue({ deleted: true });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

async function edit() {
  fireEvent.click(await screen.findByText("notes"));
  const area = await screen.findByRole<HTMLTextAreaElement>("textbox", { name: "Edit file" });
  fireEvent.change(area, { target: { value: "one\nnew\n" } });
  return area;
}

describe("mobile remote edits", () => {
  it("keeps the original owner after a disconnect, a switch and a new generation", async () => {
    const { rerender } = render(view(a));
    const area = await edit();
    for (const next of [undefined, b, { ...a, generation: 2 }]) {
      rerender(view(next));
      expect(area.value).toBe("one\nnew\n");
      const save = screen.getByRole<HTMLButtonElement>("button", { name: "Save" });
      expect(save.disabled).toBe(true);
      fireEvent.click(save);
    }
    expect(api.sftpWrite).not.toHaveBeenCalled();
    expect(api.sftpDelete).not.toHaveBeenCalled();
    rerender(view(a));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await screen.findByText("notes");
    expect(api.sftpWrite).toHaveBeenCalledExactlyOnceWith("a", "/notes", "one\r\nnew\r\n", true, "v1");
  });

  it("discards late reads and removes a pending delete when the target changes", async () => {
    let finish!: (value: typeof original) => void;
    vi.mocked(api.sftpRead).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const { rerender } = render(view(a));
    fireEvent.click(await screen.findByText("notes"));
    rerender(view(b));
    await act(async () => finish(original));
    expect(screen.queryByLabelText("Edit file")).toBeNull();
    fireEvent.click(await screen.findByLabelText("File actions notes"));
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(screen.getByRole("dialog").textContent).toContain("Bravo");
    rerender(view(a));
    await screen.findByText("notes");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(api.sftpDelete).not.toHaveBeenCalled();
    expect(api.sftpWrite).not.toHaveBeenCalled();
  });

  it("does not publish a stale directory after switching hosts", async () => {
    let finish!: (value: { path: string; files: RemoteFile[] }) => void;
    vi.mocked(api.sftpList).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const { rerender } = render(view(a));
    rerender(view(b));
    await screen.findByText("notes");
    await act(async () => finish({ path: "/alpha", files: [{ ...file, name: "old host" }] }));
    expect(screen.queryByText("old host")).toBeNull();
    expect(api.sftpDelete).not.toHaveBeenCalled();
  });

  it("keeps the draft and prevents repeated overwrites after a version conflict", async () => {
    vi.mocked(api.sftpWrite).mockRejectedValueOnce(new MobileApiError(409, "changed"));
    render(view(a));
    const area = await edit();
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await screen.findByRole("alert");
    expect(area.value).toBe("one\nnew\n");
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Save" }).disabled).toBe(true);
    window.dispatchEvent(new Event("gx-back", { cancelable: true }));
    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
    expect(area.value).toBe("one\nnew\n");
  });

  it("keeps binary or non-UTF-8 data out of the editor", async () => {
    vi.mocked(api.sftpRead).mockResolvedValue({ ...original, content: "", binary: true });
    render(view(a));
    fireEvent.click(await screen.findByText("notes"));
    expect((await screen.findByRole("dialog")).textContent).toContain("UTF-8");
    expect(screen.queryByLabelText("Edit file")).toBeNull();
    expect(api.sftpWrite).not.toHaveBeenCalled();
  });
});
