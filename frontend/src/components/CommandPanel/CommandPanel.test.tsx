import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { types } from "../../../wailsjs/go/models";
import type { Tab } from "../../types";
import { CommandPanel } from "./CommandPanel";

describe("CommandPanel category filter", () => {
  it("filters command templates by category chips and search query together", () => {
    const commands = [
      new types.CommandTemplate({ id: "c1", name: "Disk free", command: "df -h", category: "System" }),
      new types.CommandTemplate({ id: "c2", name: "Memory free", command: "free -h", category: "System" }),
      new types.CommandTemplate({ id: "c3", name: "Docker list", command: "docker ps", category: "Docker" }),
    ];
    const active = { id: "s1", profileId: "p1", title: "prod", state: "connected" } as Tab;

    render(
      <CommandPanel
        commands={commands}
        tabs={[active]}
        active={active}
        locale="en"
        onRun={vi.fn()}
        onRunInSession={vi.fn()}
        onRunAll={vi.fn()}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
        onNew={vi.fn()}
      />,
    );

    expect(screen.getByText("Disk free")).toBeInTheDocument();
    expect(screen.getByText("Docker list")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("tab", { name: "Docker" }));
    expect(screen.queryByText("Disk free")).not.toBeInTheDocument();
    expect(screen.getByText("Docker list")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("tab", { name: "System" }));
    expect(screen.getByText("Disk free")).toBeInTheDocument();
    expect(screen.getByText("Memory free")).toBeInTheDocument();
    expect(screen.queryByText("Docker list")).not.toBeInTheDocument();

    fireEvent.change(screen.getByPlaceholderText("Search"), { target: { value: "memory" } });
    expect(screen.queryByText("Disk free")).not.toBeInTheDocument();
    expect(screen.getByText("Memory free")).toBeInTheDocument();
  });
});
