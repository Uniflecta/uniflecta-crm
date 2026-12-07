import { describe, expect, it, vi } from "vitest";
import type { FastifyRequest } from "fastify";
import {
  RequestContextError,
  resolveActorContext,
  type IdentityProvider,
  type TenantMembershipResolver,
} from "./tenant-context.js";

const tenantId = "10000000-0000-4000-8000-000000000001";
const actorId = "20000000-0000-4000-8000-000000000002";
const membershipId = "30000000-0000-4000-8000-000000000003";
const subjectId = "identity-subject-17";
const identity = { contractVersion: "m09.v1" as const, issuer: "https://idp.example.test", subjectId };

function makeRequest(
  tenantHeader: string | string[] | undefined,
): FastifyRequest {
  return {
    headers:
      tenantHeader === undefined ? {} : { "x-tenant-id": tenantHeader },
  } as unknown as FastifyRequest;
}

describe("resolveActorContext", () => {
  it("requires a scalar, valid tenant selector", async () => {
    const authenticate = vi.fn(async () => identity);
    const resolveMembership = vi.fn(async () => null);
    const request = makeRequest([tenantId, tenantId]);

    await expect(
      resolveActorContext(
        request,
        { authenticate },
        { resolveMembership },
      ),
    ).rejects.toMatchObject({ code: "TENANT_SELECTION_INVALID", statusCode: 400 });
    expect(authenticate).not.toHaveBeenCalled();
    expect(resolveMembership).not.toHaveBeenCalled();
  });

  it("requires an identity verified by the injected provider", async () => {
    const request = makeRequest(tenantId);
    const identityProvider: IdentityProvider = {
      authenticate: vi.fn(async () => null),
    };
    const membershipResolver: TenantMembershipResolver = {
      resolveMembership: vi.fn(async () => null),
    };

    await expect(
      resolveActorContext(request, identityProvider, membershipResolver),
    ).rejects.toMatchObject({ code: "UNAUTHENTICATED", statusCode: 401 });
    expect(membershipResolver.resolveMembership).not.toHaveBeenCalled();
  });

  it("requires a matching tenant membership and returns a frozen context", async () => {
    const request = makeRequest(tenantId);
    const identityProvider: IdentityProvider = {
      authenticate: async () => identity,
    };
    const membershipResolver: TenantMembershipResolver = {
      resolveMembership: async (resolvedIdentity, resolvedTenant) => ({
        contractVersion: "m09.v1",
        issuer: resolvedIdentity.issuer,
        subjectId: resolvedIdentity.subjectId,
        actorId,
        tenantId: resolvedTenant,
        membershipId,
        membershipVersion: 4,
        // Adapter-specific fields must never leak into the service context.
        displayName: "Untrusted display value",
      }),
    };

    const context = await resolveActorContext(
      request,
      identityProvider,
      membershipResolver,
    );

    expect(context).toEqual({
      contractVersion: "m09.v1",
      issuer: identity.issuer,
      subjectId,
      actorId,
      tenantId,
      membershipId,
      membershipVersion: 4,
    });
    expect(Object.isFrozen(context)).toBe(true);
    expect("displayName" in context).toBe(false);
  });

  it("denies absent, mismatched, or malformed membership results", async () => {
    const request = makeRequest(tenantId);
    const identityProvider: IdentityProvider = {
      authenticate: async () => identity,
    };
    const membershipResolver: TenantMembershipResolver = {
      resolveMembership: async () => ({
        contractVersion: "m09.v1",
        issuer: "https://different-idp.example.test",
        subjectId,
        actorId,
        tenantId: "40000000-0000-4000-8000-000000000004",
        membershipId,
      }),
    };

    await expect(
      resolveActorContext(request, identityProvider, membershipResolver),
    ).rejects.toMatchObject({ code: "TENANT_ACCESS_DENIED", statusCode: 403 });
  });

  it("rejects malformed or wrong-version identities before membership resolution", async () => {
    const resolveMembership = vi.fn(async () => null);
    await expect(resolveActorContext(makeRequest(tenantId), {
      authenticate: async () => ({
        contractVersion: "m09.v0" as "m09.v1",
        issuer: "https://idp.example.test",
        subjectId,
      }),
    }, { resolveMembership })).rejects.toMatchObject({
      code: "UNAUTHENTICATED",
      statusCode: 401,
    });
    expect(resolveMembership).not.toHaveBeenCalled();
  });

  it("rejects malformed identity claims and invalid membership versions", async () => {
    const resolveMembership = vi.fn(async () => null);
    await expect(resolveActorContext(makeRequest(tenantId), {
      authenticate: async () => ({ ...identity, issuer: ` ${identity.issuer} ` }),
    }, { resolveMembership })).rejects.toMatchObject({ code: "UNAUTHENTICATED" });
    expect(resolveMembership).not.toHaveBeenCalled();

    await expect(resolveActorContext(makeRequest(tenantId), {
      authenticate: async () => identity,
    }, {
      resolveMembership: async () => ({
        contractVersion: "m09.v1",
        issuer: identity.issuer,
        subjectId,
        actorId,
        tenantId,
        membershipId,
        membershipVersion: -1,
      }),
    })).rejects.toMatchObject({ code: "TENANT_ACCESS_DENIED", statusCode: 403 });
  });

  it("does not trust actor or tenant fields returned by the identity adapter", async () => {
    const forgedIdentity = {
      ...identity,
      actorId,
      tenantId,
      membershipId,
      roles: ["administrator"],
    };
    const context = await resolveActorContext(makeRequest(tenantId), {
      authenticate: async () => forgedIdentity,
    }, {
      resolveMembership: async (resolvedIdentity, resolvedTenant) => ({
        contractVersion: "m09.v1",
        issuer: resolvedIdentity.issuer,
        subjectId: resolvedIdentity.subjectId,
        actorId,
        tenantId: resolvedTenant,
        membershipId,
      }),
    });

    expect(context).toEqual({
      contractVersion: "m09.v1",
      issuer: identity.issuer,
      subjectId,
      actorId,
      tenantId,
      membershipId,
    });
    expect("roles" in context).toBe(false);
  });

  it("maps identity and membership adapter failures to a generic dependency error", async () => {
    const request = makeRequest(tenantId);
    await expect(resolveActorContext(request, {
      authenticate: async () => { throw new Error("provider payload and secret"); },
    }, {
      resolveMembership: async () => null,
    })).rejects.toMatchObject({
      code: "DEPENDENCY_UNAVAILABLE",
      statusCode: 503,
      message: "The request could not be completed.",
    });

    await expect(resolveActorContext(request, {
      authenticate: async () => identity,
    }, {
      resolveMembership: async () => { throw new Error("database details"); },
    })).rejects.toMatchObject({ code: "DEPENDENCY_UNAVAILABLE", statusCode: 503 });
  });
});
