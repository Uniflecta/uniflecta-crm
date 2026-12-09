/** Stable permission catalog and deterministic role/permission-set composition (M09). */

export type PermissionOwner = "M01" | "M02" | "M04" | "M05" | "M09" | "M18";
export type PermissionScopeKind = "tenant" | "organization" | "resource";

export interface PermissionDefinition {
  readonly key: string;
  readonly owner: PermissionOwner;
  readonly resourceType: string;
  readonly action: string;
  readonly supportedScopes: readonly PermissionScopeKind[];
}

const tenantOnly = ["tenant"] as const;
const tenantOrganizationOrResource = ["tenant", "organization", "resource"] as const;

/**
 * Stable public identifiers currently represented by service capabilities.
 * New module capabilities must be registered here before role definitions use them.
 */
export const PERMISSION_CATALOG: readonly PermissionDefinition[] = Object.freeze([
  ...["create", "read", "update", "archive", "restore", "delete"].flatMap((verb) => [
    { key: `contacts:${verb}`, owner: "M01" as const, resourceType: "contact", action: verb, supportedScopes: tenantOrganizationOrResource },
    { key: `accounts:${verb}`, owner: "M01" as const, resourceType: "account", action: verb, supportedScopes: tenantOrganizationOrResource },
  ]),
  ...["read", "write"].map((verb) => ({
    key: `objects:${verb}`, owner: "M04" as const, resourceType: "object", action: verb, supportedScopes: tenantOrganizationOrResource,
  })),
  ...[
    ["schemas:read", "schema", "read"], ["schemas:manage", "schema", "manage"],
    ["fields:read", "schema_field", "read"], ["fields:write", "schema_field", "write"],
    ["fields:export", "schema_field", "export"], ["fields:choices", "schema_field", "choices"],
    ["fields:validate", "schema_field", "validate"], ["fields:compute", "schema_field", "compute"],
  ].map(([key, resourceType, action]) => ({
    key: key!, owner: "M05" as const, resourceType: resourceType!, action: action!, supportedScopes: tenantOrganizationOrResource,
  })),
  { key: "relationships:read", owner: "M01", resourceType: "relationship", action: "read", supportedScopes: tenantOrganizationOrResource },
  { key: "relationships:write", owner: "M01", resourceType: "relationship", action: "write", supportedScopes: tenantOrganizationOrResource },
  ...["create", "read", "update", "archive", "restore", "delete", "assign", "convert"].map((verb) => ({
    key: `leads:${verb}`, owner: "M02" as const, resourceType: "lead", action: verb, supportedScopes: tenantOrganizationOrResource,
  })),
  ...["create", "read", "update", "archive", "restore", "delete", "transition"].map((verb) => ({
    key: `opportunities:${verb}`, owner: "M02" as const, resourceType: "opportunity", action: verb, supportedScopes: tenantOrganizationOrResource,
  })),
  ...[
    ["pipelines:read", "pipeline", "read"], ["pipelines:manage", "pipeline", "manage"],
    ["catalogue:read", "catalogue", "read"], ["catalogue:manage", "catalogue", "manage"],
    ["quotes:read", "quote", "read"], ["quotes:manage", "quote", "manage"],
    ["forecasts:read", "forecast", "read"], ["forecasts:manage", "forecast", "manage"],
  ].map(([key, resourceType, action]) => ({
    key: key!, owner: "M02" as const, resourceType: resourceType!, action: action!, supportedScopes: tenantOrganizationOrResource,
  })),
  ...[
    ["administration:configuration.read", "configuration", "read"],
    ["administration:configuration.write", "configuration", "write"],
    ["administration:organization.manage", "organization", "manage"],
    ["administration:governance.act", "governance", "act"],
    ["administration:operations.command", "operations", "command"],
    ["administration:tenant.read", "tenant", "read"],
    ["administration:tenant.manage", "tenant", "manage"],
    ["administration:membership.read", "membership", "read"],
    ["administration:membership.manage", "membership", "manage"],
    ["administration:organization.read", "organization", "read"],
    ["administration:role.read", "role", "read"],
    ["administration:role.manage", "role", "manage"],
    ["administration:permission.read", "permission", "read"],
    ["administration:permission.manage", "permission", "manage"],
    ["administration:identity.read", "identity", "read"],
    ["administration:identity.manage", "identity", "manage"],
    ["administration:security.read", "security", "read"],
    ["administration:security.manage", "security", "manage"],
    ["administration:service-identity.read", "service-identity", "read"],
    ["administration:service-identity.manage", "service-identity", "manage"],
    ["administration:policy.read", "policy", "read"],
    ["administration:policy.manage", "policy", "manage"],
    ["administration:group.read", "group", "read"],
    ["administration:group.manage", "group", "manage"],
    ["administration:access-grant.read", "access-grant", "read"],
    ["administration:access-grant.manage", "access-grant", "manage"],
    ["administration:invitation.read", "invitation", "read"],
    ["administration:invitation.manage", "invitation", "manage"],
    ["administration:territory.read", "territory", "read"],
    ["administration:territory.manage", "territory", "manage"],
    ["administration:department.read", "department", "read"],
    ["administration:department.manage", "department", "manage"],
    ["administration:team.read", "team", "read"],
    ["administration:team.manage", "team", "manage"],
    ["administration:business-unit.read", "business-unit", "read"],
    ["administration:business-unit.manage", "business-unit", "manage"],
    ["administration:audit.read", "audit", "read"],
  ].map(([key, resourceType, action]) => ({
    key: key!, owner: key === "administration:organization.manage" ? "M09" as const : "M18" as const,
    resourceType: resourceType!, action: action!, supportedScopes: tenantOnly,
  })),
]);

