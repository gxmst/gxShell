import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  ExecuteRunbookStep, ReadRunbookDocument, ReviewRunbookStep, SearchRunbookReport,
  type RunbookResult, type RunbookReport,
} from "../../../wailsjs/go/app/App";
import { types } from "../../../wailsjs/go/models";
import type { Tab } from "../../types";
import RunbookDialog from "./RunbookDialog";

vi.mock("../../../wailsjs/go/app/App", () => ({
  SearchRunbookReport: vi.fn(), ReadRunbookDocument: vi.fn(), ExecuteRunbookStep: vi.fn(), ReviewRunbookStep: vi.fn(),
}));
vi.mock("../../../wailsjs/runtime/runtime", () => ({ EventsOn: vi.fn() }));

const source = { rootId: "root-2", relPath: "ops.md", revision: "revision-1" };
const report: RunbookReport = {
  matches: [{ ...source, path: "ops.md", fileName: "ops.md", startLine: 8, endLine: 14, score: 8, excerpt: "10: uptime" }],
  rootCount: 3, scannedFiles: 500, skippedRoots: ["root-3"], truncated: true, omittedHits: 5, readErrors: 1,
};
const doc = {
  excerpt: { path: "ops.md", fileName: "ops.md", startLine: 1, endLine: 40, totalLines: 80, content: "10: uptime" },
  steps: [{ name: "Health", command: "uptime", startLine: 10, endLine: 10 }],
};
const tab: Tab = { id: "a", title: "DB", displayTitle: "DB · 1", profileId: "p", host: "db.test", username: "ops", port: 22,
  endpointId: "route", connectionGeneration: 2, state: "connected" };
const props = {
  launch: { query: "health", sessionId: "a" }, locale: "en", onClose: vi.fn(), onJump: vi.fn(),
  tabs: [tab, { ...tab, id: "b", displayTitle: "DB · 2" }, { ...tab, id: "exec-c" }, { ...tab, id: "l", local: true }],
  profiles: [new types.Profile({ id: "p", host: "db.test", username: "ops", endpointId: "route" })],
};
const entry = new types.ChangeAuditEntry({
  id: "audit-1", sessionId: "b", hostLabel: "DB", target: "Health", timestamp: "2026-12-27T00:00:00Z",
  outcome: "failed", runbook: { ...source, mode: "exec", startLine: 10, endLine: 10, exitCode: 7 },
});
const receipt: RunbookResult = { entry, output: "missing package", truncated: true, auditSaved: true };
const approve = () => screen.getByRole("button", { name: /Review and approve/ });
const selectStep = async () => {
  fireEvent.click(await screen.findByRole("button", { name: /ops.md/ }));
  fireEvent.change(await screen.findByRole("combobox", { name: "Named step" }), { target: { value: "10" } });
};

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(SearchRunbookReport).mockResolvedValue(report);
  vi.mocked(ReadRunbookDocument).mockResolvedValue(doc);
  vi.mocked(ExecuteRunbookStep).mockResolvedValue(receipt);
});

