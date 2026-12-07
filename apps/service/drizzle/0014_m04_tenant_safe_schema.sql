CREATE TABLE "object_definition_revisions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"object_id" uuid NOT NULL,
	"revision" integer NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"display_name" text NOT NULL,
	"singular_label" text NOT NULL,
	"plural_label" text NOT NULL,
	"description" text,
	"icon" text,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"schema_id" uuid NOT NULL,
	"schema_revision" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"published_at" timestamp with time zone,
	"retired_at" timestamp with time zone,
	"retention_until" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "object_definition_revisions_revision_positive_ck" CHECK ("object_definition_revisions"."revision" > 0 AND "object_definition_revisions"."schema_revision" > 0),
	CONSTRAINT "object_definition_revisions_status_ck" CHECK ("object_definition_revisions"."status" IN ('draft', 'published', 'deprecated', 'retired')),
	CONSTRAINT "object_definition_revisions_labels_nonempty_ck" CHECK (length(trim("object_definition_revisions"."display_name")) > 0 AND length(trim("object_definition_revisions"."singular_label")) > 0 AND length(trim("object_definition_revisions"."plural_label")) > 0),
	CONSTRAINT "object_definition_revisions_metadata_object_ck" CHECK (jsonb_typeof("object_definition_revisions"."metadata") = 'object'),
	CONSTRAINT "object_definition_revisions_publication_ck" CHECK (("object_definition_revisions"."status" IN ('published', 'deprecated', 'retired')) = ("object_definition_revisions"."published_at" IS NOT NULL)),
	CONSTRAINT "object_definition_revisions_retired_consistency_ck" CHECK (("object_definition_revisions"."status" = 'retired') = ("object_definition_revisions"."retired_at" IS NOT NULL)),
	CONSTRAINT "object_definition_revisions_retention_period_ck" CHECK ("object_definition_revisions"."retention_until" IS NULL OR "object_definition_revisions"."retention_until" >= "object_definition_revisions"."created_at"),
	CONSTRAINT "object_definition_revisions_version_positive_ck" CHECK ("object_definition_revisions"."version" > 0)
);
--> statement-breakpoint
CREATE TABLE "object_definitions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"namespace" text NOT NULL,
	"object_key" text NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"retired_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "object_definitions_namespace_nonempty_ck" CHECK (length(trim("object_definitions"."namespace")) > 0),
	CONSTRAINT "object_definitions_key_ck" CHECK ("object_definitions"."object_key" ~ '^[a-z][a-z0-9_]*$'),
	CONSTRAINT "object_definitions_status_ck" CHECK ("object_definitions"."status" IN ('draft', 'published', 'deprecated', 'retired')),
	CONSTRAINT "object_definitions_retired_consistency_ck" CHECK (("object_definitions"."status" = 'retired') = ("object_definitions"."retired_at" IS NOT NULL)),
	CONSTRAINT "object_definitions_version_positive_ck" CHECK ("object_definitions"."version" > 0)
);
--> statement-breakpoint
CREATE TABLE "object_record_relationships" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"relationship_id" uuid NOT NULL,
	"relationship_revision_id" uuid NOT NULL,
	"source_object_id" uuid NOT NULL,
	"source_record_id" uuid NOT NULL,
	"target_object_id" uuid NOT NULL,
	"target_record_id" uuid NOT NULL,
	"attributes" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"effective_from" timestamp with time zone DEFAULT now() NOT NULL,
	"effective_until" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"archived_at" timestamp with time zone,
	"retention_until" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "object_record_relationships_distinct_endpoints_ck" CHECK (("object_record_relationships"."source_object_id", "object_record_relationships"."source_record_id") <> ("object_record_relationships"."target_object_id", "object_record_relationships"."target_record_id")),
	CONSTRAINT "object_record_relationships_attributes_object_ck" CHECK (jsonb_typeof("object_record_relationships"."attributes") = 'object'),
	CONSTRAINT "object_record_relationships_effective_period_ck" CHECK ("object_record_relationships"."effective_until" IS NULL OR "object_record_relationships"."effective_until" >= "object_record_relationships"."effective_from"),
	CONSTRAINT "object_record_relationships_retention_period_ck" CHECK ("object_record_relationships"."retention_until" IS NULL OR "object_record_relationships"."retention_until" >= "object_record_relationships"."created_at"),
	CONSTRAINT "object_record_relationships_version_positive_ck" CHECK ("object_record_relationships"."version" > 0)
);
--> statement-breakpoint
CREATE TABLE "object_records" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"object_id" uuid NOT NULL,
	"object_revision_id" uuid NOT NULL,
	"schema_id" uuid NOT NULL,
	"schema_revision" integer NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"archived_at" timestamp with time zone,
	"retention_until" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "object_records_schema_revision_positive_ck" CHECK ("object_records"."schema_revision" > 0),
	CONSTRAINT "object_records_payload_object_ck" CHECK (jsonb_typeof("object_records"."payload") = 'object'),
	CONSTRAINT "object_records_retention_period_ck" CHECK ("object_records"."retention_until" IS NULL OR "object_records"."retention_until" >= "object_records"."created_at"),
	CONSTRAINT "object_records_version_positive_ck" CHECK ("object_records"."version" > 0)
);
--> statement-breakpoint
CREATE TABLE "relationship_definition_revisions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"relationship_id" uuid NOT NULL,
	"revision" integer NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"cardinality" text NOT NULL,
	"optionality" text DEFAULT 'optional' NOT NULL,
	"label" text NOT NULL,
	"delete_policy" text DEFAULT 'restrict' NOT NULL,
	"has_relationship_record" boolean DEFAULT false NOT NULL,
	"schema_id" uuid,
	"schema_revision" integer,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"published_at" timestamp with time zone,
	"retired_at" timestamp with time zone,
	"retention_until" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "relationship_definition_revisions_revision_positive_ck" CHECK ("relationship_definition_revisions"."revision" > 0),
	CONSTRAINT "relationship_definition_revisions_status_ck" CHECK ("relationship_definition_revisions"."status" IN ('draft', 'published', 'deprecated', 'retired')),
	CONSTRAINT "relationship_definition_revisions_cardinality_ck" CHECK ("relationship_definition_revisions"."cardinality" IN ('one_to_one', 'one_to_many', 'many_to_many')),
	CONSTRAINT "relationship_definition_revisions_optionality_ck" CHECK ("relationship_definition_revisions"."optionality" IN ('optional', 'required')),
	CONSTRAINT "relationship_definition_revisions_delete_policy_ck" CHECK ("relationship_definition_revisions"."delete_policy" IN ('restrict', 'unlink', 'archive')),
	CONSTRAINT "relationship_definition_revisions_label_nonempty_ck" CHECK (length(trim("relationship_definition_revisions"."label")) > 0),
	CONSTRAINT "relationship_definition_revisions_schema_pair_ck" CHECK (("relationship_definition_revisions"."schema_id" IS NULL) = ("relationship_definition_revisions"."schema_revision" IS NULL) AND ("relationship_definition_revisions"."has_relationship_record" = ("relationship_definition_revisions"."schema_id" IS NOT NULL)) AND ("relationship_definition_revisions"."schema_revision" IS NULL OR "relationship_definition_revisions"."schema_revision" > 0)),
	CONSTRAINT "relationship_definition_revisions_metadata_object_ck" CHECK (jsonb_typeof("relationship_definition_revisions"."metadata") = 'object'),
	CONSTRAINT "relationship_definition_revisions_publication_ck" CHECK (("relationship_definition_revisions"."status" IN ('published', 'deprecated', 'retired')) = ("relationship_definition_revisions"."published_at" IS NOT NULL)),
	CONSTRAINT "relationship_definition_revisions_retired_consistency_ck" CHECK (("relationship_definition_revisions"."status" = 'retired') = ("relationship_definition_revisions"."retired_at" IS NOT NULL)),
	CONSTRAINT "relationship_definition_revisions_retention_period_ck" CHECK ("relationship_definition_revisions"."retention_until" IS NULL OR "relationship_definition_revisions"."retention_until" >= "relationship_definition_revisions"."created_at"),
	CONSTRAINT "relationship_definition_revisions_version_positive_ck" CHECK ("relationship_definition_revisions"."version" > 0)
);
--> statement-breakpoint
CREATE TABLE "relationship_definitions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"namespace" text NOT NULL,
	"relationship_key" text NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"retired_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "relationship_definitions_namespace_nonempty_ck" CHECK (length(trim("relationship_definitions"."namespace")) > 0),
	CONSTRAINT "relationship_definitions_key_ck" CHECK ("relationship_definitions"."relationship_key" ~ '^[a-z][a-z0-9_]*$'),
	CONSTRAINT "relationship_definitions_status_ck" CHECK ("relationship_definitions"."status" IN ('draft', 'published', 'deprecated', 'retired')),
	CONSTRAINT "relationship_definitions_retired_consistency_ck" CHECK (("relationship_definitions"."status" = 'retired') = ("relationship_definitions"."retired_at" IS NOT NULL)),
	CONSTRAINT "relationship_definitions_version_positive_ck" CHECK ("relationship_definitions"."version" > 0)
);
--> statement-breakpoint
CREATE TABLE "relationship_revision_targets" (
	"tenant_id" uuid NOT NULL,
	"relationship_id" uuid NOT NULL,
	"relationship_revision_id" uuid NOT NULL,
	"source_object_id" uuid NOT NULL,
	"target_object_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "object_definition_revisions_tenant_id_id_uq" ON "object_definition_revisions" USING btree ("tenant_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "object_definition_revisions_tenant_object_revision_uq" ON "object_definition_revisions" USING btree ("tenant_id","object_id","revision");--> statement-breakpoint
CREATE UNIQUE INDEX "object_definition_revisions_exact_pin_uq" ON "object_definition_revisions" USING btree ("tenant_id","object_id","id","schema_id","schema_revision");--> statement-breakpoint
CREATE UNIQUE INDEX "object_definitions_tenant_id_id_uq" ON "object_definitions" USING btree ("tenant_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "object_definitions_tenant_namespace_key_uq" ON "object_definitions" USING btree ("tenant_id","namespace","object_key");--> statement-breakpoint
CREATE UNIQUE INDEX "object_record_relationships_tenant_id_id_uq" ON "object_record_relationships" USING btree ("tenant_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "object_record_relationships_endpoint_pair_uq" ON "object_record_relationships" USING btree ("tenant_id","relationship_revision_id","source_object_id","source_record_id","target_object_id","target_record_id");--> statement-breakpoint
CREATE INDEX "object_record_relationships_source_idx" ON "object_record_relationships" USING btree ("tenant_id","relationship_revision_id","source_object_id","source_record_id");--> statement-breakpoint
CREATE INDEX "object_record_relationships_target_idx" ON "object_record_relationships" USING btree ("tenant_id","relationship_revision_id","target_object_id","target_record_id");--> statement-breakpoint
CREATE UNIQUE INDEX "object_records_tenant_object_id_uq" ON "object_records" USING btree ("tenant_id","object_id","id");--> statement-breakpoint
CREATE INDEX "object_records_tenant_object_updated_idx" ON "object_records" USING btree ("tenant_id","object_id","updated_at","id");--> statement-breakpoint
CREATE INDEX "object_records_tenant_revision_idx" ON "object_records" USING btree ("tenant_id","object_id","object_revision_id");--> statement-breakpoint
CREATE UNIQUE INDEX "relationship_definition_revisions_tenant_id_id_uq" ON "relationship_definition_revisions" USING btree ("tenant_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "relationship_definition_revisions_tenant_definition_revision_uq" ON "relationship_definition_revisions" USING btree ("tenant_id","relationship_id","revision");--> statement-breakpoint
CREATE UNIQUE INDEX "relationship_definition_revisions_tenant_definition_id_uq" ON "relationship_definition_revisions" USING btree ("tenant_id","relationship_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "relationship_definitions_tenant_id_id_uq" ON "relationship_definitions" USING btree ("tenant_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "relationship_definitions_tenant_namespace_key_uq" ON "relationship_definitions" USING btree ("tenant_id","namespace","relationship_key");--> statement-breakpoint
CREATE UNIQUE INDEX "relationship_revision_targets_pair_uq" ON "relationship_revision_targets" USING btree ("tenant_id","relationship_id","relationship_revision_id","source_object_id","target_object_id");
--> statement-breakpoint
ALTER TABLE "object_definition_revisions" ADD CONSTRAINT "object_definition_revisions_object_fk" FOREIGN KEY ("tenant_id","object_id") REFERENCES "public"."object_definitions"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "object_definitions" ADD CONSTRAINT "object_definitions_tenant_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "object_record_relationships" ADD CONSTRAINT "object_record_relationships_declared_pair_fk" FOREIGN KEY ("tenant_id","relationship_id","relationship_revision_id","source_object_id","target_object_id") REFERENCES "public"."relationship_revision_targets"("tenant_id","relationship_id","relationship_revision_id","source_object_id","target_object_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "object_record_relationships" ADD CONSTRAINT "object_record_relationships_source_record_fk" FOREIGN KEY ("tenant_id","source_object_id","source_record_id") REFERENCES "public"."object_records"("tenant_id","object_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "object_record_relationships" ADD CONSTRAINT "object_record_relationships_target_record_fk" FOREIGN KEY ("tenant_id","target_object_id","target_record_id") REFERENCES "public"."object_records"("tenant_id","object_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "object_records" ADD CONSTRAINT "object_records_exact_revision_pin_fk" FOREIGN KEY ("tenant_id","object_id","object_revision_id","schema_id","schema_revision") REFERENCES "public"."object_definition_revisions"("tenant_id","object_id","id","schema_id","schema_revision") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "relationship_definition_revisions" ADD CONSTRAINT "relationship_definition_revisions_definition_fk" FOREIGN KEY ("tenant_id","relationship_id") REFERENCES "public"."relationship_definitions"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "relationship_definitions" ADD CONSTRAINT "relationship_definitions_tenant_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "relationship_revision_targets" ADD CONSTRAINT "relationship_revision_targets_revision_fk" FOREIGN KEY ("tenant_id","relationship_id","relationship_revision_id") REFERENCES "public"."relationship_definition_revisions"("tenant_id","relationship_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "relationship_revision_targets" ADD CONSTRAINT "relationship_revision_targets_source_object_fk" FOREIGN KEY ("tenant_id","source_object_id") REFERENCES "public"."object_definitions"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "relationship_revision_targets" ADD CONSTRAINT "relationship_revision_targets_target_object_fk" FOREIGN KEY ("tenant_id","target_object_id") REFERENCES "public"."object_definitions"("tenant_id","id") ON DELETE no action ON UPDATE no action;