// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { api, MobileApiError, SessionEndedError, type SessionInfo, type TmuxPreview } from "../api";
import { t } from "../i18n";
import { TmuxSheet } from "./TmuxSheet";

const host: SessionInfo = {
  id: "parent", profileId: "db", endpointId: "route", generation: 1, state: "connected",
  name: "Database", host: "db.invalid", username: "ops", port: 22, rows: 24, cols: 80, startedAt: "",
};
const item = { key: "123:456:$9", name: "Nightly build", clients: 1, windows: 2, pane: "%5" };
const open = (onAttach = vi.fn()) => render(<TmuxSheet locale="en" host={host} onClose={vi.fn()} onAttach={onAttach} />);
const topSheet = () => within(screen.getAllByRole("dialog").slice(-1)[0]);

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it("reads the active pane as plain text, refreshes, and attaches only after a separate confirmation", async () => {
  const request = vi.fn().mockImplementation(async (url: string) => new Response(JSON.stringify(
    url.endsWith("/list") ? [item] : { session: item, output: "<b>step 1</b>" }
  )));
  vi.stubGlobal("fetch", request);
  const attach = vi.fn().mockResolvedValue(undefined);
  open(attach);
  fireEvent.click(await screen.findByText("Nightly build"));
  expect((await screen.findByText("<b>step 1</b>")).tagName).toBe("PRE");
  expect(topSheet().getByText(/Windows 2 · Attached clients 1/)).toBeTruthy();
  expect(topSheet().getByText("ops@db.invalid:22")).toBeTruthy();
  expect(request.mock.calls.map(([url]) => url)).toEqual(["/api/sessions/parent/tmux/list", "/api/sessions/parent/tmux/preview"]);
  expect(JSON.parse(request.mock.calls[1][1].body)).toEqual({ key: item.key, generation: 1, endpointId: "route" });

  const next = { ...item, pane: "%6" };
  request.mockResolvedValueOnce(new Response(JSON.stringify({ session: next, output: "step 2" })));
  fireEvent.click(topSheet().getByLabelText("Refresh"));
  await screen.findByText("step 2");
  expect(screen.queryByText("<b>step 1</b>")).toBeNull();
  fireEvent.click(topSheet().getByText("Attach to session"));
  expect(attach).not.toHaveBeenCalled();
  fireEvent.click(topSheet().getByText("Cancel"));
  expect(attach).not.toHaveBeenCalled();
  fireEvent.click(topSheet().getByText("Attach to session"));
  await act(async () => fireEvent.click(topSheet().getByText("Attach to session")));
  expect(attach).toHaveBeenCalledExactlyOnceWith(next);
  expect(request).toHaveBeenCalledTimes(3);
});

it.each(["en", "zh-CN"] as const)("reports an early exit in the %s attach form and hides unknown errors", async locale => {
  vi.spyOn(api, "listTmux").mockResolvedValue([item]);
  vi.spyOn(api, "previewTmux").mockResolvedValue({ session: item, output: "step 1" });
  const attach = vi.fn().mockRejectedValueOnce(new SessionEndedError(t(locale, "sessionEnded")))
    .mockRejectedValueOnce(new Error("unexpected remote details"));
  render(<TmuxSheet locale={locale} host={host} onClose={vi.fn()} onAttach={attach} />);
  fireEvent.click(await screen.findByText(item.name));
  const action = t(locale, "tmuxAttach");
  fireEvent.click(await screen.findByText(action));
  fireEvent.click(topSheet().getByText(action));
  expect((await topSheet().findByRole("alert")).textContent).toBe(t(locale, "sessionEnded"));
  fireEvent.click(topSheet().getByText(action));
  expect((await topSheet().findByRole("alert")).textContent).toBe(t(locale, "tmuxFailed"));
});

it("aborts a pending preview on reconnect and ignores a late pane from the previous transport", async () => {
  vi.spyOn(api, "listTmux").mockResolvedValueOnce([item]).mockResolvedValue([]);
  let finish!: (preview: TmuxPreview) => void;
  const read = vi.spyOn(api, "previewTmux").mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  const tree = open();
  fireEvent.click(await screen.findByText(item.name));
  const signal = read.mock.calls[0][2];
  tree.rerender(<TmuxSheet host={{ ...host, generation: 2 }} locale="en" onClose={vi.fn()} onAttach={vi.fn()} />);
  expect(signal.aborted).toBe(true);
  await act(async () => finish({ session: item, output: "stale" }));
  await screen.findByText(/No sessions/);
  expect(screen.queryByText("stale")).toBeNull();
  expect(screen.queryByText("Attach to session")).toBeNull();
});

it("handles Android Back one dialog at a time without closing the session picker", async () => {
  vi.spyOn(api, "listTmux").mockResolvedValue([item]);
  vi.spyOn(api, "previewTmux").mockResolvedValue({ session: item, output: "step 1" });
  const close = vi.fn();
  const attach = vi.fn();
  render(<TmuxSheet locale="en" host={host} onClose={close} onAttach={attach} />);
  fireEvent.click(await screen.findByText(item.name));
  fireEvent.click(await screen.findByText("Attach to session"));
  const back = () => fireEvent(screen.getAllByRole("dialog").slice(-1)[0], new Event("cancel", { cancelable: true }));
  back();
  expect(screen.getByText("step 1")).toBeTruthy();
  back();
  expect(screen.getAllByRole("dialog")).toHaveLength(1);
  expect(screen.getByText(item.name)).toBeTruthy();
  expect(close).not.toHaveBeenCalled();
  expect(attach).not.toHaveBeenCalled();
});

it("drops the old snapshot and attachment button when a refresh detects a restarted server", async () => {
  vi.spyOn(api, "listTmux").mockResolvedValue([item]);
  vi.spyOn(api, "previewTmux").mockResolvedValueOnce({ session: item, output: "old contents" })
    .mockRejectedValueOnce(new MobileApiError(409, "tmuxTargetChanged"));
  open();
  fireEvent.click(await screen.findByText(item.name));
  await screen.findByText("old contents");
  fireEvent.click(topSheet().getByLabelText("Refresh"));
  expect((await screen.findByRole("alert")).textContent).toContain("Refresh and preview again");
  expect(screen.queryByText("old contents")).toBeNull();
  expect(screen.queryByText("Attach to session")).toBeNull();
});
