// @vitest-environment jsdom
import { StrictMode } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api, MobileApiError, type Profile, type SessionInfo, type TmuxSession } from "./api";
import { App } from "./App";
import { savedFontSize, saveDisplayPreference } from "./displayPreferences";

vi.mock("./components/TerminalTab", () => ({
  TerminalTab: ({ session, onAttachTmux }: { session: SessionInfo; onAttachTmux: (target: TmuxSession) => Promise<void> }) => <>
    <div data-testid="terminal">{session.id}</div>
    <button onClick={() => void onAttachTmux({ key: "123:456:$0", pane: "%0", name: "build", windows: 1, clients: 0 })
      .catch(() => {})}>Attach test session</button>
  </>,
}));

class Socket {
  static current: Socket;
  onmessage?: (event: { data: string }) => void;
  constructor() { Socket.current = this; }
  close() {}
  emit(type: string, data: unknown) { this.onmessage?.({ data: JSON.stringify({ type, data }) }); }
}
const profile: Profile = {
  id: "one", name: "Alpha", host: "one.invalid", username: "ops", port: 22, favorite: false, group: "",
  hasPassword: true, authType: "password", hasPassphrase: false, hasPrivateKey: false,
};
const a: SessionInfo = { id: "a", generation: 1, profileId: "one", name: "Alpha", state: "connected", cols: 80, rows: 24, startedAt: "" };
const b = { ...a, id: "b", profileId: "two", name: "Bravo" };
const original = { ...profile, endpointId: "route-a" };
const connected = { ...a, endpointId: original.endpointId, host: original.host, username: original.username, port: original.port };
const template = { id: "cmd", category: "", name: "Check target", command: "echo {{user}}@{{host}}:{{port}}" };

beforeEach(() => {
  vi.stubGlobal("localStorage", { getItem: () => "en", setItem: vi.fn() });
  vi.stubGlobal("WebSocket", Socket);
  vi.spyOn(api, "listProfiles").mockResolvedValue([profile, { ...profile, id: "two", name: "Bravo", host: "two.invalid" }]);
  vi.spyOn(api, "listCommands").mockResolvedValue([]);
  vi.spyOn(api, "listPrompts").mockResolvedValue([]);
  vi.spyOn(api, "getMetrics").mockRejectedValue(new Error("no sample yet"));
});
afterEach(() => { cleanup(); delete window.AndroidBridge; vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it("restores display choices when the embedded core starts on a new port", async () => {
  vi.spyOn(api, "listSessions").mockResolvedValue([]);
  vi.spyOn(api, "listKnownHosts").mockResolvedValue([]);
  const store = new Map<string, string>();
  window.AndroidBridge = {
    getDisplayPreference: key => store.get(key) ?? null,
    setDisplayPreference: (key, value) => { store.set(key, value); },
  };
  const first = render(<StrictMode><App /></StrictMode>);
  fireEvent.click(await screen.findByText("Settings"));
  fireEvent.click(screen.getByText("Light"));
  fireEvent.click(screen.getByText("中文"));
  saveDisplayPreference("fontSize", "17");
  first.unmount();
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: vi.fn() });
  render(<StrictMode><App /></StrictMode>);
  await screen.findByText("设置");
  expect(document.documentElement.dataset.theme).toBe("light");
  expect(document.documentElement.lang).toBe("zh-CN");
  expect(savedFontSize()).toBe(17);
  store.set("fontSize", "21");
  expect(savedFontSize()).toBe(13);
});

it("dismisses expired prompts by ID and ignores a late prompt list", async () => {
  vi.spyOn(api, "listSessions").mockResolvedValue([]);
  const submit = vi.spyOn(api, "resolvePrompt");
  const first = { id: "first", host: "one.invalid", kind: "hostkey" as const, createdAt: "" };
  const second = { ...first, id: "second", host: "two.invalid" };
  render(<App />);
  await screen.findByLabelText("Connect Alpha");
  await act(async () => {
    Socket.current.emit("mobile:prompt", first);
    Socket.current.emit("mobile:prompt", second);
  });
  expect(within(screen.getByRole("dialog")).getByText(first.host)).toBeTruthy();
  let finish!: () => void;
  vi.mocked(api.listPrompts).mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve([first, second]); }));
  await act(async () => Socket.current.emit("mobile:online", null));
  await act(async () => Socket.current.emit("mobile:prompt-closed", { id: first.id }));
  await act(async () => finish());
  expect(within(screen.getByRole("dialog")).getByText(second.host)).toBeTruthy();
  await act(async () => Socket.current.emit("mobile:prompt-closed", { id: second.id }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(submit).not.toHaveBeenCalled();
});

