import { describe, expect, it } from "vitest";
import { parseRgbColor } from "./format";

describe("parseRgbColor", () => {
  it("parses 6-digit and 3-digit hex tokens as well as rgb() strings", () => {
    expect(parseRgbColor("#0d1117")).toEqual({ r: 13, g: 17, b: 23 });
    expect(parseRgbColor("  #e6ebf2 ")).toEqual({ r: 230, g: 235, b: 242 });
    expect(parseRgbColor("#fff")).toEqual({ r: 255, g: 255, b: 255 });
    expect(parseRgbColor("rgb(14, 18, 23)")).toEqual({ r: 14, g: 18, b: 23 });
    expect(parseRgbColor("rgb(230 235 242 / 100%)")).toEqual({ r: 230, g: 235, b: 242 });
    expect(parseRgbColor("")).toBeNull();
  });
});