describe("local runbook workflow", () => {
  it("locates the submitted search and selected command without changing the source, then restores match focus", async () => {
    const content = "8:   Health check\n9: \n10: uptime";
    vi.mocked(SearchRunbookReport).mockResolvedValue({ ...report, matches: [
      { ...report.matches[0], relPath: "other.md" }, { ...report.matches[0], excerpt: content },
    ] });
    vi.mocked(ReadRunbookDocument).mockResolvedValue({ ...doc, excerpt: { ...doc.excerpt, content } });
    render(<RunbookDialog {...props} />);
    const result = await screen.findByRole("button", { name: /ops.md/ });
    expect(result.querySelector("mark")).toHaveTextContent("8: Health check");
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "another query" } });
    fireEvent.click(result);
    const back = screen.getByRole("button", { name: "Back to matches" });
    expect(back).toHaveFocus();
    const step = await screen.findByRole("combobox", { name: "Named step" });
    expect(screen.getByText("8: Health check").tagName).toBe("MARK");
    fireEvent.change(step, { target: { value: "10" } });
    const line = screen.getByText("10: uptime");
    expect(line.tagName).toBe("MARK");
    expect(line.closest("pre")?.textContent).toBe(content);
    fireEvent.click(back);
    expect(screen.getByRole("button", { name: /ops.md/ })).toHaveFocus();
    expect(SearchRunbookReport).toHaveBeenCalledTimes(1);
    expect(ExecuteRunbookStep).not.toHaveBeenCalled();
  });

  it("keeps the chosen SSH target for another step and requires a new selection after a reconnect", async () => {
    const view = render(<RunbookDialog {...props} />);
    await selectStep();
    fireEvent.change(screen.getByRole("combobox", { name: "Run target" }), { target: { value: "b" } });
    fireEvent.click(approve());
    fireEvent.click(await screen.findByRole("button", { name: "Choose another step" }));
    expect(await screen.findByRole("combobox", { name: "Run target" })).toHaveValue("b");
    expect(screen.getByRole("combobox", { name: "Named step" })).toHaveValue("0");
    fireEvent.click(screen.getByRole("button", { name: "Back to matches" }));
    const tabs = props.tabs.map(item => item.id === "b" ? { ...item, connectionGeneration: 3 } : item);
    view.rerender(<RunbookDialog {...props} tabs={tabs} />);
    await selectStep();
    expect(screen.getByRole("combobox", { name: "Run target" })).toHaveValue("");
    expect(approve()).toBeDisabled();
    expect(ExecuteRunbookStep).toHaveBeenCalledTimes(1);
  });

  it("shows incomplete coverage, sends only a versioned line to one SSH target, and preserves a failed exit after review", async () => {
    render(<RunbookDialog {...props} />);
    expect(await screen.findByText(/Search incomplete/)).toBeInTheDocument();
    expect(screen.getByText(/root-3/)).toBeInTheDocument();
    expect(screen.getByText(/5 more matches/)).toBeInTheDocument();
    await selectStep();
    expect(ReadRunbookDocument).toHaveBeenCalledWith(source, 1);
    expect(screen.getByText("uptime")).toBeInTheDocument();
    expect(ExecuteRunbookStep).not.toHaveBeenCalled();
    expect(screen.getAllByRole("option", { name: /DB/ })).toHaveLength(2);
    fireEvent.change(screen.getByRole("combobox", { name: "Run target" }), { target: { value: "b" } });
    fireEvent.click(approve());
    expect(await screen.findByText("Failed · Exit code 7")).toBeInTheDocument();
    expect(ExecuteRunbookStep).toHaveBeenCalledWith({ source, startLine: 10, sessionId: "b", mode: "exec",
      target: { endpointId: "route", profileEndpointId: "route", generation: 2, production: false } });
    expect(screen.getByText(receipt.output)).toBeInTheDocument();
    expect(screen.getByText(/Output was truncated/)).toBeInTheDocument();
    vi.mocked(ReviewRunbookStep).mockResolvedValue({ ...entry, runbook: { ...entry.runbook!, review: "needs_attention", note: "check again" } });
    fireEvent.click(screen.getByRole("button", { name: "Needs attention" }));
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "check again" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText(/Review saved/)).toBeInTheDocument();
    expect(ReviewRunbookStep).toHaveBeenCalledWith("audit-1", "needs_attention", "check again");
    expect(screen.getByText("Failed · Exit code 7")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Go to terminal" }));
    expect(props.onJump).toHaveBeenCalledWith("b");
  });

  it("invalidates a stale route and requires a fresh production acknowledgement for a mode switch", async () => {
    const view = render(<RunbookDialog {...props} />);
    await selectStep();
    const profiles = [new types.Profile({ ...props.profiles[0], color: "red" })];
    view.rerender(<RunbookDialog {...props} profiles={profiles} />);
    expect(screen.getAllByRole("option", { name: /PROD · DB/ })).toHaveLength(2);
    expect(approve()).toBeDisabled();
    expect(screen.getByRole("alert")).toHaveTextContent("production flag changed");
    fireEvent.change(screen.getByRole("combobox", { name: "Run target" }), { target: { value: "a" } });
    expect(approve()).toBeDisabled();
    fireEvent.click(screen.getByRole("checkbox"));
    expect(approve()).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "Send to terminal" }));
    expect(approve()).toBeDisabled();
    fireEvent.click(screen.getByRole("checkbox"));
    vi.mocked(ExecuteRunbookStep).mockResolvedValue({ ...receipt, output: "", auditSaved: false, entry: {
      ...entry, sessionId: "a", outcome: "queued", runbook: { ...entry.runbook!, mode: "terminal", exitCode: undefined },
    } });
    fireEvent.click(approve());
    expect(await screen.findByText(/Queued · check/)).toBeInTheDocument();
    expect(screen.queryByText(/Exit code/)).toBeNull();
    expect(screen.getByRole("alert")).toHaveTextContent("Could not save");
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    expect(ExecuteRunbookStep).toHaveBeenCalledWith(expect.objectContaining({ sessionId: "a", mode: "terminal", target: expect.objectContaining({ production: true }) }));
  });

  it("clears the terminal input warning when switching to a separate channel", async () => {
    vi.mocked(ExecuteRunbookStep).mockRejectedValueOnce(new Error("Tabs in this step can trigger shell completion."));
    render(<RunbookDialog {...props} />);
    await selectStep();
    fireEvent.click(screen.getByRole("button", { name: "Send to terminal" }));
    fireEvent.click(approve());
    expect(await screen.findByRole("alert")).toHaveTextContent("shell completion");
    fireEvent.click(screen.getByRole("button", { name: "Collect exit status" }));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(ExecuteRunbookStep).toHaveBeenCalledTimes(1);
  });

  it("keeps inspection steps bound to the original terminal and blocks repeated submissions", async () => {
    let finish!: (result: RunbookResult) => void;
    vi.mocked(ExecuteRunbookStep).mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    const launch = { ...props.launch, inspectionId: "diagnosis-1" };
    const view = render(<RunbookDialog {...props} launch={launch} />);
    await selectStep();
    expect(screen.getAllByRole("option", { name: /DB/ })).toHaveLength(1);
    const button = approve();
    fireEvent.click(button);
    fireEvent.click(button);
    expect(ExecuteRunbookStep).toHaveBeenCalledTimes(1);
    expect(ExecuteRunbookStep).toHaveBeenCalledWith(expect.objectContaining({ inspectionId: "diagnosis-1", sessionId: "a" }));
    expect(screen.getByRole("button", { name: "Close" })).toBeDisabled();
    view.rerender(<RunbookDialog {...props} tabs={props.tabs.slice(1)} launch={launch} />);
    await act(async () => finish({ ...receipt, entry: { ...entry, sessionId: "a", outcome: "unverified",
      runbook: { ...entry.runbook!, exitCode: undefined, inspectionId: "diagnosis-1" } } }));
    expect(screen.getByText(/Exit status unknown/)).toBeInTheDocument();
    expect(screen.queryByText("Go to terminal")).toBeNull();
    fireEvent.click(screen.getByText("Choose another step"));
    fireEvent.change(await screen.findByRole("combobox", { name: "Named step" }), { target: { value: "10" } });
    expect(approve()).toBeDisabled();
  });

  it("does not offer execution from a stale citation, a historical receipt or unnamed text", async () => {
    vi.mocked(ReadRunbookDocument).mockRejectedValueOnce(new Error("GX_RUNBOOK_CHANGED"));
    const view = render(<RunbookDialog {...props} launch={{ entry }} />);
    fireEvent.click(screen.getByText("View original step"));
    expect(await screen.findByRole("alert")).toHaveTextContent("source changed");
    expect(screen.queryByText(/Review and approve/)).toBeNull();
    view.unmount();
    vi.mocked(ReadRunbookDocument).mockResolvedValue({ ...doc, steps: [] });
    render(<RunbookDialog {...props} />);
    fireEvent.click(await screen.findByRole("button", { name: /ops.md/ }));
    expect(await screen.findByText(/No eligible/)).toBeInTheDocument();
    const later = screen.getByRole("button", { name: "Later lines" });
    later.focus();
    fireEvent.click(later);
    await waitFor(() => expect(ReadRunbookDocument).toHaveBeenLastCalledWith(source, 41));
    expect(await screen.findByText("10: uptime")).toHaveFocus();
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(ExecuteRunbookStep).not.toHaveBeenCalled();
  });
});
