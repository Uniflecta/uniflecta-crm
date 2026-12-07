import { describe, expect, it, vi } from "vitest";
import { Algorithm, verify } from "@node-rs/argon2";
import {
  DatabaseLocalCredentialStore,
  DefaultLocalAuthenticationService,
  LocalAuthenticationDisabledError,
  LocalAuthenticationRejectedError,
  LocalCredentialConflictError,
  LocalCredentialPolicyError,
  normalizeUsername,
  type LocalCredentialRecord,
  type LocalCredentialStore,
} from "./local-authentication.js";

const tenantId = "10000000-0000-4000-8000-000000000001";
const actorId = "20000000-0000-4000-8000-000000000002";
const now = new Date(Date.now() - 1_000);
const baseRecord: LocalCredentialRecord = {
  actorId,
  tenantId,
  username: "Alice",
  passwordHash: "",
  version: 1,
  credentialStatus: "active",
  actorStatus: "active",
  tenantStatus: "active",
  membershipStatus: "active",
  membershipEffectiveFrom: now,
  membershipEffectiveUntil: null,
  tenantLocalAuthenticationEnabled: true,
};

function makeHarness(record: LocalCredentialRecord | null = baseRecord) {
  const state = { record };
  const store: LocalCredentialStore = {
    findForAuthentication: vi.fn(async () => state.record),
    findForActor: vi.fn(async () => state.record),
    create: vi.fn(async (_tenantId, _actorId, username, passwordHash) => {
      state.record = { ...baseRecord, username, passwordHash };
    }),
    updatePassword: vi.fn(async (_tenantId, _actorId, expectedVersion, passwordHash) => {
      if (!state.record || state.record.version !== expectedVersion) return false;
      state.record = { ...state.record, passwordHash, version: expectedVersion + 1 };
      return true;
    }),
  };
  const authorizer = {
    authorizeEnrollment: vi.fn(async () => true),
    authorizePasswordChange: vi.fn(async () => true),
  };
  return {
    state,
    store,
    authorizer,
    service: new DefaultLocalAuthenticationService(store, {
      enabled: true,
      minimumPasswordLength: 15,
    }, authorizer),
  };
}

