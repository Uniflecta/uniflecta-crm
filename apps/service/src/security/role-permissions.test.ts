import { describe, expect, it } from "vitest";
import {
  assertRoleDefinitionUpdate,
  BUILT_IN_ROLE_TEMPLATES,
  composeEffectivePermissions,
  hasEffectivePermission,
  PERMISSION_CATALOG,
  RoleDefinitionError,
  type PermissionGrant,
  type PermissionSetDefinition,
  type RoleDefinition,
} from "./role-permissions.js";

const tenantId = "10000000-0000-4000-8000-000000000001";
const otherTenantId = "10000000-0000-4000-8000-000000000002";
const allowRead: PermissionGrant = {
  permission: "contacts:read",
  effect: "allow",
  scope: { kind: "tenant" },
};

function role(overrides: Partial<RoleDefinition> & Pick<RoleDefinition, "id">): RoleDefinition {
  return {
    tenantId,
    key: overrides.id,
    status: "active",
    version: 1,
    isSystem: false,
    permissionSetIds: [],
    inheritsRoleIds: [],
    grants: [],
    ...overrides,
  };
}

function permissionSet(overrides: Partial<PermissionSetDefinition> & Pick<PermissionSetDefinition, "id">): PermissionSetDefinition {
  return {
    tenantId,
    key: overrides.id,
    status: "active",
    version: 1,
    isSystem: false,
    grants: [],
    ...overrides,
  };
}

