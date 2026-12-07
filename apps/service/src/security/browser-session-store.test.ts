import { describe, expect, it } from "vitest";
import { AesGcmTokenProtector, hashBrowserSessionId, opaqueSessionId } from "./browser-session-store.js";

describe("browser session primitives", () => {
  it("generates opaque 256-bit identifiers and stores only their fixed-size hash", () => {
    const sessionId = opaqueSessionId();
    expect(sessionId).toMatch(/^[A-Za-z0-9_-]{43}$/u);
    expect(hashBrowserSessionId(sessionId)).toMatch(/^[A-Za-z0-9_-]{43}$/u);
    expect(hashBrowserSessionId(sessionId)).not.toBe(sessionId);
  });

  it("encrypts provider tokens with authenticated encryption and rejects tampering", () => {
    const protector = new AesGcmTokenProtector(Buffer.alloc(32, 3));
    const encrypted = protector.encrypt("access-token-secret");
    expect(encrypted).not.toContain("access-token-secret");
    expect(protector.decrypt(encrypted)).toBe("access-token-secret");
    const [version, iv, , ciphertext] = encrypted.split(".");
    const tampered = `${version}.${iv}.${Buffer.alloc(16, 0).toString("base64url")}.${ciphertext}`;
    expect(() => protector.decrypt(tampered)).toThrow();
  });

  it("rejects keys that do not meet the 256-bit requirement", () => {
    expect(() => new AesGcmTokenProtector(Buffer.alloc(16))).toThrow(/256 bits/);
  });
});
