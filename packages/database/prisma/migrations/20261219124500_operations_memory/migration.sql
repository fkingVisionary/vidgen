-- No backfill of customer preferences or historical creative material.
ALTER TABLE "studio_members"
    ADD COLUMN "creative_memory" JSONB,
    ADD COLUMN "memory_version" INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN "updates_seen_at" TIMESTAMPTZ(3);
ALTER TABLE "billing_orders" ADD COLUMN "satisfaction" JSONB;
ALTER TABLE "order_productions" ADD COLUMN "recovery_count" INTEGER NOT NULL DEFAULT 0;

CREATE TABLE "studio_safety_events" (
    "id" UUID NOT NULL PRIMARY KEY,
    "reason" TEXT NOT NULL CHECK ("reason" IN ('EMERGENCY','OVERRUN','SPIKE','BURST')),
    "order_id" UUID, "actor_id" UUID,
    "observed_micros" BIGINT, "limit_micros" BIGINT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolved_by" UUID, "resolved_at" TIMESTAMPTZ(3),
    CONSTRAINT "safety_event_resolved" CHECK (("resolved_by" IS NULL) = ("resolved_at" IS NULL))
);
CREATE INDEX "studio_safety_events_created_at_idx" ON "studio_safety_events"("created_at");
ALTER TABLE "studio_binding" ADD COLUMN "safety_stop_id" UUID,
    ADD CONSTRAINT "safety_stop_closed" CHECK ("safety_stop_id" IS NULL OR ("intake_closed" AND "production_paused"));
CREATE INDEX "order_spend_comparison_idx" ON "order_spend"("service", "operation", "model", "stage", "created_at");
