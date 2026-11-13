export function isLocalPart(s) {
  if (typeof s !== "string" || s.length < 1 || s.length > 64) return false;
  if (s.includes("..")) return false;
  return /^[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?$/.test(s) || /^[a-z0-9]$/.test(s);
}

export function isEmail(s) {
  return typeof s === "string" && s.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s);
}
