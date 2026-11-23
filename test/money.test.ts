// What someone typed, turned into cents. A club's figures are either right or
// quietly wrong by a cent here, so the edges are worth pinning down.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { centsFromText, centsToText } from '../src/shared/money.ts'

test('ordinary amounts', () => {
  assert.equal(centsFromText('13726.43'), 1372643)
  assert.equal(centsFromText('0.00'), 0)
  assert.equal(centsFromText('4430.30'), 443030)
  assert.equal(centsFromText('242'), 24200)
  assert.equal(centsFromText('1.43'), 143)
})

test('a figure pasted out of a spreadsheet', () => {
  assert.equal(centsFromText('$13,726.43'), 1372643)
  assert.equal(centsFromText(' 11,691.83 '), 1169183)
  assert.equal(centsFromText('$242.00'), 24200)
})

test('one decimal place means tenths of a dollar, not cents', () => {
  // Someone typing 5.4 means five dollars forty, not five dollars four cents.
  assert.equal(centsFromText('5.4'), 540)
  assert.equal(centsFromText('.5'), 50)
})

test('a third decimal rounds the cent rather than vanishing', () => {
  // Math.round(1.005 * 100) is 100, because 1.005 * 100 is 100.49999999999999.
  assert.equal(centsFromText('1.005'), 101)
  assert.equal(centsFromText('0.004'), 0)
  assert.equal(centsFromText('0.005'), 1)
  assert.equal(centsFromText('2.675'), 268)
})

test('floating point cannot creep in on a large figure', () => {
  // 13726.43 * 100 is 1372642.9999999998.
  assert.equal(centsFromText('13726.43'), 1372643)
  assert.equal(centsFromText('8257.60'), 825760)
  assert.equal(centsFromText('99999999.99'), 9999999999)
})

test('an overdrawn balance can be typed', () => {
  assert.equal(centsFromText('-150.25'), -15025)
  assert.equal(centsFromText('-0.01'), -1)
})

test('half-typed states are not a value', () => {
  // Every one of these is passed through while typing a figure, and none of
  // them should be read as a number.
  for (const s of ['', '  ', '.', '-', '-.', '$', 'abc']) {
    assert.equal(centsFromText(s), null, JSON.stringify(s))
  }
})

test('typing a figure a character at a time never garbles it', () => {
  // The bug this replaced: each keystroke was parsed, rounded to two decimals
  // and written back into the box, so the points piled up.
  const target = '13726.43'
  for (let i = 1; i <= target.length; i++) {
    const sofar = target.slice(0, i)
    const got = centsFromText(sofar)
    // Only "13726." has no cents part yet; everything else is a real figure.
    if (sofar === '13726.') assert.equal(got, 1372600)
    else assert.ok(got !== null && Number.isInteger(got), sofar)
  }
  assert.equal(centsFromText(target), 1372643)
})

test('cents come back out as dollars with two decimals', () => {
  assert.equal(centsToText(1372643), '13726.43')
  assert.equal(centsToText(0), '0.00')
  assert.equal(centsToText(-15025), '-150.25')
  assert.equal(centsToText(5), '0.05')
})

test('a figure survives a round trip', () => {
  for (const cents of [0, 1, 99, 100, 143, 24200, 443030, 1169183, -15025]) {
    assert.equal(centsFromText(centsToText(cents)), cents)
  }
})
