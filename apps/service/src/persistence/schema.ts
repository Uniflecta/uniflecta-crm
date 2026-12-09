import {
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

export const tenants = pgTable("tenants", {
  id: uuid("id").defaultRandom().primaryKey(),
  name: text("name").notNull(),
  status: text("status").notNull().default("active"),
  localAuthenticationEnabled: boolean("local_authentication_enabled").notNull().default(false),
  localMfaRequired: boolean("local_mfa_required").notNull().default(false),
  authorizationVersion: integer("authorization_version").notNull().default(1),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
}, (table) => [
  check("tenants_status_ck", sql`${table.status} IN ('active', 'suspended', 'deactivated')`),
  check("tenants_authorization_version_positive_ck", sql`${table.authorizationVersion} > 0`),
]);

export const actors = pgTable(
  "actors",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    subjectId: text("subject_id").notNull(),
    displayName: text("display_name"),
    status: text("status").notNull().default("active"),
    securityVersion: integer("security_version").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check("actors_status_ck", sql`${table.status} IN ('active', 'suspended', 'deactivated')`),
    check("actors_security_version_positive_ck", sql`${table.securityVersion} > 0`),
  ],
);

export const tenantMemberships = pgTable(
  "tenant_memberships",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    actorId: uuid("actor_id")
      .notNull()
      .references(() => actors.id),
    status: text("status").notNull().default("active"),
    membershipType: text("membership_type").notNull().default("standard"),
    guestExpiresAt: timestamp("guest_expires_at", { withTimezone: true }),
    effectiveFrom: timestamp("effective_from", { withTimezone: true })
      .notNull()
      .defaultNow(),
    effectiveUntil: timestamp("effective_until", { withTimezone: true }),
    version: integer("version").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("tenant_memberships_tenant_id_id_uq").on(
      table.tenantId,
      table.id,
    ),
    uniqueIndex("tenant_memberships_tenant_id_id_actor_uq").on(
      table.tenantId,
      table.id,
      table.actorId,
    ),
    uniqueIndex("tenant_memberships_tenant_actor_uq").on(
      table.tenantId,
      table.actorId,
    ),
    index("tenant_memberships_actor_idx").on(table.actorId, table.status),
    check("tenant_memberships_status_ck", sql`${table.status} IN ('invited', 'active', 'suspended', 'expired', 'revoked')`),
    check("tenant_memberships_type_ck", sql`${table.membershipType} IN ('standard', 'guest')`),
    check("tenant_memberships_guest_expiry_ck", sql`(${table.membershipType} = 'guest') = (${table.guestExpiresAt} IS NOT NULL)`),
    check("tenant_memberships_effective_period_ck", sql`${table.effectiveUntil} IS NULL OR ${table.effectiveUntil} > ${table.effectiveFrom}`),
    check("tenant_memberships_version_positive_ck", sql`${table.version} > 0`),
  ],
);

/** Tenant-scoped one-way password verifier; never contains plaintext credentials. */
export const localCredentials = pgTable(
  "local_credentials",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id").notNull().references(() => tenants.id),
    actorId: uuid("actor_id").notNull(),
    username: text("username").notNull(),
    normalizedUsername: text("normalized_username").notNull(),
    passwordHash: text("password_hash").notNull(),
    status: text("status").notNull().default("active"),
    passwordChangedAt: timestamp("password_changed_at", { withTimezone: true }).notNull().defaultNow(),
    version: integer("version").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("local_credentials_tenant_actor_uq").on(table.tenantId, table.actorId),
    uniqueIndex("local_credentials_tenant_username_uq").on(table.tenantId, table.normalizedUsername),
    foreignKey({
      name: "local_credentials_membership_fk",
      columns: [table.tenantId, table.actorId],
      foreignColumns: [tenantMemberships.tenantId, tenantMemberships.actorId],
    }),
    check("local_credentials_status_ck", sql`${table.status} IN ('active', 'disabled', 'revoked')`),
    check("local_credentials_version_positive_ck", sql`${table.version} > 0`),
    check("local_credentials_username_nonempty_ck", sql`length(trim(${table.username})) > 0 AND length(trim(${table.normalizedUsername})) > 0`),
    check("local_credentials_hash_nonempty_ck", sql`length(${table.passwordHash}) > 0`),
  ],
);

/** External identity mapping; issuer+subject are immutable identity keys. */
export const identityProviderLinks = pgTable(
  "identity_provider_links",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    actorId: uuid("actor_id").notNull().references(() => actors.id),
    issuer: text("issuer").notNull(),
    subject: text("subject").notNull(),
    status: text("status").notNull().default("active"),
    linkedAt: timestamp("linked_at", { withTimezone: true }).notNull().defaultNow(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("identity_provider_links_issuer_subject_uq").on(table.issuer, table.subject),
    index("identity_provider_links_actor_idx").on(table.actorId, table.status),
    check("identity_provider_links_status_ck", sql`${table.status} IN ('active', 'revoked')`),
    check("identity_provider_links_issuer_nonempty_ck", sql`length(trim(${table.issuer})) > 0`),
    check("identity_provider_links_subject_nonempty_ck", sql`length(trim(${table.subject})) > 0`),
    check("identity_provider_links_revoked_consistency_ck", sql`(${table.status} = 'revoked') = (${table.revokedAt} IS NOT NULL)`),
  ],
);

/** Existing-identity-only tenant invitation; the bearer secret is never stored. */
export const identityInvitations = pgTable(
  "identity_invitations",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id").notNull(),
    actorId: uuid("actor_id").notNull(),
    membershipId: uuid("membership_id").notNull(),
    secretHash: text("secret_hash").notNull(),
    status: text("status").notNull().default("pending"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdByActorId: uuid("created_by_actor_id").notNull(),
    acceptedAt: timestamp("accepted_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    version: integer("version").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("identity_invitations_tenant_id_id_uq").on(table.tenantId, table.id),
    uniqueIndex("identity_invitations_pending_membership_uq")
      .on(table.tenantId, table.membershipId)
      .where(sql`${table.status} = 'pending'`),
    foreignKey({
      name: "identity_invitations_membership_target_fk",
      columns: [table.tenantId, table.membershipId, table.actorId],
      foreignColumns: [tenantMemberships.tenantId, tenantMemberships.id, tenantMemberships.actorId],
    }),
    foreignKey({
      name: "identity_invitations_creator_fk",
      columns: [table.tenantId, table.createdByActorId],
      foreignColumns: [tenantMemberships.tenantId, tenantMemberships.actorId],
    }),
    check("identity_invitations_status_ck", sql`${table.status} IN ('pending', 'accepted', 'expired', 'revoked')`),
    check("identity_invitations_hash_ck", sql`${table.secretHash} ~ '^[0-9a-f]{64}$'`),
    check("identity_invitations_version_positive_ck", sql`${table.version} > 0`),
    check("identity_invitations_terminal_time_ck", sql`
      (${table.status} = 'accepted') = (${table.acceptedAt} IS NOT NULL)
      AND (${table.status} = 'revoked') = (${table.revokedAt} IS NOT NULL)
    `),
  ],
);

/** Digest-only, single-use local credential recovery challenge. */
export const recoveryChallenges = pgTable(
  "recovery_challenges",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id").notNull(),
    actorId: uuid("actor_id").notNull(),
    credentialVersion: integer("credential_version").notNull(),
    actorSecurityVersion: integer("actor_security_version").notNull(),
    membershipVersion: integer("membership_version").notNull(),
    tenantAuthorizationVersion: integer("tenant_authorization_version").notNull(),
    secretHash: text("secret_hash").notNull(),
    status: text("status").notNull().default("delivery_pending"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
    invalidatedAt: timestamp("invalidated_at", { withTimezone: true }),
    version: integer("version").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    foreignKey({
      name: "recovery_challenges_credential_fk",
      columns: [table.tenantId, table.actorId],
      foreignColumns: [localCredentials.tenantId, localCredentials.actorId],
    }),
    uniqueIndex("recovery_challenges_pending_actor_uq")
      .on(table.tenantId, table.actorId)
      .where(sql`${table.status} IN ('delivery_pending', 'pending')`),
    uniqueIndex("recovery_challenges_secret_hash_uq").on(table.secretHash),
    index("recovery_challenges_expiry_idx")
      .on(table.expiresAt)
      .where(sql`${table.status} IN ('delivery_pending', 'pending')`),
    check("recovery_challenges_status_ck", sql`${table.status} IN ('delivery_pending', 'pending', 'consumed', 'invalidated', 'expired')`),
    check("recovery_challenges_hash_ck", sql`${table.secretHash} ~ '^[0-9a-f]{64}$'`),
    check("recovery_challenges_credential_version_ck", sql`${table.credentialVersion} > 0`),
    check("recovery_challenges_actor_security_version_ck", sql`${table.actorSecurityVersion} > 0`),
    check("recovery_challenges_membership_version_ck", sql`${table.membershipVersion} > 0`),
    check("recovery_challenges_tenant_authorization_version_ck", sql`${table.tenantAuthorizationVersion} > 0`),
    check("recovery_challenges_version_positive_ck", sql`${table.version} > 0`),
    check("recovery_challenges_terminal_time_ck", sql`
      (${table.status} = 'consumed') = (${table.consumedAt} IS NOT NULL)
      AND (${table.status} = 'invalidated') = (${table.invalidatedAt} IS NOT NULL)
    `),
  ],
);

export const authorizationRoles = pgTable(
  "authorization_roles",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id").notNull().references(() => tenants.id),
    roleKey: text("role_key").notNull(),
    name: text("name").notNull(),
    description: text("description"),
    isSystem: boolean("is_system").notNull().default(false),
    status: text("status").notNull().default("active"),
    version: integer("version").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("authorization_roles_tenant_id_id_uq").on(table.tenantId, table.id),
    uniqueIndex("authorization_roles_scope_key_uq").on(table.tenantId, table.roleKey),
    check("authorization_roles_status_ck", sql`${table.status} IN ('active', 'retired')`),
    check("authorization_roles_version_positive_ck", sql`${table.version} > 0`),
    check("authorization_roles_key_nonempty_ck", sql`length(trim(${table.roleKey})) > 0 AND length(trim(${table.name})) > 0`),
  ],
);

export const authorizationPermissions = pgTable(
  "authorization_permissions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    permissionKey: text("permission_key").notNull(),
    description: text("description"),
    ownerModule: text("owner_module"),
    resourceType: text("resource_type"),
    action: text("action"),
    supportedScopes: text("supported_scopes").array(),
    isSystem: boolean("is_system").notNull().default(false),
    status: text("status").notNull().default("active"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("authorization_permissions_key_uq").on(table.permissionKey),
    check("authorization_permissions_status_ck", sql`${table.status} IN ('active', 'retired')`),
    check("authorization_permissions_key_nonempty_ck", sql`length(trim(${table.permissionKey})) > 0`),
    check("authorization_permissions_catalog_ck", sql`
      (${table.ownerModule} IS NULL AND ${table.resourceType} IS NULL AND ${table.action} IS NULL AND ${table.supportedScopes} IS NULL)
      OR (${table.ownerModule} IS NOT NULL AND ${table.resourceType} IS NOT NULL AND ${table.action} IS NOT NULL AND cardinality(${table.supportedScopes}) > 0)
    `),
    check("authorization_permissions_owner_ck", sql`${table.ownerModule} IS NULL OR ${table.ownerModule} IN ('M01', 'M02', 'M04', 'M09', 'M18')`),
  ],
);

export const authorizationPermissionSets = pgTable(
  "authorization_permission_sets",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id").notNull().references(() => tenants.id),
    permissionSetKey: text("permission_set_key").notNull(),
    name: text("name").notNull(),
    description: text("description"),
    isSystem: boolean("is_system").notNull().default(false),
    status: text("status").notNull().default("active"),
    version: integer("version").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("authorization_permission_sets_tenant_id_id_uq").on(table.tenantId, table.id),
    uniqueIndex("authorization_permission_sets_tenant_key_uq").on(table.tenantId, table.permissionSetKey),
    check("authorization_permission_sets_status_ck", sql`${table.status} IN ('active', 'retired')`),
    check("authorization_permission_sets_version_positive_ck", sql`${table.version} > 0`),
    check("authorization_permission_sets_key_nonempty_ck", sql`length(trim(${table.permissionSetKey})) > 0 AND length(trim(${table.name})) > 0`),
  ],
);

