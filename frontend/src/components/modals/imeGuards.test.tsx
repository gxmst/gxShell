import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GlobalSearchModal } from "./SearchModals";
import type { CommandPaletteResult } from "./SearchModals";
import { clearPaletteMru } from "../../utils/paletteSearch";
import { TextInputDialog } from "./TextInputDialog";

// Enter means "commit" in every one of these handlers, and while an input method
// is composing Enter means "take the highlighted candidate" instead. The guard
// is one shared helper (utils/ime.ts); these cases pin that it is actually
// wired into the handlers, because the helper being correct is worth nothing if
// a handler forgets to call it.
//
// keyCode 229 is the shape a Windows IME reports for the committing Enter, and
// it is the one signal available in a jsdom event: `isComposing` is not settable
// through fireEvent's init object.

describe("TextInputDialog IME guard", () => {
  it("submits on a plain Enter", () => {
    const onSubmit = vi.fn();
    render(<TextInputDialog title="Rename" label="Name" initialValue="web-1" onSubmit={onSubmit} onClose={vi.fn()} />);

    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter" });

    expect(onSubmit).toHaveBeenCalledWith("web-1");
  });

  it("does not submit on the Enter that commits an IME candidate", () => {
    const onSubmit = vi.fn();
    render(<TextInputDialog title="Rename" label="Name" initialValue="web-1" onSubmit={onSubmit} onClose={vi.fn()} />);

    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter", keyCode: 229 });

    expect(onSubmit).not.toHaveBeenCalled();
  });
});

describe("command palette IME guard", () => {
  // jsdom does not implement scrollIntoView, and the palette calls it whenever
  // the highlight moves. Stubbed locally rather than in the shared setup so the
  // files that assert on it keep owning it.
  let original: typeof Element.prototype.scrollIntoView;
  beforeEach(() => {
    clearPaletteMru();
    original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = vi.fn();
  });
  afterEach(() => {
    clearPaletteMru();
    Element.prototype.scrollIntoView = original;
  });

  const server = (id: number) => ({
    type: "server", title: "Office", subtitle: `group-${id}`, mruKey: `server:${id}`, action: vi.fn(),
  });

  it("keeps the query and keyboard focus when browsing connections beyond the first page", () => {
    const results = Array.from({ length: 27 }, (_, i) => server(i));
    render(<GlobalSearchModal results={results} onClose={vi.fn()} />);
    const input = screen.getByRole("combobox");
    fireEvent.change(input, { target: { value: "Office" } });
    fireEvent.click(screen.getByRole("button", { name: "Connections" }));
    expect(input).toHaveValue("# Office");
    expect(screen.getAllByRole("option")).toHaveLength(12);
    fireEvent.click(screen.getByTitle("Next page"));
    expect(input).toHaveFocus();
    fireEvent.keyDown(input, { key: "PageDown" });
    expect(screen.getByText("25–27 / 27")).toBeInTheDocument();
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(results[25].action).toHaveBeenCalledTimes(1);
  });

  it("pins a same-name result by ID and blocks Enter after it disappears", () => {
    const a = server(1);
    const b = server(2);
    const onClose = vi.fn();
    const palette = (results: CommandPaletteResult[]) => <GlobalSearchModal results={results} onClose={onClose} />;
    const { rerender } = render(palette([a, b]));
    const input = screen.getByRole("combobox");
    fireEvent.keyDown(input, { key: "ArrowDown" });
    rerender(palette([b, a]));
    expect(screen.getByRole("option", { selected: true })).toHaveTextContent("group-2");
    rerender(palette([a]));
    expect(screen.getByText(/Selection unavailable/)).toBeInTheDocument();
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onClose).not.toHaveBeenCalled();
    expect(a.action).not.toHaveBeenCalled();
    expect(b.action).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(a.action).toHaveBeenCalledOnce();
  });

  const build = () => {
    const action = vi.fn();
    const onClose = vi.fn();
    const results: CommandPaletteResult[] = [{ type: "command", title: "Restart nginx", subtitle: "", action }];
    render(<GlobalSearchModal results={results} onClose={onClose} locale="zh-CN" />);
    return { action, onClose };
  };

  it("runs the highlighted result on a plain Enter", () => {
    const { action, onClose } = build();

    fireEvent.keyDown(screen.getByRole("combobox"), { key: "Enter" });

    expect(action).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalled();
  });

  // Without the guard this ran whatever was highlighted, so committing a pinyin
  // word would execute an unrelated command.
  it("does not run anything on the Enter that commits an IME candidate", () => {
    const { action, onClose } = build();

    fireEvent.keyDown(screen.getByRole("combobox"), { key: "Enter", keyCode: 229 });

    expect(action).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  // Escape cancels the composition, so it must not also close the palette.
  it("does not close on the Escape that cancels a composition", () => {
    const { onClose } = build();

    fireEvent.keyDown(screen.getByRole("combobox"), { key: "Escape", isComposing: true });

    expect(onClose).not.toHaveBeenCalled();
  });

  it("closes on a plain Escape", () => {
    const { onClose } = build();

    fireEvent.keyDown(screen.getByRole("combobox"), { key: "Escape" });

    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
