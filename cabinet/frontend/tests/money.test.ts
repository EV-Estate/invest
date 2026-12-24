// Records what `shared/lib/money.ts` does today. A case marked "current behaviour" pins an
// output that looks wrong: a fix must change that expectation on purpose.
import { describe, expect, it } from "vitest";

import {
  VALENCE_CLASS,
  VALENCE_TONE,
  compactUnits,
  formatAmount,
  formatExactUsdt,
  formatNav,
  formatPct,
  formatPlainPct,
  formatSignedUsd,
  formatSignedUsdt,
  formatUnits,
  formatUsd,
  formatUsdt,
  formatWhole,
  fractionOfCap,
  fromBaseUnits,
  isNegative,
  isPositiveWireDecimal,
  isWireDecimal,
  isZero,
  num,
  shareBps,
  shortAddress,
  subUsdt,
  toBaseUnits,
  valence,
  valenceClass,
} from "../shared/lib/money";

describe("num", () => {
  it.each([
    ["12.5", 12.5],
    ["-3", -3],
    ["1e3", 1000],
    [undefined, 0],
    ["", 0],
    ["abc", 0],
    ["Infinity", 0],
  ])("should read %j as %d", (raw, expected) => {
    expect(num(raw)).toBe(expected);
  });
});

describe("summary money", () => {
  it.each([
    ["48250", "$48,250.00"],
    ["1234.564", "$1,234.56"],
    ["-540", "-$540.00"],
    ["abc", "$0.00"],
    [undefined, "$0.00"],
  ])("should show %j as %s", (value, expected) => {
    expect(formatUsd(value)).toBe(expected);
  });

  it("should use the reader's separators and keep a bare dollar sign", () => {
    expect(formatUsd("1234.5", "de").replace(/\s/g, " ")).toBe("1.234,50 $");
  });

  it("should drop the currency symbol and keep two decimals for a bare amount", () => {
    expect(formatAmount("1234.5")).toBe("1,234.50");
    expect(formatAmount("n/a")).toBe("n/a");
    expect(formatAmount(undefined)).toBe("0.00");
  });

  it.each([
    ["84.83", "+$84.83"],
    ["-540", "−$540.00"],
    ["0", "$0.00"],
    ["-0", "$0.00"],
  ])("should sign %j as %s", (value, expected) => {
    expect(formatSignedUsd(value)).toBe(expected);
  });

  it("should sign an amount that rounds to zero (current behaviour)", () => {
    expect(formatSignedUsd("0.004")).toBe("+$0.00");
    expect(formatSignedUsd("-0.004")).toBe("−$0.00");
  });

  it("should show a NAV with exactly four decimals", () => {
    expect(formatNav("1.04229")).toBe("$1.0423");
    expect(formatNav("1")).toBe("$1.0000");
  });
});

describe("ledger money and units", () => {
  it.each([
    ["1234.5", "1,234.50"],
    ["0.000001", "0.000001"],
    ["0.0000004", "0.00"],
    ["n/a", "n/a"],
    [undefined, "0.00"],
  ])("should show %j as %s USDT", (value, expected) => {
    expect(formatUsdt(value)).toBe(expected);
  });

  it.each([
    ["1234.5", "+1,234.50"],
    ["-5", "−5.00"],
    ["0.00", "0.00"],
    ["-0", "0.00"],
    [undefined, "0.00"],
  ])("should sign %j as %s USDT", (value, expected) => {
    expect(formatSignedUsdt(value)).toBe(expected);
  });

  it("should sign a USDT amount below the sixth decimal as zero with a sign (current behaviour)", () => {
    expect(formatSignedUsdt("0.0000001")).toBe("+0.00");
    expect(formatSignedUsdt("-0.0000001")).toBe("−0.00");
  });

  it("should show units with two to eight decimals", () => {
    expect(formatUnits("12.5")).toBe("12.50");
    expect(formatUnits("0.123456789")).toBe("0.12345679");
  });
});

describe("formatExactUsdt", () => {
  it.each([
    ["0.000000000000000001", "0.000000000000000001"],
    ["12345678901234567890.5", "12,345,678,901,234,567,890.50"],
    ["1000.0000005", "1,000.0000005"],
    [".5", "0.50"],
    ["5.", "5.00"],
    ["-1234", "−1,234.00"],
    ["1e3", "1e3"],
    ["abc", "abc"],
    ["", "—"],
    ["-", "-"],
    [undefined, "—"],
  ])("should show %j as %s without rounding", (value, expected) => {
    expect(formatExactUsdt(value)).toBe(expected);
  });

  it("should change only the separators for a German reader", () => {
    expect(formatExactUsdt("1234.123456789", "de")).toBe("1.234,123456789");
  });

  it("should keep the minus of a negative zero (current behaviour)", () => {
    expect(formatExactUsdt("-0")).toBe("−0.00");
  });
});

