import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TransferModal } from "./TransferModal";

const appMocks = vi.hoisted(() => ({
  localHomeDir: vi.fn(),
  listLocalDir: vi.fn(),
  listRemoteDir: vi.fn(),
  uploadFile: vi.fn(),
  downloadFile: vi.fn(),
}));

vi.mock("../../../wailsjs/go/app/App", () => ({
  CancelTransfer: vi.fn(),
  PauseTransfer: vi.fn(),
  ResumeTransfer: vi.fn(),
  LocalHomeDir: appMocks.localHomeDir,
  ListLocalDir: appMocks.listLocalDir,
  ListRemoteDir: appMocks.listRemoteDir,
  UploadFileWithPolicy: appMocks.uploadFile,
  DownloadFileWithPolicy: appMocks.downloadFile,
}));

describe("TransferModal conflict context", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    appMocks.localHomeDir.mockResolvedValue("C:/local");
    appMocks.listLocalDir.mockResolvedValue([
      { name: "same.txt", path: "C:/local/same.txt", size: 5, isDir: false },
    ]);
    appMocks.listRemoteDir.mockResolvedValue([
      { name: "same.txt", path: "/same.txt", size: 3, mode: "-rw-r--r--", modTime: "", isDir: false },
    ]);
    appMocks.uploadFile.mockReset();
    appMocks.downloadFile.mockReset();
  });

  it("uses the current folder, rejects draft destinations and checks conflicts outside the filter", async () => {
    const changed = vi.fn();
    render(<TransferModal active={{ id: "s1" }} locale="en" initialRemotePath="/srv/site" onRemoteChange={changed} onClose={vi.fn()} />);
    const remote = screen.getByRole("listbox", { name: "Remote" });
    const local = screen.getByRole("listbox", { name: "Local" });
    await within(remote).findByRole("option", { name: "same.txt" });
    expect(appMocks.listRemoteDir).toHaveBeenCalledExactlyOnceWith("s1", "/srv/site");
    fireEvent.click(await within(local).findByRole("option", { name: "same.txt" }));
    const upload = screen.getByRole("button", { name: "Upload" });
    const path = screen.getByDisplayValue("/srv/site");
    fireEvent.change(path, { target: { value: "/other" } });
    expect(upload).toBeDisabled();
    fireEvent.keyDown(path, { key: "Escape" });
    expect(path).toHaveValue("/srv/site");
    fireEvent.change(screen.getByLabelText("Remote Filter files…"), { target: { value: "hidden" } });
    expect(within(remote).queryByRole("option")).toBeNull();
    fireEvent.click(upload);
    expect(appMocks.uploadFile).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole("button", { name: "Overwrite all" }));
    await waitFor(() => expect(changed).toHaveBeenCalledOnce());
    expect(appMocks.uploadFile).toHaveBeenCalledExactlyOnceWith("s1", "C:/local/same.txt", "/srv/site/same.txt", true);
  });

  it("cannot apply session A's overwrite confirmation after switching to session B", async () => {
    const { rerender } = render(
      <TransferModal active={{ id: "session-a" }} locale="en" onClose={vi.fn()} />,
    );

    const local = screen.getByRole("listbox", { name: "Local" });
    const remote = screen.getByRole("listbox", { name: "Remote" });
    await within(remote).findByRole("option", { name: "same.txt" });
    fireEvent.click(await within(local).findByRole("option", { name: "same.txt" }));
    fireEvent.click(screen.getByTitle("Upload"));

    const staleOverwrite = await screen.findByRole("button", { name: "Overwrite all" });
    expect(appMocks.uploadFile).not.toHaveBeenCalled();

    rerender(
      <TransferModal active={{ id: "session-b" }} locale="en" onClose={vi.fn()} />,
    );

    await waitFor(() => {
      expect(screen.queryByRole("button", { name: "Overwrite all" })).not.toBeInTheDocument();
    });

    // Keep a reference to the button from session A and try to dispatch the old
    // action after the rerender. Neither session may receive that stale intent.
    fireEvent.click(staleOverwrite);
    expect(appMocks.uploadFile).not.toHaveBeenCalled();
    expect(appMocks.downloadFile).not.toHaveBeenCalled();
  });
});
