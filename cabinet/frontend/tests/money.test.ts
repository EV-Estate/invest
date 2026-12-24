import { describe, expect, it } from "vitest";

import {
  VALENCE_CLASS,
  VALENCE_TONE,
  asNav,
  asUnits,
  asUsdt,
  cashFor,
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
  fromWire,
  less,
  navFor,
  parseUnits,
  parseUsdt,
  pluralCount,
  ratioPct,
  shareBps,
  shortAddress,
  toPlotNumber,
  toWire,
  unitsFor,
  valence,
  valenceClass,
} from "../shared/lib/money";

function base(raw: string): bigint {
  const value = fromWire(raw);
  if (value === null) throw new Error(`not a wire decimal: ${raw}`);
  return value;
}
const usdt = (raw: string) => asUsdt(base(raw));
const units = (raw: string) => asUnits(base(raw));
const nav = (raw: string) => asNav(base(raw));

const U128_MAX = 2n ** 128n - 1n;

// A fixed-seed generator: a failing case is the same case on the next run.
function* amounts(count: number): Generator<bigint> {
  let state = 0x9e3779b97f4a7c15n;
  for (let i = 0; i < count; i++) {
    let value = 0n;
    for (let word = 0; word < 2; word++) {
      state = (state * 6364136223846793005n + 1442695040888963407n) % 2n ** 64n;
      value = (value << 64n) | state;
    }
    yield value >> BigInt(i % 128);
  }
}

describe("the wire", () => {
  it.each([
    ["1", 1_000_000_000_000_000_000n],
    ["0.000000000000000001", 1n],
    ["-5", -5_000_000_000_000_000_000n],
    ["-0", 0n],
    ["14575.00", 14_575_000_000_000_000_000_000n],
  ])("should read %j as %s base units", (raw, expected) => {
    expect(fromWire(raw)).toBe(expected);
  });

  it.each(["", " ", "abc", ".5", "5.", "1e3", "1,000", "+1", " 1", "NaN", "0.0000000000000000019", "9".repeat(30)])("should refuse %j", (raw) => {
    expect(fromWire(raw)).toBeNull();
  });

  it("should write base units back without trailing zeros", () => {
    expect(toWire(1_500_000_000_000_000_000n)).toBe("1.5");
    expect(toWire(-1n)).toBe("-0.000000000000000001");
    expect(toWire(0n)).toBe("0");
  });

  it("should round-trip every amount a u128 holds", () => {
    for (const value of [1n, 2n ** 53n - 1n, 2n ** 53n, 2n ** 53n + 1n, U128_MAX, ...amounts(1000)]) {
      expect(fromWire(toWire(value))).toBe(value);
      expect(fromWire(toWire(-value))).toBe(-value);
    }
  });
});

describe("typed amounts", () => {
  it.each([
    ["1", "1"],
    [" 1.50 ", "1.5"],
    [".5", "0.5"],
    ["5.", "5"],
    ["+2", "2"],
    ["0.000000000000000001", "0.000000000000000001"],
    ["9007199254740993", "9007199254740993"],
  ])("should accept %j as %s", (raw, wire) => {
    const parsed = parseUsdt(raw);
    expect(parsed.ok && toWire(parsed.value)).toBe(wire);
  });

  it.each([
    ["", "empty"],
    ["   ", "empty"],
    [".", "not_a_number"],
    ["-", "not_a_number"],
    ["abc", "not_a_number"],
    ["1e3", "not_a_number"],
    ["1,000", "not_a_number"],
    ["1.2.3", "not_a_number"],
    ["0.0000000000000000001", "too_many_decimals"],
    ["-1", "negative"],
    ["0", "zero"],
    ["-0.00", "zero"],
    ["1".repeat(30), "above_limit"],
  ])("should refuse %j as %s", (raw, reason) => {
    expect(parseUsdt(raw)).toEqual({ ok: false, reason });
  });

  it("should admit the limit itself and refuse one base unit more", () => {
    const limit = units("10");
    expect(parseUnits("10", { limit }).ok).toBe(true);
    expect(parseUnits("10.000000000000000001", { limit })).toEqual({ ok: false, reason: "above_limit" });
  });

  it("should admit no more decimals than the field does", () => {
    expect(parseUnits("0.0001", { maxDecimals: 4 }).ok).toBe(true);
    expect(parseUnits("0.00001", { maxDecimals: 4 })).toEqual({ ok: false, reason: "too_many_decimals" });
  });

  it("should read back what toWire wrote", () => {
    for (const value of amounts(500)) {
      if (value === 0n) continue;
      expect(parseUsdt(toWire(value))).toEqual({ ok: true, value });
    }
  });
});