export const permissionSetPermissions = pgTable(
  "permission_set_permissions",
  {
    tenantId: uuid("tenant_id").notNull(),
    permissionSetId: uuid("permission_set_id").notNull(),
    permissionId: uuid("permission_id").notNull().references(() => authorizationPermissions.id),
    effect: text("effect").notNull().default("allow"),
    scopeType: text("scope_type").notNull().default("tenant"),
    scopeId: text("scope_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("permission_set_permissions_pk").on(table.tenantId, table.permissionSetId, table.permissionId, table.scopeType, sql`coalesce(${table.scopeId}, '')`),
    foreignKey({ name: "permission_set_permissions_set_fk", columns: [table.tenantId, table.permissionSetId], foreignColumns: [authorizationPermissionSets.tenantId, authorizationPermissionSets.id] }),
    check("permission_set_permissions_effect_ck", sql`${table.effect} IN ('allow', 'deny')`),
    check("permission_set_permissions_scope_ck", sql`
      ${table.scopeType} IN ('tenant', 'organization', 'resource')
      AND ((${table.scopeType} = 'tenant' AND ${table.scopeId} IS NULL)
        OR (${table.scopeType} IN ('organization', 'resource') AND ${table.scopeId} IS NOT NULL AND length(trim(${table.scopeId})) > 0))
    `),
  ],
);

export const rolePermissions = pgTable(
  "role_permissions",
  {
    tenantId: uuid("tenant_id").notNull(),
    roleId: uuid("role_id").notNull(),
    permissionId: uuid("permission_id").notNull().references(() => authorizationPermissions.id),
    effect: text("effect").notNull().default("allow"),
    scopeType: text("scope_type").notNull().default("tenant"),
    scopeId: text("scope_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("role_permissions_pk").on(table.tenantId, table.roleId, table.permissionId, table.scopeType, sql`coalesce(${table.scopeId}, '')`),
    foreignKey({ name: "role_permissions_role_fk", columns: [table.tenantId, table.roleId], foreignColumns: [authorizationRoles.tenantId, authorizationRoles.id] }),
    check("role_permissions_effect_ck", sql`${table.effect} IN ('allow', 'deny')`),
    check("role_permissions_scope_ck", sql`
      ${table.scopeType} IN ('tenant', 'organization', 'resource')
      AND ((${table.scopeType} = 'tenant' AND ${table.scopeId} IS NULL)
        OR (${table.scopeType} IN ('organization', 'resource') AND ${table.scopeId} IS NOT NULL AND length(trim(${table.scopeId})) > 0))
    `),
  ],
);

export const rolePermissionSets = pgTable(
  "role_permission_sets",
  {
    tenantId: uuid("tenant_id").notNull(),
    roleId: uuid("role_id").notNull(),
    permissionSetId: uuid("permission_set_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("role_permission_sets_pk").on(table.tenantId, table.roleId, table.permissionSetId),
    foreignKey({ name: "role_permission_sets_role_fk", columns: [table.tenantId, table.roleId], foreignColumns: [authorizationRoles.tenantId, authorizationRoles.id] }),
    foreignKey({ name: "role_permission_sets_set_fk", columns: [table.tenantId, table.permissionSetId], foreignColumns: [authorizationPermissionSets.tenantId, authorizationPermissionSets.id] }),
  ],
);

export const roleInheritance = pgTable(
  "role_inheritance",
  {
    tenantId: uuid("tenant_id").notNull(),
    roleId: uuid("role_id").notNull(),
    inheritedRoleId: uuid("inherited_role_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("role_inheritance_pk").on(table.tenantId, table.roleId, table.inheritedRoleId),
    foreignKey({ name: "role_inheritance_role_fk", columns: [table.tenantId, table.roleId], foreignColumns: [authorizationRoles.tenantId, authorizationRoles.id] }),
    foreignKey({ name: "role_inheritance_inherited_role_fk", columns: [table.tenantId, table.inheritedRoleId], foreignColumns: [authorizationRoles.tenantId, authorizationRoles.id] }),
    check("role_inheritance_not_self_ck", sql`${table.roleId} <> ${table.inheritedRoleId}`),
  ],
);

export const membershipRoleAssignments = pgTable(
  "membership_role_assignments",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id").notNull(),
    membershipId: uuid("membership_id").notNull(),
    roleId: uuid("role_id").notNull(),
    scopeType: text("scope_type").notNull().default("tenant"),
    scopeId: text("scope_id"),
    status: text("status").notNull().default("active"),
    effectiveFrom: timestamp("effective_from", { withTimezone: true }).notNull().defaultNow(),
    effectiveUntil: timestamp("effective_until", { withTimezone: true }),
    grantedByActorId: uuid("granted_by_actor_id"),
    performedByActorId: uuid("performed_by_actor_id"),
    delegationId: uuid("delegation_id"),
    version: integer("version").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("membership_role_assignments_tenant_id_id_uq").on(table.tenantId, table.id),
    uniqueIndex("membership_role_assignments_active_uq").on(table.tenantId, table.membershipId, table.roleId, table.scopeType, sql`coalesce(${table.scopeId}, '')`).where(sql`${table.status} = 'active'`),
    foreignKey({ name: "membership_role_assignments_membership_fk", columns: [table.tenantId, table.membershipId], foreignColumns: [tenantMemberships.tenantId, tenantMemberships.id] }),
    foreignKey({ name: "membership_role_assignments_role_fk", columns: [table.tenantId, table.roleId], foreignColumns: [authorizationRoles.tenantId, authorizationRoles.id] }),
    foreignKey({ name: "membership_role_assignments_grantor_fk", columns: [table.tenantId, table.grantedByActorId], foreignColumns: [tenantMemberships.tenantId, tenantMemberships.actorId] }),
    foreignKey({ name: "membership_role_assignments_performer_fk", columns: [table.tenantId, table.performedByActorId], foreignColumns: [tenantMemberships.tenantId, tenantMemberships.actorId] }),
    check("membership_role_assignments_status_ck", sql`${table.status} IN ('active', 'revoked', 'expired')`),
    check("membership_role_assignments_period_ck", sql`${table.effectiveUntil} IS NULL OR ${table.effectiveUntil} > ${table.effectiveFrom}`),
    check("membership_role_assignments_scope_ck", sql`${table.scopeType} IN ('tenant', 'team', 'business_unit', 'department', 'territory') AND ((${table.scopeType} = 'tenant' AND ${table.scopeId} IS NULL) OR (${table.scopeType} <> 'tenant' AND ${table.scopeId} IS NOT NULL AND length(trim(${table.scopeId})) > 0))`),
    check("membership_role_assignments_attribution_ck", sql`(${table.performedByActorId} IS NULL AND ${table.delegationId} IS NULL) OR (${table.performedByActorId} IS NOT NULL AND ((${table.delegationId} IS NULL AND (${table.grantedByActorId} IS NULL OR ${table.grantedByActorId} = ${table.performedByActorId})) OR (${table.delegationId} IS NOT NULL AND ${table.grantedByActorId} IS NOT NULL AND ${table.grantedByActorId} <> ${table.performedByActorId})))`),
    check("membership_role_assignments_version_positive_ck", sql`${table.version} > 0`),
  ],
);

export const roleAdministrationDelegations = pgTable(
  "role_administration_delegations",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id").notNull(),
    delegatorActorId: uuid("delegator_actor_id").notNull(),
    delegateMembershipId: uuid("delegate_membership_id").notNull(),
    scopeType: text("scope_type").notNull(),
    scopeId: text("scope_id"),
    capabilities: text("capabilities").array().notNull(),
    status: text("status").notNull().default("active"),
    effectiveFrom: timestamp("effective_from", { withTimezone: true }).notNull(),
    effectiveUntil: timestamp("effective_until", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    version: integer("version").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("role_administration_delegations_tenant_id_id_uq").on(table.tenantId, table.id),
    foreignKey({ name: "role_administration_delegations_delegate_fk", columns: [table.tenantId, table.delegateMembershipId], foreignColumns: [tenantMemberships.tenantId, tenantMemberships.id] }),
    foreignKey({ name: "role_administration_delegations_delegator_fk", columns: [table.tenantId, table.delegatorActorId], foreignColumns: [tenantMemberships.tenantId, tenantMemberships.actorId] }),
    index("role_administration_delegations_delegate_idx").on(table.tenantId, table.delegateMembershipId, table.status, table.effectiveUntil),
    check("role_administration_delegations_scope_ck", sql`${table.scopeType} IN ('tenant', 'team', 'business_unit', 'department', 'territory') AND ((${table.scopeType} = 'tenant' AND ${table.scopeId} IS NULL) OR (${table.scopeType} <> 'tenant' AND ${table.scopeId} IS NOT NULL AND length(trim(${table.scopeId})) > 0))`),
    check("role_administration_delegations_capabilities_ck", sql`cardinality(${table.capabilities}) > 0 AND ${table.capabilities} <@ ARRAY['role.assign', 'role.revoke', 'delegation.create', 'delegation.revoke', 'access_grant.create', 'access_grant.revoke']::text[]`),
    check("role_administration_delegations_status_ck", sql`${table.status} IN ('active', 'revoked', 'expired')`),
    check("role_administration_delegations_period_ck", sql`${table.effectiveUntil} > ${table.effectiveFrom} AND ${table.effectiveUntil} - ${table.effectiveFrom} <= interval '90 days'`),
    check("role_administration_delegations_revoked_ck", sql`(${table.status} = 'revoked') = (${table.revokedAt} IS NOT NULL)`),
    check("role_administration_delegations_version_ck", sql`${table.version} > 0`),
  ],
);

export const authorizationPolicies = pgTable(
  "authorization_policies",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id").notNull(),
    policyKey: text("policy_key").notNull(),
    status: text("status").notNull().default("draft"),
    currentRevision: integer("current_revision").notNull().default(1),
    version: integer("version").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("authorization_policies_tenant_id_id_uq").on(table.tenantId, table.id),
    uniqueIndex("authorization_policies_tenant_key_uq").on(table.tenantId, table.policyKey),
    foreignKey({ name: "authorization_policies_tenant_fk", columns: [table.tenantId], foreignColumns: [tenants.id] }),
    check("authorization_policies_status_ck", sql`${table.status} IN ('draft', 'published', 'retired')`),
    check("authorization_policies_revision_positive_ck", sql`${table.currentRevision} > 0 AND ${table.version} > 0`),
    check("authorization_policies_key_nonempty_ck", sql`length(trim(${table.policyKey})) > 0`),
  ],
);

export const policyRevisions = pgTable(
  "policy_revisions",
  {
    tenantId: uuid("tenant_id").notNull(),
    policyId: uuid("policy_id").notNull(),
    revision: integer("revision").notNull(),
    definition: jsonb("definition").$type<Record<string, unknown>>().notNull(),
    status: text("status").notNull().default("draft"),
    createdByActorId: uuid("created_by_actor_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    publishedAt: timestamp("published_at", { withTimezone: true }),
  },
  (table) => [
    check("policy_revisions_definition_object_ck", sql`jsonb_typeof(${table.definition}) = 'object'`),
    uniqueIndex("policy_revisions_pk").on(table.tenantId, table.policyId, table.revision),
    foreignKey({ name: "policy_revisions_policy_fk", columns: [table.tenantId, table.policyId], foreignColumns: [authorizationPolicies.tenantId, authorizationPolicies.id] }),
    foreignKey({ name: "policy_revisions_actor_fk", columns: [table.tenantId, table.createdByActorId], foreignColumns: [tenantMemberships.tenantId, tenantMemberships.actorId] }),
    check("policy_revisions_status_ck", sql`${table.status} IN ('draft', 'published', 'superseded')`),
    check("policy_revisions_number_positive_ck", sql`${table.revision} > 0`),
    check("policy_revisions_published_consistency_ck", sql`(${table.status} = 'draft') = (${table.publishedAt} IS NULL)`),
  ],
);

export const accessGrants = pgTable(
  "access_grants",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id").notNull(),
    membershipId: uuid("membership_id").notNull(),
    resourceType: text("resource_type").notNull(),
    resourceId: text("resource_id"),
    action: text("action").notNull(),
    status: text("status").notNull().default("active"),
    effectiveFrom: timestamp("effective_from", { withTimezone: true }).notNull().defaultNow(),
    effectiveUntil: timestamp("effective_until", { withTimezone: true }),
    grantedByActorId: uuid("granted_by_actor_id"),
    performedByActorId: uuid("performed_by_actor_id"),
    delegationId: uuid("delegation_id"),
    version: integer("version").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("access_grants_tenant_id_id_uq").on(table.tenantId, table.id),
    foreignKey({ name: "access_grants_membership_fk", columns: [table.tenantId, table.membershipId], foreignColumns: [tenantMemberships.tenantId, tenantMemberships.id] }),
    foreignKey({ name: "access_grants_grantor_fk", columns: [table.tenantId, table.grantedByActorId], foreignColumns: [tenantMemberships.tenantId, tenantMemberships.actorId] }),
    foreignKey({ name: "access_grants_performer_fk", columns: [table.tenantId, table.performedByActorId], foreignColumns: [tenantMemberships.tenantId, tenantMemberships.actorId] }),
    foreignKey({ name: "access_grants_delegation_fk", columns: [table.tenantId, table.delegationId], foreignColumns: [roleAdministrationDelegations.tenantId, roleAdministrationDelegations.id] }),
    index("access_grants_lookup_idx").on(table.tenantId, table.membershipId, table.status, table.effectiveUntil),
    check("access_grants_status_ck", sql`${table.status} IN ('active', 'revoked', 'expired')`),
    check("access_grants_period_ck", sql`${table.effectiveUntil} IS NULL OR ${table.effectiveUntil} > ${table.effectiveFrom}`),
    check("access_grants_exact_scope_ck", sql`${table.status} <> 'active' OR (${table.resourceId} IS NOT NULL AND ${table.grantedByActorId} IS NOT NULL AND ${table.performedByActorId} IS NOT NULL)`),
    check("access_grants_bounded_period_ck", sql`${table.status} <> 'active' OR (${table.effectiveUntil} IS NOT NULL AND ${table.effectiveUntil} > ${table.effectiveFrom} AND ${table.effectiveUntil} - ${table.effectiveFrom} <= interval '90 days')`),
    check("access_grants_attribution_ck", sql`${table.status} <> 'active' OR ((${table.delegationId} IS NULL AND ${table.grantedByActorId} = ${table.performedByActorId}) OR (${table.delegationId} IS NOT NULL AND ${table.grantedByActorId} <> ${table.performedByActorId}))`),
    check("access_grants_version_positive_ck", sql`${table.version} > 0`),
    check("access_grants_identifiers_nonempty_ck", sql`length(trim(${table.resourceType})) > 0 AND length(trim(${table.action})) > 0`),
  ],
);

export const securitySessions = pgTable(
  "security_sessions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    actorId: uuid("actor_id").notNull().references(() => actors.id),
    issuer: text("issuer").notNull(),
    providerSessionReference: text("provider_session_reference"),
    status: text("status").notNull().default("active"),
    issuedAt: timestamp("issued_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    version: integer("version").notNull().default(1),
  },
  (table) => [
    index("security_sessions_actor_status_idx").on(table.actorId, table.status),
    uniqueIndex("security_sessions_provider_reference_uq").on(table.issuer, table.providerSessionReference).where(sql`${table.providerSessionReference} IS NOT NULL`),
    check("security_sessions_status_ck", sql`${table.status} IN ('active', 'revoked', 'expired')`),
    check("security_sessions_expiry_ck", sql`${table.expiresAt} > ${table.issuedAt}`),
    check("security_sessions_revoked_consistency_ck", sql`(${table.status} = 'revoked') = (${table.revokedAt} IS NOT NULL)`),
    check("security_sessions_version_positive_ck", sql`${table.version} > 0`),
  ],
);

export const browserSessions = pgTable(
  "browser_sessions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    sessionIdHash: text("session_id_hash").notNull().unique(),
    actorId: uuid("actor_id").notNull().references(() => actors.id),
    tenantId: uuid("tenant_id").notNull().references(() => tenants.id),
    membershipId: uuid("membership_id").notNull(),
    issuer: text("issuer").notNull(),
    subject: text("subject").notNull(),
    actorSecurityVersion: integer("actor_security_version").notNull(),
    encryptedAccessToken: text("encrypted_access_token").notNull(),
    tokenExpiresAt: timestamp("token_expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
    idleExpiresAt: timestamp("idle_expires_at", { withTimezone: true }).notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (table) => [
    index("browser_sessions_actor_idx").on(table.actorId, table.expiresAt),
    uniqueIndex("browser_sessions_tenant_membership_hash_uq").on(table.tenantId, table.membershipId, table.sessionIdHash),
    foreignKey({ name: "browser_sessions_membership_fk", columns: [table.tenantId, table.membershipId, table.actorId], foreignColumns: [tenantMemberships.tenantId, tenantMemberships.id, tenantMemberships.actorId] }),
    check("browser_sessions_hash_ck", sql`${table.sessionIdHash} ~ '^[A-Za-z0-9_-]{43}$'`),
    check("browser_sessions_subject_ck", sql`length(trim(${table.subject})) BETWEEN 1 AND 256`),
    check("browser_sessions_version_ck", sql`${table.actorSecurityVersion} > 0`),
    check("browser_sessions_period_ck", sql`${table.idleExpiresAt} <= ${table.expiresAt} AND ${table.expiresAt} > ${table.createdAt}`),
  ],
);

/** Local TOTP factor; the secret is authenticated-encrypted by the M09 service. */
export const mfaFactors = pgTable(
  "mfa_factors",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id").notNull(),
    actorId: uuid("actor_id").notNull(),
    encryptedSecret: text("encrypted_secret").notNull(),
    status: text("status").notNull().default("pending"),
    enrollmentExpiresAt: timestamp("enrollment_expires_at", { withTimezone: true }).notNull(),
    verifiedAt: timestamp("verified_at", { withTimezone: true }),
    lastAcceptedCounter: integer("last_accepted_counter"),
    version: integer("version").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("mfa_factors_tenant_actor_uq").on(table.tenantId, table.actorId),
    foreignKey({ name: "mfa_factors_membership_fk", columns: [table.tenantId, table.actorId], foreignColumns: [tenantMemberships.tenantId, tenantMemberships.actorId] }),
    check("mfa_factors_status_ck", sql`${table.status} IN ('pending', 'active', 'disabled')`),
    check("mfa_factors_encrypted_secret_ck", sql`length(${table.encryptedSecret}) BETWEEN 32 AND 1024`),
    check("mfa_factors_version_positive_ck", sql`${table.version} > 0`),
    check("mfa_factors_verified_consistency_ck", sql`(${table.status} = 'active') = (${table.verifiedAt} IS NOT NULL)`),
    check("mfa_factors_counter_nonnegative_ck", sql`${table.lastAcceptedCounter} IS NULL OR ${table.lastAcceptedCounter} >= 0`),
  ],
);

/** Recovery-code digests only; a code can be consumed once. */
export const mfaRecoveryCodes = pgTable(
  "mfa_recovery_codes",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id").notNull(),
    actorId: uuid("actor_id").notNull(),
    codeHash: text("code_hash").notNull(),
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("mfa_recovery_codes_hash_uq").on(table.codeHash),
    index("mfa_recovery_codes_actor_idx").on(table.tenantId, table.actorId, table.consumedAt),
    foreignKey({ name: "mfa_recovery_codes_factor_fk", columns: [table.tenantId, table.actorId], foreignColumns: [mfaFactors.tenantId, mfaFactors.actorId] }),
    check("mfa_recovery_codes_hash_ck", sql`${table.codeHash} ~ '^[0-9a-f]{64}$'`),
  ],
);

/** Short-lived, action-scoped elevation bound to one opaque browser session hash. */
export const stepUpGrants = pgTable(
  "step_up_grants",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    sessionIdHash: text("session_id_hash").notNull(),
    tenantId: uuid("tenant_id").notNull(),
    actorId: uuid("actor_id").notNull(),
    membershipId: uuid("membership_id").notNull(),
    action: text("action").notNull(),
    assurance: text("assurance").notNull(),
    authenticatedAt: timestamp("authenticated_at", { withTimezone: true }).notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("step_up_grants_scope_uq").on(table.sessionIdHash, table.action),
    index("step_up_grants_expiry_idx").on(table.expiresAt),
    foreignKey({ name: "step_up_grants_membership_fk", columns: [table.tenantId, table.membershipId, table.actorId], foreignColumns: [tenantMemberships.tenantId, tenantMemberships.id, tenantMemberships.actorId] }),
    check("step_up_grants_session_hash_ck", sql`${table.sessionIdHash} ~ '^[A-Za-z0-9_-]{43}$'`),
    check("step_up_grants_action_ck", sql`${table.action} ~ '^[a-z][a-z0-9._:-]{0,127}$'`),
    check("step_up_grants_assurance_ck", sql`length(${table.assurance}) BETWEEN 1 AND 128`),
    check("step_up_grants_expiry_ck", sql`${table.expiresAt} > ${table.authenticatedAt}`),
  ],
);

