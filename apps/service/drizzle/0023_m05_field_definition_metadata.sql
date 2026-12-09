ALTER TABLE "schema_field_definitions"
	ADD COLUMN "definition_metadata" jsonb DEFAULT '{}'::jsonb NOT NULL;
--> statement-breakpoint
ALTER TABLE "schema_field_definitions"
	ADD CONSTRAINT "schema_field_definitions_definition_metadata_object_ck"
	CHECK (jsonb_typeof("definition_metadata") = 'object');
