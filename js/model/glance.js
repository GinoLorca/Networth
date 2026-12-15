/**
 * The glance file (ARCHITECTURE.md section 3.12): the Board's three headline figures as one small file per device, for
 * a reader off the device (a Home Screen widget fed once a day). Pure: the record in, the file out.
 *
 *   glance/<device>.json  { format: "glance/1", device, writtenAt, dataAt, day, worth, cash, payday }
 *
 * - worth:  { cents, perDay, live }  the net-worth figure the Board shows first: the live estimate when one is made
 *                                 (pay or bills accrue, a move is tapped in or a payment marked), else the figure at the bank.
 *                                 The live figure rises through the day (4.5), so the file holds it as it stood at the start of
 *                                 the game day `day` (whole cents) and `perDay`, how much it rises in a day
 *                                 (0 when it does not): the figure now is cents + perDay × the share of days since. So the
 *                                 file does not change, and is not written, with each minute that passes
 * - cash:   { cents, approx, lastsTo, trouble }  cash on hand as the clock shows it; `approx` when Cash in hand is part of it
 *                                 and is not exactly the owner's latest count; `lastsTo` the day the runway reaches (day +
 *                                 runway days), null while the runway is not known; `trouble` the clock's own flag
 * - payday: { next, later, awaited }  the clock's next payday, up to 3 scheduled paydays after it, and a scheduled payday
 *                                 whose deposit is not on the record yet; days 'YYYY-MM-DD', nulls and [] when none
 *
 * Dates, not counts of days, so a reader counts down by itself between readings. Amounts are integer cents. No
 * merchant, account name, account id, bank or institution name, payer name or transaction is in it.
 */

import { addDays, gameDayStartMs, isYmd } from './dates.js';
import { makeLedger } from './ledger.js';

export const GLANCE_FORMAT = 'glance/1';
/** The marker that turns the glance on for every device: glance/on.json, `{ "format": "glance-on/1" }`. */
export const GLANCE_ON_FORMAT = 'glance-on/1';
const GLANCE_ON_MAX_BYTES = 1024;

function isoOf(ms) {
  return new Date(ms).toISOString();
}

function cents(n) {
  return Number.isFinite(n) ? Math.round(n) : 0;
}

function dayOrNull(day) {
  return isYmd(day) ? day : null;
}

/**
 * The device's glance file.
 * @param {object} state
 * @param {number} nowMs
 * @param {string} device  the device's own id (wrap.js deviceId)
 * @param {{ cashApprox?: boolean }} [opts]  cashApprox: Cash in hand is in the cash figure and is not the latest count
 *   (the Board's ≈, decided in views/income-words.js)
 */
export function exportGlance(state, nowMs, device, opts = {}) {
  const ledger = makeLedger(state, nowMs);
  const pos = ledger.position();
  const clock = ledger.clock();
  const today = ledger.today;
  const live = !!(pos.smoothing || pos.provisional > 0 || pos.provisionalIn > 0);
  const hour = state && state.settings ? state.settings.rolloverHour : null;
  const rollover = Number.isFinite(hour) && hour >= 0 && hour < 24 ? hour : 0; // ledger rolloverOf
  const rate = live && Number.isFinite(pos.rate) ? pos.rate : 0;
  const since = Math.max(0, (nowMs - gameDayStartMs(today, rollover)) / 1000);
  const daySeconds = Math.max(1, (gameDayStartMs(addDays(today, 1), rollover) - gameDayStartMs(today, rollover)) / 1000);
  const runway = Number.isInteger(clock.runwayDays) && clock.runwayDays >= 0 ? clock.runwayDays : null;
  const next = dayOrNull(clock.nextPayday);
  return {
    format: GLANCE_FORMAT,
    device,
    writtenAt: isoOf(nowMs),
    dataAt: Number.isFinite(pos.dataAt) && pos.dataAt > 0 ? isoOf(pos.dataAt) : null,
    day: today,
    worth: { cents: cents(live ? pos.live - rate * since : pos.bank), perDay: Math.round(rate * daySeconds), live },
    cash: {
      cents: cents(clock.cash),
      approx: !!opts.cashApprox,
      lastsTo: runway === null ? null : addDays(today, runway),
      trouble: !!clock.trouble,
    },
    payday: {
      next,
      later: next === null ? [] : (Array.isArray(clock.laterPaydays) ? clock.laterPaydays : []).filter(isYmd).slice(0, 3),
      awaited: dayOrNull(clock.payAwaited),
    },
  };
}

/**
 * Whether glance/on.json turns the glance on: a JSON object in the format glance-on/1 (read strictly; anything else is
 * off). `text` null (no file) is off.
 * @param {string|null} text
 */
export function glanceOn(text) {
  if (typeof text !== 'string' || text.length > GLANCE_ON_MAX_BYTES) return false;
  try {
    const raw = JSON.parse(text);
    return !!raw && typeof raw === 'object' && !Array.isArray(raw) && raw.format === GLANCE_ON_FORMAT;
  } catch {
    return false;
  }
}