export interface PermissionScope {
  readonly kind: PermissionScopeKind;
  readonly id?: string;
}

export interface PermissionGrant {
  readonly permission: string;
  readonly effect: "allow" | "deny";
  readonly scope: PermissionScope;
}

export interface PermissionSetDefinition {
  readonly id: string;
  readonly tenantId: string;
  readonly key: string;
  readonly status: "active" | "retired";
  readonly version: number;
  readonly isSystem: boolean;
  readonly grants: readonly PermissionGrant[];
}

export interface RoleDefinition {
  readonly id: string;
  readonly tenantId: string;
  readonly key: string;
  readonly status: "active" | "retired";
  readonly version: number;
  readonly isSystem: boolean;
  readonly permissionSetIds: readonly string[];
  readonly inheritsRoleIds: readonly string[];
  readonly grants: readonly PermissionGrant[];
}

export type RoleDefinitionErrorCode =
  | "invalid_version"
  | "unknown_permission"
  | "unsupported_scope"
  | "invalid_scope"
  | "duplicate_reference"
  | "unknown_role"
  | "unknown_permission_set"
  | "inactive_reference"
  | "cross_tenant_reference"
  | "inheritance_cycle"
  | "protected_system_definition"
  | "stale_version";

export class RoleDefinitionError extends Error {
  constructor(readonly code: RoleDefinitionErrorCode) {
    super(`Role or permission definition is invalid (${code}).`);
    this.name = "RoleDefinitionError";
  }
}

export interface EffectivePermission extends PermissionGrant {}

const catalogByKey = new Map(PERMISSION_CATALOG.map((permission) => [permission.key, permission]));

function scopeKey(scope: PermissionScope): string {
  return `${scope.kind}:${scope.id ?? ""}`;
}

function validateGrant(grant: PermissionGrant, catalog: ReadonlyMap<string, PermissionDefinition>): void {
  const definition = catalog.get(grant.permission);
  if (!definition) throw new RoleDefinitionError("unknown_permission");
  if (!definition.supportedScopes.includes(grant.scope.kind)) {
    throw new RoleDefinitionError("unsupported_scope");
  }
  if (
    (grant.scope.kind === "tenant" && grant.scope.id !== undefined) ||
    (grant.scope.kind !== "tenant" && (grant.scope.id === undefined || !grant.scope.id.trim()))
  ) {
    throw new RoleDefinitionError("invalid_scope");
  }
}

function normalizeGrants(grants: readonly PermissionGrant[], catalog: ReadonlyMap<string, PermissionDefinition>): EffectivePermission[] {
  const byKey = new Map<string, EffectivePermission>();
  for (const grant of grants) {
    validateGrant(grant, catalog);
    const key = `${grant.permission}|${scopeKey(grant.scope)}`;
    const prior = byKey.get(key);
    // Explicit deny always dominates allow for the exact permission/scope.
    if (!prior || grant.effect === "deny") {
      byKey.set(key, Object.freeze({ ...grant, scope: Object.freeze({ ...grant.scope }) }));
    }
  }
  return [...byKey.values()].sort((a, b) =>
    a.permission.localeCompare(b.permission) || scopeKey(a.scope).localeCompare(scopeKey(b.scope)),
  );
}