it("drops prompts that expired offline when another prompt arrives before the reconnect list", async () => {
  vi.spyOn(api, "listSessions").mockResolvedValue([]);
  const expired = { id: "expired", host: "old.invalid", kind: "hostkey" as const, createdAt: "" };
  const current = { ...expired, id: "current", host: "current.invalid" };
  render(<App />);
  await screen.findByLabelText("Connect Alpha");
  await act(async () => Socket.current.emit("mobile:prompt", expired));
  expect(within(screen.getByRole("dialog")).getByText(expired.host)).toBeTruthy();
  await act(async () => Socket.current.emit("mobile:offline", null));
  let finish!: () => void;
  vi.mocked(api.listPrompts).mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve([current]); }));
  await act(async () => {
    Socket.current.emit("mobile:online", null);
    Socket.current.emit("mobile:prompt", current);
    finish();
  });
  expect(within(screen.getByRole("dialog")).getByText(current.host)).toBeTruthy();
  await act(async () => Socket.current.emit("mobile:prompt-closed", { id: current.id }));
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("keeps the disconnect reason reachable after the last live session closes", async () => {
  const sessions = vi.spyOn(api, "listSessions").mockResolvedValue([a]);
  render(<App />);
  fireEvent.click(await screen.findByLabelText("Terminal Alpha"));
  await screen.findByTestId("terminal");
  sessions.mockResolvedValue([]);
  const ended = { ...a, state: "disconnected", endedAt: new Date().toISOString(), error: "lost connection" };
  await act(async () => Socket.current.emit("terminal:disconnected", ended));
  expect(screen.queryByTestId("terminal")).toBeNull();
  await act(async () => Socket.current.emit("terminal:recent", [ended]));
  fireEvent.click(screen.getByLabelText("Switch session"));
  const picker = within(screen.getByRole("dialog"));
  expect(picker.getAllByText("lost connection")).toHaveLength(1);
  expect(picker.getByText(/Alpha ·/)).toBeTruthy();
});

it("never redirects an exited exec terminal to its connected parent", async () => {
  const child = { ...a, id: "exec-child", name: "web · exec" };
  const sessions = vi.spyOn(api, "listSessions").mockResolvedValue([child, a]);
  render(<StrictMode><App /></StrictMode>);
  await screen.findByLabelText("Terminal Alpha");
  fireEvent.click(screen.getByLabelText("Switch session"));
  fireEvent.click(screen.getByText(child.name));
  expect((await screen.findByTestId("terminal")).textContent).toBe(child.id);
  sessions.mockResolvedValue([a]);
  await act(async () => Socket.current.emit("terminal:disconnected", child));
  expect(screen.queryByTestId("terminal")).toBeNull();
  expect(screen.getByRole("heading", { name: "Choose session" })).toBeTruthy();
  fireEvent.click(screen.getByLabelText("Switch session"));
  fireEvent.click(screen.getByText(a.name));
  expect((await screen.findByTestId("terminal")).textContent).toBe(a.id);
});

it("does not revive a tmux child that exited before the attach response", async () => {
  const child = { ...connected, id: "exec-tmux", name: "tmux · build", attachedKind: "tmux" };
  vi.spyOn(api, "listSessions").mockResolvedValue([connected]);
  vi.mocked(api.listProfiles).mockResolvedValue([original]);
  let finish!: (session: SessionInfo) => void;
  const attach = vi.spyOn(api, "attachTmux").mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  render(<App />);
  fireEvent.click(await screen.findByLabelText("Terminal Alpha"));
  fireEvent.click(await screen.findByText("Attach test session"));
  expect(attach.mock.calls[0][0]).toBe(connected);
  await act(async () => Socket.current.emit("terminal:disconnected", child));
  await act(async () => finish(child));
  expect(screen.getByTestId("terminal").textContent).toBe(connected.id);
  fireEvent.click(screen.getByLabelText("Switch session"));
  expect(screen.queryByText(child.name)).toBeNull();
});

it("a late connection cannot switch an explicitly selected terminal", async () => {
  const sessions = vi.spyOn(api, "listSessions").mockResolvedValue([b]);
  let finish!: (session: SessionInfo) => void;
  vi.spyOn(api, "connect").mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  render(<StrictMode><App /></StrictMode>);
  fireEvent.click(await screen.findByLabelText("Connect Alpha"));
  fireEvent.click(screen.getByLabelText("Switch session"));
  fireEvent.click(screen.getByRole("dialog").querySelector(".list-row")!);
  expect((await screen.findByTestId("terminal")).textContent).toBe(b.id);
  sessions.mockResolvedValue([a, b]);
  await act(async () => finish(a));
  await waitFor(() => expect(screen.getByTestId("terminal").textContent).toBe(b.id));
});

