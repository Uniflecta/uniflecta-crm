CREATE TABLE "schema_definitions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"namespace" text NOT NULL,
	"schema_key" text NOT NULL,
	"lifecycle_status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"retired_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "schema_definitions_namespace_nonempty_ck" CHECK (length(trim("namespace")) > 0),
	CONSTRAINT "schema_definitions_key_ck" CHECK ("schema_key" ~ '^[a-z][a-z0-9_]*$'),
	CONSTRAINT "schema_definitions_lifecycle_ck" CHECK ("lifecycle_status" IN ('active', 'deprecated', 'retired')),
	CONSTRAINT "schema_definitions_retired_consistency_ck" CHECK (("lifecycle_status" = 'retired') = ("retired_at" IS NOT NULL)),
	CONSTRAINT "schema_definitions_version_positive_ck" CHECK ("version" > 0)
);
--> statement-breakpoint
CREATE TABLE "schema_definition_revisions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"schema_id" uuid NOT NULL,
	"revision" integer NOT NULL,
	"lifecycle_status" text DEFAULT 'draft' NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"published_at" timestamp with time zone,
	"retired_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "schema_definition_revisions_revision_positive_ck" CHECK ("revision" > 0),
	CONSTRAINT "schema_definition_revisions_lifecycle_ck" CHECK ("lifecycle_status" IN ('draft', 'published', 'deprecated', 'retired')),
	CONSTRAINT "schema_definition_revisions_metadata_object_ck" CHECK (jsonb_typeof("metadata") = 'object'),
	CONSTRAINT "schema_definition_revisions_publication_ck" CHECK (("lifecycle_status" IN ('published', 'deprecated', 'retired')) = ("published_at" IS NOT NULL)),
	CONSTRAINT "schema_definition_revisions_retired_consistency_ck" CHECK (("lifecycle_status" = 'retired') = ("retired_at" IS NOT NULL)),
	CONSTRAINT "schema_definition_revisions_version_positive_ck" CHECK ("version" > 0)
);
--> statement-breakpoint
CREATE TABLE "schema_field_identities" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"schema_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "schema_field_definitions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"schema_id" uuid NOT NULL,
	"schema_revision" integer NOT NULL,
	"field_id" uuid NOT NULL,
	"field_key" text NOT NULL,
	"type_key" text NOT NULL,
	"lifecycle_status" text DEFAULT 'active' NOT NULL,
	"type_configuration" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "schema_field_definitions_revision_positive_ck" CHECK ("schema_revision" > 0),
	CONSTRAINT "schema_field_definitions_key_ck" CHECK ("field_key" ~ '^[a-z][a-z0-9_]*$'),
	CONSTRAINT "schema_field_definitions_type_key_ck" CHECK ("type_key" ~ '^[a-z][a-z0-9._-]*$'),
	CONSTRAINT "schema_field_definitions_lifecycle_ck" CHECK ("lifecycle_status" IN ('active', 'deprecated', 'retired')),
	CONSTRAINT "schema_field_definitions_type_configuration_object_ck" CHECK (jsonb_typeof("type_configuration") = 'object')
);
--> statement-breakpoint
CREATE TABLE "schema_field_localizations" (
	"tenant_id" uuid NOT NULL,
	"schema_id" uuid NOT NULL,
	"schema_revision" integer NOT NULL,
	"field_id" uuid NOT NULL,
	"locale" text NOT NULL,
	"label" text NOT NULL,
	"description" text,
	"help_text" text,
	"display_format" jsonb DEFAULT '{}'::jsonb NOT NULL,
	CONSTRAINT "schema_field_localizations_revision_positive_ck" CHECK ("schema_revision" > 0),
	CONSTRAINT "schema_field_localizations_locale_nonempty_ck" CHECK (length(trim("locale")) > 0),
	CONSTRAINT "schema_field_localizations_label_nonempty_ck" CHECK (length(trim("label")) > 0),
	CONSTRAINT "schema_field_localizations_display_format_object_ck" CHECK (jsonb_typeof("display_format") = 'object')
);
--> statement-breakpoint
CREATE TABLE "schema_field_constraints" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"schema_id" uuid NOT NULL,
	"schema_revision" integer NOT NULL,
	"field_id" uuid NOT NULL,
	"constraint_key" text NOT NULL,
	"constraint_kind" text NOT NULL,
	"configuration" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "schema_field_constraints_revision_positive_ck" CHECK ("schema_revision" > 0),
	CONSTRAINT "schema_field_constraints_key_ck" CHECK ("constraint_key" ~ '^[a-z][a-z0-9_]*$'),
	CONSTRAINT "schema_field_constraints_kind_ck" CHECK ("constraint_kind" ~ '^[a-z][a-z0-9._-]*$'),
	CONSTRAINT "schema_field_constraints_configuration_object_ck" CHECK (jsonb_typeof("configuration") = 'object')
);
--> statement-breakpoint
CREATE TABLE "schema_field_expression_references" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"schema_id" uuid NOT NULL,
	"schema_revision" integer NOT NULL,
	"field_id" uuid NOT NULL,
	"expression_id" uuid NOT NULL,
	"expression_revision" integer NOT NULL,
	"reference_role" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "schema_field_expression_references_revision_positive_ck" CHECK ("schema_revision" > 0 AND "expression_revision" > 0),
	CONSTRAINT "schema_field_expression_references_role_ck" CHECK ("reference_role" ~ '^[a-z][a-z0-9._-]*$')
);
--> statement-breakpoint
CREATE UNIQUE INDEX "schema_definitions_tenant_id_id_uq" ON "schema_definitions" USING btree ("tenant_id", "id");--> statement-breakpoint
CREATE UNIQUE INDEX "schema_definitions_tenant_namespace_key_uq" ON "schema_definitions" USING btree ("tenant_id", "namespace", "schema_key");--> statement-breakpoint
CREATE UNIQUE INDEX "schema_definition_revisions_tenant_id_id_uq" ON "schema_definition_revisions" USING btree ("tenant_id", "id");--> statement-breakpoint
CREATE UNIQUE INDEX "schema_definition_revisions_tenant_schema_revision_uq" ON "schema_definition_revisions" USING btree ("tenant_id", "schema_id", "revision");--> statement-breakpoint
CREATE UNIQUE INDEX "schema_definition_revisions_exact_pin_uq" ON "schema_definition_revisions" USING btree ("tenant_id", "schema_id", "id", "revision");--> statement-breakpoint
CREATE UNIQUE INDEX "schema_field_identities_tenant_schema_id_uq" ON "schema_field_identities" USING btree ("tenant_id", "schema_id", "id");--> statement-breakpoint
CREATE UNIQUE INDEX "schema_field_definitions_tenant_revision_field_uq" ON "schema_field_definitions" USING btree ("tenant_id", "schema_id", "schema_revision", "field_id");--> statement-breakpoint
CREATE UNIQUE INDEX "schema_field_definitions_tenant_revision_key_uq" ON "schema_field_definitions" USING btree ("tenant_id", "schema_id", "schema_revision", "field_key");--> statement-breakpoint
CREATE UNIQUE INDEX "schema_field_definitions_tenant_revision_field_row_uq" ON "schema_field_definitions" USING btree ("tenant_id", "schema_id", "schema_revision", "field_id", "id");--> statement-breakpoint
CREATE UNIQUE INDEX "schema_field_localizations_tenant_revision_locale_uq" ON "schema_field_localizations" USING btree ("tenant_id", "schema_id", "schema_revision", "field_id", "locale");--> statement-breakpoint
CREATE UNIQUE INDEX "schema_field_constraints_tenant_field_key_uq" ON "schema_field_constraints" USING btree ("tenant_id", "schema_id", "schema_revision", "field_id", "constraint_key");--> statement-breakpoint
CREATE UNIQUE INDEX "schema_field_expression_references_tenant_field_expression_role_uq" ON "schema_field_expression_references" USING btree ("tenant_id", "schema_id", "schema_revision", "field_id", "expression_id", "expression_revision", "reference_role");--> statement-breakpoint
ALTER TABLE "schema_definitions" ADD CONSTRAINT "schema_definitions_tenant_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;--> statement-breakpoint
ALTER TABLE "schema_definition_revisions" ADD CONSTRAINT "schema_definition_revisions_schema_fk" FOREIGN KEY ("tenant_id", "schema_id") REFERENCES "public"."schema_definitions"("tenant_id", "id") ON DELETE NO ACTION ON UPDATE NO ACTION;--> statement-breakpoint
ALTER TABLE "schema_field_identities" ADD CONSTRAINT "schema_field_identities_schema_fk" FOREIGN KEY ("tenant_id", "schema_id") REFERENCES "public"."schema_definitions"("tenant_id", "id") ON DELETE NO ACTION ON UPDATE NO ACTION;--> statement-breakpoint
ALTER TABLE "schema_field_definitions" ADD CONSTRAINT "schema_field_definitions_revision_fk" FOREIGN KEY ("tenant_id", "schema_id", "schema_revision") REFERENCES "public"."schema_definition_revisions"("tenant_id", "schema_id", "revision") ON DELETE NO ACTION ON UPDATE NO ACTION;--> statement-breakpoint
ALTER TABLE "schema_field_definitions" ADD CONSTRAINT "schema_field_definitions_identity_fk" FOREIGN KEY ("tenant_id", "schema_id", "field_id") REFERENCES "public"."schema_field_identities"("tenant_id", "schema_id", "id") ON DELETE NO ACTION ON UPDATE NO ACTION;--> statement-breakpoint
ALTER TABLE "schema_field_localizations" ADD CONSTRAINT "schema_field_localizations_field_fk" FOREIGN KEY ("tenant_id", "schema_id", "schema_revision", "field_id") REFERENCES "public"."schema_field_definitions"("tenant_id", "schema_id", "schema_revision", "field_id") ON DELETE NO ACTION ON UPDATE NO ACTION;--> statement-breakpoint
ALTER TABLE "schema_field_constraints" ADD CONSTRAINT "schema_field_constraints_field_fk" FOREIGN KEY ("tenant_id", "schema_id", "schema_revision", "field_id") REFERENCES "public"."schema_field_definitions"("tenant_id", "schema_id", "schema_revision", "field_id") ON DELETE NO ACTION ON UPDATE NO ACTION;--> statement-breakpoint
ALTER TABLE "schema_field_expression_references" ADD CONSTRAINT "schema_field_expression_references_field_fk" FOREIGN KEY ("tenant_id", "schema_id", "schema_revision", "field_id") REFERENCES "public"."schema_field_definitions"("tenant_id", "schema_id", "schema_revision", "field_id") ON DELETE NO ACTION ON UPDATE NO ACTION;--> statement-breakpoint
CREATE FUNCTION prevent_schema_identity_rewrite() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
	IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id OR NEW.namespace IS DISTINCT FROM OLD.namespace OR
		NEW.schema_key IS DISTINCT FROM OLD.schema_key OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
		RAISE EXCEPTION 'schema identity is immutable' USING ERRCODE = '23514';
	END IF;
	IF NEW.lifecycle_status IS DISTINCT FROM OLD.lifecycle_status AND NOT (
		(OLD.lifecycle_status = 'active' AND NEW.lifecycle_status IN ('deprecated', 'retired')) OR
		(OLD.lifecycle_status = 'deprecated' AND NEW.lifecycle_status = 'retired')
	) THEN
		RAISE EXCEPTION 'schema lifecycle transition is not permitted' USING ERRCODE = '23514';
	END IF;
	IF NEW.retired_at IS DISTINCT FROM OLD.retired_at AND NEW.lifecycle_status <> 'retired' THEN
		RAISE EXCEPTION 'schema retirement timestamp is immutable outside retirement' USING ERRCODE = '23514';
	END IF;
	RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER schema_definitions_identity_guard_trg BEFORE UPDATE ON "schema_definitions" FOR EACH ROW EXECUTE FUNCTION prevent_schema_identity_rewrite();--> statement-breakpoint