export const browserLoginTransactions = pgTable(
  "browser_login_transactions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    cookieIdHash: text("cookie_id_hash").notNull().unique(),
    state: text("state").notNull(),
    nonce: text("nonce").notNull(),
    codeVerifier: text("code_verifier").notNull(),
    tenantId: uuid("tenant_id").notNull(),
    returnTo: text("return_to").notNull().default("/"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    index("browser_login_transactions_expiry_idx").on(table.expiresAt),
    check("browser_login_transactions_state_ck", sql`length(${table.state}) BETWEEN 32 AND 256`),
    check("browser_login_transactions_nonce_ck", sql`length(${table.nonce}) BETWEEN 32 AND 256`),
    check("browser_login_transactions_verifier_ck", sql`length(${table.codeVerifier}) BETWEEN 43 AND 128`),
  ],
);

export const serviceIdentities = pgTable(
  "service_identities",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id").notNull(),
    actorId: uuid("actor_id").notNull(),
    identityKey: text("identity_key").notNull(),
    issuer: text("issuer").notNull(),
    status: text("status").notNull().default("active"),
    scopes: jsonb("scopes").$type<string[]>().notNull().default([]),
    version: integer("version").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("service_identities_tenant_id_id_uq").on(table.tenantId, table.id),
    uniqueIndex("service_identities_tenant_key_uq").on(table.tenantId, table.identityKey),
    foreignKey({ name: "service_identities_membership_fk", columns: [table.tenantId, table.actorId], foreignColumns: [tenantMemberships.tenantId, tenantMemberships.actorId] }),
    check("service_identities_status_ck", sql`${table.status} IN ('active', 'revoked')`),
    check("service_identities_version_positive_ck", sql`${table.version} > 0`),
    check("service_identities_revoked_consistency_ck", sql`(${table.status} = 'revoked') = (${table.revokedAt} IS NOT NULL)`),
    check("service_identities_key_nonempty_ck", sql`length(trim(${table.identityKey})) > 0 AND length(trim(${table.issuer})) > 0`),
    check("service_identities_scopes_array_ck", sql`jsonb_typeof(${table.scopes}) = 'array'`),
  ],
);

export const teams = pgTable(
  "teams",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    name: text("name").notNull(),
    status: text("status").notNull().default("active"),
    parentTeamId: uuid("parent_team_id"),
    effectiveFrom: timestamp("effective_from", { withTimezone: true }).notNull().defaultNow(),
    effectiveUntil: timestamp("effective_until", { withTimezone: true }),
    version: integer("version").notNull().default(1),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("teams_tenant_id_id_uq").on(table.tenantId, table.id),
    uniqueIndex("teams_tenant_name_uq").on(table.tenantId, table.name),
    index("teams_tenant_parent_idx").on(table.tenantId, table.parentTeamId),
    foreignKey({
      name: "teams_parent_same_tenant_fk",
      columns: [table.tenantId, table.parentTeamId],
      foreignColumns: [table.tenantId, table.id],
    }),
    check("teams_not_own_parent_ck", sql`${table.parentTeamId} IS NULL OR ${table.parentTeamId} <> ${table.id}`),
    check("teams_status_ck", sql`${table.status} IN ('active', 'retired')`),
    check("teams_effective_period_ck", sql`${table.effectiveUntil} IS NULL OR ${table.effectiveUntil} > ${table.effectiveFrom}`),
    check("teams_version_positive_ck", sql`${table.version} > 0`),
  ],
);

export const businessUnits = pgTable(
  "business_units",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    name: text("name").notNull(),
    parentBusinessUnitId: uuid("parent_business_unit_id"),
    status: text("status").notNull().default("active"),
    effectiveFrom: timestamp("effective_from", { withTimezone: true }).notNull().defaultNow(),
    effectiveUntil: timestamp("effective_until", { withTimezone: true }),
    version: integer("version").notNull().default(1),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("business_units_tenant_id_id_uq").on(table.tenantId, table.id),
    uniqueIndex("business_units_tenant_name_uq").on(table.tenantId, table.name),
    foreignKey({
      name: "business_units_parent_same_tenant_fk",
      columns: [table.tenantId, table.parentBusinessUnitId],
      foreignColumns: [table.tenantId, table.id],
    }),
    check(
      "business_units_not_own_parent_ck",
      sql`${table.parentBusinessUnitId} IS NULL OR ${table.parentBusinessUnitId} <> ${table.id}`,
    ),
    check("business_units_status_ck", sql`${table.status} IN ('active', 'retired')`),
    check("business_units_effective_period_ck", sql`${table.effectiveUntil} IS NULL OR ${table.effectiveUntil} > ${table.effectiveFrom}`),
    check("business_units_version_positive_ck", sql`${table.version} > 0`),
  ],
);

/** Stable tenant-owned department identity; retirement never deletes history. */
export const departments = pgTable(
  "departments",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id").notNull().references(() => tenants.id),
    name: text("name").notNull(),
    parentDepartmentId: uuid("parent_department_id"),
    status: text("status").notNull().default("active"),
    effectiveFrom: timestamp("effective_from", { withTimezone: true }).notNull().defaultNow(),
    effectiveUntil: timestamp("effective_until", { withTimezone: true }),
    version: integer("version").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("departments_tenant_id_id_uq").on(table.tenantId, table.id),
    uniqueIndex("departments_tenant_name_uq").on(table.tenantId, table.name),
    foreignKey({ name: "departments_parent_same_tenant_fk", columns: [table.tenantId, table.parentDepartmentId], foreignColumns: [table.tenantId, table.id] }),
    check("departments_not_own_parent_ck", sql`${table.parentDepartmentId} IS NULL OR ${table.parentDepartmentId} <> ${table.id}`),
    check("departments_status_ck", sql`${table.status} IN ('active', 'retired')`),
    check("departments_effective_period_ck", sql`${table.effectiveUntil} IS NULL OR ${table.effectiveUntil} > ${table.effectiveFrom}`),
    check("departments_version_positive_ck", sql`${table.version} > 0`),
    check("departments_name_nonempty_ck", sql`length(trim(${table.name})) > 0`),
  ],
);

/** Territory identities include retired placeholders for legacy CRM references. */
export const territories = pgTable(
  "territories",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id").notNull().references(() => tenants.id),
    name: text("name").notNull(),
    parentTerritoryId: uuid("parent_territory_id"),
    status: text("status").notNull().default("active"),
    effectiveFrom: timestamp("effective_from", { withTimezone: true }).notNull().defaultNow(),
    effectiveUntil: timestamp("effective_until", { withTimezone: true }),
    version: integer("version").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("territories_tenant_id_id_uq").on(table.tenantId, table.id),
    uniqueIndex("territories_tenant_name_uq").on(table.tenantId, table.name),
    foreignKey({ name: "territories_parent_same_tenant_fk", columns: [table.tenantId, table.parentTerritoryId], foreignColumns: [table.tenantId, table.id] }),
    check("territories_not_own_parent_ck", sql`${table.parentTerritoryId} IS NULL OR ${table.parentTerritoryId} <> ${table.id}`),
    check("territories_status_ck", sql`${table.status} IN ('active', 'retired')`),
    check("territories_effective_period_ck", sql`${table.effectiveUntil} IS NULL OR ${table.effectiveUntil} > ${table.effectiveFrom}`),
    check("territories_version_positive_ck", sql`${table.version} > 0`),
    check("territories_name_nonempty_ck", sql`length(trim(${table.name})) > 0`),
  ],
);