describe("summary money", () => {
  it.each([
    ["48250", "$48,250.00"],
    ["1234.564", "$1,234.56"],
    ["1234.565", "$1,234.57"],
    ["-540", "−$540.00"],
    ["-0.001", "$0.00"],
  ])("should show %j as %s", (value, expected) => {
    expect(formatUsd(usdt(value))).toBe(expected);
  });

  it("should use the reader's separators and keep a bare dollar sign", () => {
    expect(formatUsd(usdt("1234.5"), "de").replace(/\s/g, " ")).toBe("1.234,50 $");
  });

  it("should drop the currency symbol and keep two decimals for a bare amount", () => {
    expect(formatAmount(usdt("1234.5"))).toBe("1,234.50");
  });

  it.each([
    ["84.83", "+$84.83"],
    ["-540", "−$540.00"],
    ["0", "$0.00"],
    ["-0", "$0.00"],
    ["0.004", "$0.00"],
    ["-0.004", "$0.00"],
    ["0.005", "+$0.01"],
  ])("should sign %j as %s", (value, expected) => {
    expect(formatSignedUsd(usdt(value))).toBe(expected);
  });

  it("should show a NAV with exactly four decimals", () => {
    expect(formatNav(nav("1.04229"))).toBe("$1.0423");
    expect(formatNav(nav("1"))).toBe("$1.0000");
  });
});

describe("ledger money and units", () => {
  it.each([
    ["1234.5", "1,234.50"],
    ["0.000001", "0.000001"],
    ["0.0000004", "0.00"],
  ])("should show %j as %s USDT", (value, expected) => {
    expect(formatUsdt(usdt(value))).toBe(expected);
  });

  it.each([
    ["1234.5", "+1,234.50"],
    ["-5", "−5.00"],
    ["0.00", "0.00"],
    ["-0", "0.00"],
    ["0.0000001", "0.00"],
    ["-0.0000001", "0.00"],
  ])("should sign %j as %s USDT", (value, expected) => {
    expect(formatSignedUsdt(usdt(value))).toBe(expected);
  });

  it("should show units with two to eight decimals", () => {
    expect(formatUnits(units("12.5"))).toBe("12.50");
    expect(formatUnits(units("0.123456789"))).toBe("0.12345679");
  });
});

describe("formatExactUsdt", () => {
  it.each([
    ["0.000000000000000001", "0.000000000000000001"],
    ["12345678901234567890.5", "12,345,678,901,234,567,890.50"],
    ["1000.0000005", "1,000.0000005"],
    ["-1234", "−1,234.00"],
    ["-0", "0.00"],
  ])("should show %j as %s without rounding", (value, expected) => {
    expect(formatExactUsdt(usdt(value))).toBe(expected);
  });

  it("should change only the separators for a German reader", () => {
    expect(formatExactUsdt(usdt("1234.123456789"), "de")).toBe("1.234,123456789");
  });

  it("should lose no digit of any amount", () => {
    for (const value of [2n ** 53n + 1n, (2n ** 53n + 1n) * 10n ** 18n, U128_MAX, ...amounts(500)]) {
      expect(fromWire(formatExactUsdt(asUsdt(value)).replaceAll(",", ""))).toBe(value);
    }
  });
});

describe("one rule for the sign", () => {
  it("should sign a figure exactly when a digit of it is not zero", () => {
    for (const abs of amounts(500)) {
      for (const value of [abs, -abs]) {
        for (const show of [formatSignedUsd, formatSignedUsdt]) {
          const shown = show(asUsdt(value));
          expect(/^[+−]/.test(shown)).toBe(/[1-9]/.test(shown));
        }
      }
    }
  });
});

