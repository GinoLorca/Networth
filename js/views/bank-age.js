/**
 * How old the bank data is, said the same way in the masthead, on Material and under the Board's net worth.
 *
 * The age is that of the oldest everyday balance among the accounts the bank still reports. One whose balance has stopped
 * while the others go on (a closed card, a bank whose link sticks: ledger balanceStopped, the rule of the Board's "No new
 * balance from …" note) does not date them all: it is named beside it with its own day. When every account has stopped, or
 * nothing has been read for days, the whole of the bank data is old and is said to be.
 */

import { diffDays, fmtDate, fmtTime, gameDay } from '../model/dates.js';
import { accountShort } from '../model/schema.js';
import { phrase } from '../model/words.js';
import { oneLine } from '../ui/dom.js';

/** Days after which a date is given with its year, as in the Board's notes. */
const FAR_DAYS = 180;
const MAX_NAME = 28;

/** "Rewards Card from Jun 4", "2 accounts older", or '' when every everyday account still reports. */
export function behindWords(ctx) {
  const { stopped } = ctx.d.position;
  if (!stopped.length) return '';
  if (stopped.length > 1) return stopped.length + ' accounts older';
  const day = gameDay(stopped[0].at, ctx.state.settings.rolloverHour);
  const name = accountShort(ctx.d.account(stopped[0].id), ctx.words).replace(/\s+/g, ' ').trim();
  const short = name.length > MAX_NAME ? name.slice(0, MAX_NAME - 1).trimEnd() + '…' : name;
  return short + ' ' + oneLine('from ' + fmtDate(day, diffDays(day, ctx.today) > FAR_DAYS ? 'medium' : 'short'));
}

/** How fresh the bank data is: a state for the masthead's sync mark and one quiet line; `behind` when it names an account. */
export function syncStatus(ctx) {
  if (ctx.demo) return { state: 'sample', lead: phrase('app.sample', ctx.words), rest: '' };
  const s = ctx.sync;
  if (s.busy) return { state: 'syncing', lead: (s.step || 'Checking the bank') + '…', rest: '' };
  if (!s.linked || s.status === 'relink') return { state: 'reconnect', lead: 'Reconnect the bank', rest: '' };
  if (!s.lastOk) return { state: 'old', lead: 'Waiting', rest: ' for the first sync' };
  const at = ctx.d.position.feedAt || s.lastOk;
  const age = diffDays(gameDay(at, ctx.state.settings.rolloverHour), ctx.today);
  const behind = behindWords(ctx);
  const after = (behind ? ' · ' + behind : '') + (s.status === 'error' ? ' · the last check did not go through' : '');
  const said = (state, how) => ({ state, lead: 'Bank data', rest: ' ' + how + after, behind: behind !== '' });
  if (age <= 0) return said('fresh', 'from ' + fmtTime(at));
  if (age === 1) return said('aging', 'from yesterday, ' + fmtTime(at));
  return said('old', age + ' days old');
}