/** Effective-dated manager/report links; both endpoints are tenant memberships. */
export const organizationReportingRelationships = pgTable(
  "organization_reporting_relationships",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id").notNull(),
    managerMembershipId: uuid("manager_membership_id").notNull(),
    managerActorId: uuid("manager_actor_id").notNull(),
    reportMembershipId: uuid("report_membership_id").notNull(),
    reportActorId: uuid("report_actor_id").notNull(),
    effectiveFrom: timestamp("effective_from", { withTimezone: true }).notNull(),
    effectiveUntil: timestamp("effective_until", { withTimezone: true }),
    status: text("status").notNull().default("active"),
    version: integer("version").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("organization_reporting_relationships_tenant_id_id_uq").on(table.tenantId, table.id),
    index("organization_reporting_manager_idx").on(table.tenantId, table.managerMembershipId, table.status, table.effectiveFrom),
    index("organization_reporting_report_idx").on(table.tenantId, table.reportMembershipId, table.status, table.effectiveFrom),
    foreignKey({ name: "organization_reporting_manager_membership_fk", columns: [table.tenantId, table.managerMembershipId, table.managerActorId], foreignColumns: [tenantMemberships.tenantId, tenantMemberships.id, tenantMemberships.actorId] }),
    foreignKey({ name: "organization_reporting_report_membership_fk", columns: [table.tenantId, table.reportMembershipId, table.reportActorId], foreignColumns: [tenantMemberships.tenantId, tenantMemberships.id, tenantMemberships.actorId] }),
    check("organization_reporting_distinct_actors_ck", sql`${table.managerActorId} <> ${table.reportActorId}`),
    check("organization_reporting_effective_period_ck", sql`${table.effectiveUntil} IS NULL OR ${table.effectiveUntil} > ${table.effectiveFrom}`),
    check("organization_reporting_status_ck", sql`${table.status} IN ('active', 'ended')`),
    check("organization_reporting_version_positive_ck", sql`${table.version} > 0`),
  ],
);

export const teamMemberships = pgTable(
  "team_memberships",
  {
    tenantId: uuid("tenant_id").notNull(),
    teamId: uuid("team_id").notNull(),
    actorId: uuid("actor_id").notNull(),
    status: text("status").notNull().default("active"),
    effectiveFrom: timestamp("effective_from", { withTimezone: true })
      .notNull()
      .defaultNow(),
    effectiveUntil: timestamp("effective_until", { withTimezone: true }),
    version: integer("version").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("team_memberships_pk").on(
      table.tenantId,
      table.teamId,
      table.actorId,
    ),
    foreignKey({
      name: "team_memberships_team_same_tenant_fk",
      columns: [table.tenantId, table.teamId],
      foreignColumns: [teams.tenantId, teams.id],
    }),
    foreignKey({
      name: "team_memberships_actor_same_tenant_fk",
      columns: [table.tenantId, table.actorId],
      foreignColumns: [tenantMemberships.tenantId, tenantMemberships.actorId],
    }),
    check("team_memberships_status_ck", sql`${table.status} IN ('active', 'suspended', 'expired', 'revoked')`),
    check("team_memberships_effective_period_ck", sql`${table.effectiveUntil} IS NULL OR ${table.effectiveUntil} > ${table.effectiveFrom}`),
    check("team_memberships_version_positive_ck", sql`${table.version} > 0`),
  ],
);

/** Versioned, effective-dated links from a tenant membership to one org node. */
export const membershipOrganizationAssignments = pgTable(
  "membership_organization_assignments",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id").notNull(),
    membershipId: uuid("membership_id").notNull(),
    organizationKind: text("organization_kind").notNull(),
    organizationId: uuid("organization_id").notNull(),
    status: text("status").notNull().default("active"),
    effectiveFrom: timestamp("effective_from", { withTimezone: true }).notNull(),
    effectiveUntil: timestamp("effective_until", { withTimezone: true }),
    version: integer("version").notNull().default(1),
    createdByActorId: uuid("created_by_actor_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("membership_organization_assignments_tenant_id_id_uq").on(table.tenantId, table.id),
    index("membership_organization_assignments_lookup_idx").on(table.tenantId, table.membershipId, table.status, table.effectiveFrom),
    foreignKey({ name: "membership_organization_assignments_membership_fk", columns: [table.tenantId, table.membershipId], foreignColumns: [tenantMemberships.tenantId, tenantMemberships.id] }),
    foreignKey({ name: "membership_organization_assignments_grantor_fk", columns: [table.tenantId, table.createdByActorId], foreignColumns: [tenantMemberships.tenantId, tenantMemberships.actorId] }),
    check("membership_organization_assignments_kind_ck", sql`${table.organizationKind} IN ('team', 'business_unit', 'department', 'territory')`),
    check("membership_organization_assignments_status_ck", sql`${table.status} IN ('active', 'ended', 'revoked', 'expired')`),
    check("membership_organization_assignments_period_ck", sql`${table.effectiveUntil} IS NULL OR ${table.effectiveUntil} > ${table.effectiveFrom}`),
    check("membership_organization_assignments_version_positive_ck", sql`${table.version} > 0`),
  ],
);

/** Explicit guest-only resource/action grants. No rows means no guest access. */
export const guestMembershipScopes = pgTable(
  "guest_membership_scopes",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id").notNull(),
    membershipId: uuid("membership_id").notNull(),
    resourceType: text("resource_type").notNull(),
    action: text("action").notNull(),
    status: text("status").notNull().default("active"),
    effectiveFrom: timestamp("effective_from", { withTimezone: true }).notNull(),
    effectiveUntil: timestamp("effective_until", { withTimezone: true }),
    version: integer("version").notNull().default(1),
    createdByActorId: uuid("created_by_actor_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("guest_membership_scopes_tenant_id_id_uq").on(table.tenantId, table.id),
    index("guest_membership_scopes_lookup_idx").on(table.tenantId, table.membershipId, table.status, table.effectiveFrom),
    foreignKey({ name: "guest_membership_scopes_membership_fk", columns: [table.tenantId, table.membershipId], foreignColumns: [tenantMemberships.tenantId, tenantMemberships.id] }),
    foreignKey({ name: "guest_membership_scopes_grantor_fk", columns: [table.tenantId, table.createdByActorId], foreignColumns: [tenantMemberships.tenantId, tenantMemberships.actorId] }),
    check("guest_membership_scopes_resource_ck", sql`${table.resourceType} ~ '^[a-z][a-z0-9._-]{0,63}$'`),
    check("guest_membership_scopes_action_ck", sql`${table.action} ~ '^[a-z][a-z0-9._:-]{0,63}$'`),
    check("guest_membership_scopes_status_ck", sql`${table.status} IN ('active', 'revoked', 'expired')`),
    check("guest_membership_scopes_period_ck", sql`${table.effectiveUntil} IS NULL OR ${table.effectiveUntil} > ${table.effectiveFrom}`),
    check("guest_membership_scopes_version_positive_ck", sql`${table.version} > 0`),
  ],
);

const auditColumns = () => ({
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  archivedAt: timestamp("archived_at", { withTimezone: true }),
  version: integer("version").notNull().default(1),
});

/** Stable tenant-owned schema identity. Lifecycle changes are governance-owned. */
export const schemaDefinitions = pgTable(
  "schema_definitions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id").notNull(),
    namespace: text("namespace").notNull(),
    schemaKey: text("schema_key").notNull(),
    lifecycleStatus: text("lifecycle_status").notNull().default("active"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    retiredAt: timestamp("retired_at", { withTimezone: true }),
    version: integer("version").notNull().default(1),
  },
  (table) => [
    uniqueIndex("schema_definitions_tenant_id_id_uq").on(table.tenantId, table.id),
    uniqueIndex("schema_definitions_tenant_namespace_key_uq").on(table.tenantId, table.namespace, table.schemaKey),
    foreignKey({ name: "schema_definitions_tenant_fk", columns: [table.tenantId], foreignColumns: [tenants.id] }),
    check("schema_definitions_namespace_nonempty_ck", sql`length(trim(${table.namespace})) > 0`),
    check("schema_definitions_key_ck", sql`${table.schemaKey} ~ '^[a-z][a-z0-9_]*$'`),
    check("schema_definitions_lifecycle_ck", sql`${table.lifecycleStatus} IN ('active', 'deprecated', 'retired')`),
    check("schema_definitions_retired_consistency_ck", sql`(${table.lifecycleStatus} = 'retired') = (${table.retiredAt} IS NOT NULL)`),
    check("schema_definitions_version_positive_ck", sql`${table.version} > 0`),
  ],
);

/** Revision content; M18 remains the authority for operational publication. */
export const schemaDefinitionRevisions = pgTable(
  "schema_definition_revisions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id").notNull(),
    schemaId: uuid("schema_id").notNull(),
    revision: integer("revision").notNull(),
    lifecycleStatus: text("lifecycle_status").notNull().default("draft"),
    metadata: jsonb("metadata").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    retiredAt: timestamp("retired_at", { withTimezone: true }),
    version: integer("version").notNull().default(1),
  },
  (table) => [
    uniqueIndex("schema_definition_revisions_tenant_id_id_uq").on(table.tenantId, table.id),
    uniqueIndex("schema_definition_revisions_tenant_schema_revision_uq").on(table.tenantId, table.schemaId, table.revision),
    uniqueIndex("schema_definition_revisions_exact_pin_uq").on(table.tenantId, table.schemaId, table.id, table.revision),
    foreignKey({ name: "schema_definition_revisions_schema_fk", columns: [table.tenantId, table.schemaId], foreignColumns: [schemaDefinitions.tenantId, schemaDefinitions.id] }),
    check("schema_definition_revisions_revision_positive_ck", sql`${table.revision} > 0`),
    check("schema_definition_revisions_lifecycle_ck", sql`${table.lifecycleStatus} IN ('draft', 'published', 'deprecated', 'retired')`),
    check("schema_definition_revisions_metadata_object_ck", sql`jsonb_typeof(${table.metadata}) = 'object'`),
    check("schema_definition_revisions_publication_ck", sql`(${table.lifecycleStatus} IN ('published', 'deprecated', 'retired')) = (${table.publishedAt} IS NOT NULL)`),
    check("schema_definition_revisions_retired_consistency_ck", sql`(${table.lifecycleStatus} = 'retired') = (${table.retiredAt} IS NOT NULL)`),
    check("schema_definition_revisions_version_positive_ck", sql`${table.version} > 0`),
  ],
);

/** Durable field identity; field IDs and machine keys are never recycled. */
export const schemaFieldIdentities = pgTable(
  "schema_field_identities",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id").notNull(),
    schemaId: uuid("schema_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("schema_field_identities_tenant_schema_id_uq").on(table.tenantId, table.schemaId, table.id),
    foreignKey({ name: "schema_field_identities_schema_fk", columns: [table.tenantId, table.schemaId], foreignColumns: [schemaDefinitions.tenantId, schemaDefinitions.id] }),
  ],
);

/** Field semantics are snapshotted per schema revision; values remain M04-owned. */
export const schemaFieldDefinitions = pgTable(
  "schema_field_definitions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id").notNull(),
    schemaId: uuid("schema_id").notNull(),
    schemaRevision: integer("schema_revision").notNull(),
    fieldId: uuid("field_id").notNull(),
    fieldKey: text("field_key").notNull(),
    typeKey: text("type_key").notNull(),
    lifecycleStatus: text("lifecycle_status").notNull().default("active"),
    typeConfiguration: jsonb("type_configuration").$type<Record<string, unknown>>().notNull().default({}),
    definitionMetadata: jsonb("definition_metadata").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("schema_field_definitions_tenant_revision_field_uq").on(table.tenantId, table.schemaId, table.schemaRevision, table.fieldId),
    uniqueIndex("schema_field_definitions_tenant_revision_key_uq").on(table.tenantId, table.schemaId, table.schemaRevision, table.fieldKey),
    uniqueIndex("schema_field_definitions_tenant_revision_field_row_uq").on(table.tenantId, table.schemaId, table.schemaRevision, table.fieldId, table.id),
    foreignKey({ name: "schema_field_definitions_revision_fk", columns: [table.tenantId, table.schemaId, table.schemaRevision], foreignColumns: [schemaDefinitionRevisions.tenantId, schemaDefinitionRevisions.schemaId, schemaDefinitionRevisions.revision] }),
    foreignKey({ name: "schema_field_definitions_identity_fk", columns: [table.tenantId, table.schemaId, table.fieldId], foreignColumns: [schemaFieldIdentities.tenantId, schemaFieldIdentities.schemaId, schemaFieldIdentities.id] }),
    check("schema_field_definitions_revision_positive_ck", sql`${table.schemaRevision} > 0`),
    check("schema_field_definitions_key_ck", sql`${table.fieldKey} ~ '^[a-z][a-z0-9_]*$'`),
    check("schema_field_definitions_type_key_ck", sql`${table.typeKey} ~ '^[a-z][a-z0-9._-]*$'`),
    check("schema_field_definitions_lifecycle_ck", sql`${table.lifecycleStatus} IN ('active', 'deprecated', 'retired')`),
    check("schema_field_definitions_type_configuration_object_ck", sql`jsonb_typeof(${table.typeConfiguration}) = 'object'`),
  ],
);

/** Locale-specific display metadata, separate from stable field identity. */
export const schemaFieldLocalizations = pgTable(
  "schema_field_localizations",
  {
    tenantId: uuid("tenant_id").notNull(),
    schemaId: uuid("schema_id").notNull(),
    schemaRevision: integer("schema_revision").notNull(),
    fieldId: uuid("field_id").notNull(),
    locale: text("locale").notNull(),
    label: text("label").notNull(),
    description: text("description"),
    helpText: text("help_text"),
    displayFormat: jsonb("display_format").$type<Record<string, unknown>>().notNull().default({}),
  },
  (table) => [
    uniqueIndex("schema_field_localizations_tenant_revision_locale_uq").on(table.tenantId, table.schemaId, table.schemaRevision, table.fieldId, table.locale),
    foreignKey({ name: "schema_field_localizations_field_fk", columns: [table.tenantId, table.schemaId, table.schemaRevision, table.fieldId], foreignColumns: [schemaFieldDefinitions.tenantId, schemaFieldDefinitions.schemaId, schemaFieldDefinitions.schemaRevision, schemaFieldDefinitions.fieldId] }),
    check("schema_field_localizations_revision_positive_ck", sql`${table.schemaRevision} > 0`),
    check("schema_field_localizations_locale_nonempty_ck", sql`length(trim(${table.locale})) > 0`),
    check("schema_field_localizations_label_nonempty_ck", sql`length(trim(${table.label})) > 0`),
    check("schema_field_localizations_display_format_object_ck", sql`jsonb_typeof(${table.displayFormat}) = 'object'`),
  ],
);