CREATE FUNCTION enforce_schema_revision_sequence() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE expected_revision integer;
BEGIN
	PERFORM 1 FROM schema_definitions WHERE tenant_id = NEW.tenant_id AND id = NEW.schema_id FOR UPDATE;
	IF NOT FOUND THEN RETURN NEW; END IF;
	SELECT COALESCE(max(revision), 0) + 1 INTO expected_revision
	FROM schema_definition_revisions WHERE tenant_id = NEW.tenant_id AND schema_id = NEW.schema_id;
	IF NEW.revision > expected_revision OR (NEW.revision < expected_revision AND NOT EXISTS (
		SELECT 1 FROM schema_definition_revisions
		WHERE tenant_id = NEW.tenant_id AND schema_id = NEW.schema_id AND revision = NEW.revision
	)) THEN
		RAISE EXCEPTION 'schema revision must be the next sequence value' USING ERRCODE = '23514';
	END IF;
	RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER schema_definition_revisions_sequence_trg BEFORE INSERT ON "schema_definition_revisions" FOR EACH ROW EXECUTE FUNCTION enforce_schema_revision_sequence();--> statement-breakpoint
CREATE FUNCTION prevent_published_schema_revision_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
	IF TG_OP = 'DELETE' THEN
		IF OLD.lifecycle_status <> 'draft' THEN
			RAISE EXCEPTION 'published schema revision cannot be deleted' USING ERRCODE = '23514';
		END IF;
		RETURN OLD;
	END IF;
	IF OLD.lifecycle_status <> 'draft' AND (
		NEW.tenant_id IS DISTINCT FROM OLD.tenant_id OR NEW.schema_id IS DISTINCT FROM OLD.schema_id OR
		NEW.revision IS DISTINCT FROM OLD.revision OR NEW.metadata IS DISTINCT FROM OLD.metadata OR
		NEW.created_at IS DISTINCT FROM OLD.created_at OR NEW.version IS DISTINCT FROM OLD.version OR
		NEW.published_at IS DISTINCT FROM OLD.published_at OR
		NOT ((OLD.lifecycle_status = 'published' AND NEW.lifecycle_status IN ('deprecated', 'retired')) OR
			(OLD.lifecycle_status = 'deprecated' AND NEW.lifecycle_status = 'retired'))
	) THEN
		RAISE EXCEPTION 'published schema revision is immutable' USING ERRCODE = '23514';
	END IF;
	RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER schema_definition_revisions_immutable_trg BEFORE UPDATE OR DELETE ON "schema_definition_revisions" FOR EACH ROW EXECUTE FUNCTION prevent_published_schema_revision_mutation();--> statement-breakpoint
