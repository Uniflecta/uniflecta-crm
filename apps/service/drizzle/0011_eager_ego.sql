CREATE TABLE "audit_events" (
	"event_id" uuid PRIMARY KEY NOT NULL,
	"schema_version" integer NOT NULL,
	"event_type" text NOT NULL,
	"category" text NOT NULL,
	"operation" text NOT NULL,
	"scope_kind" text NOT NULL,
	"tenant_id" uuid,
	"subject_type" text NOT NULL,
	"subject_id" text NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"recorded_at" timestamp with time zone DEFAULT now() NOT NULL,
	"effective_at" timestamp with time zone,
	"actor_kind" text NOT NULL,
	"actor_id" text,
	"execution_kind" text NOT NULL,
	"execution_id" text,
	"delegated_by_actor_id" text,
	"source_kind" text NOT NULL,
	"outcome_status" text NOT NULL,
	"reason_code" text,
	"definition_versions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"causation_id" uuid,
	"correlation_id" uuid,
	"request_id" text,
	"changes" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"details" jsonb DEFAULT '{}'::jsonb NOT NULL,
	CONSTRAINT "audit_events_schema_version_ck" CHECK ("audit_events"."schema_version" > 0),
	CONSTRAINT "audit_events_event_type_ck" CHECK (length("audit_events"."event_type") <= 128 AND "audit_events"."event_type" ~ '^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$'),
	CONSTRAINT "audit_events_category_ck" CHECK ("audit_events"."category" IN ('record', 'relationship', 'lifecycle', 'identity', 'authorization', 'administration', 'configuration', 'integration', 'bulk', 'workflow', 'approval', 'rule', 'audit_access', 'security')),
	CONSTRAINT "audit_events_operation_ck" CHECK (length("audit_events"."operation") BETWEEN 1 AND 128 AND "audit_events"."operation" ~ '^[a-z][a-z0-9_]*$'),
	CONSTRAINT "audit_events_scope_ck" CHECK (
      (("audit_events"."scope_kind" = 'tenant') AND "audit_events"."tenant_id" IS NOT NULL)
      OR (("audit_events"."scope_kind" = 'platform') AND "audit_events"."tenant_id" IS NULL)
    ),
	CONSTRAINT "audit_events_subject_bounds_ck" CHECK (
      length("audit_events"."subject_type") BETWEEN 1 AND 128
      AND length("audit_events"."subject_id") BETWEEN 1 AND 256
    ),
	CONSTRAINT "audit_events_actor_ck" CHECK (
      "audit_events"."actor_kind" IN ('user', 'service', 'external', 'anonymous')
      AND (("audit_events"."actor_kind" = 'anonymous') = ("audit_events"."actor_id" IS NULL))
      AND ("audit_events"."actor_id" IS NULL OR length("audit_events"."actor_id") BETWEEN 1 AND 256)
    ),
	CONSTRAINT "audit_events_execution_ck" CHECK (
      "audit_events"."execution_kind" IN ('interactive', 'delegated', 'service', 'external', 'system')
      AND ("audit_events"."execution_id" IS NULL OR length("audit_events"."execution_id") BETWEEN 1 AND 256)
      AND ("audit_events"."delegated_by_actor_id" IS NULL OR length("audit_events"."delegated_by_actor_id") BETWEEN 1 AND 256)
    ),
	CONSTRAINT "audit_events_source_kind_ck" CHECK ("audit_events"."source_kind" IN ('web', 'api', 'import', 'integration', 'workflow', 'admin', 'system')),
	CONSTRAINT "audit_events_outcome_ck" CHECK ("audit_events"."outcome_status" IN ('success', 'failure', 'denied')),
	CONSTRAINT "audit_events_reason_code_ck" CHECK ("audit_events"."reason_code" IS NULL OR ("audit_events"."reason_code" ~ '^[a-z][a-z0-9_.-]*$' AND length("audit_events"."reason_code") <= 96)),
	CONSTRAINT "audit_events_request_id_ck" CHECK ("audit_events"."request_id" IS NULL OR length("audit_events"."request_id") <= 128),
	CONSTRAINT "audit_events_json_shapes_ck" CHECK (
      jsonb_typeof("audit_events"."definition_versions") = 'array'
      AND jsonb_array_length("audit_events"."definition_versions") <= 32
      AND jsonb_typeof("audit_events"."changes") = 'array'
      AND jsonb_array_length("audit_events"."changes") <= 100
      AND jsonb_typeof("audit_events"."details") = 'object'
    ),
	CONSTRAINT "audit_events_payload_size_ck" CHECK (octet_length(jsonb_build_object(
      'schemaVersion', "audit_events"."schema_version", 'eventId', "audit_events"."event_id",
      'eventType', "audit_events"."event_type", 'category', "audit_events"."category",
      'operation', "audit_events"."operation", 'scopeKind', "audit_events"."scope_kind",
      'tenantId', "audit_events"."tenant_id", 'subjectType', "audit_events"."subject_type",
      'subjectId', "audit_events"."subject_id", 'occurredAt', "audit_events"."occurred_at",
      'recordedAt', "audit_events"."recorded_at", 'effectiveAt', "audit_events"."effective_at",
      'actorKind', "audit_events"."actor_kind", 'actorId', "audit_events"."actor_id",
      'executionKind', "audit_events"."execution_kind", 'executionId', "audit_events"."execution_id",
      'delegatedByActorId', "audit_events"."delegated_by_actor_id", 'sourceKind', "audit_events"."source_kind",
      'outcomeStatus', "audit_events"."outcome_status", 'reasonCode', "audit_events"."reason_code",
      'definitionVersions', "audit_events"."definition_versions", 'causationId', "audit_events"."causation_id",
      'correlationId', "audit_events"."correlation_id", 'requestId', "audit_events"."request_id",
      'changes', "audit_events"."changes", 'details', "audit_events"."details"
    )::text) <= 32768)
);
--> statement-breakpoint
ALTER TABLE "audit_events" ADD CONSTRAINT "audit_events_tenant_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "audit_events_tenant_recorded_idx" ON "audit_events" USING btree ("tenant_id","recorded_at","event_id");--> statement-breakpoint
CREATE INDEX "audit_events_tenant_category_recorded_idx" ON "audit_events" USING btree ("tenant_id","category","recorded_at","event_id");--> statement-breakpoint
CREATE INDEX "audit_events_tenant_subject_recorded_idx" ON "audit_events" USING btree ("tenant_id","subject_type","subject_id","recorded_at","event_id");--> statement-breakpoint
CREATE INDEX "audit_events_tenant_actor_recorded_idx" ON "audit_events" USING btree ("tenant_id","actor_kind","actor_id","recorded_at","event_id");--> statement-breakpoint
CREATE INDEX "audit_events_tenant_correlation_idx" ON "audit_events" USING btree ("tenant_id","correlation_id");
--> statement-breakpoint
CREATE FUNCTION "m15_reject_audit_event_mutation"() RETURNS trigger AS $$
BEGIN
	RAISE EXCEPTION 'audit_events is append-only; % is not permitted', TG_OP
		USING ERRCODE = '55000';
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER "audit_events_append_only_row_trg"
	BEFORE UPDATE OR DELETE ON "audit_events"
	FOR EACH ROW EXECUTE FUNCTION "m15_reject_audit_event_mutation"();
--> statement-breakpoint
CREATE TRIGGER "audit_events_append_only_truncate_trg"
	BEFORE TRUNCATE ON "audit_events"
	FOR EACH STATEMENT EXECUTE FUNCTION "m15_reject_audit_event_mutation"();