/** Owner-defined constraints are typed references/configuration, not executable SQL. */
export const schemaFieldConstraints = pgTable(
  "schema_field_constraints",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id").notNull(),
    schemaId: uuid("schema_id").notNull(),
    schemaRevision: integer("schema_revision").notNull(),
    fieldId: uuid("field_id").notNull(),
    constraintKey: text("constraint_key").notNull(),
    constraintKind: text("constraint_kind").notNull(),
    configuration: jsonb("configuration").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("schema_field_constraints_tenant_field_key_uq").on(table.tenantId, table.schemaId, table.schemaRevision, table.fieldId, table.constraintKey),
    foreignKey({ name: "schema_field_constraints_field_fk", columns: [table.tenantId, table.schemaId, table.schemaRevision, table.fieldId], foreignColumns: [schemaFieldDefinitions.tenantId, schemaFieldDefinitions.schemaId, schemaFieldDefinitions.schemaRevision, schemaFieldDefinitions.fieldId] }),
    check("schema_field_constraints_revision_positive_ck", sql`${table.schemaRevision} > 0`),
    check("schema_field_constraints_key_ck", sql`${table.constraintKey} ~ '^[a-z][a-z0-9_]*$'`),
    check("schema_field_constraints_kind_ck", sql`${table.constraintKind} ~ '^[a-z][a-z0-9._-]*$'`),
    check("schema_field_constraints_configuration_object_ck", sql`jsonb_typeof(${table.configuration}) = 'object'`),
  ],
);

/** Versioned opaque M08 references; expression parsing/evaluation stays in M08. */
export const schemaFieldExpressionReferences = pgTable(
  "schema_field_expression_references",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id").notNull(),
    schemaId: uuid("schema_id").notNull(),
    schemaRevision: integer("schema_revision").notNull(),
    fieldId: uuid("field_id").notNull(),
    expressionId: uuid("expression_id").notNull(),
    expressionRevision: integer("expression_revision").notNull(),
    referenceRole: text("reference_role").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("schema_field_expression_references_tenant_field_expression_role_uq").on(table.tenantId, table.schemaId, table.schemaRevision, table.fieldId, table.expressionId, table.expressionRevision, table.referenceRole),
    foreignKey({ name: "schema_field_expression_references_field_fk", columns: [table.tenantId, table.schemaId, table.schemaRevision, table.fieldId], foreignColumns: [schemaFieldDefinitions.tenantId, schemaFieldDefinitions.schemaId, schemaFieldDefinitions.schemaRevision, schemaFieldDefinitions.fieldId] }),
    check("schema_field_expression_references_revision_positive_ck", sql`${table.schemaRevision} > 0 AND ${table.expressionRevision} > 0`),
    check("schema_field_expression_references_role_ck", sql`${table.referenceRole} ~ '^[a-z][a-z0-9._-]*$'`),
  ],
);

/** Stable tenant-owned object identity; revision contents are immutable by contract. */
export const objectDefinitions = pgTable(
  "object_definitions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id").notNull(),
    namespace: text("namespace").notNull(),
    objectKey: text("object_key").notNull(),
    status: text("status").notNull().default("draft"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    retiredAt: timestamp("retired_at", { withTimezone: true }),
    version: integer("version").notNull().default(1),
  },
  (table) => [
    uniqueIndex("object_definitions_tenant_id_id_uq").on(table.tenantId, table.id),
    uniqueIndex("object_definitions_tenant_namespace_key_uq").on(table.tenantId, table.namespace, table.objectKey),
    foreignKey({ name: "object_definitions_tenant_fk", columns: [table.tenantId], foreignColumns: [tenants.id] }),
    check("object_definitions_namespace_nonempty_ck", sql`length(trim(${table.namespace})) > 0`),
    check("object_definitions_key_ck", sql`${table.objectKey} ~ '^[a-z][a-z0-9_]*$'`),
    check("object_definitions_status_ck", sql`${table.status} IN ('draft', 'published', 'deprecated', 'retired')`),
    check("object_definitions_retired_consistency_ck", sql`(${table.status} = 'retired') = (${table.retiredAt} IS NOT NULL)`),
    check("object_definitions_version_positive_ck", sql`${table.version} > 0`),
  ],
);

/** Immutable M04 object revision with an exact opaque M05 schema revision pin. */
export const objectDefinitionRevisions = pgTable(
  "object_definition_revisions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id").notNull(),
    objectId: uuid("object_id").notNull(),
    revision: integer("revision").notNull(),
    status: text("status").notNull().default("draft"),
    displayName: text("display_name").notNull(),
    singularLabel: text("singular_label").notNull(),
    pluralLabel: text("plural_label").notNull(),
    description: text("description"),
    icon: text("icon"),
    metadata: jsonb("metadata").$type<Record<string, unknown>>().notNull().default({}),
    schemaId: uuid("schema_id").notNull(),
    schemaRevision: integer("schema_revision").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    retiredAt: timestamp("retired_at", { withTimezone: true }),
    retentionUntil: timestamp("retention_until", { withTimezone: true }),
    version: integer("version").notNull().default(1),
  },
  (table) => [
    uniqueIndex("object_definition_revisions_tenant_id_id_uq").on(table.tenantId, table.id),
    uniqueIndex("object_definition_revisions_tenant_object_revision_uq").on(table.tenantId, table.objectId, table.revision),
    uniqueIndex("object_definition_revisions_exact_pin_uq").on(table.tenantId, table.objectId, table.id, table.schemaId, table.schemaRevision),
    foreignKey({ name: "object_definition_revisions_object_fk", columns: [table.tenantId, table.objectId], foreignColumns: [objectDefinitions.tenantId, objectDefinitions.id] }),
    check("object_definition_revisions_revision_positive_ck", sql`${table.revision} > 0 AND ${table.schemaRevision} > 0`),
    check("object_definition_revisions_status_ck", sql`${table.status} IN ('draft', 'published', 'deprecated', 'retired')`),
    check("object_definition_revisions_labels_nonempty_ck", sql`length(trim(${table.displayName})) > 0 AND length(trim(${table.singularLabel})) > 0 AND length(trim(${table.pluralLabel})) > 0`),
    check("object_definition_revisions_metadata_object_ck", sql`jsonb_typeof(${table.metadata}) = 'object'`),
    check("object_definition_revisions_publication_ck", sql`(${table.status} IN ('published', 'deprecated', 'retired')) = (${table.publishedAt} IS NOT NULL)`),
    check("object_definition_revisions_retired_consistency_ck", sql`(${table.status} = 'retired') = (${table.retiredAt} IS NOT NULL)`),
    check("object_definition_revisions_retention_period_ck", sql`${table.retentionUntil} IS NULL OR ${table.retentionUntil} >= ${table.createdAt}`),
    check("object_definition_revisions_version_positive_ck", sql`${table.version} > 0`),
  ],
);

/** Current generic record state; M05 values are opaque, stable-field-ID keyed JSONB. */
export const objectRecords = pgTable(
  "object_records",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id").notNull(),
    objectId: uuid("object_id").notNull(),
    objectRevisionId: uuid("object_revision_id").notNull(),
    schemaId: uuid("schema_id").notNull(),
    schemaRevision: integer("schema_revision").notNull(),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    retentionUntil: timestamp("retention_until", { withTimezone: true }),
    version: integer("version").notNull().default(1),
  },
  (table) => [
    uniqueIndex("object_records_tenant_object_id_uq").on(table.tenantId, table.objectId, table.id),
    index("object_records_tenant_object_updated_idx").on(table.tenantId, table.objectId, table.updatedAt, table.id),
    index("object_records_tenant_revision_idx").on(table.tenantId, table.objectId, table.objectRevisionId),
    foreignKey({ name: "object_records_exact_revision_pin_fk", columns: [table.tenantId, table.objectId, table.objectRevisionId, table.schemaId, table.schemaRevision], foreignColumns: [objectDefinitionRevisions.tenantId, objectDefinitionRevisions.objectId, objectDefinitionRevisions.id, objectDefinitionRevisions.schemaId, objectDefinitionRevisions.schemaRevision] }),
    check("object_records_schema_revision_positive_ck", sql`${table.schemaRevision} > 0`),
    check("object_records_payload_object_ck", sql`jsonb_typeof(${table.payload}) = 'object'`),
    check("object_records_retention_period_ck", sql`${table.retentionUntil} IS NULL OR ${table.retentionUntil} >= ${table.createdAt}`),
    check("object_records_version_positive_ck", sql`${table.version} > 0`),
  ],
);

/** Stable identity for a declared relationship; no customer data is cascaded on deletion. */
export const relationshipDefinitions = pgTable(
  "relationship_definitions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id").notNull(),
    namespace: text("namespace").notNull(),
    relationshipKey: text("relationship_key").notNull(),
    status: text("status").notNull().default("draft"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    retiredAt: timestamp("retired_at", { withTimezone: true }),
    version: integer("version").notNull().default(1),
  },
  (table) => [
    uniqueIndex("relationship_definitions_tenant_id_id_uq").on(table.tenantId, table.id),
    uniqueIndex("relationship_definitions_tenant_namespace_key_uq").on(table.tenantId, table.namespace, table.relationshipKey),
    foreignKey({ name: "relationship_definitions_tenant_fk", columns: [table.tenantId], foreignColumns: [tenants.id] }),
    check("relationship_definitions_namespace_nonempty_ck", sql`length(trim(${table.namespace})) > 0`),
    check("relationship_definitions_key_ck", sql`${table.relationshipKey} ~ '^[a-z][a-z0-9_]*$'`),
    check("relationship_definitions_status_ck", sql`${table.status} IN ('draft', 'published', 'deprecated', 'retired')`),
    check("relationship_definitions_retired_consistency_ck", sql`(${table.status} = 'retired') = (${table.retiredAt} IS NOT NULL)`),
    check("relationship_definitions_version_positive_ck", sql`${table.version} > 0`),
  ],
);

/** Revisioned relationship policy; endpoint pairs below are its closed target allowlist. */
export const relationshipDefinitionRevisions = pgTable(
  "relationship_definition_revisions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id").notNull(),
    relationshipId: uuid("relationship_id").notNull(),
    revision: integer("revision").notNull(),
    status: text("status").notNull().default("draft"),
    cardinality: text("cardinality").notNull(),
    optionality: text("optionality").notNull().default("optional"),
    label: text("label").notNull(),
    deletePolicy: text("delete_policy").notNull().default("restrict"),
    hasRelationshipRecord: boolean("has_relationship_record").notNull().default(false),
    schemaId: uuid("schema_id"),
    schemaRevision: integer("schema_revision"),
    metadata: jsonb("metadata").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    retiredAt: timestamp("retired_at", { withTimezone: true }),
    retentionUntil: timestamp("retention_until", { withTimezone: true }),
    version: integer("version").notNull().default(1),
  },
  (table) => [
    uniqueIndex("relationship_definition_revisions_tenant_id_id_uq").on(table.tenantId, table.id),
    uniqueIndex("relationship_definition_revisions_tenant_definition_revision_uq").on(table.tenantId, table.relationshipId, table.revision),
    uniqueIndex("relationship_definition_revisions_tenant_definition_id_uq").on(table.tenantId, table.relationshipId, table.id),
    foreignKey({ name: "relationship_definition_revisions_definition_fk", columns: [table.tenantId, table.relationshipId], foreignColumns: [relationshipDefinitions.tenantId, relationshipDefinitions.id] }),
    check("relationship_definition_revisions_revision_positive_ck", sql`${table.revision} > 0`),
    check("relationship_definition_revisions_status_ck", sql`${table.status} IN ('draft', 'published', 'deprecated', 'retired')`),
    check("relationship_definition_revisions_cardinality_ck", sql`${table.cardinality} IN ('one_to_one', 'one_to_many', 'many_to_many')`),
    check("relationship_definition_revisions_optionality_ck", sql`${table.optionality} IN ('optional', 'required')`),
    check("relationship_definition_revisions_delete_policy_ck", sql`${table.deletePolicy} IN ('restrict', 'unlink', 'archive')`),
    check("relationship_definition_revisions_label_nonempty_ck", sql`length(trim(${table.label})) > 0`),
    check("relationship_definition_revisions_schema_pair_ck", sql`(${table.schemaId} IS NULL) = (${table.schemaRevision} IS NULL) AND (${table.hasRelationshipRecord} = (${table.schemaId} IS NOT NULL)) AND (${table.schemaRevision} IS NULL OR ${table.schemaRevision} > 0)`),
    check("relationship_definition_revisions_metadata_object_ck", sql`jsonb_typeof(${table.metadata}) = 'object'`),
    check("relationship_definition_revisions_publication_ck", sql`(${table.status} IN ('published', 'deprecated', 'retired')) = (${table.publishedAt} IS NOT NULL)`),
    check("relationship_definition_revisions_retired_consistency_ck", sql`(${table.status} = 'retired') = (${table.retiredAt} IS NOT NULL)`),
    check("relationship_definition_revisions_retention_period_ck", sql`${table.retentionUntil} IS NULL OR ${table.retentionUntil} >= ${table.createdAt}`),
    check("relationship_definition_revisions_version_positive_ck", sql`${table.version} > 0`),
  ],
);

