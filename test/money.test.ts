// NFR-1 / AC-13 / AC-16
import { describe, expect, it } from "vitest";
import { formatCents, parseAmountToCents } from "../src/money.js";

describe("money (NFR-1)", () => {
  it.each([
    ["300", 30000],
    ["300.5", 30050],
    ["300.05", 30005],
    ["0.01", 1],
    ["1000000.00", 100_000_000],
    [" 12.30 ", 1230],
  ])("parses %s exactly", (input, cents) => {
    expect(parseAmountToCents(input)).toBe(cents);
  });

  it.each(["", "abc", "-5", "1.234", "1e3", "1,000", "12.", ".5", "0x10", "99999999"])(
    "rejects malformed %s (AC-13)",
    (input) => {
      expect(parseAmountToCents(input)).toBeNull();
    },
  );

  it("adds cent values without float drift (AC-16)", () => {
    const sum = parseAmountToCents("0.10")! + parseAmountToCents("0.20")!;
    expect(sum).toBe(30);
    expect(formatCents(sum)).toBe("$0.30");
    expect(0.1 + 0.2).not.toBe(0.3); // why we never use floats
  });

  it("formats with grouping", () => {
    expect(formatCents(1_000_000)).toBe("$10,000.00");
    expect(formatCents(0)).toBe("$0.00");
  });
});
