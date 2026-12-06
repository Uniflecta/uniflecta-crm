import {
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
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
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const actors = pgTable(
  "actors",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    subjectId: text("subject_id").notNull(),
    displayName: text("display_name"),
    status: text("status").notNull().default("active"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [uniqueIndex("actors_subject_id_uq").on(table.subjectId)],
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
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("tenant_memberships_tenant_id_id_uq").on(
      table.tenantId,
      table.id,
    ),
    uniqueIndex("tenant_memberships_tenant_actor_uq").on(
      table.tenantId,
      table.actorId,
    ),
    index("tenant_memberships_actor_idx").on(table.actorId, table.status),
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
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("teams_tenant_id_id_uq").on(table.tenantId, table.id),
    uniqueIndex("teams_tenant_name_uq").on(table.tenantId, table.name),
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
  ],
);

export const teamMemberships = pgTable(
  "team_memberships",
  {
    tenantId: uuid("tenant_id").notNull(),
    teamId: uuid("team_id").notNull(),
    actorId: uuid("actor_id").notNull(),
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