/** Closed set of permitted source/target object-type pairs for a revision. */
export const relationshipRevisionTargets = pgTable(
  "relationship_revision_targets",
  {
    tenantId: uuid("tenant_id").notNull(),
    relationshipId: uuid("relationship_id").notNull(),
    relationshipRevisionId: uuid("relationship_revision_id").notNull(),
    sourceObjectId: uuid("source_object_id").notNull(),
    targetObjectId: uuid("target_object_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("relationship_revision_targets_pair_uq").on(table.tenantId, table.relationshipId, table.relationshipRevisionId, table.sourceObjectId, table.targetObjectId),
    foreignKey({ name: "relationship_revision_targets_revision_fk", columns: [table.tenantId, table.relationshipId, table.relationshipRevisionId], foreignColumns: [relationshipDefinitionRevisions.tenantId, relationshipDefinitionRevisions.relationshipId, relationshipDefinitionRevisions.id] }),
    foreignKey({ name: "relationship_revision_targets_source_object_fk", columns: [table.tenantId, table.sourceObjectId], foreignColumns: [objectDefinitions.tenantId, objectDefinitions.id] }),
    foreignKey({ name: "relationship_revision_targets_target_object_fk", columns: [table.tenantId, table.targetObjectId], foreignColumns: [objectDefinitions.tenantId, objectDefinitions.id] }),
  ],
);

/** Authoritative relationship endpoints and optional relationship-record attributes. */
export const objectRecordRelationships = pgTable(
  "object_record_relationships",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id").notNull(),
    relationshipId: uuid("relationship_id").notNull(),
    relationshipRevisionId: uuid("relationship_revision_id").notNull(),
    sourceObjectId: uuid("source_object_id").notNull(),
    sourceRecordId: uuid("source_record_id").notNull(),
    targetObjectId: uuid("target_object_id").notNull(),
    targetRecordId: uuid("target_record_id").notNull(),
    attributes: jsonb("attributes").$type<Record<string, unknown>>().notNull().default({}),
    effectiveFrom: timestamp("effective_from", { withTimezone: true }).notNull().defaultNow(),
    effectiveUntil: timestamp("effective_until", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    retentionUntil: timestamp("retention_until", { withTimezone: true }),
    version: integer("version").notNull().default(1),
  },
  (table) => [
    uniqueIndex("object_record_relationships_tenant_id_id_uq").on(table.tenantId, table.id),
    uniqueIndex("object_record_relationships_endpoint_pair_uq").on(table.tenantId, table.relationshipRevisionId, table.sourceObjectId, table.sourceRecordId, table.targetObjectId, table.targetRecordId),
    index("object_record_relationships_source_idx").on(table.tenantId, table.relationshipRevisionId, table.sourceObjectId, table.sourceRecordId),
    index("object_record_relationships_target_idx").on(table.tenantId, table.relationshipRevisionId, table.targetObjectId, table.targetRecordId),
    foreignKey({ name: "object_record_relationships_declared_pair_fk", columns: [table.tenantId, table.relationshipId, table.relationshipRevisionId, table.sourceObjectId, table.targetObjectId], foreignColumns: [relationshipRevisionTargets.tenantId, relationshipRevisionTargets.relationshipId, relationshipRevisionTargets.relationshipRevisionId, relationshipRevisionTargets.sourceObjectId, relationshipRevisionTargets.targetObjectId] }),
    foreignKey({ name: "object_record_relationships_source_record_fk", columns: [table.tenantId, table.sourceObjectId, table.sourceRecordId], foreignColumns: [objectRecords.tenantId, objectRecords.objectId, objectRecords.id] }),
    foreignKey({ name: "object_record_relationships_target_record_fk", columns: [table.tenantId, table.targetObjectId, table.targetRecordId], foreignColumns: [objectRecords.tenantId, objectRecords.objectId, objectRecords.id] }),
    check("object_record_relationships_distinct_endpoints_ck", sql`(${table.sourceObjectId}, ${table.sourceRecordId}) <> (${table.targetObjectId}, ${table.targetRecordId})`),
    check("object_record_relationships_attributes_object_ck", sql`jsonb_typeof(${table.attributes}) = 'object'`),
    check("object_record_relationships_effective_period_ck", sql`${table.effectiveUntil} IS NULL OR ${table.effectiveUntil} >= ${table.effectiveFrom}`),
    check("object_record_relationships_retention_period_ck", sql`${table.retentionUntil} IS NULL OR ${table.retentionUntil} >= ${table.createdAt}`),
    check("object_record_relationships_version_positive_ck", sql`${table.version} > 0`),
  ],
);

export const accounts = pgTable(
  "accounts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id").notNull(),
    legalName: text("legal_name").notNull(),
    tradingName: text("trading_name"),
    registrationIdentifier: text("registration_identifier"),
    taxIdentifier: text("tax_identifier"),
    industry: text("industry"),
    size: text("size"),
    website: text("website"),
    region: text("region"),
    status: text("status").notNull().default("prospect"),
    ownerId: uuid("owner_id"),
    secondaryOwnerId: uuid("secondary_owner_id"),
    businessUnitId: uuid("business_unit_id"),
    territoryId: uuid("territory_id"),
    parentAccountId: uuid("parent_account_id"),
    health: text("health"),
    strategicImportance: text("strategic_importance"),
    customerTier: text("customer_tier"),
    renewalAt: timestamp("renewal_at", { withTimezone: true }),
    ...auditColumns(),
  },
  (table) => [
    uniqueIndex("accounts_tenant_id_id_uq").on(table.tenantId, table.id),
    foreignKey({
      name: "accounts_owner_membership_same_tenant_fk",
      columns: [table.tenantId, table.ownerId],
      foreignColumns: [tenantMemberships.tenantId, tenantMemberships.actorId],
    }),
    foreignKey({
      name: "accounts_secondary_owner_membership_same_tenant_fk",
      columns: [table.tenantId, table.secondaryOwnerId],
      foreignColumns: [tenantMemberships.tenantId, tenantMemberships.actorId],
    }),
    foreignKey({
      name: "accounts_business_unit_same_tenant_fk",
      columns: [table.tenantId, table.businessUnitId],
      foreignColumns: [businessUnits.tenantId, businessUnits.id],
    }),
    foreignKey({
      name: "accounts_territory_same_tenant_fk",
      columns: [table.tenantId, table.territoryId],
      foreignColumns: [territories.tenantId, territories.id],
    }),
    foreignKey({
      name: "accounts_tenant_fk",
      columns: [table.tenantId],
      foreignColumns: [tenants.id],
    }),
    index("accounts_tenant_status_idx").on(table.tenantId, table.status),
    index("accounts_tenant_owner_idx").on(table.tenantId, table.ownerId),
    index("accounts_tenant_parent_idx").on(
      table.tenantId,
      table.parentAccountId,
    ),
    foreignKey({
      name: "accounts_parent_same_tenant_fk",
      columns: [table.tenantId, table.parentAccountId],
      foreignColumns: [table.tenantId, table.id],
    }),
    check("accounts_not_own_parent_ck", sql`${table.parentAccountId} IS NULL OR ${table.parentAccountId} <> ${table.id}`),
    check("accounts_version_positive_ck", sql`${table.version} > 0`),
    check("accounts_legal_name_nonempty_ck", sql`length(trim(${table.legalName})) > 0`),
  ],
);

export const contacts = pgTable(
  "contacts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id").notNull(),
    givenName: text("given_name"),
    middleName: text("middle_name"),
    familyName: text("family_name"),
    preferredName: text("preferred_name"),
    professionalTitle: text("professional_title"),
    jobRole: text("job_role"),
    department: text("department"),
    status: text("status").notNull().default("active"),
    source: text("source"),
    acquiredAt: timestamp("acquired_at", { withTimezone: true }),
    preferredChannel: text("preferred_channel"),
    language: text("language"),
    timeZone: text("time_zone"),
    ownerId: uuid("owner_id"),
    secondaryOwnerId: uuid("secondary_owner_id"),
    businessUnitId: uuid("business_unit_id"),
    doNotContact: boolean("do_not_contact").notNull().default(false),
    ...auditColumns(),
  },
  (table) => [
    uniqueIndex("contacts_tenant_id_id_uq").on(table.tenantId, table.id),
    foreignKey({
      name: "contacts_owner_membership_same_tenant_fk",
      columns: [table.tenantId, table.ownerId],
      foreignColumns: [tenantMemberships.tenantId, tenantMemberships.actorId],
    }),
    foreignKey({
      name: "contacts_secondary_owner_membership_same_tenant_fk",
      columns: [table.tenantId, table.secondaryOwnerId],
      foreignColumns: [tenantMemberships.tenantId, tenantMemberships.actorId],
    }),
    foreignKey({
      name: "contacts_business_unit_same_tenant_fk",
      columns: [table.tenantId, table.businessUnitId],
      foreignColumns: [businessUnits.tenantId, businessUnits.id],
    }),
    foreignKey({
      name: "contacts_tenant_fk",
      columns: [table.tenantId],
      foreignColumns: [tenants.id],
    }),
    index("contacts_tenant_status_idx").on(table.tenantId, table.status),
    index("contacts_tenant_owner_idx").on(table.tenantId, table.ownerId),
    index("contacts_tenant_name_idx").on(
      table.tenantId,
      table.familyName,
      table.givenName,
    ),
    check("contacts_version_positive_ck", sql`${table.version} > 0`),
  ],
);

export const accountAddresses = pgTable(
  "account_addresses",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id").notNull(),
    accountId: uuid("account_id").notNull(),
    purpose: text("purpose").notNull(),
    label: text("label"),
    isPrimary: boolean("is_primary").notNull().default(false),
    line1: text("line1").notNull(),
    line2: text("line2"),
    locality: text("locality"),
    region: text("region"),
    postalCode: text("postal_code"),
    countryCode: text("country_code"),
    ...auditColumns(),
  },
  (table) => [
    uniqueIndex("account_addresses_tenant_id_id_uq").on(table.tenantId, table.id),
    index("account_addresses_account_idx").on(table.tenantId, table.accountId),
    uniqueIndex("account_addresses_primary_uq")
      .on(table.tenantId, table.accountId)
      .where(sql`${table.isPrimary} AND ${table.archivedAt} IS NULL`),
    foreignKey({
      name: "account_addresses_account_same_tenant_fk",
      columns: [table.tenantId, table.accountId],
      foreignColumns: [accounts.tenantId, accounts.id],
    }),
  ],
);

export const contactAddresses = pgTable(
  "contact_addresses",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id").notNull(),
    contactId: uuid("contact_id").notNull(),
    purpose: text("purpose").notNull(),
    label: text("label"),
    isPrimary: boolean("is_primary").notNull().default(false),
    line1: text("line1").notNull(),
    line2: text("line2"),
    locality: text("locality"),
    region: text("region"),
    postalCode: text("postal_code"),
    countryCode: text("country_code"),
    ...auditColumns(),
  },
  (table) => [
    uniqueIndex("contact_addresses_tenant_id_id_uq").on(table.tenantId, table.id),
    index("contact_addresses_contact_idx").on(table.tenantId, table.contactId),
    uniqueIndex("contact_addresses_primary_uq")
      .on(table.tenantId, table.contactId)
      .where(sql`${table.isPrimary} AND ${table.archivedAt} IS NULL`),
    foreignKey({
      name: "contact_addresses_contact_same_tenant_fk",
      columns: [table.tenantId, table.contactId],
      foreignColumns: [contacts.tenantId, contacts.id],
    }),
  ],
);

export const contactEmails = pgTable(
  "contact_emails",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id").notNull(),
    contactId: uuid("contact_id").notNull(),
    email: text("email").notNull(),
    normalizedEmail: text("normalized_email").notNull(),
    label: text("label"),
    isPrimary: boolean("is_primary").notNull().default(false),
    isVerified: boolean("is_verified").notNull().default(false),
    ...auditColumns(),
  },
  (table) => [
    uniqueIndex("contact_emails_tenant_id_id_uq").on(table.tenantId, table.id),
    uniqueIndex("contact_emails_per_contact_uq").on(
      table.tenantId,
      table.contactId,
      table.normalizedEmail,
    ).where(sql`${table.archivedAt} IS NULL`),
    uniqueIndex("contact_emails_primary_uq")
      .on(table.tenantId, table.contactId)
      .where(sql`${table.isPrimary} AND ${table.archivedAt} IS NULL`),
    index("contact_emails_lookup_idx").on(table.tenantId, table.normalizedEmail),
    foreignKey({
      name: "contact_emails_contact_same_tenant_fk",
      columns: [table.tenantId, table.contactId],
      foreignColumns: [contacts.tenantId, contacts.id],
    }),
    check("contact_emails_nonempty_ck", sql`length(trim(${table.email})) > 0 AND length(trim(${table.normalizedEmail})) > 0`),
  ],
);

export const contactPhones = pgTable(
  "contact_phones",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id").notNull(),
    contactId: uuid("contact_id").notNull(),
    phoneNumber: text("phone_number").notNull(),
    normalizedPhoneNumber: text("normalized_phone_number").notNull(),
    label: text("label"),
    isPrimary: boolean("is_primary").notNull().default(false),
    ...auditColumns(),
  },
  (table) => [
    uniqueIndex("contact_phones_tenant_id_id_uq").on(table.tenantId, table.id),
    uniqueIndex("contact_phones_per_contact_uq").on(
      table.tenantId,
      table.contactId,
      table.normalizedPhoneNumber,
    ).where(sql`${table.archivedAt} IS NULL`),
    uniqueIndex("contact_phones_primary_uq")
      .on(table.tenantId, table.contactId)
      .where(sql`${table.isPrimary} AND ${table.archivedAt} IS NULL`),
    index("contact_phones_lookup_idx").on(
      table.tenantId,
      table.normalizedPhoneNumber,
    ),
    foreignKey({
      name: "contact_phones_contact_same_tenant_fk",
      columns: [table.tenantId, table.contactId],
      foreignColumns: [contacts.tenantId, contacts.id],
    }),
  ],
);

export const contactProfiles = pgTable(
  "contact_profiles",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id").notNull(),
    contactId: uuid("contact_id").notNull(),
    profileType: text("profile_type").notNull(),
    url: text("url").notNull(),
    label: text("label"),
    ...auditColumns(),
  },
  (table) => [
    uniqueIndex("contact_profiles_tenant_id_id_uq").on(table.tenantId, table.id),
    index("contact_profiles_contact_idx").on(table.tenantId, table.contactId),
    foreignKey({
      name: "contact_profiles_contact_same_tenant_fk",
      columns: [table.tenantId, table.contactId],
      foreignColumns: [contacts.tenantId, contacts.id],
    }),
  ],
);

