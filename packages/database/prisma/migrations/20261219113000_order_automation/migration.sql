-- AlterTable
ALTER TABLE "studio_binding" ADD COLUMN "fulfillment_mode" TEXT, ADD COLUMN "production_paused" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "billing_orders" ADD COLUMN     "fulfillment_mode" TEXT;

-- CreateTable
CREATE TABLE "order_productions" (
    "id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "mode" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'QUEUED',
    "reason" TEXT,
    "channel_slug" TEXT,
    "cap_cents" INTEGER NOT NULL,
    "project_id" UUID,
    "job_id" UUID,
    "asset_id" UUID,
    "quality" JSONB,
    "lease" UUID,
    "lease_until" TIMESTAMPTZ(3),
    "next_run_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "order_productions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "order_spend" (
    "id" UUID NOT NULL,
    "production_id" UUID NOT NULL,
    "operation_key" TEXT NOT NULL,
    "service" TEXT NOT NULL,
    "operation" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "maximum_micros" BIGINT NOT NULL,
    "spent_micros" BIGINT,
    "basis" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "settled_at" TIMESTAMPTZ(3),

    CONSTRAINT "order_spend_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "order_productions_project_id_key" ON "order_productions"("project_id");

-- CreateIndex
CREATE UNIQUE INDEX "order_productions_job_id_key" ON "order_productions"("job_id");

-- CreateIndex
CREATE UNIQUE INDEX "order_productions_asset_id_key" ON "order_productions"("asset_id");

-- CreateIndex
CREATE INDEX "order_productions_state_next_run_at_idx" ON "order_productions"("state", "next_run_at");

-- CreateIndex
CREATE UNIQUE INDEX "order_productions_order_id_version_key" ON "order_productions"("order_id", "version");

-- CreateIndex
CREATE INDEX "order_spend_created_at_idx" ON "order_spend"("created_at");

-- CreateIndex
CREATE UNIQUE INDEX "order_spend_production_id_operation_key_key" ON "order_spend"("production_id", "operation_key");

-- AddForeignKey
ALTER TABLE "order_productions" ADD CONSTRAINT "order_productions_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "billing_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_spend" ADD CONSTRAINT "order_spend_production_id_fkey" FOREIGN KEY ("production_id") REFERENCES "order_productions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE studio_binding ADD CONSTRAINT fulfillment_mode_check CHECK (fulfillment_mode IS NULL OR (kind='customer' AND accounts AND billing_mode IS NOT NULL AND fulfillment_mode IN ('rehearsal','native')));
ALTER TABLE billing_orders ADD CONSTRAINT quote_mode_check CHECK (fulfillment_mode IS NULL OR fulfillment_mode IN ('rehearsal','native'));
ALTER TABLE order_productions ADD CONSTRAINT production_limits CHECK (version >= 1 AND attempts >= 0 AND cap_cents >= 0 AND mode IN ('rehearsal','native') AND state IN ('QUEUED','RUNNING','QA','REVIEW','HELD','CANCELLED','DELIVERED'));
ALTER TABLE order_spend ADD CONSTRAINT spend_limits CHECK (maximum_micros >= 0 AND spent_micros >= 0 AND (spent_micros IS NULL) = (settled_at IS NULL));
