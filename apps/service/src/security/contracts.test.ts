import Fastify from "fastify";
import { TypeBoxValidatorCompiler } from "@fastify/type-provider-typebox";
import { describe, expect, it } from "vitest";
import {
  AuthenticationOutcomeSchema,
  EffectiveActorContextSchema,
  FieldDecisionSchema,
  M09_CONTRACT_VERSION,
  PermissionEvaluationRequestSchema,
  PublicSecurityErrorSchema,
  SecurityAuditEventSchema,
  toPublicSecurityError,
} from "./contracts.js";

const principal = {
  contractVersion: M09_CONTRACT_VERSION,
  issuer: "https://identity.example.test",
  subjectId: "subject-123",
  authenticatedAt: "2026-12-06T12:00:00.000Z",
};
const actor = {
  contractVersion: M09_CONTRACT_VERSION,
  issuer: principal.issuer,
  subjectId: principal.subjectId,
  actorId: "20000000-0000-4000-8000-000000000002",
  tenantId: "10000000-0000-4000-8000-000000000001",
  membershipId: "30000000-0000-4000-8000-000000000003",
  membershipVersion: 4,
};

describe("versioned M09 security contracts", () => {
  it("keeps verified authentication principal distinct from effective actor", async () => {
    const app = Fastify().setValidatorCompiler(TypeBoxValidatorCompiler);
    app.post("/principal", { schema: { body: AuthenticationOutcomeSchema } }, async () => ({ accepted: true }));
    app.post("/actor", { schema: { body: EffectiveActorContextSchema } }, async () => ({ accepted: true }));
    await app.ready();
    expect((await app.inject({ method: "POST", url: "/principal", payload: {
      contractVersion: M09_CONTRACT_VERSION,
      outcome: "authenticated",
      principal,
    } })).statusCode).toBe(200);
    expect((await app.inject({ method: "POST", url: "/actor", payload: actor })).statusCode).toBe(200);
    expect((await app.inject({ method: "POST", url: "/actor", payload: {
      ...actor,
      callerSuppliedRole: "administrator",
    } })).statusCode).toBe(400);
    await app.close();
  });

  it("validates complete policy inputs and constrained field decisions", async () => {
    const app = Fastify().setValidatorCompiler(TypeBoxValidatorCompiler);
    app.post("/evaluation", { schema: { body: PermissionEvaluationRequestSchema } }, async () => ({ accepted: true }));
    app.post("/field", { schema: { body: FieldDecisionSchema } }, async () => ({ accepted: true }));
    await app.ready();
    expect((await app.inject({ method: "POST", url: "/evaluation", payload: {
      contractVersion: M09_CONTRACT_VERSION,
      actor,
      action: "contacts:read",
      resource: {
        contractVersion: M09_CONTRACT_VERSION,
        resourceType: "contact",
        resourceId: "contact-17",
        tenantId: actor.tenantId,
        attributes: { ownerId: actor.actorId, active: true },
      },
      expectedPolicyVersion: 7,
      expectedMembershipVersion: 4,
    } })).statusCode).toBe(200);
    expect((await app.inject({ method: "POST", url: "/field", payload: {
      contractVersion: M09_CONTRACT_VERSION,
      field: "email",
      operation: "read",
      effect: "mask",
      reason: "default_deny",
    } })).statusCode).toBe(200);
    expect((await app.inject({ method: "POST", url: "/evaluation", payload: {
      contractVersion: "m09.v0",
      actor,
      action: "contacts:read",
      resource: {
        contractVersion: M09_CONTRACT_VERSION,
        resourceType: "contact",
        tenantId: actor.tenantId,
        attributes: {},
      },
    } })).statusCode).toBe(400);
    await app.close();
  });

  it("does not allow sensitive fields in public errors or audit handoff", async () => {
    const app = Fastify().setValidatorCompiler(TypeBoxValidatorCompiler);
    app.post("/public-error", { schema: { body: PublicSecurityErrorSchema } }, async () => ({ accepted: true }));
    app.post("/audit", { schema: { body: SecurityAuditEventSchema } }, async () => ({ accepted: true }));
    await app.ready();
    const publicError = toPublicSecurityError("membership_inactive");
    expect(publicError).toEqual({
      error: "The authenticated identity cannot access this tenant.",
      code: "TENANT_ACCESS_DENIED",
    });
    expect((await app.inject({ method: "POST", url: "/public-error", payload: publicError })).statusCode).toBe(200);
    expect((await app.inject({ method: "POST", url: "/public-error", payload: {
      ...publicError,
      providerPayload: { token: "secret" },
    } })).statusCode).toBe(400);
    expect((await app.inject({ method: "POST", url: "/audit", payload: {
      contractVersion: M09_CONTRACT_VERSION,
      eventType: "m09.authorization.denied",
      occurredAt: "2026-12-06T12:00:00.000Z",
      outcome: "denied",
      requestId: "req-123",
      tenantId: actor.tenantId,
      reason: "action_denied",
    } })).statusCode).toBe(200);
    await app.close();
  });
});
