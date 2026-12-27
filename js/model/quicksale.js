/**
 * What an asset would bring if it had to be sold within days, as an amount and as a share of what it is worth
 * (the share is account.quickSale, 0..1). The owner gives whichever they know; the other is worked out here.
 *
 * Amounts are integer cents. The share is kept to full precision when it comes from an amount, so the amount
 * that is worked back out of it is the one the owner typed, to the cent.
 */

import { fmtPlain, toCents } from './money.js';

/** The share `back` is of `worth`; null when there is none to give (nothing given, worth nothing, or more than it is worth). */
export function shareOf(worth, back) {
  if (!Number.isFinite(worth) || !Number.isFinite(back) || worth <= 0 || back < 0 || back > worth) return null;
  return back / worth;
}

/** What `share` of `worth` comes to, in cents; null when either is missing. */
export function amountOf(worth, share) {
  if (!Number.isFinite(worth) || !Number.isFinite(share) || worth <= 0 || share < 0 || share > 1) return null;
  return Math.round(worth * share);
}

/** A share as the form prints it: a percentage with at most two decimals, '' for none. */
export function shareText(share) {
  return share == null || !Number.isFinite(share) ? '' : String(Math.round(share * 10000) / 100);
}

/** A typed percentage as a share; null when it is empty or not a number from 0 to 100. */
function typedShare(text) {
  const s = String(text == null ? '' : text).replace(/%\s*$/, '').trim();
  if (!/^(\d+\.?\d*|\.\d+)$/.test(s)) return null;
  const n = Number(s);
  return n <= 100 ? n / 100 : null;
}

/** The saved share when the text is how it is printed (the text is rounded, the saved share is not), else the typed one. */
function shareIn(text, saved) {
  const typed = typedShare(text);
  return typed != null && saved != null && shareText(typed) === shareText(saved) ? saved : typed;
}

/**
 * The two fields after one of the three was typed in.
 * @param {object} f
 *   changed  'value' | 'resale' | 'quick' | '' (nothing typed: fill in what follows)
 *   lead     which of the two the owner typed last: 'resale' | 'quick' | '' (neither: the share stands)
 *   worth    cents, or null when it is not known yet
 *   resale, quick   the texts in the two fields
 *   saved    the share on the record, or null
 * @returns {{lead: string, resale: string, quick: string}} the field just typed in is returned as it was
 */
export function follow({ changed, lead = '', worth, resale, quick, saved = null }) {
  const by = changed === 'resale' || changed === 'quick' ? changed : lead;
  if (by === 'resale') return { lead: by, resale, quick: shareText(shareOf(worth, String(resale).trim() ? toCents(resale) : null)) };
  const back = amountOf(worth, shareIn(quick, saved));
  return { lead: by, resale: back == null ? '' : fmtPlain(back), quick };
}

/**
 * The share to save. The amount decides, since it is the exact one of the two, unless the percentage as typed
 * already comes to that amount (50% stays 50%).
 * @param {{worth: number|null, back: number|null, share: number|null, saved: number|null}} f  cents, cents, 0..1, 0..1
 * @returns {{share: number|null, over: boolean}} over: the amount is more than the asset is worth
 */
export function settle({ worth, back, share, saved = null }) {
  const typed = share != null && saved != null && shareText(share) === shareText(saved) ? saved : share;
  if (back == null || !Number.isFinite(worth)) return { share: typed, over: false };
  if (back > worth) return { share: null, over: true };
  if (typed != null && amountOf(worth, typed) === back) return { share: typed, over: false };
  if (share != null && amountOf(worth, share) === back) return { share, over: false };
  const exact = shareOf(worth, back);
  return { share: exact == null ? typed : exact, over: false };
}
