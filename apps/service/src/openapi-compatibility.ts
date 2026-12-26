export interface OpenApiCompatibilityIssue {
  readonly path: string;
  readonly method?: string;
  readonly surface: string;
  readonly reason: string;
}

const HTTP_METHODS = [
  "get",
  "put",
  "post",
  "delete",
  "options",
  "head",
  "patch",
  "trace",
] as const;

const OPERATION_CONTRACT_SURFACES = [
  "operationId",
  "parameters",
  "requestBody",
  "responses",
  "security",
] as const;

type JsonObject = Record<string, unknown>;

function asObject(value: unknown): JsonObject | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return undefined;
  }
  return value as JsonObject;
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(stableJson).join(",")}]`;
  }
  const object = asObject(value);
  if (object) {
    const entries = Object.keys(object)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableJson(object[key])}`);
    return `{${entries.join(",")}}`;
  }
  return JSON.stringify(value) ?? "undefined";
}

function hasChangedSurface(
  previous: JsonObject,
  current: JsonObject,
  surface: string,
): boolean {
  const previousHasSurface = Object.hasOwn(previous, surface);
  const currentHasSurface = Object.hasOwn(current, surface);
  return previousHasSurface !== currentHasSurface ||
    (previousHasSurface && stableJson(previous[surface]) !== stableJson(current[surface]));
}

/**
 * Conservatively checks whether a newly generated OpenAPI document changes
 * already-published operation contracts. Additions are allowed; edits or
 * removals to an existing contract surface require a new version or review.
 */
export function findOpenApiCompatibilityIssues(
  previousDocument: unknown,
  currentDocument: unknown,
): OpenApiCompatibilityIssue[] {
  const previous = asObject(previousDocument);
  const current = asObject(currentDocument);
  const issues: OpenApiCompatibilityIssue[] = [];

  if (!previous || !current) {
    return [{
      path: "<document>",
      surface: "document",
      reason: "Both contract documents must be JSON objects.",
    }];
  }

  const previousPaths = asObject(previous.paths);
  const currentPaths = asObject(current.paths);
  if (!previousPaths || !currentPaths) {
    return [{
      path: "<document>",
      surface: "paths",
      reason: "Both documents must define a paths object.",
    }];
  }

  for (const [path, previousPathValue] of Object.entries(previousPaths)) {
    const previousPath = asObject(previousPathValue);
    const currentPath = asObject(currentPaths[path]);
    if (!currentPath) {
      issues.push({ path, surface: "path", reason: "Published path was removed." });
      continue;
    }
    if (!previousPath) continue;

    if (hasChangedSurface(previousPath, currentPath, "parameters")) {
      issues.push({
        path,
        surface: "path.parameters",
        reason: "Path-level parameters were changed or removed.",
      });
    }

    for (const method of HTTP_METHODS) {
      const previousOperation = asObject(previousPath[method]);
      if (!previousOperation) continue;

      const currentOperation = asObject(currentPath[method]);
      if (!currentOperation) {
        issues.push({
          path,
          method,
          surface: "operation",
          reason: "Published operation was removed.",
        });
        continue;
      }

      for (const surface of OPERATION_CONTRACT_SURFACES) {
        if (hasChangedSurface(previousOperation, currentOperation, surface)) {
          issues.push({
            path,
            method,
            surface,
            reason: `Published ${surface} contract changed or was removed.`,
          });
        }
      }
    }
  }

  for (const surface of ["servers", "security"] as const) {
    if (hasChangedSurface(previous, current, surface)) {
      issues.push({
        path: "<document>",
        surface,
        reason: `Published document-level ${surface} contract changed or was removed.`,
      });
    }
  }

  const previousComponents = asObject(previous.components) ?? {};
  const currentComponents = asObject(current.components) ?? {};
  for (const componentKind of ["schemas", "securitySchemes"] as const) {
    const previousDefinitions = asObject(previousComponents[componentKind]) ?? {};
    const currentDefinitions = asObject(currentComponents[componentKind]) ?? {};
    for (const [name, definition] of Object.entries(previousDefinitions)) {
      if (!Object.hasOwn(currentDefinitions, name)) {
        issues.push({
          path: "<components>",
          surface: `${componentKind}.${name}`,
          reason: `Published ${componentKind} definition was removed.`,
        });
      } else if (stableJson(definition) !== stableJson(currentDefinitions[name])) {
        issues.push({
          path: "<components>",
          surface: `${componentKind}.${name}`,
          reason: `Published ${componentKind} definition changed.`,
        });
      }
    }
  }

  return issues.sort((left, right) =>
    left.path.localeCompare(right.path) ||
    (left.method ?? "").localeCompare(right.method ?? "") ||
    left.surface.localeCompare(right.surface),
  );
}
