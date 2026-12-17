// Apple Pay purchases: the parts the Worker (src/api/wallet.js) and the app
// (client/core/wallet-model.js) must agree on.

export const WALLET_TAP = "wallet_tap";
export const WALLET_CARD = "wallet_card";

export async function sha256Hex(text) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// One record per card name, so linking a card on two devices is one row.
export const cardId = async (name) => `wallet-card-${(await sha256Hex(name.trim().toLowerCase())).slice(0, 32)}`;

const SIGNS = { "$": "USD", "US$": "USD", "€": "EUR", "£": "GBP", "CA$": "CAD", "A$": "AUD", "AU$": "AUD", "NZ$": "NZD", "MX$": "MXN", "HK$": "HKD", "S$": "SGD", "R$": "BRL", "₹": "INR", "₩": "KRW", "¥": "JPY", "CN¥": "CNY", "JP¥": "JPY" };

// "$1,234.56", "12,34 €", "CA$8.00", "-$5.00", 4.5. Returns { amount, currency,
// refund }. amount is never negative, and is null when the text holds no amount
// that reads only one way; currency is null when its sign is not one we know.
export function parseAmount(value) {
  if (typeof value === "number") return { amount: cap(Math.abs(value)), currency: "USD", refund: value < 0 };
  const text = String(value ?? "").replace(/[\s\u00a0\u202f]/g, "");
  const number = text.match(/\d[\d.,]*/)?.[0].replace(/[.,]$/, "") ?? "";
  const around = text.replace(/\d[\d.,]*/, "").toUpperCase();
  const refund = /^[-−]|[-−]$|^\(.*\)$/.test(around);
  const sign = around.replace(/^[-−(]|[-−)]$/g, "");
  const currency = sign === "" ? "USD" : SIGNS[sign] ?? (/^[A-Z]{3}$/.test(sign) ? sign : null);
  if (!number) return { amount: null, currency, refund };
  const last = Math.max(number.lastIndexOf("."), number.lastIndexOf(","));
  const cents = last >= 0 && number.length - last - 1 <= 2;
  const whole = (cents ? number.slice(0, last) : number);
  if (!/^[1-9]\d{0,2}([.,])\d{3}(\1\d{3})*$|^\d+$/.test(whole)) return { amount: null, currency, refund };
  const amount = Number(whole.replace(/[.,]/g, "") + (cents ? `.${number.slice(last + 1)}` : ""));
  return { amount: cap(amount), currency, refund };
}

const cap = (n) => (n < 1e9 ? Math.round(n * 100) / 100 : null);
