ALTER TABLE "audit_events" DROP CONSTRAINT "audit_events_json_shapes_ck";--> statement-breakpoint
ALTER TABLE "audit_events" ADD CONSTRAINT "audit_events_json_shapes_ck" CHECK (
      CASE
        WHEN jsonb_typeof("audit_events"."definition_versions") = 'array'
          AND jsonb_typeof("audit_events"."changes") = 'array'
          AND jsonb_typeof("audit_events"."details") = 'object'
        THEN jsonb_array_length("audit_events"."definition_versions") <= 32
          AND jsonb_array_length("audit_events"."changes") <= 100
        ELSE false
      END
    );