describe("percentages and counts", () => {
  it.each([
    [4.2, "+4.2%"],
    [-1.8, "−1.8%"],
    [0, "0.0%"],
  ])("should sign %d as %s", (value, expected) => {
    expect(formatPct(value)).toBe(expected);
  });

  it("should sign a percentage that rounds to zero (current behaviour)", () => {
    expect(formatPct(-0.01)).toBe("−0.0%");
  });

  it("should format an unsigned percentage and a whole number", () => {
    expect(formatPlainPct(16.4)).toBe("16.4%");
    expect(formatWhole(1000.4)).toBe("1,000");
  });
});

describe("compactUnits", () => {
  it.each([
    ["500", "500.00"],
    ["940000", "940K"],
    ["21000000", "21M"],
    ["1500000000", "1.5B"],
    ["2340000000000", "2.34T"],
  ])("should compact %s to %s", (value, expected) => {
    expect(compactUnits(value)).toBe(expected);
  });

  it("should not carry a rounded-up value into the next suffix (current behaviour)", () => {
    expect(compactUnits("999999")).toBe("1,000K");
    expect(compactUnits("999999999")).toBe("1,000M");
  });
});

describe("valence", () => {
  it.each([
    ["0.000000000000000001", "gain"],
    ["-0.000000000000000001", "loss"],
    ["-0.00", "flat"],
    [undefined, "flat"],
    ["abc", "flat"],
    [-2, "loss"],
    [0, "flat"],
    [3n, "gain"],
  ] as const)("should judge %s as %s", (value, expected) => {
    expect(valence(value)).toBe(expected);
  });

  it("should map each valence to one colour and one badge tone", () => {
    expect(VALENCE_CLASS).toEqual({ gain: "text-positive", loss: "text-accent-error", flat: "text-ink" });
    expect(VALENCE_TONE).toEqual({ gain: "positive", loss: "error", flat: "neutral" });
    expect(valenceClass("-1")).toBe("text-accent-error");
  });

  it("should read the sign and zero exactly from the string", () => {
    expect(isNegative(" -1")).toBe(true);
    expect(isZero("-0.000")).toBe(true);
    expect(isZero("0.000000000000000001")).toBe(false);
  });
});

describe("amount validation", () => {
  it.each([
    ["1", true, true],
    [" 1.50 ", true, true],
    ["0.00", true, false],
    [".5", false, false],
    ["5.", false, false],
    ["-1", false, false],
    ["1e3", false, false],
    ["1,000", false, false],
  ])("should judge %j as wire decimal %s, positive %s", (raw, wire, positive) => {
    expect(isWireDecimal(raw)).toBe(wire);
    expect(isPositiveWireDecimal(raw)).toBe(positive);
  });
});

describe("exact 18-decimal math", () => {
  it.each([
    ["1", 1_000_000_000_000_000_000n],
    ["0.000000000000000001", 1n],
    ["0.0000000000000000019", 1n],
    ["-5", 0n],
    ["abc", 0n],
    [undefined, 0n],
  ])("should convert %j to %s base units", (value, expected) => {
    expect(toBaseUnits(value)).toBe(expected);
  });

  it("should write base units back without trailing zeros", () => {
    expect(fromBaseUnits(1_500_000_000_000_000_000n)).toBe("1.5");
    expect(fromBaseUnits(-1n)).toBe("-0.000000000000000001");
  });

  it("should subtract without float error and stop at zero", () => {
    expect(subUsdt("0.3", "0.1")).toBe("0.2");
    expect(subUsdt("1", "2")).toBe("0");
  });

  it.each([
    ["1", "100000000", 0.00000001],
    ["5", "10", 0.5],
    ["11", "10", 1],
    ["1", "0", 0],
    ["1", undefined, 0],
  ])("should report %s of a cap of %s as %d", (issued, cap, expected) => {
    expect(fractionOfCap(issued, cap)).toBe(expected);
  });

  it.each([
    ["1", "8", 1250],
    ["1", "100000", 0],
    ["9", "8", 10_000],
    ["0", "8", 0],
  ])("should give %s of %s as %d basis points", (part, whole, expected) => {
    expect(shareBps(part, whole)).toBe(expected);
  });
});

describe("shortAddress", () => {
  it("should cut a long address and leave a short one whole", () => {
    expect(shortAddress("0x1234567890abcdef1234")).toBe("0x123456…ef1234");
    expect(shortAddress("0x1234567890abcd")).toBe("0x1234567890abcd");
    expect(shortAddress("abcdefghij", { head: 2, tail: 2, min: 4 })).toBe("ab…ij");
    expect(shortAddress(undefined)).toBe("—");
  });
});
