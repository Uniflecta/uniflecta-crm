CREATE TABLE "authorization_permission_sets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"permission_set_key" text NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"is_system" boolean DEFAULT false NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "authorization_permission_sets_status_ck" CHECK ("authorization_permission_sets"."status" IN ('active', 'retired')),
	CONSTRAINT "authorization_permission_sets_version_positive_ck" CHECK ("authorization_permission_sets"."version" > 0),
	CONSTRAINT "authorization_permission_sets_key_nonempty_ck" CHECK (length(trim("authorization_permission_sets"."permission_set_key")) > 0 AND length(trim("authorization_permission_sets"."name")) > 0)
);
--> statement-breakpoint
CREATE TABLE "permission_set_permissions" (
	"tenant_id" uuid NOT NULL,
	"permission_set_id" uuid NOT NULL,
	"permission_id" uuid NOT NULL,
	"effect" text DEFAULT 'allow' NOT NULL,
	"scope_type" text DEFAULT 'tenant' NOT NULL,
	"scope_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "permission_set_permissions_effect_ck" CHECK ("permission_set_permissions"."effect" IN ('allow', 'deny')),
	CONSTRAINT "permission_set_permissions_scope_ck" CHECK (
      "permission_set_permissions"."scope_type" IN ('tenant', 'organization', 'resource')
			AND (("permission_set_permissions"."scope_type" = 'tenant' AND "permission_set_permissions"."scope_id" IS NULL)
				OR ("permission_set_permissions"."scope_type" IN ('organization', 'resource') AND "permission_set_permissions"."scope_id" IS NOT NULL AND length(trim("permission_set_permissions"."scope_id")) > 0))
    )
);
--> statement-breakpoint
CREATE TABLE "role_permission_sets" (
	"tenant_id" uuid NOT NULL,
	"role_id" uuid NOT NULL,
	"permission_set_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DROP INDEX "role_permissions_pk";--> statement-breakpoint
ALTER TABLE "authorization_permissions" ADD COLUMN "owner_module" text;--> statement-breakpoint
ALTER TABLE "authorization_permissions" ADD COLUMN "resource_type" text;--> statement-breakpoint
ALTER TABLE "authorization_permissions" ADD COLUMN "action" text;--> statement-breakpoint
ALTER TABLE "authorization_permissions" ADD COLUMN "supported_scopes" text[];--> statement-breakpoint
ALTER TABLE "authorization_permissions" ADD COLUMN "is_system" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "role_permissions" ADD COLUMN "scope_type" text DEFAULT 'tenant' NOT NULL;--> statement-breakpoint
ALTER TABLE "role_permissions" ADD COLUMN "scope_id" text;--> statement-breakpoint
ALTER TABLE "permission_set_permissions" ADD CONSTRAINT "permission_set_permissions_permission_id_authorization_permissions_id_fk" FOREIGN KEY ("permission_id") REFERENCES "public"."authorization_permissions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "authorization_permission_sets_tenant_id_id_uq" ON "authorization_permission_sets" USING btree ("tenant_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "authorization_permission_sets_tenant_key_uq" ON "authorization_permission_sets" USING btree ("tenant_id","permission_set_key");--> statement-breakpoint
ALTER TABLE "authorization_permission_sets" ADD CONSTRAINT "authorization_permission_sets_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "permission_set_permissions_pk" ON "permission_set_permissions" USING btree ("tenant_id","permission_set_id","permission_id","scope_type",coalesce("scope_id", ''));--> statement-breakpoint
CREATE UNIQUE INDEX "role_permission_sets_pk" ON "role_permission_sets" USING btree ("tenant_id","role_id","permission_set_id");--> statement-breakpoint
ALTER TABLE "permission_set_permissions" ADD CONSTRAINT "permission_set_permissions_set_fk" FOREIGN KEY ("tenant_id","permission_set_id") REFERENCES "public"."authorization_permission_sets"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "role_permission_sets" ADD CONSTRAINT "role_permission_sets_role_fk" FOREIGN KEY ("tenant_id","role_id") REFERENCES "public"."authorization_roles"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "role_permission_sets" ADD CONSTRAINT "role_permission_sets_set_fk" FOREIGN KEY ("tenant_id","permission_set_id") REFERENCES "public"."authorization_permission_sets"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "role_permissions_pk" ON "role_permissions" USING btree ("tenant_id","role_id","permission_id","scope_type",coalesce("scope_id", ''));--> statement-breakpoint
ALTER TABLE "authorization_permissions" ADD CONSTRAINT "authorization_permissions_catalog_ck" CHECK (
      ("authorization_permissions"."owner_module" IS NULL AND "authorization_permissions"."resource_type" IS NULL AND "authorization_permissions"."action" IS NULL AND "authorization_permissions"."supported_scopes" IS NULL)
      OR ("authorization_permissions"."owner_module" IS NOT NULL AND "authorization_permissions"."resource_type" IS NOT NULL AND "authorization_permissions"."action" IS NOT NULL AND cardinality("authorization_permissions"."supported_scopes") > 0)
    );--> statement-breakpoint
ALTER TABLE "authorization_permissions" ADD CONSTRAINT "authorization_permissions_owner_ck" CHECK ("authorization_permissions"."owner_module" IS NULL OR "authorization_permissions"."owner_module" IN ('M01', 'M02', 'M04', 'M09', 'M18'));--> statement-breakpoint
ALTER TABLE "role_permissions" ADD CONSTRAINT "role_permissions_scope_ck" CHECK (
      "role_permissions"."scope_type" IN ('tenant', 'organization', 'resource')
			AND (("role_permissions"."scope_type" = 'tenant' AND "role_permissions"."scope_id" IS NULL)
				OR ("role_permissions"."scope_type" IN ('organization', 'resource') AND "role_permissions"."scope_id" IS NOT NULL AND length(trim("role_permissions"."scope_id")) > 0))
    );
--> statement-breakpoint
INSERT INTO "authorization_permissions" ("permission_key", "owner_module", "resource_type", "action", "supported_scopes", "is_system") VALUES
('contacts:create', 'M01', 'contact', 'create', ARRAY['tenant', 'organization', 'resource'], true),
('contacts:read', 'M01', 'contact', 'read', ARRAY['tenant', 'organization', 'resource'], true),
('contacts:update', 'M01', 'contact', 'update', ARRAY['tenant', 'organization', 'resource'], true),
('contacts:archive', 'M01', 'contact', 'archive', ARRAY['tenant', 'organization', 'resource'], true),
('contacts:restore', 'M01', 'contact', 'restore', ARRAY['tenant', 'organization', 'resource'], true),
('contacts:delete', 'M01', 'contact', 'delete', ARRAY['tenant', 'organization', 'resource'], true),
('accounts:create', 'M01', 'account', 'create', ARRAY['tenant', 'organization', 'resource'], true),
('accounts:read', 'M01', 'account', 'read', ARRAY['tenant', 'organization', 'resource'], true),
('accounts:update', 'M01', 'account', 'update', ARRAY['tenant', 'organization', 'resource'], true),
('accounts:archive', 'M01', 'account', 'archive', ARRAY['tenant', 'organization', 'resource'], true),
('accounts:restore', 'M01', 'account', 'restore', ARRAY['tenant', 'organization', 'resource'], true),
('accounts:delete', 'M01', 'account', 'delete', ARRAY['tenant', 'organization', 'resource'], true),
('relationships:read', 'M01', 'relationship', 'read', ARRAY['tenant', 'organization', 'resource'], true),
('relationships:write', 'M01', 'relationship', 'write', ARRAY['tenant', 'organization', 'resource'], true),
('leads:create', 'M02', 'lead', 'create', ARRAY['tenant', 'organization', 'resource'], true),
('leads:read', 'M02', 'lead', 'read', ARRAY['tenant', 'organization', 'resource'], true),
('leads:update', 'M02', 'lead', 'update', ARRAY['tenant', 'organization', 'resource'], true),
('leads:archive', 'M02', 'lead', 'archive', ARRAY['tenant', 'organization', 'resource'], true),
('leads:restore', 'M02', 'lead', 'restore', ARRAY['tenant', 'organization', 'resource'], true),
('leads:delete', 'M02', 'lead', 'delete', ARRAY['tenant', 'organization', 'resource'], true),
('leads:assign', 'M02', 'lead', 'assign', ARRAY['tenant', 'organization', 'resource'], true),
('leads:convert', 'M02', 'lead', 'convert', ARRAY['tenant', 'organization', 'resource'], true),
('opportunities:create', 'M02', 'opportunity', 'create', ARRAY['tenant', 'organization', 'resource'], true),
('opportunities:read', 'M02', 'opportunity', 'read', ARRAY['tenant', 'organization', 'resource'], true),
('opportunities:update', 'M02', 'opportunity', 'update', ARRAY['tenant', 'organization', 'resource'], true),
('opportunities:archive', 'M02', 'opportunity', 'archive', ARRAY['tenant', 'organization', 'resource'], true),
('opportunities:restore', 'M02', 'opportunity', 'restore', ARRAY['tenant', 'organization', 'resource'], true),
('opportunities:delete', 'M02', 'opportunity', 'delete', ARRAY['tenant', 'organization', 'resource'], true),
('opportunities:transition', 'M02', 'opportunity', 'transition', ARRAY['tenant', 'organization', 'resource'], true),
('pipelines:read', 'M02', 'pipeline', 'read', ARRAY['tenant', 'organization', 'resource'], true),
('pipelines:manage', 'M02', 'pipeline', 'manage', ARRAY['tenant', 'organization', 'resource'], true),
('catalogue:read', 'M02', 'catalogue', 'read', ARRAY['tenant', 'organization', 'resource'], true),
('catalogue:manage', 'M02', 'catalogue', 'manage', ARRAY['tenant', 'organization', 'resource'], true),
('quotes:read', 'M02', 'quote', 'read', ARRAY['tenant', 'organization', 'resource'], true),
('quotes:manage', 'M02', 'quote', 'manage', ARRAY['tenant', 'organization', 'resource'], true),
('forecasts:read', 'M02', 'forecast', 'read', ARRAY['tenant', 'organization', 'resource'], true),
('forecasts:manage', 'M02', 'forecast', 'manage', ARRAY['tenant', 'organization', 'resource'], true),
('administration:configuration.read', 'M18', 'configuration', 'read', ARRAY['tenant'], true),
('administration:configuration.write', 'M18', 'configuration', 'write', ARRAY['tenant'], true),
('administration:organization.manage', 'M09', 'organization', 'manage', ARRAY['tenant'], true),
('administration:governance.act', 'M18', 'governance', 'act', ARRAY['tenant'], true),
('administration:operations.command', 'M18', 'operations', 'command', ARRAY['tenant'], true),
('objects:read', 'M04', 'object', 'read', ARRAY['tenant', 'organization', 'resource'], true),
('objects:write', 'M04', 'object', 'write', ARRAY['tenant', 'organization', 'resource'], true),
('administration:tenant.read', 'M18', 'tenant', 'read', ARRAY['tenant'], true),
('administration:tenant.manage', 'M18', 'tenant', 'manage', ARRAY['tenant'], true),
('administration:membership.read', 'M18', 'membership', 'read', ARRAY['tenant'], true),
('administration:membership.manage', 'M18', 'membership', 'manage', ARRAY['tenant'], true),
('administration:organization.read', 'M18', 'organization', 'read', ARRAY['tenant'], true),
('administration:role.read', 'M18', 'role', 'read', ARRAY['tenant'], true),
('administration:role.manage', 'M18', 'role', 'manage', ARRAY['tenant'], true),
('administration:permission.read', 'M18', 'permission', 'read', ARRAY['tenant'], true),
('administration:permission.manage', 'M18', 'permission', 'manage', ARRAY['tenant'], true),
('administration:identity.read', 'M18', 'identity', 'read', ARRAY['tenant'], true),
('administration:identity.manage', 'M18', 'identity', 'manage', ARRAY['tenant'], true),
('administration:security.read', 'M18', 'security', 'read', ARRAY['tenant'], true),
('administration:security.manage', 'M18', 'security', 'manage', ARRAY['tenant'], true),
('administration:service-identity.read', 'M18', 'service-identity', 'read', ARRAY['tenant'], true),
('administration:service-identity.manage', 'M18', 'service-identity', 'manage', ARRAY['tenant'], true),
('administration:policy.read', 'M18', 'policy', 'read', ARRAY['tenant'], true),
('administration:policy.manage', 'M18', 'policy', 'manage', ARRAY['tenant'], true),
('administration:group.read', 'M18', 'group', 'read', ARRAY['tenant'], true),
('administration:group.manage', 'M18', 'group', 'manage', ARRAY['tenant'], true),
('administration:access-grant.read', 'M18', 'access-grant', 'read', ARRAY['tenant'], true),
('administration:access-grant.manage', 'M18', 'access-grant', 'manage', ARRAY['tenant'], true),
('administration:invitation.read', 'M18', 'invitation', 'read', ARRAY['tenant'], true),
('administration:invitation.manage', 'M18', 'invitation', 'manage', ARRAY['tenant'], true),
('administration:territory.read', 'M18', 'territory', 'read', ARRAY['tenant'], true),
('administration:territory.manage', 'M18', 'territory', 'manage', ARRAY['tenant'], true),
('administration:department.read', 'M18', 'department', 'read', ARRAY['tenant'], true),
('administration:department.manage', 'M18', 'department', 'manage', ARRAY['tenant'], true),
('administration:team.read', 'M18', 'team', 'read', ARRAY['tenant'], true),
('administration:team.manage', 'M18', 'team', 'manage', ARRAY['tenant'], true),
('administration:business-unit.read', 'M18', 'business-unit', 'read', ARRAY['tenant'], true),
('administration:business-unit.manage', 'M18', 'business-unit', 'manage', ARRAY['tenant'], true),
('administration:audit.read', 'M18', 'audit', 'read', ARRAY['tenant'], true)
ON CONFLICT ("permission_key") DO NOTHING;