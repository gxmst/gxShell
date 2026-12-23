// @vitest-environment jsdom
import { StrictMode } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api, type Profile, type SessionInfo } from "./api";
import { App } from "./App";

vi.mock("./components/TerminalTab", () => ({
  TerminalTab: ({ session }: { session: SessionInfo }) => <div data-testid="terminal">{session.id}</div>,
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

beforeEach(() => {
  vi.stubGlobal("localStorage", { getItem: () => "en", setItem: vi.fn() });
  vi.stubGlobal("WebSocket", Socket);
  vi.spyOn(api, "listProfiles").mockResolvedValue([profile, { ...profile, id: "two", name: "Bravo", host: "two.invalid" }]);
  vi.spyOn(api, "listCommands").mockResolvedValue([]);
  vi.spyOn(api, "listPrompts").mockResolvedValue([]);
  vi.spyOn(api, "getMetrics").mockRejectedValue(new Error("no sample yet"));
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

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
