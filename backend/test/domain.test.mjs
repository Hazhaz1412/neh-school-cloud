// Unit tests for the pure domain rules (no AWS calls).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  boardOf,
  sortKeyFor,
  validateScore,
  isBetter,
  effectivePrice,
  computeTotal,
  parseQty,
  cleanChat,
  cleanText,
  cleanDisplayName,
  telemetryEventName,
  validateSave,
  dayOfYear,
  dayInTimezone,
  SORT_MAX,
} from '../src/lib/domain.mjs';

test('boards: known boards only', () => {
  assert.ok(boardOf('night1:speed'));
  assert.equal(boardOf('night1:speed').lowerIsBetter, true);
  assert.equal(boardOf('chess:wins').lowerIsBetter, false);
  assert.equal(boardOf('nope'), null);
});

test('sortKey puts the best score first when queried ascending', () => {
  const fast = sortKeyFor('night1:speed', 60, 'alice');
  const slow = sortKeyFor('night1:speed', 600, 'alice');
  assert.ok(fast < slow);

  const lowWins = sortKeyFor('chess:wins', 3, 'alice');
  const highWins = sortKeyFor('chess:wins', 30, 'alice');
  assert.ok(highWins < lowWins);
  assert.equal(highWins, `${String(SORT_MAX - 30).padStart(10, '0')}#alice`);
});

test('validateScore enforces integer and bounds', () => {
  assert.equal(validateScore('night1:speed', 120).ok, true);
  assert.equal(validateScore('night1:speed', 0).ok, false);
  assert.equal(validateScore('night1:speed', 1.5).ok, false);
  assert.equal(validateScore('night1:speed', '120').ok, false);
  assert.equal(validateScore('chess:wins', 0).ok, true);
  assert.equal(validateScore('unknown', 1).code, 'UNKNOWN_BOARD');
});

test('isBetter: lower is better for times, higher for wins', () => {
  assert.equal(isBetter('night1:speed', 100, 120), true);
  assert.equal(isBetter('night1:speed', 120, 100), false);
  assert.equal(isBetter('chess:wins', 5, 4), true);
  assert.equal(isBetter('chess:wins', 4, 4), false);
  assert.equal(isBetter('chess:wins', 1, undefined), true);
});

test('pricing: discount and qty', () => {
  assert.equal(effectivePrice(90, 20), 72);
  assert.equal(effectivePrice(90, 0), 90);
  assert.equal(effectivePrice(90, 150), 0);
  assert.equal(computeTotal(90, 20, 3), 216);
  assert.equal(computeTotal(10, 0, 1), 10);
});

test('parseQty bounds', () => {
  assert.equal(parseQty(1), 1);
  assert.equal(parseQty('3'), 3);
  assert.equal(parseQty('abc'), null);
  assert.equal(parseQty(0), null);
  assert.equal(parseQty(100), null);
  assert.equal(parseQty(1.5), null);
});

test('cleanChat strips control chars and enforces length', () => {
  assert.equal(cleanChat('  xin chào  '), 'xin chào');
  assert.equal(cleanChat('a\u0007b'), 'a b');
  assert.equal(cleanChat(''), null);
  assert.equal(cleanChat('x'.repeat(281)), null);
  assert.equal(cleanChat(123), null);
});

test('cleanText / cleanDisplayName / telemetryEventName', () => {
  assert.equal(cleanText('  hi  ', { min: 2, max: 10 }), 'hi');
  assert.equal(cleanText('x', { min: 2, max: 10 }), null);
  assert.equal(cleanDisplayName('<b>Huan</b>'), 'bHuan/b');
  assert.equal(cleanDisplayName(''), 'Học sinh');
  assert.equal(telemetryEventName('game_start'), true);
  assert.equal(telemetryEventName('GameStart'), false);
  assert.equal(telemetryEventName('ab'), false);
});

test('validateSave rejects non-objects and oversized saves', () => {
  assert.equal(validateSave({ chapter: 1 }).ok, true);
  assert.equal(validateSave([]).ok, false);
  assert.equal(validateSave(null).ok, false);
  assert.equal(validateSave({ blob: 'x'.repeat(33000) }).code, 'SAVE_TOO_LARGE');
});

test('date helpers use the Vietnam timezone', () => {
  // 2026-12-31T18:00Z is already 2027-01-01 01:00 in +07.
  const d = new Date('2026-12-31T18:00:00Z');
  assert.equal(dayInTimezone(d, 'Asia/Ho_Chi_Minh'), '2027-01-01');
  assert.equal(dayOfYear(new Date('2026-01-01T03:00:00Z'), 'Asia/Ho_Chi_Minh'), 1);
  assert.equal(dayOfYear(new Date('2026-12-31T03:00:00Z'), 'Asia/Ho_Chi_Minh'), 365);
});
