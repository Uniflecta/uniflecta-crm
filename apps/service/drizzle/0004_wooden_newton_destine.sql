CREATE TABLE "access_grants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"membership_id" uuid NOT NULL,
	"resource_type" text NOT NULL,
	"resource_id" text,
	"action" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"effective_from" timestamp with time zone DEFAULT now() NOT NULL,
	"effective_until" timestamp with time zone,
	"granted_by_actor_id" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "access_grants_status_ck" CHECK ("access_grants"."status" IN ('active', 'revoked', 'expired')),
	CONSTRAINT "access_grants_period_ck" CHECK ("access_grants"."effective_until" IS NULL OR "access_grants"."effective_until" > "access_grants"."effective_from"),
	CONSTRAINT "access_grants_version_positive_ck" CHECK ("access_grants"."version" > 0),
	CONSTRAINT "access_grants_identifiers_nonempty_ck" CHECK (length(trim("access_grants"."resource_type")) > 0 AND length(trim("access_grants"."action")) > 0)
);
--> statement-breakpoint
CREATE TABLE "authorization_permissions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"permission_key" text NOT NULL,
	"description" text,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "authorization_permissions_status_ck" CHECK ("authorization_permissions"."status" IN ('active', 'retired')),
	CONSTRAINT "authorization_permissions_key_nonempty_ck" CHECK (length(trim("authorization_permissions"."permission_key")) > 0)
);
--> statement-breakpoint
CREATE TABLE "authorization_policies" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"policy_key" text NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"current_revision" integer DEFAULT 1 NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "authorization_policies_status_ck" CHECK ("authorization_policies"."status" IN ('draft', 'published', 'retired')),
	CONSTRAINT "authorization_policies_revision_positive_ck" CHECK ("authorization_policies"."current_revision" > 0 AND "authorization_policies"."version" > 0),
	CONSTRAINT "authorization_policies_key_nonempty_ck" CHECK (length(trim("authorization_policies"."policy_key")) > 0)
);
--> statement-breakpoint
CREATE TABLE "authorization_roles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"role_key" text NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"is_system" boolean DEFAULT false NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "authorization_roles_status_ck" CHECK ("authorization_roles"."status" IN ('active', 'retired')),
	CONSTRAINT "authorization_roles_version_positive_ck" CHECK ("authorization_roles"."version" > 0),
	CONSTRAINT "authorization_roles_key_nonempty_ck" CHECK (length(trim("authorization_roles"."role_key")) > 0 AND length(trim("authorization_roles"."name")) > 0)
);
--> statement-breakpoint
CREATE TABLE "identity_provider_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"actor_id" uuid NOT NULL,
	"issuer" text NOT NULL,
	"subject" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"linked_at" timestamp with time zone DEFAULT now() NOT NULL,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "identity_provider_links_status_ck" CHECK ("identity_provider_links"."status" IN ('active', 'revoked')),
	CONSTRAINT "identity_provider_links_issuer_nonempty_ck" CHECK (length(trim("identity_provider_links"."issuer")) > 0),
	CONSTRAINT "identity_provider_links_subject_nonempty_ck" CHECK (length(trim("identity_provider_links"."subject")) > 0),
	CONSTRAINT "identity_provider_links_revoked_consistency_ck" CHECK (("identity_provider_links"."status" = 'revoked') = ("identity_provider_links"."revoked_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "membership_role_assignments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"membership_id" uuid NOT NULL,
	"role_id" uuid NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"effective_from" timestamp with time zone DEFAULT now() NOT NULL,
	"effective_until" timestamp with time zone,
	"granted_by_actor_id" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "membership_role_assignments_status_ck" CHECK ("membership_role_assignments"."status" IN ('active', 'revoked', 'expired')),
	CONSTRAINT "membership_role_assignments_period_ck" CHECK ("membership_role_assignments"."effective_until" IS NULL OR "membership_role_assignments"."effective_until" > "membership_role_assignments"."effective_from"),
	CONSTRAINT "membership_role_assignments_version_positive_ck" CHECK ("membership_role_assignments"."version" > 0)
);
--> statement-breakpoint
CREATE TABLE "policy_revisions" (
	"tenant_id" uuid NOT NULL,
	"policy_id" uuid NOT NULL,
	"revision" integer NOT NULL,
	"definition" jsonb NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"created_by_actor_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"published_at" timestamp with time zone,
	CONSTRAINT "policy_revisions_status_ck" CHECK ("policy_revisions"."status" IN ('draft', 'published', 'superseded')),
	CONSTRAINT "policy_revisions_number_positive_ck" CHECK ("policy_revisions"."revision" > 0),
	CONSTRAINT "policy_revisions_published_consistency_ck" CHECK (("policy_revisions"."status" = 'published') = ("policy_revisions"."published_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "role_inheritance" (
	"tenant_id" uuid NOT NULL,
	"role_id" uuid NOT NULL,
	"inherited_role_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "role_inheritance_not_self_ck" CHECK ("role_inheritance"."role_id" <> "role_inheritance"."inherited_role_id")
);
--> statement-breakpoint
CREATE TABLE "role_permissions" (
	"tenant_id" uuid NOT NULL,
	"role_id" uuid NOT NULL,
	"permission_id" uuid NOT NULL,
	"effect" text DEFAULT 'allow' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "role_permissions_effect_ck" CHECK ("role_permissions"."effect" IN ('allow', 'deny'))
);
--> statement-breakpoint
CREATE TABLE "security_sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"actor_id" uuid NOT NULL,
	"issuer" text NOT NULL,
	"provider_session_reference" text,
	"status" text DEFAULT 'active' NOT NULL,
	"issued_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "security_sessions_status_ck" CHECK ("security_sessions"."status" IN ('active', 'revoked', 'expired')),
	CONSTRAINT "security_sessions_expiry_ck" CHECK ("security_sessions"."expires_at" > "security_sessions"."issued_at"),
	CONSTRAINT "security_sessions_revoked_consistency_ck" CHECK (("security_sessions"."status" = 'revoked') = ("security_sessions"."revoked_at" IS NOT NULL)),
	CONSTRAINT "security_sessions_version_positive_ck" CHECK ("security_sessions"."version" > 0)
);
--> statement-breakpoint
CREATE TABLE "service_identities" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"identity_key" text NOT NULL,
	"issuer" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"scopes" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "service_identities_status_ck" CHECK ("service_identities"."status" IN ('active', 'revoked')),
	CONSTRAINT "service_identities_version_positive_ck" CHECK ("service_identities"."version" > 0),
	CONSTRAINT "service_identities_revoked_consistency_ck" CHECK (("service_identities"."status" = 'revoked') = ("service_identities"."revoked_at" IS NOT NULL)),
	CONSTRAINT "service_identities_key_nonempty_ck" CHECK (length(trim("service_identities"."identity_key")) > 0 AND length(trim("service_identities"."issuer")) > 0)
);
--> statement-breakpoint
ALTER TABLE "actors" ADD COLUMN "security_version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "tenant_memberships" ADD COLUMN "effective_from" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "tenant_memberships" ADD COLUMN "effective_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "tenant_memberships" ADD COLUMN "version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "authorization_version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "access_grants" ADD CONSTRAINT "access_grants_membership_fk" FOREIGN KEY ("tenant_id","membership_id") REFERENCES "public"."tenant_memberships"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access_grants" ADD CONSTRAINT "access_grants_grantor_fk" FOREIGN KEY ("tenant_id","granted_by_actor_id") REFERENCES "public"."tenant_memberships"("tenant_id","actor_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "authorization_policies" ADD CONSTRAINT "authorization_policies_tenant_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "authorization_roles" ADD CONSTRAINT "authorization_roles_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity_provider_links" ADD CONSTRAINT "identity_provider_links_actor_id_actors_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."actors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "membership_role_assignments" ADD CONSTRAINT "membership_role_assignments_membership_fk" FOREIGN KEY ("tenant_id","membership_id") REFERENCES "public"."tenant_memberships"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "membership_role_assignments" ADD CONSTRAINT "membership_role_assignments_role_fk" FOREIGN KEY ("tenant_id","role_id") REFERENCES "public"."authorization_roles"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "membership_role_assignments" ADD CONSTRAINT "membership_role_assignments_grantor_fk" FOREIGN KEY ("tenant_id","granted_by_actor_id") REFERENCES "public"."tenant_memberships"("tenant_id","actor_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "policy_revisions" ADD CONSTRAINT "policy_revisions_policy_fk" FOREIGN KEY ("tenant_id","policy_id") REFERENCES "public"."authorization_policies"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "policy_revisions" ADD CONSTRAINT "policy_revisions_actor_fk" FOREIGN KEY ("tenant_id","created_by_actor_id") REFERENCES "public"."tenant_memberships"("tenant_id","actor_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "role_inheritance" ADD CONSTRAINT "role_inheritance_role_fk" FOREIGN KEY ("tenant_id","role_id") REFERENCES "public"."authorization_roles"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "role_inheritance" ADD CONSTRAINT "role_inheritance_inherited_role_fk" FOREIGN KEY ("tenant_id","inherited_role_id") REFERENCES "public"."authorization_roles"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "role_permissions" ADD CONSTRAINT "role_permissions_permission_id_authorization_permissions_id_fk" FOREIGN KEY ("permission_id") REFERENCES "public"."authorization_permissions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "role_permissions" ADD CONSTRAINT "role_permissions_role_fk" FOREIGN KEY ("tenant_id","role_id") REFERENCES "public"."authorization_roles"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "security_sessions" ADD CONSTRAINT "security_sessions_actor_id_actors_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."actors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_identities" ADD CONSTRAINT "service_identities_membership_fk" FOREIGN KEY ("tenant_id","actor_id") REFERENCES "public"."tenant_memberships"("tenant_id","actor_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "access_grants_tenant_id_id_uq" ON "access_grants" USING btree ("tenant_id","id");--> statement-breakpoint
CREATE INDEX "access_grants_lookup_idx" ON "access_grants" USING btree ("tenant_id","membership_id","status","effective_until");--> statement-breakpoint
CREATE UNIQUE INDEX "authorization_permissions_key_uq" ON "authorization_permissions" USING btree ("permission_key");--> statement-breakpoint
CREATE UNIQUE INDEX "authorization_policies_tenant_id_id_uq" ON "authorization_policies" USING btree ("tenant_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "authorization_policies_tenant_key_uq" ON "authorization_policies" USING btree ("tenant_id","policy_key");--> statement-breakpoint
CREATE UNIQUE INDEX "authorization_roles_tenant_id_id_uq" ON "authorization_roles" USING btree ("tenant_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "authorization_roles_scope_key_uq" ON "authorization_roles" USING btree ("tenant_id","role_key");--> statement-breakpoint
CREATE UNIQUE INDEX "identity_provider_links_issuer_subject_uq" ON "identity_provider_links" USING btree ("issuer","subject");--> statement-breakpoint
CREATE INDEX "identity_provider_links_actor_idx" ON "identity_provider_links" USING btree ("actor_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "membership_role_assignments_tenant_id_id_uq" ON "membership_role_assignments" USING btree ("tenant_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "membership_role_assignments_active_uq" ON "membership_role_assignments" USING btree ("tenant_id","membership_id","role_id") WHERE "membership_role_assignments"."status" = 'active';--> statement-breakpoint
CREATE UNIQUE INDEX "policy_revisions_pk" ON "policy_revisions" USING btree ("tenant_id","policy_id","revision");--> statement-breakpoint
CREATE UNIQUE INDEX "role_inheritance_pk" ON "role_inheritance" USING btree ("tenant_id","role_id","inherited_role_id");--> statement-breakpoint
CREATE UNIQUE INDEX "role_permissions_pk" ON "role_permissions" USING btree ("tenant_id","role_id","permission_id");--> statement-breakpoint
CREATE INDEX "security_sessions_actor_status_idx" ON "security_sessions" USING btree ("actor_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "security_sessions_provider_reference_uq" ON "security_sessions" USING btree ("issuer","provider_session_reference") WHERE "security_sessions"."provider_session_reference" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "service_identities_tenant_id_id_uq" ON "service_identities" USING btree ("tenant_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "service_identities_tenant_key_uq" ON "service_identities" USING btree ("tenant_id","identity_key");--> statement-breakpoint
ALTER TABLE "actors" ADD CONSTRAINT "actors_status_ck" CHECK ("actors"."status" IN ('active', 'suspended', 'deactivated'));--> statement-breakpoint
ALTER TABLE "actors" ADD CONSTRAINT "actors_security_version_positive_ck" CHECK ("actors"."security_version" > 0);--> statement-breakpoint
ALTER TABLE "tenant_memberships" ADD CONSTRAINT "tenant_memberships_status_ck" CHECK ("tenant_memberships"."status" IN ('invited', 'active', 'suspended', 'expired', 'revoked'));--> statement-breakpoint
ALTER TABLE "tenant_memberships" ADD CONSTRAINT "tenant_memberships_effective_period_ck" CHECK ("tenant_memberships"."effective_until" IS NULL OR "tenant_memberships"."effective_until" > "tenant_memberships"."effective_from");--> statement-breakpoint
ALTER TABLE "tenant_memberships" ADD CONSTRAINT "tenant_memberships_version_positive_ck" CHECK ("tenant_memberships"."version" > 0);--> statement-breakpoint
ALTER TABLE "tenants" ADD CONSTRAINT "tenants_status_ck" CHECK ("tenants"."status" IN ('active', 'suspended', 'deactivated'));--> statement-breakpoint
ALTER TABLE "tenants" ADD CONSTRAINT "tenants_authorization_version_positive_ck" CHECK ("tenants"."authorization_version" > 0);