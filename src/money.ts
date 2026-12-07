// Exact USD money handling (NFR-1). Amounts are integer cents end to end.
// Parsing never goes through floating point.

export const MAX_REQUEST_CENTS = 100_000_000; // $1,000,000.00 (assumption A1)

const AMOUNT_RE = /^(\d{1,7})(?:\.(\d{1,2}))?$/;

/** Parse a decimal string like "300", "300.5", "300.05" into integer cents. */
export function parseAmountToCents(input: string): number | null {
  const m = AMOUNT_RE.exec(input.trim());
  if (!m) return null;
  const whole = Number(m[1]);
  const frac = Number((m[2] ?? "").padEnd(2, "0"));
  return whole * 100 + frac;
}

/** Format integer cents as "$1,234.56" (negative values not expected). */
export function formatCents(cents: number): string {
  if (!Number.isSafeInteger(cents)) throw new Error("cents must be an integer");
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  const whole = Math.floor(abs / 100).toLocaleString("en-US");
  const frac = String(abs % 100).padStart(2, "0");
  return `${sign}$${whole}.${frac}`;
}

export interface Money {
  cents: number;
  display: string;
}

export function money(cents: number): Money {
  return { cents, display: formatCents(cents) };
}