describe("M09 role and permission-set composition", () => {
  it("keeps persisted catalog identifiers unique and maps each to an owning capability", () => {
    expect(new Set(PERMISSION_CATALOG.map((permission) => permission.key)).size)
      .toBe(PERMISSION_CATALOG.length);
    expect(PERMISSION_CATALOG.every((permission) => permission.owner && permission.resourceType && permission.action && permission.supportedScopes.length > 0))
      .toBe(true);
    expect(PERMISSION_CATALOG.find((permission) => permission.key === "administration:organization.manage")?.owner)
      .toBe("M09");
    expect(PERMISSION_CATALOG.filter((permission) => permission.owner === "M05").map((permission) => permission.key))
      .toEqual([
        "schemas:read", "schemas:manage", "fields:read", "fields:write", "fields:export",
        "fields:choices", "fields:validate", "fields:compute",
      ]);
  });

  it("composes reusable sets and inheritance deterministically with deny precedence", () => {
    const base = role({ id: "base", grants: [allowRead] });
    const set = permissionSet({ id: "read-set", grants: [{ ...allowRead, effect: "deny" }] });
    const child = role({ id: "child", permissionSetIds: [set.id], inheritsRoleIds: [base.id] });
    const input = { tenantId, roleIds: [child.id], roles: [base, child], permissionSets: [set] };

    const result = composeEffectivePermissions(input);
    expect(result).toEqual([{ ...allowRead, effect: "deny" }]);
    expect(composeEffectivePermissions({ ...input, roles: [...input.roles].reverse() })).toEqual(result);
    expect(hasEffectivePermission({ permissions: result, permission: "contacts:read" })).toBe(false);
  });

  it("denies by default and scopes grants to their exact target", () => {
    const grants = composeEffectivePermissions({
      tenantId,
      roleIds: ["scoped"],
      roles: [role({ id: "scoped", grants: [{
        permission: "contacts:read",
        effect: "allow",
        scope: { kind: "resource", id: "contact-1" },
      }] })],
      permissionSets: [],
    });

    expect(hasEffectivePermission({ permissions: grants, permission: "contacts:read" })).toBe(false);
    expect(hasEffectivePermission({ permissions: grants, permission: "contacts:read", resourceScope: { kind: "resource", id: "contact-2" } })).toBe(false);
    expect(hasEffectivePermission({ permissions: grants, permission: "contacts:read", resourceScope: { kind: "resource", id: "contact-1" } })).toBe(true);
    expect(hasEffectivePermission({ permissions: [], permission: "contacts:read" })).toBe(false);
  });

  it("requires exact organization/resource IDs and rejects unsupported scope kinds", () => {
    expect(() => composeEffectivePermissions({
      tenantId,
      roleIds: ["missing-org-id"],
      roles: [role({ id: "missing-org-id", grants: [{
        permission: "contacts:read",
        effect: "allow",
        scope: { kind: "organization" },
      }] })],
      permissionSets: [],
    })).toThrowError(new RoleDefinitionError("invalid_scope"));
    expect(() => composeEffectivePermissions({
      tenantId,
      roleIds: ["bad-kind"],
      roles: [role({ id: "bad-kind", grants: [{
        permission: "administration:role.manage",
        effect: "allow",
        scope: { kind: "resource", id: "role-1" },
      }] })],
      permissionSets: [],
    })).toThrowError(new RoleDefinitionError("unsupported_scope"));
  });

  it("rejects inheritance cycles and duplicate role assignment inputs", () => {
    const a = role({ id: "a", inheritsRoleIds: ["b"] });
    const b = role({ id: "b", inheritsRoleIds: ["a"] });
    expect(() => composeEffectivePermissions({ tenantId, roleIds: ["a"], roles: [a, b], permissionSets: [] }))
      .toThrowError(new RoleDefinitionError("inheritance_cycle"));
    expect(() => composeEffectivePermissions({ tenantId, roleIds: ["a", "a"], roles: [a, b], permissionSets: [] }))
      .toThrowError(new RoleDefinitionError("duplicate_reference"));
  });

  it("rejects unknown, inactive, invalid-scope, and cross-tenant references", () => {
    expect(() => composeEffectivePermissions({
      tenantId, roleIds: ["bad"], roles: [role({ id: "bad", grants: [{ ...allowRead, permission: "custom:unknown" }] })], permissionSets: [],
    })).toThrowError(new RoleDefinitionError("unknown_permission"));
    expect(() => composeEffectivePermissions({
      tenantId, roleIds: ["bad"], roles: [role({ id: "bad", grants: [{ ...allowRead, scope: { kind: "tenant", id: "nope" } }] })], permissionSets: [],
    })).toThrowError(new RoleDefinitionError("invalid_scope"));
    expect(() => composeEffectivePermissions({
      tenantId, roleIds: ["bad"], roles: [role({ id: "bad", tenantId: otherTenantId })], permissionSets: [],
    })).toThrowError(new RoleDefinitionError("cross_tenant_reference"));
    expect(() => composeEffectivePermissions({
      tenantId, roleIds: ["active"], roles: [role({ id: "active", permissionSetIds: ["retired"] })],
      permissionSets: [permissionSet({ id: "retired", status: "retired" })],
    })).toThrowError(new RoleDefinitionError("inactive_reference"));
  });

  it("validates definition version updates and protects system role permissions", () => {
    const system = role({ id: "system", isSystem: true, grants: [allowRead] });
    assertRoleDefinitionUpdate(system, { ...system, version: 2, grants: [allowRead] });
    expect(() => assertRoleDefinitionUpdate(system, {
      ...system,
      version: 2,
      grants: [{ ...allowRead, effect: "deny" }],
    })).toThrowError(new RoleDefinitionError("protected_system_definition"));
    expect(() => assertRoleDefinitionUpdate(system, { ...system, version: 3 }))
      .toThrowError(new RoleDefinitionError("stale_version"));
  });

  it("provides immutable least-privilege built-in templates", () => {
    expect(BUILT_IN_ROLE_TEMPLATES.map((template) => template.key)).toEqual(["tenant-reader", "sales-reader"]);
    expect(BUILT_IN_ROLE_TEMPLATES.flatMap((template) => template.grants.map((grant) => grant.permission)))
      .not.toContain("administration:operations.command");
    expect(Object.isFrozen(BUILT_IN_ROLE_TEMPLATES[0]?.grants)).toBe(true);
  });
});
