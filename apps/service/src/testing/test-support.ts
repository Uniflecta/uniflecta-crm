import { Type, type Static, type TSchema } from "@fastify/type-provider-typebox";
import { isDeepStrictEqual } from "node:util";
import { Value } from "typebox/value";
import type { ActorContext, VerifiedIdentity } from "../security/identity-types.js";
import { createOperationContext, type OperationContext } from "../security/operation-context.js";

const noAdditionalProperties = { additionalProperties: false } as const;

/** Simulated connector failures are deliberately small and contain no provider payloads. */
export const TestConnectorFailureSchema = Type.Union([
  Type.Object({ kind: Type.Literal("timeout") }, noAdditionalProperties),
  Type.Object({ kind: Type.Literal("rate_limit"), retryAfterMs: Type.Optional(Type.Number({ minimum: 0 })) }, noAdditionalProperties),
  Type.Object({ kind: Type.Literal("ambiguous_outcome") }, noAdditionalProperties),
  Type.Object({ kind: Type.Literal("unavailable") }, noAdditionalProperties),
]);
export type TestConnectorFailure = Static<typeof TestConnectorFailureSchema>;

export class MockConnectorError extends Error {
  constructor(readonly failure: TestConnectorFailure) {
    super(`Mock connector simulated ${failure.kind}.`);
    this.name = "MockConnectorError";
  }
}

export interface MockConnector<Request, Response> {
  /** Validated requests in call order. Each connector instance owns its own history. */
  readonly requests: readonly Request[];
  enqueueResponse(response: unknown): void;
  enqueueFailure(failure: unknown): void;
  /** Return the most recent successful response, modelling an idempotent provider replay. */
  enqueueReplay(): void;
  send(request: Request): Promise<Response>;
}

type ScriptedOutcome<Response> =
  | { readonly kind: "response"; readonly response: Response }
  | { readonly kind: "failure"; readonly failure: TestConnectorFailure }
  | { readonly kind: "replay" };

/**
 * Create an isolated set of synthetic M09 fixtures. Instantiate once per test or harness;
 * the private deterministic UUID sequence and returned objects are never global.
 */
export function createTestFixtures(seed = 1) {
  if (!Number.isSafeInteger(seed) || seed < 1 || seed > 0xffff_ffff_ffff) {
    throw new RangeError("Test fixture seed must be a positive 48-bit safe integer.");
  }

  let nextIdentifier = seed;
  let nextRequest = 1;

  const uuid = (): string => {
    if (nextIdentifier > 0xffff_ffff_ffff) {
      throw new RangeError("Test fixture UUID sequence is exhausted.");
    }
    const suffix = (nextIdentifier++).toString(16).padStart(12, "0");
    return `00000000-0000-4000-8000-${suffix}`;
  };

  const id = (): string => uuid();
  const tenantId = (): string => id();
  const tenant = (): { readonly tenantId: string } => Object.freeze({ tenantId: tenantId() });

  const identity = (overrides: Partial<VerifiedIdentity> = {}): VerifiedIdentity => ({
    contractVersion: "m09.v1",
    issuer: "https://identity.example.test",
    subjectId: `test-subject-${uuid()}`,
    ...overrides,
  });

  const actor = (options: {
    readonly identity?: VerifiedIdentity;
    readonly tenantId?: string;
    readonly actorId?: string;
    readonly membershipId?: string;
    readonly membershipVersion?: number;
    readonly membershipType?: "standard" | "guest";
    readonly guestExpiresAt?: string;
    readonly authenticatedAt?: string;
    readonly assurance?: string;
  } = {}): ActorContext => {
    const verifiedIdentity = options.identity ?? identity();
    return {
      contractVersion: "m09.v1",
      issuer: verifiedIdentity.issuer,
      subjectId: verifiedIdentity.subjectId,
      actorId: options.actorId ?? uuid(),
      tenantId: options.tenantId ?? tenantId(),
      membershipId: options.membershipId ?? uuid(),
      ...(options.membershipVersion === undefined ? {} : { membershipVersion: options.membershipVersion }),
      ...(options.membershipType ? { membershipType: options.membershipType } : {}),
      ...(options.guestExpiresAt ? { guestExpiresAt: options.guestExpiresAt } : {}),
      ...(options.authenticatedAt ? { authenticatedAt: options.authenticatedAt } : {}),
      ...(options.assurance ? { assurance: options.assurance } : {}),
    };
  };

  const operationContext = (
    verifiedActor: ActorContext | null = actor(),
    requestId = `test-request-${nextRequest++}`,
  ): OperationContext => createOperationContext(requestId, verifiedActor);

  return Object.freeze({ id, tenantId, tenant, identity, actor, operationContext });
}

