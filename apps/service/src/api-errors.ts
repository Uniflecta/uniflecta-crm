import { Type, type Static } from "@fastify/type-provider-typebox";
import { ConcurrencyError } from "./persistence/concurrency.js";
import { AuthorizationDeniedError } from "./security/authorization.js";
import { M09SecurityError } from "./security/contracts.js";
import { RequestContextError } from "./security/tenant-context.js";

export const PublicApiErrorCategorySchema = Type.Union([
  Type.Literal("validation"),
  Type.Literal("authentication"),
  Type.Literal("authorization"),
  Type.Literal("not_found"),
  Type.Literal("conflict"),
  Type.Literal("dependency_failure"),
  Type.Literal("throttled"),
  Type.Literal("retryable"),
  Type.Literal("ambiguous"),
  Type.Literal("internal"),
]);

export const PublicApiErrorSchema = Type.Object(
  {
    error: Type.String({ minLength: 1, maxLength: 128 }),
    code: Type.String({ minLength: 1, maxLength: 64 }),
    category: PublicApiErrorCategorySchema,
    correlationId: Type.Optional(Type.String({ minLength: 1, maxLength: 128 })),
    details: Type.Optional(
      Type.Object(
        { fields: Type.Array(Type.String({ maxLength: 256 }), { maxItems: 32 }) },
        { additionalProperties: false },
      ),
    ),
  },
  { additionalProperties: false },
);

export type PublicApiError = Static<typeof PublicApiErrorSchema>;
export type PublicApiErrorCategory = Static<typeof PublicApiErrorCategorySchema>;

export interface PublicApiErrorResult {
  readonly statusCode: number;
  readonly body: PublicApiError;
}

/** Use only with a reviewed, sanitized message and stable module-owned code. */
export class PublicApiFailure extends Error {
  constructor(
    readonly statusCode: number,
    readonly publicError: Omit<PublicApiError, "correlationId">,
  ) {
    super(publicError.error);
    this.name = "PublicApiFailure";
  }
}

/** Maps known module errors to stable, sanitized public categories and messages. */
export function mapPublicApiError(error: unknown): PublicApiErrorResult | null {
  if (error instanceof PublicApiFailure) {
    return { statusCode: error.statusCode, body: error.publicError };
  }

  if (error instanceof RequestContextError) {
    return {
      statusCode: error.statusCode,
      body: {
        error: error.message,
        code: error.code,
        category: categoryForSecurityCode(error.code),
      },
    };
  }

  if (error instanceof AuthorizationDeniedError) {
    return {
      statusCode: 403,
      body: {
        error: "The requested operation is not permitted.",
        code: error.code,
        category: "authorization",
      },
    };
  }

  if (error instanceof M09SecurityError) {
    return {
      statusCode: error.statusCode,
      body: {
        ...error.publicError,
        category: categoryForSecurityCode(error.code),
      },
    };
  }

  if (error instanceof ConcurrencyError) {
    const retryable = error.retryable;
    const conflict = error.code === "VERSION_CONFLICT" ||
      error.code === "UNIQUE_CONFLICT" ||
      error.code === "M05_UNIQUENESS_CONFLICT" ||
      error.code === "REFERENCE_CONFLICT";
    return {
      statusCode: retryable ? 503 : conflict ? 409 : 503,
      body: {
        error: retryable || !conflict || error.code === "M05_UNIQUENESS_CONFLICT"
          ? "The request could not be completed."
          : error.message,
        code: error.code,
        category: retryable ? "retryable" : conflict ? "conflict" : "dependency_failure",
      },
    };
  }

  return null;
}

export function publicValidationFields(error: unknown): string[] {
  if (!isRecord(error) || !Array.isArray(error.validation)) return [];

  const fields = new Set<string>();
  for (const issue of error.validation) {
    if (!isRecord(issue)) continue;
    const path = typeof issue.instancePath === "string"
      ? issue.instancePath
      : typeof issue.dataPath === "string"
        ? issue.dataPath
        : "";
    if (path.length > 256 || /[\u0000-\u001f\u007f]/u.test(path)) continue;
    fields.add(path || "/");
    if (fields.size === 32) break;
  }
  return [...fields];
}

export function categoryForStatus(statusCode: number): PublicApiErrorCategory {
  if (statusCode === 401) return "authentication";
  if (statusCode === 403) return "authorization";
  if (statusCode === 404) return "not_found";
  if (statusCode === 409) return "conflict";
  if (statusCode === 429) return "throttled";
  if (statusCode === 503) return "dependency_failure";
  return "internal";
}

function categoryForSecurityCode(code: string): PublicApiErrorCategory {
  if (code === "UNAUTHENTICATED" || code === "IDENTITY_INACTIVE") return "authentication";
  if (code === "TENANT_SELECTION_INVALID") return "validation";
  if (code === "FORBIDDEN" || code === "STEP_UP_REQUIRED" || code === "TENANT_ACCESS_DENIED") {
    return "authorization";
  }
  if (code === "STALE_VERSION") return "conflict";
  if (code === "DEPENDENCY_UNAVAILABLE") return "dependency_failure";
  return "internal";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}