describe("percentages and counts", () => {
  it.each([
    [4.2, "+4.2%"],
    [-1.8, "−1.8%"],
    [0, "0.0%"],
    [-0.01, "0.0%"],
    [0.04, "0.0%"],
  ])("should sign %d as %s", (value, expected) => {
    expect(formatPct(value)).toBe(expected);
  });

  it("should format an unsigned percentage and a whole number", () => {
    expect(formatPlainPct(16.4)).toBe("16.4%");
    expect(formatWhole(1000.4)).toBe("1,000");
  });

  it.each([
    ["0", 0],
    ["1", 1],
    ["1.5", 1.5],
    ["21", 21],
    ["100000000000000021", 1_000_021],
  ])("should pick the plural form of %s units by %d", (value, expected) => {
    expect(pluralCount(units(value))).toBe(expected);
  });
});

describe("compactUnits", () => {
  it.each([
    ["500", "500.00"],
    ["1000", "1K"],
    ["940000", "940K"],
    ["999499", "999K"],
    ["999999", "1M"],
    ["21000000", "21M"],
    ["999999999", "1B"],
    ["1500000000", "1.5B"],
    ["2340000000000", "2.34T"],
    ["1500000000000000", "1,500T"],
  ])("should compact %s to %s", (value, expected) => {
    expect(compactUnits(units(value))).toBe(expected);
  });
});

describe("valence", () => {
  it.each([
    [1n, "gain"],
    [-1n, "loss"],
    [0n, "flat"],
    [-2, "loss"],
    [0, "flat"],
  ] as const)("should judge %s as %s", (value, expected) => {
    expect(valence(value)).toBe(expected);
  });

  it("should map each valence to one colour and one badge tone", () => {
    expect(VALENCE_CLASS).toEqual({ gain: "text-positive", loss: "text-accent-error", flat: "text-ink" });
    expect(VALENCE_TONE).toEqual({ gain: "positive", loss: "error", flat: "neutral" });
    expect(valenceClass(-1n)).toBe("text-accent-error");
  });
});

describe("arithmetic between units", () => {
  it("should value units and price cash rounding down, as the domain does", () => {
    expect(cashFor(units("3"), nav("1.5"))).toBe(base("4.5"));
    expect(unitsFor(usdt("1"), nav("3"))).toBe(base("0.333333333333333333"));
    expect(unitsFor(usdt("1"), nav("0"))).toBeNull();
    expect(navFor(usdt("210"), units("200"))).toBe(base("1.05"));
    expect(navFor(usdt("210"), units("0"))).toBeNull();
  });

  it("should never turn cash into units worth more than the cash", () => {
    const price = nav("1.0423");
    for (const cash of amounts(300)) {
      const bought = unitsFor(asUsdt(cash), price);
      if (bought === null) throw new Error("a positive price always buys");
      expect(cashFor(bought, price) <= cash).toBe(true);
    }
  });

  it("should subtract without going below zero", () => {
    expect(less(base("0.3"), base("0.1"))).toBe(base("0.2"));
    expect(less(1n, 2n)).toBe(0n);
  });

  it.each([
    ["1", "100000000", 0.00000001],
    ["5", "10", 0.5],
    ["11", "10", 1],
    ["1", "0", 0],
  ])("should report %s of a cap of %s as %d", (issued, cap, expected) => {
    expect(fractionOfCap(units(issued), units(cap))).toBe(expected);
  });

  it.each([
    ["1", "8", 1250],
    ["1", "100000", 0],
    ["9", "8", 10_000],
    ["0", "8", 0],
  ])("should give %s of %s as %d basis points", (part, whole, expected) => {
    expect(shareBps(units(part), units(whole))).toBe(expected);
  });

  it("should give a signed percent of a whole, and none without one", () => {
    expect(ratioPct(base("-5"), base("200"))).toBe(-2.5);
    expect(ratioPct(1n, 0n)).toBeNull();
  });

  it("should hand a plotting engine a float", () => {
    expect(toPlotNumber(nav("1.25"))).toBe(1.25);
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
