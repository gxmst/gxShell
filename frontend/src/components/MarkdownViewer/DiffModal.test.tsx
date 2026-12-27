import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { DiffModal } from "./DiffModal";

function preview(oldText: string, newText: string) {
  const close = vi.fn();
  render(<DiffModal mode="compare" title="Compare" leftLabel="Left" rightLabel="Right"
    oldText={oldText} newText={newText} locale="en" onClose={close} />);
  const region = screen.getByRole("region", { name: "Compare" });
  const height = Number.parseInt(region.querySelector<HTMLElement>(".diff-lines")!.style.height, 10);
  const scrollTo = (top: number) => fireEvent.scroll(region, { target: { scrollTop: top } });
  return { close, region, height, scrollTo };
}

it("compares actual line endings without reporting defaults on a single line", () => {
  const props = { mode: "compare" as const, title: "Compare", leftLabel: "Draft", rightLabel: "Disk",
    oldEol: "crlf", newEol: "lf", locale: "en", onClose: vi.fn() };
  const { rerender } = render(<DiffModal {...props} oldText="same" newText="same" />);
  expect(screen.getByText("No differences found.")).toBeInTheDocument();
  rerender(<DiffModal {...props} oldText={"same\n"} newText={"same\n"} />);
  expect(screen.getByText("crlf → lf")).toBeInTheDocument();
});

describe("DiffModal viewport", () => {
  it.each([20_000, 100_000])("mounts only visible rows throughout a %i-line addition", (count) => {
    const text = Array.from({ length: count }, (_, i) => `added-${i + 1}`).join("\n");
    const { region, height, scrollTo, close } = preview("", text);
    expect(screen.getByText(`+${count}`)).toBeInTheDocument();
    expect(screen.getByText("added-1")).toBeInTheDocument();
    expect(region.querySelectorAll(".diff-line").length).toBeLessThan(60);
    expect(region.querySelector(".diff-gap")).toBeNull();
    scrollTo(height / 2);
    expect(screen.getByText(`added-${count / 2 + 1}`)).toBeInTheDocument();
    expect(screen.queryByText("added-1")).not.toBeInTheDocument();
    scrollTo(height - 360);
    expect(screen.getByText(`added-${count}`)).toBeInTheDocument();
    expect(region.querySelectorAll(".diff-line").length).toBeLessThan(60);
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(close).toHaveBeenCalledOnce();
  });

  it("keeps a long final line intact in a large deletion", () => {
    const tail = "中文\t".repeat(3_000) + "end";
    const { region, height, scrollTo } = preview("old\n".repeat(99_999) + tail, "");
    scrollTo(height - 360);
    expect(region.querySelector(".diff-line-remove:last-child .diff-text")?.textContent).toBe(tail);
    expect(region.querySelector(".diff-line-remove:last-child .diff-ln")?.textContent).toBe("100000");
  });

  it("restores a valid viewport when collapsing context after scrolling to the end", () => {
    const tail = "\nunchanged".repeat(20_000);
    const { region, scrollTo } = preview("original" + tail, "replacement" + tail);
    const toggle = screen.getByRole("checkbox", { name: "Changes only" });
    expect(screen.getByText("replacement")).toBeInTheDocument();
    expect(region.querySelector(".diff-gap")).toHaveTextContent("19997");
    fireEvent.click(toggle);
    scrollTo(400_000);
    expect(screen.queryByText("replacement")).not.toBeInTheDocument();
    fireEvent.click(toggle);
    expect(region.scrollTop).toBe(0);
    expect(screen.getByText("replacement")).toBeInTheDocument();
  });

  it("visibly marks a clipped middle and still exposes the last source line", () => {
    const { region, height, scrollTo } = preview("", "row\n".repeat(550_000) + "tail");
    expect(screen.getByText("Diff truncated for large file")).toBeInTheDocument();
    scrollTo(height / 2);
    const gap = region.querySelector(".diff-gap")!;
    expect(gap).toHaveTextContent("Diff truncated for large file");
    expect(gap.previousElementSibling?.querySelectorAll(".diff-ln")[1]?.textContent).toBe("250000");
    expect(gap.nextElementSibling?.querySelectorAll(".diff-ln")[1]?.textContent).toBe("300003");
    scrollTo(height - 360);
    expect(screen.getByText("tail")).toBeInTheDocument();
  });
});
