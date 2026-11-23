/**
 * Turning what someone typed into integer cents.
 *
 * Kept apart from the input component so it can be tested without a browser,
 * because this is the seam where a club's figures are either right or quietly
 * wrong by a cent.
 */

/** Cents as dollars with two decimals, which is what the box shows at rest. */
export const centsToText = (cents: number): string => (cents / 100).toFixed(2)

/**
 * Parses dollars to cents without floating point.
 *
 * `Math.round(parseFloat(s) * 100)` is right almost always and wrong in a way
 * that is hard to spot: 1.005 * 100 is 100.49999999999999, so it rounds down
 * to a dollar and the cent disappears. Splitting the string on the point and
 * treating each side as a whole number has no such edge.
 *
 * Returns null for something that is not a number yet -- an empty box, a lone
 * point, a lone minus -- which are all states a half-typed figure passes
 * through and none of which should be read as a value.
 */
export function centsFromText(input: string): number | null {
  // Thousands separators, currency symbols and spaces are all things people
  // paste in from a spreadsheet.
  const cleaned = input.replace(/[^0-9.\-]/g, '')
  const m = /^(-?)(\d*)(?:\.(\d*))?$/.exec(cleaned)
  if (!m) return null

  const digits = (m[2] ?? '') + (m[3] ?? '')
  if (digits === '') return null

  const sign = m[1] === '-' ? -1 : 1
  const whole = m[2] === '' ? 0 : Number(m[2])
  // A third decimal rounds the cents rather than being dropped; beyond that
  // nobody is typing money any more.
  const frac = (m[3] ?? '').padEnd(3, '0').slice(0, 3)
  const cents = whole * 100 + Math.round(Number(frac) / 10)
  return sign * cents
}