export const contactAccountAffiliations = pgTable(
  "contact_account_affiliations",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id").notNull(),
    contactId: uuid("contact_id").notNull(),
    accountId: uuid("account_id").notNull(),
    role: text("role"),
    relationshipType: text("relationship_type").notNull().default("employee"),
    isPrimary: boolean("is_primary").notNull().default(false),
    validFrom: date("valid_from", { mode: "date" }).notNull(),
    validTo: date("valid_to", { mode: "date" }),
    ...auditColumns(),
  },
  (table) => [
    uniqueIndex("contact_account_affiliations_tenant_id_id_uq").on(
      table.tenantId,
      table.id,
    ),
    index("contact_account_affiliations_contact_idx").on(
      table.tenantId,
      table.contactId,
      table.validFrom,
    ),
    index("contact_account_affiliations_account_idx").on(
      table.tenantId,
      table.accountId,
      table.validFrom,
    ),
    uniqueIndex("contact_account_affiliations_current_primary_uq")
      .on(table.tenantId, table.contactId)
      .where(
        sql`${table.isPrimary} AND ${table.validTo} IS NULL AND ${table.archivedAt} IS NULL`,
      ),
    foreignKey({
      name: "contact_account_affiliations_contact_same_tenant_fk",
      columns: [table.tenantId, table.contactId],
      foreignColumns: [contacts.tenantId, contacts.id],
    }),
    foreignKey({
      name: "contact_account_affiliations_account_same_tenant_fk",
      columns: [table.tenantId, table.accountId],
      foreignColumns: [accounts.tenantId, accounts.id],
    }),
    check("contact_account_affiliations_valid_period_ck", sql`${table.validTo} IS NULL OR ${table.validTo} >= ${table.validFrom}`),
  ],
);

export const contactClassifications = pgTable(
  "contact_classifications",
  {
    tenantId: uuid("tenant_id").notNull(),
    contactId: uuid("contact_id").notNull(),
    classification: text("classification").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("contact_classifications_pk").on(
      table.tenantId,
      table.contactId,
      table.classification,
    ),
    foreignKey({
      name: "contact_classifications_contact_same_tenant_fk",
      columns: [table.tenantId, table.contactId],
      foreignColumns: [contacts.tenantId, contacts.id],
    }),
  ],
);

export const accountClassifications = pgTable(
  "account_classifications",
  {
    tenantId: uuid("tenant_id").notNull(),
    accountId: uuid("account_id").notNull(),
    classification: text("classification").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("account_classifications_pk").on(
      table.tenantId,
      table.accountId,
      table.classification,
    ),
    foreignKey({
      name: "account_classifications_account_same_tenant_fk",
      columns: [table.tenantId, table.accountId],
      foreignColumns: [accounts.tenantId, accounts.id],
    }),
  ],
);

export const contactTags = pgTable(
  "contact_tags",
  {
    tenantId: uuid("tenant_id").notNull(),
    contactId: uuid("contact_id").notNull(),
    tag: text("tag").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("contact_tags_pk").on(table.tenantId, table.contactId, table.tag),
    foreignKey({
      name: "contact_tags_contact_same_tenant_fk",
      columns: [table.tenantId, table.contactId],
      foreignColumns: [contacts.tenantId, contacts.id],
    }),
  ],
);

export const accountTags = pgTable(
  "account_tags",
  {
    tenantId: uuid("tenant_id").notNull(),
    accountId: uuid("account_id").notNull(),
    tag: text("tag").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("account_tags_pk").on(table.tenantId, table.accountId, table.tag),
    foreignKey({
      name: "account_tags_account_same_tenant_fk",
      columns: [table.tenantId, table.accountId],
      foreignColumns: [accounts.tenantId, accounts.id],
    }),
  ],
);

export const contactConsentEvents = pgTable(
  "contact_consent_events",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id").notNull(),
    contactId: uuid("contact_id").notNull(),
    channel: text("channel").notNull(),
    purpose: text("purpose").notNull(),
    decision: text("decision").notNull(),
    lawfulBasis: text("lawful_basis"),
    evidence: text("evidence"),
    source: text("source"),
    actorId: uuid("actor_id"),
    effectiveAt: timestamp("effective_at", { withTimezone: true }).notNull(),
    recordedAt: timestamp("recorded_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    metadata: jsonb("metadata").$type<Record<string, string | number | boolean | null>>(),
  },
  (table) => [
    uniqueIndex("contact_consent_events_tenant_id_id_uq").on(
      table.tenantId,
      table.id,
    ),
    index("contact_consent_events_contact_time_idx").on(
      table.tenantId,
      table.contactId,
      table.effectiveAt,
    ),
    foreignKey({
      name: "contact_consent_events_contact_same_tenant_fk",
      columns: [table.tenantId, table.contactId],
      foreignColumns: [contacts.tenantId, contacts.id],
    }),
    check("contact_consent_events_decision_ck", sql`${table.decision} IN ('granted', 'denied', 'withdrawn', 'not_applicable')`),
  ],
);

export const contactExternalIdentifiers = pgTable(
  "contact_external_identifiers",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id").notNull(),
    contactId: uuid("contact_id").notNull(),
    sourceSystem: text("source_system").notNull(),
    externalId: text("external_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("contact_external_identifiers_source_id_uq").on(
      table.tenantId,
      table.sourceSystem,
      table.externalId,
    ),
    index("contact_external_identifiers_contact_idx").on(
      table.tenantId,
      table.contactId,
    ),
    foreignKey({
      name: "contact_external_identifiers_contact_same_tenant_fk",
      columns: [table.tenantId, table.contactId],
      foreignColumns: [contacts.tenantId, contacts.id],
    }),
  ],
);

export const accountExternalIdentifiers = pgTable(
  "account_external_identifiers",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id").notNull(),
    accountId: uuid("account_id").notNull(),
    sourceSystem: text("source_system").notNull(),
    externalId: text("external_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("account_external_identifiers_source_id_uq").on(
      table.tenantId,
      table.sourceSystem,
      table.externalId,
    ),
    index("account_external_identifiers_account_idx").on(
      table.tenantId,
      table.accountId,
    ),
    foreignKey({
      name: "account_external_identifiers_account_same_tenant_fk",
      columns: [table.tenantId, table.accountId],
      foreignColumns: [accounts.tenantId, accounts.id],
    }),
  ],
);

export const contactRelationships = pgTable(
  "contact_relationships",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id").notNull(),
    sourceContactId: uuid("source_contact_id").notNull(),
    targetContactId: uuid("target_contact_id").notNull(),
    relationshipType: text("relationship_type").notNull(),
    strength: integer("strength"),
    sentiment: text("sentiment"),
    engagementIndicator: text("engagement_indicator"),
    validFrom: date("valid_from", { mode: "date" }).notNull(),
    validTo: date("valid_to", { mode: "date" }),
    ...auditColumns(),
  },
  (table) => [
    uniqueIndex("contact_relationships_tenant_id_id_uq").on(
      table.tenantId,
      table.id,
    ),
    index("contact_relationships_source_idx").on(
      table.tenantId,
      table.sourceContactId,
      table.validFrom,
    ),
    index("contact_relationships_target_idx").on(
      table.tenantId,
      table.targetContactId,
      table.validFrom,
    ),
    foreignKey({
      name: "contact_relationships_source_same_tenant_fk",
      columns: [table.tenantId, table.sourceContactId],
      foreignColumns: [contacts.tenantId, contacts.id],
    }),
    foreignKey({
      name: "contact_relationships_target_same_tenant_fk",
      columns: [table.tenantId, table.targetContactId],
      foreignColumns: [contacts.tenantId, contacts.id],
    }),
    check(
      "contact_relationships_distinct_contacts_ck",
      sql`${table.sourceContactId} <> ${table.targetContactId}`,
    ),
    check(
      "contact_relationships_valid_period_ck",
      sql`${table.validTo} IS NULL OR ${table.validTo} >= ${table.validFrom}`,
    ),
    check(
      "contact_relationships_strength_range_ck",
      sql`${table.strength} IS NULL OR (${table.strength} >= 0 AND ${table.strength} <= 100)`,
    ),
  ],
);

export const accountRelationships = pgTable(
  "account_relationships",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id").notNull(),
    sourceAccountId: uuid("source_account_id").notNull(),
    targetAccountId: uuid("target_account_id").notNull(),
    relationshipType: text("relationship_type").notNull(),
    strength: integer("strength"),
    sentiment: text("sentiment"),
    engagementIndicator: text("engagement_indicator"),
    validFrom: date("valid_from", { mode: "date" }).notNull(),
    validTo: date("valid_to", { mode: "date" }),
    ...auditColumns(),
  },
  (table) => [
    uniqueIndex("account_relationships_tenant_id_id_uq").on(
      table.tenantId,
      table.id,
    ),
    index("account_relationships_source_idx").on(
      table.tenantId,
      table.sourceAccountId,
      table.validFrom,
    ),
    index("account_relationships_target_idx").on(
      table.tenantId,
      table.targetAccountId,
      table.validFrom,
    ),
    foreignKey({
      name: "account_relationships_source_same_tenant_fk",
      columns: [table.tenantId, table.sourceAccountId],
      foreignColumns: [accounts.tenantId, accounts.id],
    }),
    foreignKey({
      name: "account_relationships_target_same_tenant_fk",
      columns: [table.tenantId, table.targetAccountId],
      foreignColumns: [accounts.tenantId, accounts.id],
    }),
    check(
      "account_relationships_distinct_accounts_ck",
      sql`${table.sourceAccountId} <> ${table.targetAccountId}`,
    ),
    check(
      "account_relationships_valid_period_ck",
      sql`${table.validTo} IS NULL OR ${table.validTo} >= ${table.validFrom}`,
    ),
    check(
      "account_relationships_strength_range_ck",
      sql`${table.strength} IS NULL OR (${table.strength} >= 0 AND ${table.strength} <= 100)`,
    ),
  ],
);

/**
 * Append-only audit evidence. Actor and subject references are intentionally
 * opaque and have no FK to mutable identity/business rows, so history survives
 * membership changes and governed identity disposal.
 */
export const auditEvents = pgTable(
  "audit_events",
  {
    eventId: uuid("event_id").primaryKey(),
    schemaVersion: integer("schema_version").notNull(),
    eventType: text("event_type").notNull(),
    category: text("category").notNull(),
    operation: text("operation").notNull(),
    scopeKind: text("scope_kind").notNull(),
    tenantId: uuid("tenant_id"),
    subjectType: text("subject_type").notNull(),
    subjectId: text("subject_id").notNull(),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
    recordedAt: timestamp("recorded_at", { withTimezone: true }).notNull().defaultNow(),
    effectiveAt: timestamp("effective_at", { withTimezone: true }),
    actorKind: text("actor_kind").notNull(),
    actorId: text("actor_id"),
    executionKind: text("execution_kind").notNull(),
    executionId: text("execution_id"),
    delegatedByActorId: text("delegated_by_actor_id"),
    sourceKind: text("source_kind").notNull(),
    outcomeStatus: text("outcome_status").notNull(),
    reasonCode: text("reason_code"),
    definitionVersions: jsonb("definition_versions").$type<readonly Record<string, unknown>[]>().notNull().default([]),
    causationId: uuid("causation_id"),
    correlationId: uuid("correlation_id"),
    requestId: text("request_id"),
    changes: jsonb("changes").$type<readonly Record<string, unknown>[]>().notNull().default([]),
    details: jsonb("details").$type<Record<string, unknown>>().notNull().default({}),
  },
  (table) => [
    foreignKey({
      name: "audit_events_tenant_fk",
      columns: [table.tenantId],
      foreignColumns: [tenants.id],
    }),
    index("audit_events_tenant_recorded_idx").on(table.tenantId, table.recordedAt, table.eventId),
    index("audit_events_tenant_category_recorded_idx").on(table.tenantId, table.category, table.recordedAt, table.eventId),
    index("audit_events_tenant_subject_recorded_idx").on(table.tenantId, table.subjectType, table.subjectId, table.recordedAt, table.eventId),
    index("audit_events_tenant_actor_recorded_idx").on(table.tenantId, table.actorKind, table.actorId, table.recordedAt, table.eventId),
    index("audit_events_tenant_correlation_idx").on(table.tenantId, table.correlationId),
    check("audit_events_schema_version_ck", sql`${table.schemaVersion} > 0`),
    check("audit_events_event_type_ck", sql`length(${table.eventType}) <= 128 AND ${table.eventType} ~ '^[a-z][a-z0-9_]*(\\.[a-z][a-z0-9_]*)+$'`),
    check("audit_events_category_ck", sql`${table.category} IN ('record', 'relationship', 'lifecycle', 'identity', 'authorization', 'administration', 'configuration', 'integration', 'bulk', 'workflow', 'approval', 'rule', 'audit_access', 'security')`),
    check("audit_events_operation_ck", sql`length(${table.operation}) BETWEEN 1 AND 128 AND ${table.operation} ~ '^[a-z][a-z0-9_]*$'`),
    check("audit_events_scope_ck", sql`
      ((${table.scopeKind} = 'tenant') AND ${table.tenantId} IS NOT NULL)
      OR ((${table.scopeKind} = 'platform') AND ${table.tenantId} IS NULL)
    `),
    check("audit_events_subject_bounds_ck", sql`
      length(${table.subjectType}) BETWEEN 1 AND 128
      AND length(${table.subjectId}) BETWEEN 1 AND 256
    `),
    check("audit_events_actor_ck", sql`
      ${table.actorKind} IN ('user', 'service', 'external', 'anonymous')
      AND ((${table.actorKind} = 'anonymous') = (${table.actorId} IS NULL))
      AND (${table.actorId} IS NULL OR length(${table.actorId}) BETWEEN 1 AND 256)
    `),
    check("audit_events_execution_ck", sql`
      ${table.executionKind} IN ('interactive', 'delegated', 'service', 'external', 'system')
      AND (${table.executionId} IS NULL OR length(${table.executionId}) BETWEEN 1 AND 256)
      AND (${table.delegatedByActorId} IS NULL OR length(${table.delegatedByActorId}) BETWEEN 1 AND 256)
    `),
    check("audit_events_source_kind_ck", sql`${table.sourceKind} IN ('web', 'api', 'import', 'integration', 'workflow', 'admin', 'system')`),
    check("audit_events_outcome_ck", sql`${table.outcomeStatus} IN ('success', 'failure', 'denied')`),
    check("audit_events_reason_code_ck", sql`${table.reasonCode} IS NULL OR (${table.reasonCode} ~ '^[a-z][a-z0-9_.-]*$' AND length(${table.reasonCode}) <= 96)`),
    check("audit_events_request_id_ck", sql`${table.requestId} IS NULL OR length(${table.requestId}) <= 128`),
    check("audit_events_json_shapes_ck", sql`
      CASE
        WHEN jsonb_typeof(${table.definitionVersions}) = 'array'
          AND jsonb_typeof(${table.changes}) = 'array'
          AND jsonb_typeof(${table.details}) = 'object'
        THEN jsonb_array_length(${table.definitionVersions}) <= 32
          AND jsonb_array_length(${table.changes}) <= 100
        ELSE false
      END
    `),
    check("audit_events_payload_size_ck", sql`octet_length(jsonb_build_object(
      'schemaVersion', ${table.schemaVersion}, 'eventId', ${table.eventId},
      'eventType', ${table.eventType}, 'category', ${table.category},
      'operation', ${table.operation}, 'scopeKind', ${table.scopeKind},
      'tenantId', ${table.tenantId}, 'subjectType', ${table.subjectType},
      'subjectId', ${table.subjectId}, 'occurredAt', ${table.occurredAt},
      'recordedAt', ${table.recordedAt}, 'effectiveAt', ${table.effectiveAt},
      'actorKind', ${table.actorKind}, 'actorId', ${table.actorId},
      'executionKind', ${table.executionKind}, 'executionId', ${table.executionId},
      'delegatedByActorId', ${table.delegatedByActorId}, 'sourceKind', ${table.sourceKind},
      'outcomeStatus', ${table.outcomeStatus}, 'reasonCode', ${table.reasonCode},
      'definitionVersions', ${table.definitionVersions}, 'causationId', ${table.causationId},
      'correlationId', ${table.correlationId}, 'requestId', ${table.requestId},
      'changes', ${table.changes}, 'details', ${table.details}
    )::text) <= 32768`),
  ],
);