describe("local username/password authentication", () => {
  it("atomically bumps actor security state and revokes sessions after a stored password change", async () => {
    const updatedTables: Array<{ table: unknown; values: Record<string, unknown> }> = [];
    const eligibilityQuery = {
      from: () => eligibilityQuery,
      innerJoin: () => eligibilityQuery,
      where: () => eligibilityQuery,
      limit: async () => [{ actorId }],
    };
    const transaction = {
      select: vi.fn(() => eligibilityQuery),
      update: vi.fn((table: unknown) => ({
        set: (values: Record<string, unknown>) => {
          updatedTables.push({ table, values });
          return {
            where: () => ({ returning: async () => [{ id: "credential-id" }] }),
          };
        },
      })),
    };
    const database = {
      orm: {
        transaction: (operation: (tx: typeof transaction) => Promise<boolean>) => operation(transaction),
      },
    };
    const store = new DatabaseLocalCredentialStore(database as never);
    const passwordHash = "$argon2id$v=19$m=19456,t=2,p=1$c2FsdA$aGFzaA";

    await expect(store.updatePassword(tenantId, actorId, 1, passwordHash)).resolves.toBe(true);

    expect(updatedTables).toHaveLength(4);
    expect(updatedTables[0].values).toMatchObject({ passwordHash, version: expect.anything() });
    expect(updatedTables[1].values).toHaveProperty("securityVersion");
    expect(updatedTables[2].values).toMatchObject({ status: "revoked", revokedAt: expect.any(Date) });
    expect(updatedTables[2].values).toHaveProperty("version");
    expect(updatedTables[3].values).toMatchObject({ revokedAt: expect.any(Date) });
  });

  it("does not invalidate sessions when the credential version check loses a race", async () => {
    const updatedTables: unknown[] = [];
    const eligibilityQuery = {
      from: () => eligibilityQuery,
      innerJoin: () => eligibilityQuery,
      where: () => eligibilityQuery,
      limit: async () => [{ actorId }],
    };
    const transaction = {
      select: vi.fn(() => eligibilityQuery),
      update: vi.fn((table: unknown) => ({
        set: () => {
          updatedTables.push(table);
          return { where: () => ({ returning: async () => [] }) };
        },
      })),
    };
    const database = {
      orm: {
        transaction: (operation: (tx: typeof transaction) => Promise<boolean>) => operation(transaction),
      },
    };
    const store = new DatabaseLocalCredentialStore(database as never);

    await expect(store.updatePassword(tenantId, actorId, 1, "$argon2id$v=19$m=19456,t=2,p=1$c2FsdA$aGFzaA"))
      .resolves.toBe(false);
    expect(updatedTables).toHaveLength(1);
  });

  it("normalizes usernames consistently using compatibility normalization and case folding", () => {
    expect(normalizeUsername("  ALICE  ")).toBe("alice");
    expect(normalizeUsername("Ａlice")).toBe("alice");
  });

  it("rejects malformed, oversized stored hashes without exposing parser errors", async () => {
    const { service } = makeHarness({ ...baseRecord, passwordHash: "not-an-argon2-hash" });
    await expect(service.authenticate({ tenantId, username: "Alice", password: "candidate password" }))
      .rejects.toBeInstanceOf(LocalAuthenticationRejectedError);
  });

  it("rejects an unusable Argon2 verifier record without exposing its contents", async () => {
    const { service, state } = makeHarness();
    state.record = { ...baseRecord, passwordHash: "secret-not-a-valid-hash" };
    await expect(service.authenticate({ tenantId, username: "Alice", password: "candidate password" }))
      .rejects.toBeInstanceOf(LocalAuthenticationRejectedError);
  });

  it("rejects expired and not-yet-active memberships", async () => {
    const passwordHash = await (await import("@node-rs/argon2")).hash("correct horse battery staple", {
      algorithm: Algorithm.Argon2id,
      memoryCost: 19_456,
      timeCost: 2,
      parallelism: 1,
      outputLen: 32,
    });
    const expired = makeHarness({
      ...baseRecord,
      passwordHash,
      membershipEffectiveUntil: new Date(Date.now() - 1),
    });
    await expect(expired.service.authenticate({ tenantId, username: "Alice", password: "correct horse battery staple" }))
      .rejects.toBeInstanceOf(LocalAuthenticationRejectedError);

    const future = makeHarness({
      ...baseRecord,
      passwordHash,
      membershipEffectiveFrom: new Date(Date.now() + 60_000),
    });
    await expect(future.service.authenticate({ tenantId, username: "Alice", password: "correct horse battery staple" }))
      .rejects.toBeInstanceOf(LocalAuthenticationRejectedError);
  });

  it("rejects malformed and oversized passwords without exposing policy details at sign-in", async () => {
    const { service } = makeHarness();
    await expect(service.authenticate({ tenantId, username: "bad username", password: "candidate password" }))
      .rejects.toBeInstanceOf(LocalAuthenticationRejectedError);
    await expect(service.authenticate({ tenantId, username: "Alice", password: "x".repeat(1_025) }))
      .rejects.toBeInstanceOf(LocalAuthenticationRejectedError);
  });

  it("rejects malformed Unicode passwords during enrollment", async () => {
    const { service } = makeHarness();
    const malformedPassword = `${"a".repeat(15)}\uD800`;
    expect([...malformedPassword].length).toBe(16);
    expect(malformedPassword.charCodeAt(15)).toBeGreaterThanOrEqual(0xd800);
    await expect(service.enroll({ tenantId, actorId, username: "Alice", password: malformedPassword }))
      .rejects.toBeInstanceOf(LocalCredentialPolicyError);
  });

  it("enrolls with a salted Argon2id verifier and never stores the supplied password", async () => {
    const { service, store, state, authorizer } = makeHarness();
    const password = "correct horse battery staple";
    await service.enroll({ tenantId, actorId, username: "Alice", password });
    const storedHash = state.record?.passwordHash ?? "";
    expect(storedHash).toMatch(/^\$argon2id\$/);
    expect(storedHash).not.toContain(password);
    expect(await verify(storedHash, password, { algorithm: Algorithm.Argon2id })).toBe(true);
    expect(store.create).toHaveBeenCalledOnce();
    expect(authorizer.authorizeEnrollment).toHaveBeenCalledWith(tenantId, actorId);
  });

  it("generates distinct password verifiers using random salts", async () => {
    const first = makeHarness();
    const second = makeHarness();
    const password = "correct horse battery staple";
    await first.service.enroll({ tenantId, actorId, username: "Alice", password });
    await second.service.enroll({ tenantId, actorId, username: "Bob", password });
    expect(first.state.record?.passwordHash).not.toBe(second.state.record?.passwordHash);
  });

  it("authenticates case-insensitive tenant usernames and returns a versioned identity only", async () => {
    const passwordHash = await (await import("@node-rs/argon2")).hash("correct horse battery staple", {
      algorithm: Algorithm.Argon2id,
      memoryCost: 19_456,
      timeCost: 2,
      parallelism: 1,
      outputLen: 32,
    });
    const { service } = makeHarness({ ...baseRecord, passwordHash });
    await expect(service.authenticate({ tenantId, username: " ALICE ", password: "correct horse battery staple" }))
      .resolves.toEqual({
        contractVersion: "m09.v1",
        issuer: `urn:uniflecta:local:${tenantId}`,
        subjectId: actorId,
      });
  });

  it.each([
    { record: null, label: "unknown username" },
    { record: { ...baseRecord, credentialStatus: "disabled" }, label: "disabled credential" },
    { record: { ...baseRecord, actorStatus: "suspended" }, label: "suspended actor" },
    { record: { ...baseRecord, tenantStatus: "suspended" }, label: "suspended tenant" },
    { record: { ...baseRecord, membershipStatus: "suspended" }, label: "suspended membership" },
    { record: { ...baseRecord, tenantLocalAuthenticationEnabled: false }, label: "tenant local auth disabled" },
  ])("rejects $label without disclosing account state", async ({ record }) => {
    const correctPassword = "correct horse battery staple";
    const passwordHash = await (await import("@node-rs/argon2")).hash(correctPassword, {
      algorithm: Algorithm.Argon2id,
      memoryCost: 19_456,
      timeCost: 2,
      parallelism: 1,
      outputLen: 32,
    });
    const { service } = makeHarness(record ? { ...record, passwordHash } as LocalCredentialRecord : null);
    await expect(service.authenticate({ tenantId, username: "Alice", password: correctPassword }))
      .rejects.toBeInstanceOf(LocalAuthenticationRejectedError);
  });

  it("rejects an incorrect password with the same generic error", async () => {
    const passwordHash = await (await import("@node-rs/argon2")).hash("correct horse battery staple", {
      algorithm: Algorithm.Argon2id,
      memoryCost: 19_456,
      timeCost: 2,
      parallelism: 1,
      outputLen: 32,
    });
    const { service } = makeHarness({ ...baseRecord, passwordHash });
    await expect(service.authenticate({ tenantId, username: "Alice", password: "wrong password" }))
      .rejects.toBeInstanceOf(LocalAuthenticationRejectedError);
  });

  it("maps credential-store outages to a safe unavailable error", async () => {
    const { service, store } = makeHarness();
    vi.mocked(store.findForAuthentication).mockRejectedValue(new Error("database password leaked"));
    await expect(service.authenticate({ tenantId, username: "Alice", password: "candidate password" }))
      .rejects.toMatchObject({ message: "Local authentication is temporarily unavailable." });
  });

  it("requires administrator authorization and enforces password/username policy", async () => {
    const { service, authorizer } = makeHarness();
    await expect(service.enroll({ tenantId, actorId, username: "x", password: "short" }))
      .rejects.toBeInstanceOf(LocalCredentialPolicyError);
    authorizer.authorizeEnrollment.mockResolvedValue(false);
    await expect(service.enroll({ tenantId, actorId, username: "Alice", password: "correct horse battery staple" }))
      .rejects.toBeInstanceOf(LocalCredentialConflictError);
  });

  it("maps authorization infrastructure failures to a safe unavailable error", async () => {
    const { service, authorizer } = makeHarness();
    authorizer.authorizeEnrollment.mockRejectedValue(new Error("internal authorization detail"));
    await expect(service.enroll({ tenantId, actorId, username: "Alice", password: "correct horse battery staple" }))
      .rejects.toMatchObject({ message: "Local authentication is temporarily unavailable." });
  });

  it("maps a concurrent password change to a conflict instead of overwriting", async () => {
    const { service, store, state } = makeHarness();
    state.record = {
      ...baseRecord,
      passwordHash: await (await import("@node-rs/argon2")).hash("correct horse battery staple", {
        algorithm: Algorithm.Argon2id,
        memoryCost: 19_456,
        timeCost: 2,
        parallelism: 1,
        outputLen: 32,
      }),
    };
    vi.mocked(store.updatePassword).mockResolvedValue(false);
    await expect(service.changePassword({
      tenantId,
      actorId,
      currentPassword: "correct horse battery staple",
      newPassword: "a brand new passphrase",
    })).rejects.toBeInstanceOf(LocalCredentialConflictError);
  });

  it("changes passwords only with current credentials and blocks immediate reuse", async () => {
    const { service, state } = makeHarness();
    const oldPassword = "correct horse battery staple";
    state.record = {
      ...baseRecord,
      passwordHash: await (await import("@node-rs/argon2")).hash(oldPassword, {
        algorithm: Algorithm.Argon2id,
        memoryCost: 19_456,
        timeCost: 2,
        parallelism: 1,
        outputLen: 32,
      }),
    };
    await expect(service.changePassword({ tenantId, actorId, currentPassword: "wrong", newPassword: "a brand new passphrase" }))
      .rejects.toBeInstanceOf(LocalAuthenticationRejectedError);
    await expect(service.changePassword({ tenantId, actorId, currentPassword: oldPassword, newPassword: oldPassword }))
      .rejects.toBeInstanceOf(LocalCredentialPolicyError);
    await service.changePassword({ tenantId, actorId, currentPassword: oldPassword, newPassword: "a brand new passphrase" });
    expect(state.record?.version).toBe(2);
    expect(await verify(state.record?.passwordHash ?? "", "a brand new passphrase")).toBe(true);
  });

  it("rejects password changes when tenant authentication is disabled", async () => {
    const { service, state } = makeHarness();
    state.record = {
      ...baseRecord,
      tenantLocalAuthenticationEnabled: false,
      passwordHash: await (await import("@node-rs/argon2")).hash("correct horse battery staple", {
        algorithm: Algorithm.Argon2id,
        memoryCost: 19_456,
        timeCost: 2,
        parallelism: 1,
        outputLen: 32,
      }),
    };
    await expect(service.changePassword({
      tenantId,
      actorId,
      currentPassword: "correct horse battery staple",
      newPassword: "a brand new passphrase",
    })).rejects.toBeInstanceOf(LocalAuthenticationRejectedError);
  });

  it("rejects use when the global local-auth switch is disabled", async () => {
    const { store, authorizer } = makeHarness();
    const service = new DefaultLocalAuthenticationService(store, {
      enabled: false,
      minimumPasswordLength: 15,
    }, authorizer);
    await expect(service.authenticate({ tenantId, username: "Alice", password: "whatever" }))
      .rejects.toBeInstanceOf(LocalAuthenticationDisabledError);
    expect(store.findForAuthentication).not.toHaveBeenCalled();
  });

});
