ALTER TABLE "studio_members"
  ADD COLUMN "orders_blocked" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "protection_version" INTEGER NOT NULL DEFAULT 0;

CREATE TABLE "studio_series" (
  "id" UUID NOT NULL PRIMARY KEY,
  "member_id" UUID NOT NULL REFERENCES "studio_members"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "profile" JSONB NOT NULL,
  "paused" BOOLEAN NOT NULL DEFAULT false,
  "version" INTEGER NOT NULL DEFAULT 1,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "studio_series_member_id_created_at_idx" ON "studio_series"("member_id","created_at");

CREATE TABLE "studio_series_slots" (
  "id" UUID NOT NULL PRIMARY KEY,
  "series_id" UUID NOT NULL REFERENCES "studio_series"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "sequence" INTEGER NOT NULL,
  "date" TEXT NOT NULL,
  "topic" TEXT NOT NULL,
  "snapshot" JSONB,
  "state" TEXT NOT NULL DEFAULT 'PLANNED' CHECK ("state" IN ('PLANNED','HELD','SKIPPED','QUOTED')),
  "note" TEXT,
  "order_id" UUID REFERENCES "billing_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "estimate_cents" INTEGER NOT NULL CHECK ("estimate_cents" > 0),
  "due_date" TEXT NOT NULL,
  "approved_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "rights_version" INTEGER NOT NULL,
  "updated_at" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "series_quote_link" CHECK (("order_id" IS NOT NULL) = ("state" = 'QUOTED'))
);
CREATE UNIQUE INDEX "studio_series_slots_order_id_key" ON "studio_series_slots"("order_id");
CREATE UNIQUE INDEX "studio_series_slots_series_id_sequence_key" ON "studio_series_slots"("series_id","sequence");
CREATE INDEX "studio_series_slots_state_date_idx" ON "studio_series_slots"("state","date");

CREATE TABLE "studio_cases" (
  "id" UUID NOT NULL PRIMARY KEY,
  "member_id" UUID NOT NULL,
  "order_id" UUID,
  "category" TEXT NOT NULL,
  "message" TEXT NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "actor_id" UUID NOT NULL,
  "resolved_at" TIMESTAMPTZ(3),
  "resolved_by" UUID,
  "resolution" TEXT,
  "redacted_at" TIMESTAMPTZ(3)
);
CREATE INDEX "studio_cases_member_id_created_at_idx" ON "studio_cases"("member_id","created_at");
CREATE INDEX "studio_cases_order_id_category_idx" ON "studio_cases"("order_id","category");
CREATE INDEX "studio_cases_resolved_at_redacted_at_idx" ON "studio_cases"("resolved_at","redacted_at");
