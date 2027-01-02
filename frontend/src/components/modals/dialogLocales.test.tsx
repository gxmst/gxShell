import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { types } from "../../../wailsjs/go/models";
import type { ActionContext, ActionDefinition } from "../../actions/actionRegistry";
import { BatchCommandDialog } from "./BatchCommandDialog";
import { BulkProfilesModal } from "./BulkProfilesModal";
import { PasteConfirmDialog } from "./PasteConfirmDialog";
import { ShortcutHelpDialog } from "./ShortcutHelpDialog";
import { UnsavedChangesDialog } from "./UnsavedChangesDialog";

// All five dialogs picked their wording with a local `const zh =
// language === "zh-CN"` flag, so every label stayed Chinese under an English
// interface (and vice versa). These cases pin the localized text.

function action(id: string, label: string, category: string, shortcuts: string[]): ActionDefinition<ActionContext> {
  return {
    id,
    label,
    category,
    defaultShortcuts: shortcuts,
    run: vi.fn(),
  } as unknown as ActionDefinition<ActionContext>;
}

describe("BatchCommandDialog locale", () => {
  it("drops a host that becomes production during review until explicitly selected again", () => {
    const onStart = vi.fn();
    const dialog = (color: string, endpointId = "host", generation = 1) => (
      <BatchCommandDialog
        request={{ commandName: "Check", command: "uptime", targets: [
          { id: "a", title: "web-a", color, endpointId, generation },
          { id: "b", title: "web-b", color: "red" },
          { id: "c", title: "web-c" },
        ] }}
        language="zh-CN" running={false} sent={0} total={0}
        onStart={onStart} onClose={vi.fn()} onStop={vi.fn()}
      />
    );
    const { rerender } = render(dialog("blue"));
    const a = () => screen.getByRole("button", { name: /web-a/ });
    const send = screen.getByRole("button", { name: "确认发送" });
    expect(a()).toHaveAttribute("aria-pressed", "true");
    rerender(dialog("RED"));
    expect(a()).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(send);
    expect(onStart).toHaveBeenLastCalledWith(expect.anything(), new Map([["c", "uptime"]]));
    fireEvent.click(a());
    rerender(dialog("red"));
    fireEvent.click(send);
    expect(onStart).toHaveBeenLastCalledWith(expect.anything(), new Map([["a", "uptime"], ["c", "uptime"]]));
    rerender(dialog("red", "new-host"));
    expect(a()).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(a());
    rerender(dialog("red", "new-host", 2));
    expect(a()).toHaveAttribute("aria-pressed", "false");
  });

  it("localizes the header, options and footer", () => {
    render(
      <BatchCommandDialog
        request={{ commandName: "Deploy", command: "make deploy", targets: [{ id: "t1", title: "web-1" }] }}
        language="zh-CN"
        running={false}
        sent={0}
        total={1}
        onClose={vi.fn()}
        onStart={vi.fn()}
        onStop={vi.fn()}
      />,
    );

    expect(screen.getByText("批量发送命令")).toBeInTheDocument();
    expect(screen.getByText("Deploy · 1 台主机 · 1 个终端")).toBeInTheDocument();
    expect(screen.getByRole("group", { name: "发送模式" })).toBeInTheDocument();
    expect(screen.getByText("整体")).toBeInTheDocument();
    expect(screen.getByText("逐行")).toBeInTheDocument();
    expect(screen.getByText("间隔")).toBeInTheDocument();
    expect(screen.getByText("重复")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "确认发送" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "取消" })).toBeInTheDocument();
  });

  it("swaps the footer action to Stop while running", () => {
    render(
      <BatchCommandDialog
        request={{ commandName: "Deploy", command: "make deploy", targets: [{ id: "t1", title: "web-1" }] }}
        language="zh-CN"
        running
        sent={1}
        total={2}
        onClose={vi.fn()}
        onStart={vi.fn()}
        onStop={vi.fn()}
      />,
    );

    expect(screen.getByText("已入队")).toBeInTheDocument();
    expect(screen.getByText("1/2")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /停止/ })).toBeInTheDocument();
  });
});

