// The slices of the dashboard's "What I own" card. Pure, so the view only composes.
import type { Position } from "@/shared/contracts";
import type { Usdt } from "@/shared/lib/money";

// Allocation slices cycle the chart palette — distinguishable hues carrying no
// significance. The bar names its rung twice because Progress paints track and indicator
// from `--primary`, and the child selector is the only way to reach the indicator without
// forking the component.
const ACCENTS = [
  { dot: "bg-chart-1", bar: "bg-chart-1/20 *:bg-chart-1" },
  { dot: "bg-chart-2", bar: "bg-chart-2/20 *:bg-chart-2" },
  { dot: "bg-chart-3", bar: "bg-chart-3/20 *:bg-chart-3" },
  { dot: "bg-chart-4", bar: "bg-chart-4/20 *:bg-chart-4" },
] as const;

export type Accent = (typeof ACCENTS)[number];

export interface Allocation {
  name: string;
  value: Usdt;
  accent: Accent;
}

/** One slice per position, named by the catalog rather than the slug that keys it. */
export function toAllocations(positions: readonly Position[], titleOf: (service: string) => string): Allocation[] {
  return positions.map((p, i) => ({ name: titleOf(p.service), value: p.value, accent: ACCENTS[i % ACCENTS.length]! }));
}
