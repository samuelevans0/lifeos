// Shared Temp Mail address helpers: display name, sort order, and the two
// readings of an address's remaining life -- the countdown text and the
// fraction of its lifetime still left.
//
// This file used to also hold mountAddressPane, a left-hand rail of
// "tear-off tabs". That pane was replaced by the full-width address landing
// (tempmail-address-landing.js) and its code, along with ~90 lines of CSS
// for it, has been removed rather than left to rot.

export const MAIL_DOMAIN = "374585.xyz";

export function addressDisplayName(addr) {
  return addr.label || addr.localPart;
}

// The full address. The list endpoint returns the local part and the label
// but only some responses carry the assembled email, so it is built here
// rather than assumed -- every surface that shows an address uses this one
// function instead of each concatenating its own.
export function addressEmail(addr) {
  return addr.email || `${addr.localPart}@${MAIL_DOMAIN}`;
}

export function sortAddressesNewestFirst(addresses) {
  return [...addresses].sort((a, b) => b.createdAt - a.createdAt);
}

// Largest sensible unit, matching a countdown a person reads at a glance
// rather than a precise duration. "urgent" (under an hour left, or already
// expired) drives the --warn/--bad coloring in app.css -- reusing the
// chassis's existing status language rather than inventing a fourth color.
export function formatExpiry(expiresAt, nowSec = Math.floor(Date.now() / 1000)) {
  if (expiresAt == null) return { text: "No expiration", urgent: false };
  const remaining = expiresAt - nowSec;
  if (remaining <= 0) return { text: "expired", urgent: true };
  const days = Math.floor(remaining / 86400);
  if (days >= 1) return { text: `expires in ${days}d`, urgent: false };
  const hours = Math.floor(remaining / 3600);
  if (hours >= 1) return { text: `expires in ${hours}h`, urgent: false };
  const minutes = Math.max(1, Math.floor(remaining / 60));
  return { text: `expires in ${minutes}m`, urgent: true };
}

// The burn bar: how much of this address's life is left, 0..1, as a share of
// the span it was given when it was minted. Null whenever there is no span to
// measure against -- an address set to burn manually has no end, and a
// freshly-created one comes back from POST /addresses without a createdAt, so
// there is nothing to divide by until the next list refresh fills it in.
// A bar is a proportion; showing one computed from a guessed denominator
// would be a worse answer than showing none.
export function expiryProgress(addr, nowSec = Math.floor(Date.now() / 1000)) {
  if (!addr || addr.expiresAt == null || addr.createdAt == null) return null;
  const span = addr.expiresAt - addr.createdAt;
  if (!(span > 0)) return null;
  const remaining = addr.expiresAt - nowSec;
  return Math.min(1, Math.max(0, remaining / span));
}
