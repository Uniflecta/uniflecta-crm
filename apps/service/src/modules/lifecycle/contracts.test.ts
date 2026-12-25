import { describe, expect, it, vi } from "vitest";
import {
  M06_CONTRACT_VERSION,
  M06_OPERATION_REQUIREMENTS,
  M06OutcomeSchema,
  M06_SAFE_REJECTION_MESSAGES,
  decodeM06OperationRequest,
  isM06BoundedJsonValue,
  isM06Outcome,
  type M06LifecycleOperations,
} from "./contracts.js";

const revision = { definitionId: "sales.lead", objectId: "crm.lead", revision: "rev-7" };

describe("M06-02 lifecycle domain contracts", () => {
  it("decodes bounded requests while keeping trusted tenant and actor context out of payloads", () => {
    const request = decodeM06OperationRequest({
      contractVersion: M06_CONTRACT_VERSION,
      operation: "execute_transition",
      definition: revision,
      recordId: "lead-42",
      dimensionId: "sales",
      transitionId: "qualify",
      expectedStateId: "new",
      targetStateId: "qualified",
      expectedRecordVersion: 8,
      reason: "Qualified by review",
    });
    expect(request.operation).toBe("execute_transition");
    expect("tenantId" in request).toBe(false);
    expect("actorId" in request).toBe(false);
    expect(() => decodeM06OperationRequest({ ...request, targetStateId: undefined })).toThrow();
    expect(() => decodeM06OperationRequest({ ...request, tenantId: "caller-tenant" })).toThrow();
    expect(() => decodeM06OperationRequest({ ...request, expectedRecordVersion: 0 })).toThrow();
    expect(() => decodeM06OperationRequest({
      contractVersion: M06_CONTRACT_VERSION,
      operation: "migrate_record",
      mode: "execute",
      recordId: "lead-42",
      objectId: "crm.lead",
      dimensionId: "sales",
      source: revision,
      target: { ...revision, revision: "rev-8" },
      expectedStateId: "new",
      targetStateId: "qualified",
    })).toThrow();
  });

  it("requires exact definition pins and preserves revision/migration selection distinctions", () => {
    expect(decodeM06OperationRequest({
      contractVersion: M06_CONTRACT_VERSION,
      operation: "resolve_definition",
      definitionId: revision.definitionId,
      objectId: revision.objectId,
      selection: { kind: "pinned", revision: "rev-7" },
    })).toMatchObject({ selection: { kind: "pinned", revision: "rev-7" } });
    expect(decodeM06OperationRequest({
      contractVersion: M06_CONTRACT_VERSION,
      operation: "resolve_definition",
      definitionId: revision.definitionId,
      objectId: revision.objectId,
      selection: { kind: "operational" },
    })).toMatchObject({ selection: { kind: "operational" } });
  });

  it("admits only bounded plain JSON candidate and simulation data", () => {
    expect(isM06BoundedJsonValue({ states: [{ id: "new" }, { id: "won" }] })).toBe(true);
    const circular: { self?: unknown } = {};
    circular.self = circular;
    expect(isM06BoundedJsonValue(circular)).toBe(false);
    expect(isM06BoundedJsonValue({ value: Number.POSITIVE_INFINITY })).toBe(false);
    expect(isM06BoundedJsonValue(new Date())).toBe(false);
    const accessor = Object.defineProperty({}, "candidate", { enumerable: true, get: vi.fn(() => "unsafe") });
    expect(isM06BoundedJsonValue(accessor)).toBe(false);
    expect(() => decodeM06OperationRequest({
      contractVersion: M06_CONTRACT_VERSION,
      operation: "validate_definition",
      candidate: { value: Number.NaN },
    })).toThrow();
  });

  it("separates rejection, stable operational failure, and success outcomes", () => {
    expect(isM06Outcome({
      contractVersion: M06_CONTRACT_VERSION,
      status: "rejected",
      reasons: [{ category: "guard_rejected", messageCode: "lifecycle.guard_rejected" }],
    }, "execute_transition")).toBe(true);
    expect(isM06Outcome({
      contractVersion: M06_CONTRACT_VERSION,
      status: "failure",
      code: "stale_state_or_record_version",
      retryAdvice: "refresh_state_then_retry",
    }, "execute_transition")).toBe(true);
    expect(isM06Outcome({
      contractVersion: M06_CONTRACT_VERSION,
      status: "failure",
      code: "ambiguous_outcome",
      retryAdvice: "reconcile_before_retry",
    }, "execute_transition")).toBe(true);
    expect(isM06Outcome({
      contractVersion: M06_CONTRACT_VERSION,
      status: "success",
      result: {
        advisory: true, definition: revision, observedStateId: "new", observedRecordVersion: 8,
        transitions: [{ transitionId: "close", label: "Close", order: 20, destinationStateIds: ["won", "cancelled"] }],
        truncated: false,
      },
    }, "list_available_transitions")).toBe(true);
    expect(isM06Outcome({
      contractVersion: M06_CONTRACT_VERSION,
      status: "success",
      result: {
        advisory: true, definition: revision, observedStateId: "new", observedRecordVersion: 8,
        transitions: [{ transitionId: "close", label: "Close", order: 20 }], truncated: false,
      },
    }, "list_available_transitions")).toBe(false);
    expect(isM06Outcome({
      contractVersion: M06_CONTRACT_VERSION,
      status: "success",
      result: { arbitraryDatabaseRow: true },
    }, "list_available_transitions")).toBe(false);
    expect(isM06Outcome({
      contractVersion: M06_CONTRACT_VERSION,
      status: "failure",
      code: "ambiguous_outcome",
      retryAdvice: "do_not_retry",
    }, "execute_transition")).toBe(false);
    expect(isM06Outcome({
      contractVersion: M06_CONTRACT_VERSION,
      status: "success",
      result: { accepted: true, reasons: [{ category: "guard_rejected", messageCode: "lifecycle.guard_rejected" }] },
    }, "simulate_transition")).toBe(false);
    expect(M06_SAFE_REJECTION_MESSAGES["lifecycle.guard_rejected"]).toBe("The transition is not available.");
    expect(M06OutcomeSchema).toBeDefined();
  });

  it("declares authorization order and atomicity expectations without claiming adapters exist", () => {
    expect(M06_OPERATION_REQUIREMENTS.list_available_transitions.authorization).toBe("record_read_before_projection_and_disclosure");
    expect(M06_OPERATION_REQUIREMENTS.execute_transition.transaction).toBe("atomic_m04_m19_mutation_and_required_m15_capture");
    expect(M06_OPERATION_REQUIREMENTS.simulate_transition.transaction).toBe("read_snapshot_only_no_writes");
    expect(M06_OPERATION_REQUIREMENTS.migrate_record.transaction).toBe("per_record_m04_m19_atomic_mutation");

    const operations: M06LifecycleOperations = {
      resolveDefinition: async () => ({ contractVersion: M06_CONTRACT_VERSION, status: "failure", code: "dependency_unavailable", retryAdvice: "retry_after_dependency_recovery" }),
      validateDefinition: async () => ({ contractVersion: M06_CONTRACT_VERSION, status: "failure", code: "dependency_unavailable", retryAdvice: "retry_after_dependency_recovery" }),
      listAvailableTransitions: async () => ({ contractVersion: M06_CONTRACT_VERSION, status: "failure", code: "dependency_unavailable", retryAdvice: "retry_after_dependency_recovery" }),
      executeTransition: async () => ({ contractVersion: M06_CONTRACT_VERSION, status: "failure", code: "dependency_unavailable", retryAdvice: "retry_after_dependency_recovery" }),
      readHistory: async () => ({ contractVersion: M06_CONTRACT_VERSION, status: "failure", code: "dependency_unavailable", retryAdvice: "retry_after_dependency_recovery" }),
      overrideTransition: async () => ({ contractVersion: M06_CONTRACT_VERSION, status: "failure", code: "dependency_unavailable", retryAdvice: "retry_after_dependency_recovery" }),
      simulateTransition: async () => ({ contractVersion: M06_CONTRACT_VERSION, status: "failure", code: "dependency_unavailable", retryAdvice: "retry_after_dependency_recovery" }),
      migrateRecord: async () => ({ contractVersion: M06_CONTRACT_VERSION, status: "failure", code: "dependency_unavailable", retryAdvice: "retry_after_dependency_recovery" }),
    };
    expect(operations).toBeDefined();
  });
});
