import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { types } from "../../../wailsjs/go/models";
import { QuickConnectModal } from "./QuickConnectModal";

describe("QuickConnectModal", () => {
  it("keeps a cleared port empty, validates whole ports and ignores IME Enter", () => {
    const onConnect = vi.fn().mockResolvedValue(undefined);
    render(<QuickConnectModal language="en" onClose={vi.fn()} onPickKey={async () => ""} onSave={vi.fn()} onConnect={onConnect} />);
    const host = screen.getByLabelText("Host");
    const port = screen.getByLabelText("Port");
    fireEvent.change(host, { target: { value: "test.local" } });
    fireEvent.change(port, { target: { value: "" } });
    expect(port).toHaveValue("");
    fireEvent.keyDown(host, { key: "Enter", keyCode: 229 });
    expect(port).not.toHaveAttribute("aria-invalid");
    for (const value of ["", "0", "1e2", "22.5", "65536"]) {
      fireEvent.change(port, { target: { value } });
      fireEvent.keyDown(port, { key: "Enter" });
      expect(port).toHaveAttribute("aria-invalid", "true");
      expect(port).toHaveFocus();
    }
    fireEvent.change(port, { target: { value: "65535" } });
    fireEvent.keyDown(port, { key: "Enter" });
    expect(screen.getByLabelText("Password")).toHaveFocus();
    expect(onConnect).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("Auth"), { target: { value: "agent" } });
    fireEvent.keyDown(host, { key: "Enter" });
    expect(onConnect.mock.calls[0][0]).toMatchObject({ authType: "agent", host: "test.local", port: 65535 });
  });

  it("fills pasted SSH addresses without replacing omitted fields or connecting immediately", async () => {
    const onConnect = vi.fn().mockResolvedValue(undefined);
    const onClose = vi.fn();
    render(<QuickConnectModal language="en" onClose={onClose} onPickKey={async () => ""} onSave={vi.fn()} onConnect={onConnect} />);
    const host = screen.getByLabelText<HTMLInputElement>("Host");
    const port = screen.getByLabelText("Port");
    const user = screen.getByLabelText("Username");
    fireEvent.paste(host, { clipboardData: { getData: () => "ssh://admin@[2001:db8::1]:2200/" } });
    expect(host).toHaveValue("2001:db8::1");
    expect(user).toHaveValue("admin");
    expect(port).toHaveValue("2200");
    host.select();
    fireEvent.paste(host, { clipboardData: { getData: () => "ops@second.test" } });
    expect(host).toHaveValue("second.test");
    expect(user).toHaveValue("ops");
    expect(port).toHaveValue("2200");
    host.setSelectionRange(1, 3);
    expect(fireEvent.paste(host, { clipboardData: { getData: () => "other@third.test" } })).toBe(true);
    expect(user).toHaveValue("ops");
    fireEvent.change(screen.getByLabelText("Auth"), { target: { value: "agent" } });
    fireEvent.change(host, { target: { value: "third.test:70000" } });
    fireEvent.keyDown(host, { key: "Enter" });
    expect(host).toHaveAttribute("aria-invalid", "true");
    expect(onConnect).not.toHaveBeenCalled();
    fireEvent.change(host, { target: { value: "third.test:2222" } });
    fireEvent.keyDown(host, { key: "Enter" });
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(onConnect.mock.calls[0][0]).toMatchObject({ host: "third.test", username: "ops", port: 2222 });
  });

  it("retains a port edited after typing a combined address", async () => {
    const onConnect = vi.fn().mockResolvedValue(undefined);
    const onClose = vi.fn();
    render(<QuickConnectModal language="en" onClose={onClose} onPickKey={async () => ""} onSave={vi.fn()} onConnect={onConnect} />);
    const host = screen.getByLabelText("Host");
    const port = screen.getByLabelText("Port");
    fireEvent.change(host, { target: { value: "ops@host.test:2200" } });
    fireEvent.blur(host, { relatedTarget: screen.getByLabelText("Auth") });
    expect(host).toHaveValue("host.test");
    expect(port).toHaveValue("2200");
    fireEvent.change(port, { target: { value: "2201" } });
    fireEvent.change(screen.getByLabelText("Auth"), { target: { value: "agent" } });
    fireEvent.keyDown(port, { key: "Enter" });
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(onConnect.mock.calls[0][0]).toMatchObject({ host: "host.test", username: "ops", port: 2201 });
  });

  it("reuses the saved profile id when a saved connection is retried", async () => {
    const onSave = vi.fn(async (profile: types.Profile) => new types.Profile({ ...profile, id: "saved-profile" }));
    const onConnect = vi.fn()
      .mockRejectedValueOnce(new Error("network unavailable"))
      .mockResolvedValueOnce(undefined);
    const onClose = vi.fn();

    render(
      <QuickConnectModal
        language="en"
        onClose={onClose}
        onPickKey={async () => ""}
        onSave={onSave}
        onConnect={onConnect}
      />,
    );

    fireEvent.change(screen.getByLabelText("Host"), { target: { value: "example.test" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "secret" } });
    fireEvent.click(screen.getByRole("checkbox", { name: /Save this connection/ }));
    fireEvent.click(screen.getByRole("button", { name: "Save & connect" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Connection saved, but connecting failed");
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave.mock.calls[0][0].id).toBe("");
    expect(onConnect.mock.calls[0][0]).toMatchObject({ id: "saved-profile", password: "secret" });

    fireEvent.click(screen.getByRole("button", { name: "Save & connect" }));

    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(onSave).toHaveBeenCalledTimes(2);
    expect(onSave.mock.calls[1][0].id).toBe("saved-profile");
    expect(onConnect).toHaveBeenCalledTimes(2);
  });

  it("reports a failed saved connection in the interface language", async () => {
    const onSave = vi.fn(async (profile: types.Profile) => new types.Profile({ ...profile, id: "saved-profile" }));
    const onConnect = vi.fn().mockRejectedValue(new Error("network unavailable"));

    render(
      <QuickConnectModal
        language="zh-CN"
        onClose={vi.fn()}
        onPickKey={async () => ""}
        onSave={onSave}
        onConnect={onConnect}
      />,
    );

    fireEvent.change(screen.getByLabelText("主机"), { target: { value: "example.test" } });
    fireEvent.change(screen.getByLabelText("密码"), { target: { value: "secret" } });
    fireEvent.click(screen.getByRole("checkbox", { name: /保存到服务器列表/ }));
    fireEvent.click(screen.getByRole("button", { name: "保存并连接" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("连接已保存，但连接失败：Error: network unavailable");
  });
});