/** Validate reference graph and compose a membership's active roles. No assignment means deny. */
export function composeEffectivePermissions(input: {
  readonly tenantId: string;
  readonly roleIds: readonly string[];
  readonly roles: readonly RoleDefinition[];
  readonly permissionSets: readonly PermissionSetDefinition[];
}): readonly EffectivePermission[] {
  const roles = new Map(input.roles.map((role) => [role.id, role]));
  const sets = new Map(input.permissionSets.map((set) => [set.id, set]));
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const collected: PermissionGrant[] = [];

  const visit = (roleId: string): void => {
    if (visiting.has(roleId)) throw new RoleDefinitionError("inheritance_cycle");
    if (visited.has(roleId)) return;
    const role = roles.get(roleId);
    if (!role) throw new RoleDefinitionError("unknown_role");
    if (role.tenantId !== input.tenantId) throw new RoleDefinitionError("cross_tenant_reference");
    if (role.status !== "active") throw new RoleDefinitionError("inactive_reference");
    if (!Number.isSafeInteger(role.version) || role.version < 1) throw new RoleDefinitionError("invalid_version");
    visiting.add(roleId);
    collected.push(...role.grants);
    for (const setId of role.permissionSetIds) {
      const set = sets.get(setId);
      if (!set) throw new RoleDefinitionError("unknown_permission_set");
      if (set.tenantId !== input.tenantId) throw new RoleDefinitionError("cross_tenant_reference");
      if (set.status !== "active") throw new RoleDefinitionError("inactive_reference");
      if (!Number.isSafeInteger(set.version) || set.version < 1) throw new RoleDefinitionError("invalid_version");
      collected.push(...set.grants);
    }
    for (const inheritedRoleId of role.inheritsRoleIds) visit(inheritedRoleId);
    visiting.delete(roleId);
    visited.add(roleId);
  };

  if (new Set(input.roleIds).size !== input.roleIds.length) throw new RoleDefinitionError("duplicate_reference");
  for (const roleId of input.roleIds) visit(roleId);
  return Object.freeze(normalizeGrants(collected, catalogByKey));
}

/** Evaluate only exact tenant/resource scopes; anything else defaults to deny. */
export function hasEffectivePermission(input: {
  readonly permissions: readonly EffectivePermission[];
  readonly permission: string;
  readonly resourceScope?: PermissionScope;
}): boolean {
  const applicable = input.permissions.filter((grant) =>
    grant.permission === input.permission && (
      grant.scope.kind === "tenant" || (
        input.resourceScope !== undefined &&
        grant.scope.kind === input.resourceScope.kind &&
        grant.scope.id === input.resourceScope.id
      )
    ),
  );
  if (!applicable.length) return false;
  return !applicable.some((grant) => grant.effect === "deny");
}

/** System role semantics are immutable; updates must use a new versioned tenant role instead. */
export function assertRoleDefinitionUpdate(previous: RoleDefinition, next: RoleDefinition): void {
  if (previous.isSystem && (
    previous.key !== next.key ||
    previous.tenantId !== next.tenantId ||
    previous.isSystem !== next.isSystem ||
    JSON.stringify(previous.permissionSetIds) !== JSON.stringify(next.permissionSetIds) ||
    JSON.stringify(previous.inheritsRoleIds) !== JSON.stringify(next.inheritsRoleIds) ||
    JSON.stringify(normalizeGrants(previous.grants, catalogByKey)) !== JSON.stringify(normalizeGrants(next.grants, catalogByKey))
  )) {
    throw new RoleDefinitionError("protected_system_definition");
  }
  if (next.version !== previous.version + 1) throw new RoleDefinitionError("stale_version");
}

/** Built-in roles are deliberately small, read-only templates; assignment remains separate. */
export const BUILT_IN_ROLE_TEMPLATES = Object.freeze([
  Object.freeze({ key: "tenant-reader", name: "Tenant reader", grants: Object.freeze([
    Object.freeze({ permission: "contacts:read", effect: "allow" as const, scope: Object.freeze({ kind: "tenant" as const }) }),
    Object.freeze({ permission: "accounts:read", effect: "allow" as const, scope: Object.freeze({ kind: "tenant" as const }) }),
  ]) }),
  Object.freeze({ key: "sales-reader", name: "Sales reader", grants: Object.freeze([
    Object.freeze({ permission: "leads:read", effect: "allow" as const, scope: Object.freeze({ kind: "tenant" as const }) }),
    Object.freeze({ permission: "opportunities:read", effect: "allow" as const, scope: Object.freeze({ kind: "tenant" as const }) }),
  ]) }),
]);
