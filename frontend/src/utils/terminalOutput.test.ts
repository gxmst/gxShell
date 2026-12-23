import { expect, it } from "vitest";
import { unseenTerminalOutput } from "./terminalOutput";

it("deduplicates cumulative UTF-8 replay positions across CJK and emoji", () => {
  expect(unseenTerminalOutput("中文🙂!", 11, 3)).toBe("文🙂!");
  expect(unseenTerminalOutput("中文🙂!", 11, 10)).toBe("!");
  expect(unseenTerminalOutput("中文🙂!", 11, 11)).toBe("");
  expect(unseenTerminalOutput("中文🙂!", 11, 20)).toBe("");
  expect(unseenTerminalOutput("中文🙂!", 111, 90)).toBe("中文🙂!");
});
