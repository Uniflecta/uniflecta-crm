CREATE TABLE "guest_membership_scopes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"membership_id" uuid NOT NULL,
	"resource_type" text NOT NULL,
	"action" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"effective_from" timestamp with time zone NOT NULL,
	"effective_until" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "guest_membership_scopes_resource_ck" CHECK ("guest_membership_scopes"."resource_type" ~ '^[a-z][a-z0-9._-]{0,63}$'),
	CONSTRAINT "guest_membership_scopes_action_ck" CHECK ("guest_membership_scopes"."action" ~ '^[a-z][a-z0-9._:-]{0,63}$'),
	CONSTRAINT "guest_membership_scopes_status_ck" CHECK ("guest_membership_scopes"."status" IN ('active', 'revoked', 'expired')),
	CONSTRAINT "guest_membership_scopes_period_ck" CHECK ("guest_membership_scopes"."effective_until" IS NULL OR "guest_membership_scopes"."effective_until" > "guest_membership_scopes"."effective_from"),
	CONSTRAINT "guest_membership_scopes_version_positive_ck" CHECK ("guest_membership_scopes"."version" > 0)
);
--> statement-breakpoint
CREATE TABLE "membership_organization_assignments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"membership_id" uuid NOT NULL,
	"organization_kind" text NOT NULL,
	"organization_id" uuid NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"effective_from" timestamp with time zone NOT NULL,
	"effective_until" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "membership_organization_assignments_kind_ck" CHECK ("membership_organization_assignments"."organization_kind" IN ('team', 'business_unit', 'department', 'territory')),
	CONSTRAINT "membership_organization_assignments_status_ck" CHECK ("membership_organization_assignments"."status" IN ('active', 'ended', 'revoked', 'expired')),
	CONSTRAINT "membership_organization_assignments_period_ck" CHECK ("membership_organization_assignments"."effective_until" IS NULL OR "membership_organization_assignments"."effective_until" > "membership_organization_assignments"."effective_from"),
	CONSTRAINT "membership_organization_assignments_version_positive_ck" CHECK ("membership_organization_assignments"."version" > 0)
);
--> statement-breakpoint
ALTER TABLE "tenant_memberships" ADD COLUMN "membership_type" text DEFAULT 'standard' NOT NULL;--> statement-breakpoint
ALTER TABLE "tenant_memberships" ADD COLUMN "guest_expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "guest_membership_scopes" ADD CONSTRAINT "guest_membership_scopes_membership_fk" FOREIGN KEY ("tenant_id","membership_id") REFERENCES "public"."tenant_memberships"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "guest_membership_scopes" ADD CONSTRAINT "guest_membership_scopes_grantor_fk" FOREIGN KEY ("tenant_id","created_by_actor_id") REFERENCES "public"."tenant_memberships"("tenant_id","actor_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "membership_organization_assignments" ADD CONSTRAINT "membership_organization_assignments_membership_fk" FOREIGN KEY ("tenant_id","membership_id") REFERENCES "public"."tenant_memberships"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "membership_organization_assignments" ADD CONSTRAINT "membership_organization_assignments_grantor_fk" FOREIGN KEY ("tenant_id","created_by_actor_id") REFERENCES "public"."tenant_memberships"("tenant_id","actor_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "guest_membership_scopes_tenant_id_id_uq" ON "guest_membership_scopes" USING btree ("tenant_id","id");--> statement-breakpoint
CREATE INDEX "guest_membership_scopes_lookup_idx" ON "guest_membership_scopes" USING btree ("tenant_id","membership_id","status","effective_from");--> statement-breakpoint
CREATE UNIQUE INDEX "membership_organization_assignments_tenant_id_id_uq" ON "membership_organization_assignments" USING btree ("tenant_id","id");--> statement-breakpoint
CREATE INDEX "membership_organization_assignments_lookup_idx" ON "membership_organization_assignments" USING btree ("tenant_id","membership_id","status","effective_from");--> statement-breakpoint
ALTER TABLE "tenant_memberships" ADD CONSTRAINT "tenant_memberships_type_ck" CHECK ("tenant_memberships"."membership_type" IN ('standard', 'guest'));--> statement-breakpoint
ALTER TABLE "tenant_memberships" ADD CONSTRAINT "tenant_memberships_guest_expiry_ck" CHECK (("tenant_memberships"."membership_type" = 'guest') = ("tenant_memberships"."guest_expires_at" IS NOT NULL));
--> statement-breakpoint
CREATE OR REPLACE FUNCTION validate_membership_organization_assignment() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE organization_exists boolean;
DECLARE membership_from timestamptz; membership_until timestamptz; membership_status text;
BEGIN
	PERFORM pg_advisory_xact_lock(hashtext('membership_organization_assignments'), hashtext(NEW.tenant_id::text || ':' || NEW.membership_id::text));
	SELECT effective_from, effective_until, status INTO membership_from, membership_until, membership_status FROM tenant_memberships WHERE tenant_id = NEW.tenant_id AND id = NEW.membership_id FOR SHARE;
	IF NEW.effective_from < membership_from OR (membership_until IS NOT NULL AND (NEW.effective_until IS NULL OR NEW.effective_until > membership_until)) OR (NEW.status = 'active' AND membership_status <> 'active') THEN
		RAISE EXCEPTION 'organization assignment exceeds membership lifecycle' USING ERRCODE = '23514';
	END IF;
	IF NEW.status = 'active' THEN
		IF NEW.organization_kind = 'team' THEN SELECT EXISTS (SELECT 1 FROM teams WHERE tenant_id = NEW.tenant_id AND id = NEW.organization_id AND status = 'active') INTO organization_exists;
		ELSIF NEW.organization_kind = 'business_unit' THEN SELECT EXISTS (SELECT 1 FROM business_units WHERE tenant_id = NEW.tenant_id AND id = NEW.organization_id AND status = 'active') INTO organization_exists;
		ELSIF NEW.organization_kind = 'department' THEN SELECT EXISTS (SELECT 1 FROM departments WHERE tenant_id = NEW.tenant_id AND id = NEW.organization_id AND status = 'active') INTO organization_exists;
		ELSE SELECT EXISTS (SELECT 1 FROM territories WHERE tenant_id = NEW.tenant_id AND id = NEW.organization_id AND status = 'active') INTO organization_exists;
		END IF;
		IF NOT organization_exists THEN RAISE EXCEPTION 'organization assignment target missing or inactive' USING ERRCODE = '23503'; END IF;
		IF EXISTS (SELECT 1 FROM membership_organization_assignments a WHERE a.tenant_id = NEW.tenant_id AND a.membership_id = NEW.membership_id AND a.organization_kind = NEW.organization_kind AND a.organization_id = NEW.organization_id AND a.status = 'active' AND a.id <> NEW.id AND tstzrange(a.effective_from, a.effective_until, '[)') && tstzrange(NEW.effective_from, NEW.effective_until, '[)')) THEN
			RAISE EXCEPTION 'overlapping membership organization assignment' USING ERRCODE = '23P01';
		END IF;
	END IF;
	RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER membership_organization_assignment_guard_trg BEFORE INSERT OR UPDATE OF tenant_id, membership_id, organization_kind, organization_id, status, effective_from, effective_until ON membership_organization_assignments FOR EACH ROW EXECUTE FUNCTION validate_membership_organization_assignment();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION validate_guest_membership_scope() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE guest_expiry timestamptz; membership_kind text; membership_status text; membership_from timestamptz; membership_until timestamptz;
BEGIN
	PERFORM pg_advisory_xact_lock(hashtext('guest_membership_scopes'), hashtext(NEW.tenant_id::text || ':' || NEW.membership_id::text));
	SELECT membership_type, status, guest_expires_at, effective_from, effective_until INTO membership_kind, membership_status, guest_expiry, membership_from, membership_until FROM tenant_memberships WHERE tenant_id = NEW.tenant_id AND id = NEW.membership_id FOR SHARE;
	IF membership_kind IS DISTINCT FROM 'guest' THEN RAISE EXCEPTION 'guest scope requires guest membership' USING ERRCODE = '23514'; END IF;
	IF NEW.effective_from < membership_from OR (membership_until IS NOT NULL AND (NEW.effective_until IS NULL OR NEW.effective_until > membership_until)) OR NEW.effective_from >= guest_expiry OR (NEW.effective_until IS NOT NULL AND NEW.effective_until > guest_expiry) THEN
		RAISE EXCEPTION 'guest scope exceeds membership effective interval' USING ERRCODE = '23514';
	END IF;
	IF NEW.status = 'active' AND (membership_status NOT IN ('active', 'invited') OR guest_expiry IS NULL) THEN
		RAISE EXCEPTION 'guest scope exceeds active membership expiry' USING ERRCODE = '23514';
	END IF;
	IF NEW.status = 'active' AND EXISTS (SELECT 1 FROM guest_membership_scopes s WHERE s.tenant_id = NEW.tenant_id AND s.membership_id = NEW.membership_id AND s.resource_type = NEW.resource_type AND s.action = NEW.action AND s.status = 'active' AND s.id <> NEW.id AND tstzrange(s.effective_from, s.effective_until, '[)') && tstzrange(NEW.effective_from, NEW.effective_until, '[)')) THEN
		RAISE EXCEPTION 'overlapping guest membership scope' USING ERRCODE = '23P01';
	END IF;
	RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER guest_membership_scope_guard_trg BEFORE INSERT OR UPDATE OF tenant_id, membership_id, resource_type, action, status, effective_from, effective_until ON guest_membership_scopes FOR EACH ROW EXECUTE FUNCTION validate_guest_membership_scope();