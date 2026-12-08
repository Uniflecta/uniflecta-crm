import { Type } from "@fastify/type-provider-typebox";
import { describe, expect, it, vi } from "vitest";
import type { ServiceTransaction } from "../../persistence/database.js";
import { createDelegatedOperationContext, createOperationContext } from "../../security/operation-context.js";
import {
  AuditAppendService,
  AuditCaptureError,
  AuditEventRegistry,
} from "./append.js";

const tenantId = "00000000-0000-4000-8000-000000000001";
const actorId = "00000000-0000-4000-8000-000000000002";
const eventId = "00000000-0000-4000-8000-000000000003";
const draft = {
  eventType: "test.recorded",
  eventId,
  occurredAt: "2026-12-07T12:00:00.000Z",
  subjectId: "record-1",
  outcomeStatus: "success",
  details: { result: "accepted" },
};

function makeService() {
  return new AuditAppendService(new AuditEventRegistry([{
    eventType: "test.recorded",
    category: "record",
    operation: "created",
    subjectType: "test_record",
    sourceKind: "api",
    detailsSchema: Type.Object({
      result: Type.Literal("accepted"),
    }, { additionalProperties: false }),
  }]));
}

const context = createOperationContext("append-unit-test", {
  contractVersion: "m09.v1",
  issuer: "trusted-test-issuer",
  subjectId: "trusted-test-subject",
  actorId,
  tenantId,
  membershipId: "00000000-0000-4000-8000-000000000004",
});

function transactionMock() {
  const values = vi.fn().mockResolvedValue(undefined);
  const insert = vi.fn(() => ({ values }));
  return {
    transaction: { insert } as unknown as ServiceTransaction,
    insert,
    values,
  };
}

describe("AuditAppendService", () => {
  it("rejects unknown event types without touching the transaction", async () => {
    const tx = transactionMock();
    await expect(makeService().append(tx.transaction, context, { ...draft, eventType: "unknown.event" }))
      .rejects.toMatchObject({ code: "AUDIT_EVENT_TYPE_UNREGISTERED" });
    expect(tx.insert).not.toHaveBeenCalled();
  });

  it("rejects extra authority and unregistered detail fields before persistence", async () => {
    const tx = transactionMock();
    await expect(makeService().append(tx.transaction, context, { ...draft, tenantId }))
      .rejects.toMatchObject({ code: "AUDIT_EVENT_INVALID" });
    await expect(makeService().append(tx.transaction, context, {
      ...draft,
      details: { result: "accepted", secret: "sentinel-secret" },
    })).rejects.toMatchObject({ code: "AUDIT_EVENT_INVALID" });
    expect(tx.insert).not.toHaveBeenCalled();
  });

  it("rejects unsupported versions and contexts without verified tenant actors", async () => {
    const tx = transactionMock();
    await expect(makeService().append(tx.transaction, context, { ...draft, schemaVersion: 2 }))
      .rejects.toBeInstanceOf(AuditCaptureError);
    await expect(makeService().append(tx.transaction, createOperationContext("anonymous"), draft))
      .rejects.toMatchObject({ code: "AUDIT_EVENT_POLICY_REJECTED" });
    expect(tx.insert).not.toHaveBeenCalled();
  });

  it("rejects malformed or non-canonical timestamps without leaking the draft", async () => {
    const tx = transactionMock();
    const invalid = { ...draft, occurredAt: "2026-12-07T12:00:00Z", details: { result: "accepted" } };
    const error = await makeService().append(tx.transaction, context, invalid).catch((caught: unknown) => caught);
    expect(error).toMatchObject({ code: "AUDIT_EVENT_INVALID" });
    expect(String(error)).not.toContain(JSON.stringify(invalid));
    expect(tx.insert).not.toHaveBeenCalled();
  });

  it("maps persistence failures to a sanitized rejection", async () => {
    const tx = transactionMock();
    tx.values.mockRejectedValue(new Error("database detail and secret sentinel"));
    const error = await makeService().append(tx.transaction, context, draft).catch((caught: unknown) => caught);
    expect(error).toMatchObject({ code: "AUDIT_CAPTURE_UNAVAILABLE" });
    expect(String(error)).not.toContain("database detail");
    expect(String(error)).not.toContain("secret sentinel");
  });

  it("preserves acting actor and original delegator in delegated audit attribution", async () => {
    const tx = transactionMock();
    await makeService().append(tx.transaction, createDelegatedOperationContext(context, "00000000-0000-4000-8000-000000000005", "00000000-0000-4000-8000-000000000006"), draft);
    expect(tx.values).toHaveBeenCalledWith(expect.objectContaining({
      actorId,
      executionKind: "delegated",
      executionId: "00000000-0000-4000-8000-000000000006",
      delegatedByActorId: "00000000-0000-4000-8000-000000000005",
    }));
  });
});