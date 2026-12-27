import { expect, it } from "vitest";
import { t } from "./i18n";

it("shows literal names and error messages in translated prompts", () => {
  expect(t("zh-CN", "disconnectConfirmBody", { title: "db-$&-$$" })).toBe("“db-$&-$$”仍处于连接状态。");
  expect(t("en", "workspacesRollbackFailed", { error: "missing {rollback}", rollback: "disk full" }))
    .toBe("missing {rollback}; workspace rollback failed: disk full");
});