export interface TestClock {
  /** A fresh Date on every call; callers cannot mutate the clock's stored instant. */
  now(): Date;
  set(instant: Date | string | number): void;
  /** Advance by a finite number of milliseconds and return the new instant. */
  advance(milliseconds: number): Date;
}

/** Local deterministic clock. It does not patch Date, timers, or process-wide state. */
export function createTestClock(initialInstant: Date | string | number): TestClock {
  let current = parseInstant(initialInstant);

  return Object.freeze({
    now: () => new Date(current),
    set: (instant: Date | string | number) => {
      current = parseInstant(instant);
    },
    advance: (milliseconds: number) => {
      if (!Number.isFinite(milliseconds)) {
        throw new RangeError("Clock advancement must be a finite number of milliseconds.");
      }
      const advanced = new Date(current.getTime() + milliseconds);
      if (!Number.isFinite(advanced.getTime())) {
        throw new RangeError("Clock advancement produced an invalid instant.");
      }
      current = advanced;
      return new Date(current);
    },
  });
}

function parseInstant(instant: Date | string | number): Date {
  const date = instant instanceof Date ? new Date(instant.getTime()) : new Date(instant);
  if (!Number.isFinite(date.getTime())) throw new TypeError("Test clock requires a valid instant.");
  return date;
}

/**
 * A contract-checked scripted connector double. Timeout is an immediate simulated failure,
 * not a wall-clock wait; replay returns the last successful response for deterministic tests.
 */
export function createMockConnector<RequestSchema extends TSchema, ResponseSchema extends TSchema>(options: {
  readonly requestSchema: RequestSchema;
  readonly responseSchema: ResponseSchema;
}): MockConnector<Static<RequestSchema>, Static<ResponseSchema>> {
  type Request = Static<RequestSchema>;
  type Response = Static<ResponseSchema>;

  const outcomes: ScriptedOutcome<Response>[] = [];
  const recordedRequests: Request[] = [];
  let lastRequest: Request | undefined;
  let lastResponse: Response | undefined;
  let hasLastResponse = false;

  const validate = (schema: TSchema, value: unknown, message: string): void => {
    if (!Value.Check(schema, value)) throw new TypeError(message);
  };

  return Object.freeze({
    get requests(): readonly Request[] {
      return Object.freeze(recordedRequests.map((request) => structuredClone(request)));
    },
    enqueueResponse(response: unknown): void {
      validate(options.responseSchema, response, "Mock connector response does not match its contract.");
      outcomes.push({ kind: "response", response: structuredClone(response) as Response });
    },
    enqueueFailure(failure: unknown): void {
      validate(TestConnectorFailureSchema, failure, "Mock connector failure does not match its contract.");
      outcomes.push({ kind: "failure", failure: structuredClone(failure) as TestConnectorFailure });
    },
    enqueueReplay(): void {
      outcomes.push({ kind: "replay" });
    },
    async send(request: Request): Promise<Response> {
      validate(options.requestSchema, request, "Mock connector request does not match its contract.");
      const requestSnapshot = structuredClone(request);
      recordedRequests.push(requestSnapshot);
      const outcome = outcomes.shift();
      if (!outcome) throw new Error("Mock connector has no scripted outcome for this request.");

      if (outcome.kind === "failure") {
        validate(TestConnectorFailureSchema, outcome.failure, "Mock connector failure does not match its contract.");
        throw new MockConnectorError(outcome.failure);
      }
      if (outcome.kind === "replay") {
        if (!hasLastResponse || !lastRequest) {
          throw new Error("Mock connector replay requires a prior successful response.");
        }
        if (!isDeepStrictEqual(lastRequest, requestSnapshot)) {
          throw new Error("Mock connector replay requires the same request as a prior successful response.");
        }
        validate(options.responseSchema, lastResponse, "Mock connector replay response does not match its contract.");
        return structuredClone(lastResponse) as Response;
      }

      validate(options.responseSchema, outcome.response, "Mock connector response does not match its contract.");
      lastRequest = requestSnapshot;
      lastResponse = structuredClone(outcome.response);
      hasLastResponse = true;
      return structuredClone(outcome.response);
    },
  });
}
