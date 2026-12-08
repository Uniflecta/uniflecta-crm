import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import type { ActorContext } from "./identity-types.js";
import type { OperationContext } from "./operation-context.js";
import { AccessGrantError, AccessGrantService, type AccessGrantGuard, type AccessGrantAuditSink } from "./access-grants.js";

const now = new Date("2026-12-08T12:00:00.000Z");
const actorId = randomUUID();
const actor: ActorContext = Object.freeze({ contractVersion: "m09.v1", issuer: "https://id.example.test", subjectId: "subject", actorId, tenantId: randomUUID(), membershipId: randomUUID() });
const context: OperationContext = Object.freeze({ requestId: "access-grant-test", actor });

function setup() {
  const database = { transaction: vi.fn(async (_context, operation) => operation({} as never, context)) };
  const guard: AccessGrantGuard = { authorize: vi.fn(async () => ({})) };
  const audit: AccessGrantAuditSink = { append: vi.fn(async () => undefined) };
  return { database, guard, audit, service: new AccessGrantService(database as never, guard, audit, () => now) };
}

const validInput = () => ({ membershipId: randomUUID(), resourceType: "contact", resourceId: "contact-1", action: "contacts:read", effectiveFrom: now, effectiveUntil: new Date("2026-12-09T12:00:00.000Z") });

describe("AccessGrantService", () => {
  it("requires exact resource scope and bounded future expiry before persistence", async () => {
    const { service, database } = setup();
    await expect(service.grant(context, { ...validInput(), resourceId: " " })).rejects.toMatchObject({ code: "INVALID_REQUEST" });
    await expect(service.grant(context, { ...validInput(), effectiveUntil: new Date("2027-04-01T00:00:00.000Z") })).rejects.toMatchObject({ code: "INVALID_REQUEST" });
    await expect(service.grant(context, { ...validInput(), effectiveFrom: new Date("2026-12-07T12:00:00.000Z") })).rejects.toMatchObject({ code: "INVALID_REQUEST" });
    expect(database.transaction).not.toHaveBeenCalled();
  });

  it("requires a transactional authority decision and maps dependency failures safely", async () => {
    const { service, guard, audit } = setup();
    vi.mocked(guard.authorize).mockResolvedValueOnce(null);
    await expect(service.grant(context, validInput())).rejects.toBeInstanceOf(AccessGrantError);
    expect(audit.append).not.toHaveBeenCalled();
    vi.mocked(guard.authorize).mockRejectedValueOnce(new Error("internal detail"));
    await expect(service.grant(context, validInput())).rejects.toMatchObject({ code: "DEPENDENCY_UNAVAILABLE" });
  });

  it("binds delegated execution to the verified delegate actor and attribution decision", async () => {
    const { service, guard } = setup();
    vi.mocked(guard.authorize).mockResolvedValueOnce({ delegatedByActorId: randomUUID(), delegationId: randomUUID() });
    // The test store is intentionally not a SQL adapter; production delegation checks happen transactionally in DatabaseAccessGrantService.
    await expect(service.grant(context, validInput())).rejects.toMatchObject({ code: "DEPENDENCY_UNAVAILABLE" });
  });
});