CREATE FUNCTION prevent_schema_field_identity_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
	RAISE EXCEPTION 'schema field identity cannot be changed or deleted' USING ERRCODE = '23514';
END $$;--> statement-breakpoint
CREATE TRIGGER schema_field_identities_immutable_trg BEFORE UPDATE OR DELETE ON "schema_field_identities" FOR EACH ROW EXECUTE FUNCTION prevent_schema_field_identity_mutation();--> statement-breakpoint
CREATE FUNCTION prevent_published_schema_field_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE revision_status text;
BEGIN
	IF TG_OP <> 'INSERT' THEN
		SELECT lifecycle_status INTO revision_status FROM schema_definition_revisions
		WHERE tenant_id = OLD.tenant_id AND schema_id = OLD.schema_id AND revision = OLD.schema_revision FOR UPDATE;
		IF NOT FOUND THEN RETURN OLD; END IF;
		IF revision_status IS DISTINCT FROM 'draft' THEN
			RAISE EXCEPTION 'published schema field content is immutable' USING ERRCODE = '23514';
		END IF;
	END IF;
	IF TG_OP <> 'DELETE' THEN
		SELECT lifecycle_status INTO revision_status FROM schema_definition_revisions
		WHERE tenant_id = NEW.tenant_id AND schema_id = NEW.schema_id AND revision = NEW.schema_revision FOR UPDATE;
		IF NOT FOUND THEN RETURN NEW; END IF;
		IF revision_status IS DISTINCT FROM 'draft' THEN
			RAISE EXCEPTION 'published schema field content is immutable' USING ERRCODE = '23514';
		END IF;
	END IF;
	IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
	RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER schema_field_definitions_immutable_trg BEFORE INSERT OR UPDATE OR DELETE ON "schema_field_definitions" FOR EACH ROW EXECUTE FUNCTION prevent_published_schema_field_mutation();--> statement-breakpoint
CREATE TRIGGER schema_field_localizations_immutable_trg BEFORE INSERT OR UPDATE OR DELETE ON "schema_field_localizations" FOR EACH ROW EXECUTE FUNCTION prevent_published_schema_field_mutation();--> statement-breakpoint
CREATE TRIGGER schema_field_constraints_immutable_trg BEFORE INSERT OR UPDATE OR DELETE ON "schema_field_constraints" FOR EACH ROW EXECUTE FUNCTION prevent_published_schema_field_mutation();--> statement-breakpoint
CREATE TRIGGER schema_field_expressions_immutable_trg BEFORE INSERT OR UPDATE OR DELETE ON "schema_field_expression_references" FOR EACH ROW EXECUTE FUNCTION prevent_published_schema_field_mutation();