it("keeps the old endpoint visible and uses it for commands after editing an online host", async () => {
  vi.spyOn(api, "listSessions").mockResolvedValue([connected]);
  vi.mocked(api.listProfiles).mockResolvedValue([original]);
  vi.mocked(api.listCommands).mockResolvedValue([template]);
  const connect = vi.spyOn(api, "connect");
  const write = vi.spyOn(api, "writeSession").mockResolvedValue({ ok: true });
  vi.spyOn(api, "updateProfile").mockImplementation(async (_, payload) => {
    const edited = { ...original, ...payload, endpointId: "route-b" };
    vi.mocked(api.listProfiles).mockResolvedValue([edited]);
    return edited;
  });
  render(<App />);
  fireEvent.click(await screen.findByLabelText("Edit Host Alpha"));
  fireEvent.change(screen.getByLabelText("Host / IP"), { target: { value: "new.invalid" } });
  fireEvent.click(screen.getByText("Save"));
  fireEvent.click(await screen.findByLabelText("Connect Alpha"));
  expect(screen.queryByLabelText("Ops Alpha")).toBeNull();
  expect(screen.getByRole("alert").textContent).toContain("Disconnect the old terminal");
  expect(screen.queryByTestId("terminal")).toBeNull();
  expect(connect).not.toHaveBeenCalled();
  fireEvent.click(screen.getByLabelText("Switch session"));
  fireEvent.click(within(screen.getByRole("dialog")).getByText("ops@one.invalid:22"));
  expect((await screen.findByTestId("terminal")).textContent).toBe("a");
  fireEvent.click(screen.getByText("Ops"));
  fireEvent.click(screen.getByText("Commands"));
  fireEvent.click(screen.getByText("Check target"));
  const preview = screen.getByRole("dialog");
  expect(preview.textContent).toContain("Target · Alpha · ops@one.invalid:22");
  expect(preview.textContent).toContain("echo ops@one.invalid:22");
  expect(preview.textContent).not.toContain("new.invalid");
  await act(async () => fireEvent.click(screen.getByText("Run")));
  expect(write).toHaveBeenCalledExactlyOnceWith("a", "echo ops@one.invalid:22\r", {
    generation: 1, endpointId: "route-a", profileEndpointId: "route-b", production: false,
  });
});

it("requests the selected endpoint and refreshes stale profiles after a connect conflict", async () => {
  vi.spyOn(api, "listSessions").mockResolvedValue([]);
  vi.mocked(api.listProfiles).mockResolvedValue([original]);
  const connect = vi.spyOn(api, "connect").mockRejectedValue(new MobileApiError(409, "target changed"));
  render(<App />);
  const button = await screen.findByLabelText("Connect Alpha");
  vi.mocked(api.listProfiles).mockResolvedValue([{ ...original, host: "new.invalid", endpointId: "route-b" }]);
  fireEvent.click(button);
  await screen.findByText("ops@new.invalid");
  expect(connect).toHaveBeenCalledWith(expect.objectContaining({ profileId: "one", endpointId: "route-a" }));
  expect(screen.queryByTestId("terminal")).toBeNull();
});

it("invalidates an open command preview when the production tag changes", async () => {
  vi.spyOn(api, "listSessions").mockResolvedValue([connected]);
  vi.mocked(api.listProfiles).mockResolvedValue([original]);
  vi.mocked(api.listCommands).mockResolvedValue([{ ...template, command: "systemctl stop example" }]);
  const write = vi.spyOn(api, "writeSession").mockRejectedValue(new MobileApiError(409, "changed"));
  render(<App />);
  fireEvent.click(await screen.findByLabelText("Ops Alpha"));
  fireEvent.click(screen.getByText("Commands"));
  fireEvent.click(screen.getByText("Check target"));
  vi.mocked(api.listProfiles).mockResolvedValue([{ ...original, color: "red" }]);
  fireEvent.click(screen.getByText("Run"));
  expect((await screen.findByRole("alert")).textContent).toContain("Preview the command again");
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Run" }).disabled).toBe(true);
  fireEvent.click(screen.getByText("Cancel"));
  fireEvent.click(screen.getByText("Check target"));
  expect(screen.getByRole("heading", { name: "Production Host Confirmation" })).toBeTruthy();
  expect(write).toHaveBeenCalledTimes(1);
});

it("uses a quick connection's own endpoint and drops a preview on reconnect", async () => {
  const quick = { ...connected, id: "quick-a", profileId: "temp", name: "Quick" };
  const sessions = vi.spyOn(api, "listSessions").mockResolvedValue([quick]);
  vi.mocked(api.listCommands).mockResolvedValue([template]);
  const write = vi.spyOn(api, "writeSession").mockResolvedValue({ ok: true });
  render(<App />);
  await screen.findByLabelText("Connect Alpha");
  fireEvent.click(screen.getByText("Ops"));
  fireEvent.click(screen.getByText("Commands"));
  fireEvent.click(screen.getByText("Check target"));
  expect(screen.getByRole("dialog").textContent).toContain("echo ops@one.invalid:22");
  const next = { ...quick, generation: 2 };
  sessions.mockResolvedValue([next]);
  await act(async () => Socket.current.emit("terminal:connected", next));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(write).not.toHaveBeenCalled();
  fireEvent.click(screen.getByLabelText("Switch session"));
  fireEvent.click(within(screen.getByRole("dialog")).getByText("Quick"));
  fireEvent.click(screen.getByText("Commands"));
  fireEvent.click(screen.getByText("Check target"));
  await act(async () => fireEvent.click(screen.getByText("Run")));
  expect(write).toHaveBeenCalledExactlyOnceWith("quick-a", "echo ops@one.invalid:22\r", {
    generation: 2, endpointId: "route-a", profileEndpointId: "", production: false,
  });
});
