import { describe, it, expect } from "vitest";
import {
  randomBytes, deriveMasterKey, deriveSubkey, authTokenFrom, kekFrom,
  generateDek, wrapDek, unwrapDek, importDek, encryptRecord, decryptRecord,
  makeVerifier, checkVerifier, generateRecoveryCode, toHex, fromHex, toB64, fromB64,
} from "../../client/core/crypto.js";

const ITER = 1000; // Tests use a low count for speed; production uses 600_000.

describe("encoding", () => {
  it("round-trips hex", () => {
    const b = randomBytes(32);
    expect(fromHex(toHex(b))).toEqual(b);
  });
  it("round-trips base64", () => {
    const b = randomBytes(40);
    expect(fromB64(toB64(b))).toEqual(b);
  });
});

describe("key derivation", () => {
  it("is deterministic for the same password and salt", async () => {
    const salt = randomBytes(16);
    const a = await deriveMasterKey("hunter2", salt, ITER);
    const b = await deriveMasterKey("hunter2", salt, ITER);
    expect(toHex(a)).toBe(toHex(b));
  });

  it("differs for a different password", async () => {
    const salt = randomBytes(16);
    const a = await deriveMasterKey("hunter2", salt, ITER);
    const b = await deriveMasterKey("hunter3", salt, ITER);
    expect(toHex(a)).not.toBe(toHex(b));
  });

  it("differs for a different salt", async () => {
    const a = await deriveMasterKey("hunter2", randomBytes(16), ITER);
    const b = await deriveMasterKey("hunter2", randomBytes(16), ITER);
    expect(toHex(a)).not.toBe(toHex(b));
  });

  it("SEPARATES the auth token from the wrapping key", async () => {
    const mk = await deriveMasterKey("hunter2", randomBytes(16), ITER);
    const auth = await deriveSubkey(mk, "samuelos:auth");
    const wrap = await deriveSubkey(mk, "samuelos:wrap");
    // If these ever match, the server could derive the wrapping key from
    // what it is sent at login, and the whole design collapses.
    expect(toHex(auth)).not.toBe(toHex(wrap));
  });

  it("produces a hex auth token", async () => {
    const mk = await deriveMasterKey("hunter2", randomBytes(16), ITER);
    expect(await authTokenFrom(mk)).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("data key wrapping", () => {
  it("round-trips through the password path", async () => {
    const mk = await deriveMasterKey("hunter2", randomBytes(16), ITER);
    const kek = await kekFrom(mk);
    const dek = await generateDek();
    const { iv, ciphertext } = await wrapDek(kek, dek);
    expect(toHex(await unwrapDek(kek, iv, ciphertext))).toBe(toHex(dek));
  });

  it("fails to unwrap with the wrong key", async () => {
    const dek = await generateDek();
    const kek1 = await kekFrom(await deriveMasterKey("right", randomBytes(16), ITER));
    const kek2 = await kekFrom(await deriveMasterKey("wrong", randomBytes(16), ITER));
    const { iv, ciphertext } = await wrapDek(kek1, dek);
    await expect(unwrapDek(kek2, iv, ciphertext)).rejects.toThrow();
  });

  it("lets a password change re-wrap the SAME data key", async () => {
    const dek = await generateDek();
    const oldKek = await kekFrom(await deriveMasterKey("old", randomBytes(16), ITER));
    const newKek = await kekFrom(await deriveMasterKey("new", randomBytes(16), ITER));

    const wrapped1 = await wrapDek(oldKek, dek);
    const recovered = await unwrapDek(oldKek, wrapped1.iv, wrapped1.ciphertext);
    const wrapped2 = await wrapDek(newKek, recovered);
    const finalDek = await unwrapDek(newKek, wrapped2.iv, wrapped2.ciphertext);

    // The data key survived the password change untouched, so no record
    // needs re-encrypting. This is the property Crossposter lacks.
    expect(toHex(finalDek)).toBe(toHex(dek));
  });

  it("supports a second wrapping under a recovery code", async () => {
    const dek = await generateDek();
    const code = generateRecoveryCode();
    const recKek = await kekFrom(await deriveMasterKey(code, randomBytes(16), ITER));
    const { iv, ciphertext } = await wrapDek(recKek, dek);
    expect(toHex(await unwrapDek(recKek, iv, ciphertext))).toBe(toHex(dek));
  });
});

describe("record encryption", () => {
  it("round-trips an object", async () => {
    const dek = await importDek(await generateDek(), false);
    const obj = { title: "Buy milk", due: "2026-08-11", notes: "semi-skimmed" };
    const { iv, ciphertext } = await encryptRecord(dek, obj);
    expect(await decryptRecord(dek, iv, ciphertext)).toEqual(obj);
  });

  it("produces a different ciphertext each time for the same plaintext", async () => {
    const dek = await importDek(await generateDek(), false);
    const a = await encryptRecord(dek, { x: 1 });
    const b = await encryptRecord(dek, { x: 1 });
    expect(toHex(a.ciphertext)).not.toBe(toHex(b.ciphertext));
  });

  it("rejects a tampered ciphertext", async () => {
    const dek = await importDek(await generateDek(), false);
    const { iv, ciphertext } = await encryptRecord(dek, { x: 1 });
    ciphertext[0] ^= 0xff;
    await expect(decryptRecord(dek, iv, ciphertext)).rejects.toThrow();
  });

  it("survives unicode", async () => {
    const dek = await importDek(await generateDek(), false);
    const obj = { title: "café ☕ 日本語" };
    const { iv, ciphertext } = await encryptRecord(dek, obj);
    expect(await decryptRecord(dek, iv, ciphertext)).toEqual(obj);
  });
});

describe("non-extractable import", () => {
  it("refuses to export a non-extractable data key", async () => {
    const key = await importDek(await generateDek(), false);
    expect(key.extractable).toBe(false);
    await expect(crypto.subtle.exportKey("raw", key)).rejects.toThrow();
  });
});

describe("verifier", () => {
  it("accepts the right key", async () => {
    const dek = await importDek(await generateDek(), false);
    const v = await makeVerifier(dek);
    expect(await checkVerifier(dek, v.iv, v.ciphertext)).toBe(true);
  });
  it("rejects a different key, distinguishing wrong password from corruption", async () => {
    const a = await importDek(await generateDek(), false);
    const b = await importDek(await generateDek(), false);
    const v = await makeVerifier(a);
    expect(await checkVerifier(b, v.iv, v.ciphertext)).toBe(false);
  });
});

describe("recovery code", () => {
  it("is 24 characters in six groups of four", () => {
    const code = generateRecoveryCode();
    expect(code).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){5}$/);
    expect(code.replace(/-/g, "")).toHaveLength(24);
  });
  it("excludes I, L, O and U to avoid transcription errors", () => {
    for (let i = 0; i < 50; i++) {
      expect(generateRecoveryCode()).not.toMatch(/[ILOU]/);
    }
  });
  it("is different every time", () => {
    expect(generateRecoveryCode()).not.toBe(generateRecoveryCode());
  });
});
