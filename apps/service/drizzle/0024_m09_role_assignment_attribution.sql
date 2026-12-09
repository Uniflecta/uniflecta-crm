ALTER TABLE "membership_role_assignments" ADD COLUMN "performed_by_actor_id" uuid;
--> statement-breakpoint
ALTER TABLE "membership_role_assignments" ADD COLUMN "delegation_id" uuid;
--> statement-breakpoint
ALTER TABLE "membership_role_assignments" ADD CONSTRAINT "membership_role_assignments_performer_fk" FOREIGN KEY ("tenant_id", "performed_by_actor_id") REFERENCES "tenant_memberships"("tenant_id", "actor_id");
--> statement-breakpoint
ALTER TABLE "membership_role_assignments" ADD CONSTRAINT "membership_role_assignments_delegation_fk" FOREIGN KEY ("tenant_id", "delegation_id") REFERENCES "role_administration_delegations"("tenant_id", "id");
--> statement-breakpoint
ALTER TABLE "membership_role_assignments" ADD CONSTRAINT "membership_role_assignments_attribution_ck" CHECK (("performed_by_actor_id" IS NULL AND "delegation_id" IS NULL) OR ("performed_by_actor_id" IS NOT NULL AND (("delegation_id" IS NULL AND ("granted_by_actor_id" IS NULL OR "granted_by_actor_id" = "performed_by_actor_id")) OR ("delegation_id" IS NOT NULL AND "granted_by_actor_id" IS NOT NULL AND "granted_by_actor_id" <> "performed_by_actor_id"))));
--> statement-breakpoint
CREATE OR REPLACE FUNCTION validate_membership_role_assignment() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE membership_from timestamptz; membership_until timestamptz; membership_status text; membership_actor uuid; actor_status text; role_status text; membership_kind text; guest_expiry timestamptz; delegation record; performer_status text; performer_actor_status text;
BEGIN
	IF TG_OP = 'UPDATE' THEN
		IF OLD.status <> 'active' AND NEW.status = 'active' THEN RAISE EXCEPTION 'role assignment cannot be reactivated' USING ERRCODE = '23514'; END IF;
		IF NEW.tenant_id <> OLD.tenant_id OR NEW.membership_id <> OLD.membership_id OR NEW.role_id <> OLD.role_id OR NEW.scope_type <> OLD.scope_type OR NEW.scope_id IS DISTINCT FROM OLD.scope_id OR NEW.granted_by_actor_id IS DISTINCT FROM OLD.granted_by_actor_id OR NEW.performed_by_actor_id IS DISTINCT FROM OLD.performed_by_actor_id OR NEW.delegation_id IS DISTINCT FROM OLD.delegation_id OR NEW.effective_from <> OLD.effective_from OR NEW.effective_until IS DISTINCT FROM OLD.effective_until THEN
			RAISE EXCEPTION 'role assignment identity and attribution are immutable' USING ERRCODE = '23514';
		END IF;
	END IF;
	IF NEW.status <> 'active' THEN RETURN NEW; END IF;
	PERFORM pg_advisory_xact_lock(hashtext('membership_role_assignments'), hashtext(NEW.tenant_id::text));
	SELECT m.effective_from, m.effective_until, m.status, m.actor_id, a.status, m.membership_type, m.guest_expires_at INTO membership_from, membership_until, membership_status, membership_actor, actor_status, membership_kind, guest_expiry
	FROM tenant_memberships m JOIN actors a ON a.id = m.actor_id WHERE m.tenant_id = NEW.tenant_id AND m.id = NEW.membership_id FOR SHARE OF m, a;
	SELECT status INTO role_status FROM authorization_roles WHERE tenant_id = NEW.tenant_id AND id = NEW.role_id FOR SHARE;
	IF membership_status IS DISTINCT FROM 'active' OR actor_status IS DISTINCT FROM 'active' OR role_status IS DISTINCT FROM 'active' THEN RAISE EXCEPTION 'role assignment requires active membership, actor, and role' USING ERRCODE = '23514'; END IF;
	IF membership_kind = 'guest' AND (NEW.scope_type = 'tenant' OR NEW.effective_until IS NULL OR NEW.effective_until > guest_expiry) THEN RAISE EXCEPTION 'guest role assignment is not bounded' USING ERRCODE = '23514'; END IF;
	IF NEW.effective_from < now() - interval '2 seconds' OR NEW.effective_from < membership_from OR (membership_until IS NOT NULL AND (NEW.effective_until IS NULL OR NEW.effective_until > membership_until)) THEN RAISE EXCEPTION 'role assignment exceeds membership effective interval' USING ERRCODE = '23514'; END IF;
	IF NEW.scope_type <> 'tenant' AND NOT EXISTS (SELECT 1 FROM membership_organization_assignments a WHERE a.tenant_id = NEW.tenant_id AND a.membership_id = NEW.membership_id AND a.organization_kind = NEW.scope_type AND a.organization_id::text = NEW.scope_id AND a.status = 'active' AND a.effective_from <= NEW.effective_from AND (a.effective_until IS NULL OR (NEW.effective_until IS NOT NULL AND NEW.effective_until <= a.effective_until))) THEN RAISE EXCEPTION 'role assignment scope is outside target membership' USING ERRCODE = '23514'; END IF;
	IF NEW.performed_by_actor_id IS NOT NULL THEN
		SELECT m.status, a.status INTO performer_status, performer_actor_status FROM tenant_memberships m JOIN actors a ON a.id = m.actor_id WHERE m.tenant_id = NEW.tenant_id AND m.actor_id = NEW.performed_by_actor_id FOR SHARE OF m, a;
		IF performer_status IS DISTINCT FROM 'active' OR performer_actor_status IS DISTINCT FROM 'active' THEN RAISE EXCEPTION 'role assignment performer must be active' USING ERRCODE = '23514'; END IF;
		IF NEW.delegation_id IS NULL THEN
			IF NEW.granted_by_actor_id IS DISTINCT FROM NEW.performed_by_actor_id THEN RAISE EXCEPTION 'direct role assignment attribution mismatch' USING ERRCODE = '23514'; END IF;
		ELSE
			SELECT * INTO delegation FROM role_administration_delegations d WHERE d.tenant_id = NEW.tenant_id AND d.id = NEW.delegation_id AND d.delegator_actor_id = NEW.granted_by_actor_id AND d.status = 'active' AND d.effective_from <= now() AND d.effective_until > now() AND d.effective_from <= NEW.effective_from AND d.effective_until >= NEW.effective_until AND d.capabilities @> ARRAY['role.assign']::text[] AND (d.scope_type = 'tenant' OR (d.scope_type = NEW.scope_type AND d.scope_id = NEW.scope_id)) FOR SHARE;
			IF delegation.id IS NULL OR delegation.delegate_membership_id <> (SELECT id FROM tenant_memberships WHERE tenant_id = NEW.tenant_id AND actor_id = NEW.performed_by_actor_id) OR NOT (delegation.scope_type = 'tenant' OR (delegation.scope_type = NEW.scope_type AND delegation.scope_id = NEW.scope_id)) THEN RAISE EXCEPTION 'role assignment delegation is invalid' USING ERRCODE = '23514'; END IF;
		END IF;
	END IF;
	RETURN NEW;
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION revoke_delegated_role_assignments() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE affected_memberships uuid[];
BEGIN
	IF OLD.status = 'active' AND NEW.status = 'revoked' THEN
		WITH revoked AS (
			UPDATE membership_role_assignments SET status = 'revoked', version = version + 1
			WHERE tenant_id = NEW.tenant_id AND delegation_id = NEW.id AND status = 'active'
			RETURNING membership_id
		)
		SELECT array_agg(DISTINCT membership_id) INTO affected_memberships FROM revoked;
		IF affected_memberships IS NOT NULL THEN
			UPDATE tenant_memberships SET version = version + 1 WHERE tenant_id = NEW.tenant_id AND id = ANY(affected_memberships);
			UPDATE tenants SET authorization_version = authorization_version + 1 WHERE id = NEW.tenant_id;
		END IF;
	END IF;
	RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER role_delegation_revoke_role_assignments_trg AFTER UPDATE OF status ON role_administration_delegations FOR EACH ROW EXECUTE FUNCTION revoke_delegated_role_assignments();