describe("BulkProfilesModal locale", () => {
  it("localizes the filter, bulk fields and footer", () => {
    render(
      <BulkProfilesModal
        profiles={[new types.Profile({ id: "p1", name: "web-1", host: "10.0.0.1", username: "root", group: "prod" })]}
        language="zh-CN"
        onClose={vi.fn()}
        onSave={vi.fn()}
      />,
    );

    expect(screen.getByText("批量修改服务器")).toBeInTheDocument();
    expect(screen.getByPlaceholderText("筛选服务器")).toBeInTheDocument();
    expect(screen.getByText("选择筛选结果")).toBeInTheDocument();
    expect(screen.getByText("修改分组")).toBeInTheDocument();
    expect(screen.getByText("修改用户名")).toBeInTheDocument();
    expect(screen.getByText("修改端口")).toBeInTheDocument();
    expect(screen.getByText("自动重连")).toBeInTheDocument();
    expect(screen.getByText("收藏")).toBeInTheDocument();
    expect(screen.getByText("恢复继承全局终端配置")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /保存修改/ })).toBeInTheDocument();
  });

  it("exposes selections outside the filter, clears them and focuses the first invalid change", () => {
    const profiles = ["api", "db"].map(id => new types.Profile({ id, name: id, host: id + ".test", username: "ops", port: 2222 }));
    const onSave = vi.fn();
    const onClose = vi.fn();
    render(<BulkProfilesModal profiles={profiles} language="en" onClose={onClose} onSave={onSave} />);
    const filter = screen.getByLabelText("Filter servers");
    fireEvent.click(screen.getByLabelText("Select filtered"));
    fireEvent.change(filter, { target: { value: "OPS@db.test:2222" } });
    expect(screen.getByText("1 outside the filter")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Clear selection" }));
    fireEvent.click(screen.getByLabelText("Select filtered"));
    fireEvent.keyDown(filter, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
    expect(filter).toHaveValue("");
    expect(screen.getByLabelText("Select filtered")).toBePartiallyChecked();
    fireEvent.click(screen.getByLabelText("Change username"));
    fireEvent.click(screen.getByLabelText("Change port"));
    const port = screen.getByLabelText("Port");
    const user = screen.getByLabelText("Username");
    fireEvent.change(port, { target: { value: "" } });
    fireEvent.keyDown(window, { key: "s", ctrlKey: true });
    expect(user).toHaveFocus();
    expect(port).toHaveAttribute("aria-invalid", "true");
    expect(port).toHaveValue("");
    expect(onSave).not.toHaveBeenCalled();
    fireEvent.change(user, { target: { value: "backup" } });
    fireEvent.change(port, { target: { value: "2223" } });
    fireEvent.keyDown(window, { key: "s", ctrlKey: true });
    expect(onSave).toHaveBeenCalledWith(["db"], expect.objectContaining({ username: "backup", port: 2223 }));
  });

  it("reports an empty result set in the interface language", () => {
    render(
      <BulkProfilesModal profiles={[]} language="zh-CN" onClose={vi.fn()} onSave={vi.fn()} />,
    );

    expect(screen.getByText("没有匹配的服务器")).toBeInTheDocument();
    expect(screen.getByText("已选 0 台")).toBeInTheDocument();
  });
});

describe("PasteConfirmDialog locale", () => {
  it("localizes the heading, counts and actions", () => {
    render(
      <PasteConfirmDialog
        request={{ risk: { lines: 3, characters: 120, preview: "rm -rf /" }, broadcastTargets: 1 } as never}
        language="zh-CN"
        onCancel={vi.fn()}
        onConfirm={vi.fn()}
      />,
    );

    expect(screen.getByText("确认粘贴到终端")).toBeInTheDocument();
    expect(screen.getByText("多行或较长文本可能立即执行命令。")).toBeInTheDocument();
    expect(screen.getByText(/3 行/)).toBeInTheDocument();
    expect(screen.getByText(/120 字符/)).toBeInTheDocument();
    expect(screen.getByText("将发送到当前终端")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /仍然粘贴/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "取消" })).toBeInTheDocument();
  });

  it("uses the singular for a single line in English", () => {
    render(
      <PasteConfirmDialog
        request={{ risk: { lines: 1, characters: 4, preview: "ls" }, broadcastTargets: 3 } as never}
        language="en"
        onCancel={vi.fn()}
        onConfirm={vi.fn()}
      />,
    );

    expect(screen.getByText(/1 line$/)).toBeInTheDocument();
    expect(screen.getByText("Will be sent to 3 terminals")).toBeInTheDocument();
  });
});

describe("ShortcutHelpDialog locale", () => {
  it("localizes the title, conflicts, palette hint and footer", () => {
    const bound = action("a1", "Open settings", "App", ["Ctrl+,"]);
    const unbound = action("a2", "Toggle sidebar", "App", []);
    render(
      <ShortcutHelpDialog
        actions={[bound, unbound]}
        conflicts={new Map([["Ctrl+,", [bound]]])}
        language="zh-CN"
        onClose={vi.fn()}
      />,
    );

    expect(screen.getByText("快捷键")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("1 组快捷键存在冲突");
    expect(screen.getByText("命令面板")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "完成" })).toBeInTheDocument();
  });
});

describe("UnsavedChangesDialog locale", () => {
  it("waits for recovery cleanup and leaves the document open on failure", async () => {
    const cancel = vi.fn();
    const save = vi.fn(async () => true);
    let rejectCleanup!: (reason: Error) => void;
    const cleanup = new Promise<void>((_, reject) => { rejectCleanup = reject; });
    render(<UnsavedChangesDialog title="notes.md" locale="zh-CN" onSave={save}
      onDiscard={() => cleanup} onCancel={cancel} />);
    const discard = screen.getByRole("button", { name: "不保存" });
    fireEvent.click(discard);
    expect(discard).toBeDisabled();
    expect(screen.getByRole("button", { name: "取消" })).toBeDisabled();
    rejectCleanup(new Error("Draft cleanup failed"));
    expect(await screen.findByRole("alert")).toHaveTextContent("Draft cleanup failed");
    expect(discard).toBeEnabled();
    expect(cancel).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
  });

  it("localizes the title, body and buttons", () => {
    render(
      <UnsavedChangesDialog
        title="notes.md"
        locale="zh-CN"
        onSave={vi.fn(async () => true)}
        onDiscard={vi.fn()}
        onCancel={vi.fn()}
      />,
    );

    expect(screen.getByText("保存更改？")).toBeInTheDocument();
    expect(screen.getByText("此文档有尚未保存的修改。")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "不保存" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "取消" })).toBeInTheDocument();
  });

  it("keeps an explicit body override", () => {
    render(
      <UnsavedChangesDialog
        title="notes.md"
        locale="zh-CN"
        body="自定义说明"
        onSave={vi.fn(async () => true)}
        onDiscard={vi.fn()}
        onCancel={vi.fn()}
      />,
    );

    expect(screen.getByText("自定义说明")).toBeInTheDocument();
  });
});
