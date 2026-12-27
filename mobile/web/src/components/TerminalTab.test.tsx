// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { MobileWSClient, type SessionInfo, type TerminalFrame } from "../api";

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

async function openTerminal() {
  // Use xterm's real asynchronous parser, without mounting its canvas renderer.
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: vi.fn() });
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  const { Terminal } = await import("@xterm/xterm");
  const opened = vi.spyOn(Terminal.prototype, "open").mockImplementation(() => {});
  const { TerminalTab } = await import("./TerminalTab");
  const session: SessionInfo = {
    id: "a", generation: 2, profileId: "p", name: "Alpha", state: "connected", cols: 80, rows: 24, startedAt: "",
  };
  const ws = new MobileWSClient();
  const send = vi.spyOn(ws, "sendInput").mockReturnValue(true);
  const subscribe = vi.spyOn(ws, "subscribe");
  const ack = vi.spyOn(ws, "acknowledgeOutput");
  const notify = vi.fn();
  const view = (active: SessionInfo) => <TerminalTab session={active} visible online locale="en" wsClient={ws} commands={[]}
    onDisconnect={vi.fn()} onOpenOps={vi.fn()} onOpenFiles={vi.fn()} onAttachTmux={vi.fn()} onRunInTerminal={vi.fn()} notify={notify} />;
  const tree = render(view(session));
  const terminal = opened.mock.contexts[0] as InstanceType<typeof Terminal>;
  const receive = subscribe.mock.calls[0][0];
  return { session, terminal, receive, ack, send, notify, switchTo: (next: SessionInfo) => tree.rerender(view(next)) };
}

it("suppresses xterm replies only while parsing previously acknowledged output", async () => {
  const { session, terminal, receive, ack, send, notify } = await openTerminal();
  const frame: TerminalFrame = {
    sessionId: session.id, subscriptionId: 1, generation: 2, data: "\x1b[6n", startOffset: 0, outputOffset: 4, replay: true,
  };
  receive("terminal:data", frame);
  await waitFor(() => expect(ack).toHaveBeenCalledOnce());
  expect(send).toHaveBeenCalledExactlyOnceWith(session.id, "\x1b[1;1R", session);
  send.mockClear();
  receive("terminal:data", { ...frame, subscriptionId: 2, history: true });
  terminal.input("typed while queued");
  await waitFor(() => expect(ack).toHaveBeenCalledTimes(2));
  expect(send).toHaveBeenCalledExactlyOnceWith(session.id, "typed while queued", session);
  send.mockClear();
  receive("terminal:data", { ...frame, subscriptionId: 2, replay: false, startOffset: 4, outputOffset: 8 });
  await waitFor(() => expect(ack).toHaveBeenCalledTimes(3));
  expect(send).toHaveBeenCalledExactlyOnceWith(session.id, "\x1b[1;1R", session);
  send.mockReturnValueOnce("tooLarge");
  terminal.input("oversized paste");
  expect(notify).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("512 KiB"), "error");
});

it("offers editable manual paste when clipboard reads are denied and waits for explicit confirmation", async () => {
  const { send, session } = await openTerminal();
  vi.stubGlobal("navigator", { clipboard: { readText: vi.fn().mockRejectedValue(new Error("denied")) } });
  fireEvent.click(screen.getByLabelText("Paste"));
  const sheet = within(await screen.findByRole("dialog", { name: "Paste manually" }));
  expect(sheet.getByText(session.name)).toBeTruthy();
  const submit = sheet.getByRole("button", { name: "Send to terminal" });
  expect(submit.hasAttribute("disabled")).toBe(true);
  const text = "  first\nsecond  ";
  fireEvent.change(sheet.getByRole("textbox"), { target: { value: text } });
  expect(send).not.toHaveBeenCalled();
  fireEvent.click(submit);
  expect(send).toHaveBeenCalledExactlyOnceWith(session.id, text, session);
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("clears manual paste on a session switch and ignores late clipboard results after reconnect", async () => {
  const { send, session, switchTo } = await openTerminal();
  vi.stubGlobal("navigator", {});
  fireEvent.click(screen.getByLabelText("Paste"));
  fireEvent.change(await screen.findByRole("textbox"), { target: { value: "first session" } });
  const next = { ...session, id: "b", name: "Beta" };
  switchTo(next);
  expect(screen.queryByRole("dialog")).toBeNull();
  let finish!: (text: string) => void;
  const readText = () => new Promise<string>(resolve => { finish = resolve; });
  vi.stubGlobal("navigator", { clipboard: { readText } });
  fireEvent.click(screen.getByLabelText("Paste"));
  switchTo({ ...next, generation: 3 });
  await act(async () => finish("stale"));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(send).not.toHaveBeenCalled();
});

it("sends a clipboard line directly and still asks before sending multiple lines", async () => {
  const { send, session } = await openTerminal();
  const readText = vi.fn().mockResolvedValueOnce("").mockResolvedValueOnce("first").mockResolvedValueOnce("two\nlines");
  vi.stubGlobal("navigator", { clipboard: { readText } });
  const paste = screen.getByLabelText("Paste");
  await act(async () => fireEvent.click(paste));
  expect(send).not.toHaveBeenCalled();
  await act(async () => fireEvent.click(paste));
  expect(send).toHaveBeenCalledExactlyOnceWith(session.id, "first", session);
  fireEvent.click(paste);
  const sheet = within(await screen.findByRole("dialog", { name: "Paste multiple lines?" }));
  expect(send).toHaveBeenCalledTimes(1);
  fireEvent.click(sheet.getByRole("button", { name: "Paste" }));
  expect(send).toHaveBeenLastCalledWith(session.id, "two\nlines", session);
});
