// Received mail is rendered in an opaque-origin iframe. Links are sanitized
// to target a fresh tab, so the one capability this frame needs is opening
// that tab. The new tab must escape the sandbox or a normal web page would
// arrive without its own scripts, storage, or navigation.
export const EMAIL_FRAME_SANDBOX = "allow-popups allow-popups-to-escape-sandbox";
