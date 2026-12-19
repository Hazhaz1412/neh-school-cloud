// Pure domain rules and validation — no AWS calls, so `node --test` can cover them.
// NEH School Online: boards, scores, prices, chat text, telemetry event names.

export const ROOM_ID = 'san-xuong';
export const START_MONEY = 300;
export const MAX_CHAT_LENGTH = 280;
// The free skin every player owns; bought skins live in the shop with kind 'skin'.
export const DEFAULT_SKIN = 'skin-mac-dinh';

// Metric larger number = better, or lower = better (times). `max` bounds input.
export const BOARDS = {
  'night1:speed': { label: 'Đêm 1 — thoát nhanh nhất', unit: 'giây', lowerIsBetter: true, min: 1, max: 86400 },
  'night0:speed': { label: 'Đêm 0 — thoát nhanh nhất', unit: 'giây', lowerIsBetter: true, min: 1, max: 86400 },
  'chess:wins': { label: 'Cờ vua — số ván thắng', unit: 'ván', lowerIsBetter: false, min: 0, max: 100000 },
  'caro:wins': { label: 'Caro — số ván thắng', unit: 'ván', lowerIsBetter: false, min: 0, max: 100000 },
};

export const SORT_MAX = 9_999_999_999;
const PAD_WIDTH = 10;

export function boardOf(name) {
  return Object.prototype.hasOwnProperty.call(BOARDS, name) ? BOARDS[name] : null;
}

// Sort key is a zero-padded number so DynamoDB ascending order yields the best players first,
// then the playerId makes the key unique. Lower-is-better boards keep the score as is.
export function sortKeyFor(boardName, score, playerId) {
  const board = boardOf(boardName);
  if (!board) throw new Error('unknown board');
  const rank = board.lowerIsBetter ? score : SORT_MAX - score;
  return `${String(rank).padStart(PAD_WIDTH, '0')}#${playerId}`;
}

export function validateScore(boardName, score) {
  const board = boardOf(boardName);
  if (!board) return { ok: false, code: 'UNKNOWN_BOARD', message: 'Bảng xếp hạng không tồn tại.' };
  if (typeof score !== 'number' || !Number.isFinite(score) || !Number.isInteger(score)) {
    return { ok: false, code: 'BAD_SCORE', message: 'Điểm phải là số nguyên.' };
  }
  if (score < board.min || score > board.max) {
    return { ok: false, code: 'BAD_SCORE', message: `Điểm phải trong khoảng ${board.min}..${board.max}.` };
  }
  return { ok: true };
}

export function isBetter(boardName, score, previous) {
  const board = boardOf(boardName);
  if (!board) return false;
  if (previous === undefined || previous === null) return true;
  return board.lowerIsBetter ? score < previous : score > previous;
}

export function effectivePrice(price, discountPct) {
  const p = Number(price) || 0;
  const d = Math.min(100, Math.max(0, Number(discountPct) || 0));
  return Math.round((p * (100 - d)) / 100);
}

export function computeTotal(price, discountPct, qty) {
  return effectivePrice(price, discountPct) * qty;
}

export function parseQty(value) {
  const qty = typeof value === 'string' ? Number(value) : value;
  if (!Number.isInteger(qty) || qty < 1 || qty > 99) return null;
  return qty;
}

export function cleanChat(text) {
  if (typeof text !== 'string') return null;
  // eslint-disable-next-line no-control-regex
  const cleaned = text.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (cleaned.length === 0 || cleaned.length > MAX_CHAT_LENGTH) return null;
  return cleaned;
}

export function cleanText(text, { min = 1, max = 2000 } = {}) {
  if (typeof text !== 'string') return null;
  // eslint-disable-next-line no-control-regex
  const cleaned = text.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim();
  if (cleaned.length < min || cleaned.length > max) return null;
  return cleaned;
}

export function cleanDisplayName(name) {
  if (typeof name !== 'string') return 'Học sinh';
  // eslint-disable-next-line no-control-regex
  const cleaned = name.replace(/[\u0000-\u001f\u007f<>"&]/g, '').trim().slice(0, 40);
  return cleaned.length ? cleaned : 'Học sinh';
}

export function telemetryEventName(name) {
  return typeof name === 'string' && /^[a-z][a-z0-9_.-]{2,39}$/.test(name);
}

export function validateSave(save) {
  if (save === null || typeof save !== 'object' || Array.isArray(save)) {
    return { ok: false, code: 'BAD_SAVE', message: 'Bản lưu phải là một đối tượng JSON.' };
  }
  let size;
  try {
    size = JSON.stringify(save).length;
  } catch {
    return { ok: false, code: 'BAD_SAVE', message: 'Bản lưu không tuần tự hoá được.' };
  }
  if (size > 32000) return { ok: false, code: 'SAVE_TOO_LARGE', message: 'Bản lưu vượt 32 KB.' };
  return { ok: true, size };
}

export function dayInTimezone(date, timeZone = 'Asia/Ho_Chi_Minh') {
  // en-CA gives YYYY-MM-DD.
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' })
    .format(date);
}

export function dayOfYear(date, timeZone = 'Asia/Ho_Chi_Minh') {
  const day = dayInTimezone(date, timeZone);
  const [y, m, d] = day.split('-').map(Number);
  const start = Date.UTC(y, 0, 1);
  const cur = Date.UTC(y, m - 1, d);
  return Math.floor((cur - start) / 86400000) + 1;
}