/**
 * M02 lead records. Status and configuration keys are opaque references to
 * M06/M18-owned definitions; this schema deliberately does not own those
 * lifecycle or publication stores.
 */
export const leads = pgTable(
  "leads",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id").notNull(),
    name: text("name").notNull(),
    companyName: text("company_name"),
    statusKey: text("status_key").notNull().default("new"),
    statusDefinitionVersion: integer("status_definition_version"),
    ownerId: uuid("owner_id"),
    linkedContactId: uuid("linked_contact_id"),
    linkedAccountId: uuid("linked_account_id"),
    qualificationConfigurationRef: text("qualification_configuration_ref"),
    expectedValue: numeric("expected_value", { precision: 18, scale: 4 }),
    currencyCode: text("currency_code"),
    ...auditColumns(),
  },
  (table) => [
    uniqueIndex("leads_tenant_id_id_uq").on(table.tenantId, table.id),
    index("leads_tenant_status_idx").on(table.tenantId, table.statusKey),
    index("leads_tenant_owner_idx").on(table.tenantId, table.ownerId),
    index("leads_tenant_created_idx").on(table.tenantId, table.createdAt, table.id),
    index("leads_tenant_contact_idx").on(table.tenantId, table.linkedContactId),
    index("leads_tenant_account_idx").on(table.tenantId, table.linkedAccountId),
    foreignKey({
      name: "leads_tenant_fk",
      columns: [table.tenantId],
      foreignColumns: [tenants.id],
    }),
    foreignKey({
      name: "leads_owner_membership_same_tenant_fk",
      columns: [table.tenantId, table.ownerId],
      foreignColumns: [tenantMemberships.tenantId, tenantMemberships.actorId],
    }),
    foreignKey({
      name: "leads_contact_same_tenant_fk",
      columns: [table.tenantId, table.linkedContactId],
      foreignColumns: [contacts.tenantId, contacts.id],
    }),
    foreignKey({
      name: "leads_account_same_tenant_fk",
      columns: [table.tenantId, table.linkedAccountId],
      foreignColumns: [accounts.tenantId, accounts.id],
    }),
    check("leads_name_nonempty_ck", sql`length(trim(${table.name})) > 0`),
    check("leads_status_key_nonempty_ck", sql`length(trim(${table.statusKey})) > 0`),
    check("leads_status_definition_version_ck", sql`${table.statusDefinitionVersion} IS NULL OR ${table.statusDefinitionVersion} > 0`),
    check("leads_qualification_configuration_ref_ck", sql`${table.qualificationConfigurationRef} IS NULL OR length(trim(${table.qualificationConfigurationRef})) > 0`),
    check("leads_expected_value_nonnegative_ck", sql`${table.expectedValue} IS NULL OR ${table.expectedValue} >= 0`),
    check("leads_currency_code_ck", sql`${table.currencyCode} IS NULL OR ${table.currencyCode} ~ '^[A-Z]{3}$'`),
    check("leads_version_positive_ck", sql`${table.version} > 0`),
  ],
);

/** Tenant-owned sales pipeline metadata; publication remains M18-governed. */
export const salesPipelines = pgTable(
  "sales_pipelines",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id").notNull(),
    pipelineKey: text("pipeline_key").notNull(),
    name: text("name").notNull(),
    description: text("description"),
    configurationRef: text("configuration_ref"),
    ...auditColumns(),
  },
  (table) => [
    uniqueIndex("sales_pipelines_tenant_id_id_uq").on(table.tenantId, table.id),
    uniqueIndex("sales_pipelines_tenant_key_uq").on(table.tenantId, table.pipelineKey),
    uniqueIndex("sales_pipelines_tenant_name_uq").on(table.tenantId, table.name),
    foreignKey({
      name: "sales_pipelines_tenant_fk",
      columns: [table.tenantId],
      foreignColumns: [tenants.id],
    }),
    check("sales_pipelines_key_nonempty_ck", sql`length(trim(${table.pipelineKey})) > 0`),
    check("sales_pipelines_name_nonempty_ck", sql`length(trim(${table.name})) > 0`),
    check("sales_pipelines_configuration_ref_ck", sql`${table.configurationRef} IS NULL OR length(trim(${table.configurationRef})) > 0`),
    check("sales_pipelines_version_positive_ck", sql`${table.version} > 0`),
  ],
);

/**
 * Pipeline stages are M02-owned metadata. The composite unique key supports
 * opportunity references that prove the selected stage belongs to its
 * selected pipeline and tenant.
 */
export const salesPipelineStages = pgTable(
  "sales_pipeline_stages",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id").notNull(),
    pipelineId: uuid("pipeline_id").notNull(),
    stageKey: text("stage_key").notNull(),
    name: text("name").notNull(),
    description: text("description"),
    position: integer("position").notNull(),
    defaultProbability: numeric("default_probability", { precision: 5, scale: 2 }),
    ...auditColumns(),
  },
  (table) => [
    uniqueIndex("sales_pipeline_stages_tenant_id_id_uq").on(table.tenantId, table.id),
    uniqueIndex("sales_pipeline_stages_tenant_pipeline_id_id_uq").on(table.tenantId, table.pipelineId, table.id),
    uniqueIndex("sales_pipeline_stages_tenant_pipeline_key_uq").on(table.tenantId, table.pipelineId, table.stageKey),
    uniqueIndex("sales_pipeline_stages_tenant_pipeline_position_uq").on(table.tenantId, table.pipelineId, table.position),
    index("sales_pipeline_stages_tenant_pipeline_order_idx").on(table.tenantId, table.pipelineId, table.position),
    foreignKey({
      name: "sales_pipeline_stages_pipeline_same_tenant_fk",
      columns: [table.tenantId, table.pipelineId],
      foreignColumns: [salesPipelines.tenantId, salesPipelines.id],
    }),
    check("sales_pipeline_stages_key_nonempty_ck", sql`length(trim(${table.stageKey})) > 0`),
    check("sales_pipeline_stages_name_nonempty_ck", sql`length(trim(${table.name})) > 0`),
    check("sales_pipeline_stages_position_nonnegative_ck", sql`${table.position} >= 0`),
    check("sales_pipeline_stages_probability_range_ck", sql`${table.defaultProbability} IS NULL OR (${table.defaultProbability} >= 0 AND ${table.defaultProbability} <= 100)`),
    check("sales_pipeline_stages_version_positive_ck", sql`${table.version} > 0`),
  ],
);

/** M02 opportunity facts and tenant-safe M01/pipeline associations. */
export const opportunities = pgTable(
  "opportunities",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id").notNull(),
    name: text("name").notNull(),
    statusKey: text("status_key").notNull().default("open"),
    statusDefinitionVersion: integer("status_definition_version"),
    opportunityTypeKey: text("opportunity_type_key"),
    ownerId: uuid("owner_id"),
    accountId: uuid("account_id"),
    primaryContactId: uuid("primary_contact_id"),
    pipelineId: uuid("pipeline_id"),
    stageId: uuid("stage_id"),
    expectedValue: numeric("expected_value", { precision: 18, scale: 4 }),
    currencyCode: text("currency_code"),
    probability: numeric("probability", { precision: 5, scale: 2 }),
    expectedCloseDate: date("expected_close_date"),
    ...auditColumns(),
  },
  (table) => [
    uniqueIndex("opportunities_tenant_id_id_uq").on(table.tenantId, table.id),
    index("opportunities_tenant_status_idx").on(table.tenantId, table.statusKey),
    index("opportunities_tenant_owner_idx").on(table.tenantId, table.ownerId),
    index("opportunities_tenant_account_idx").on(table.tenantId, table.accountId),
    index("opportunities_tenant_contact_idx").on(table.tenantId, table.primaryContactId),
    index("opportunities_tenant_pipeline_stage_idx").on(table.tenantId, table.pipelineId, table.stageId),
    index("opportunities_tenant_close_date_idx").on(table.tenantId, table.expectedCloseDate),
    foreignKey({
      name: "opportunities_tenant_fk",
      columns: [table.tenantId],
      foreignColumns: [tenants.id],
    }),
    foreignKey({
      name: "opportunities_owner_membership_same_tenant_fk",
      columns: [table.tenantId, table.ownerId],
      foreignColumns: [tenantMemberships.tenantId, tenantMemberships.actorId],
    }),
    foreignKey({
      name: "opportunities_account_same_tenant_fk",
      columns: [table.tenantId, table.accountId],
      foreignColumns: [accounts.tenantId, accounts.id],
    }),
    foreignKey({
      name: "opportunities_contact_same_tenant_fk",
      columns: [table.tenantId, table.primaryContactId],
      foreignColumns: [contacts.tenantId, contacts.id],
    }),
    foreignKey({
      name: "opportunities_stage_same_tenant_pipeline_fk",
      columns: [table.tenantId, table.pipelineId, table.stageId],
      foreignColumns: [salesPipelineStages.tenantId, salesPipelineStages.pipelineId, salesPipelineStages.id],
    }),
    check("opportunities_name_nonempty_ck", sql`length(trim(${table.name})) > 0`),
    check("opportunities_status_key_nonempty_ck", sql`length(trim(${table.statusKey})) > 0`),
    check("opportunities_type_key_nonempty_ck", sql`${table.opportunityTypeKey} IS NULL OR length(trim(${table.opportunityTypeKey})) > 0`),
    check("opportunities_status_definition_version_ck", sql`${table.statusDefinitionVersion} IS NULL OR ${table.statusDefinitionVersion} > 0`),
    check("opportunities_pipeline_stage_pair_ck", sql`(${table.pipelineId} IS NULL) = (${table.stageId} IS NULL)`),
    check("opportunities_expected_value_nonnegative_ck", sql`${table.expectedValue} IS NULL OR ${table.expectedValue} >= 0`),
    check("opportunities_currency_code_ck", sql`${table.currencyCode} IS NULL OR ${table.currencyCode} ~ '^[A-Z]{3}$'`),
    check("opportunities_probability_range_ck", sql`${table.probability} IS NULL OR (${table.probability} >= 0 AND ${table.probability} <= 100)`),
    check("opportunities_version_positive_ck", sql`${table.version} > 0`),
  ],
);

/** Opportunity/contact associations with tenant-local role uniqueness. */
export const opportunityContacts = pgTable(
  "opportunity_contacts",
  {
    tenantId: uuid("tenant_id").notNull(),
    opportunityId: uuid("opportunity_id").notNull(),
    contactId: uuid("contact_id").notNull(),
    roleKey: text("role_key").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("opportunity_contacts_tenant_opportunity_contact_role_uq").on(table.tenantId, table.opportunityId, table.contactId, table.roleKey),
    index("opportunity_contacts_tenant_contact_idx").on(table.tenantId, table.contactId),
    foreignKey({
      name: "opportunity_contacts_opportunity_same_tenant_fk",
      columns: [table.tenantId, table.opportunityId],
      foreignColumns: [opportunities.tenantId, opportunities.id],
    }),
    foreignKey({
      name: "opportunity_contacts_contact_same_tenant_fk",
      columns: [table.tenantId, table.contactId],
      foreignColumns: [contacts.tenantId, contacts.id],
    }),
    check("opportunity_contacts_role_nonempty_ck", sql`length(trim(${table.roleKey})) > 0`),
  ],
);
