-- AlterTable
ALTER TABLE "studio_binding" ADD COLUMN "billing_mode" TEXT, ADD COLUMN "stripe_test_prices" TEXT;

-- CreateTable
CREATE TABLE "billing_profiles" (
    "member_id" UUID NOT NULL,
    "deletion_requested_at" TIMESTAMPTZ(3),
    "closing_at" TIMESTAMPTZ(3),
    "closed_at" TIMESTAMPTZ(3),
    "closed_by" UUID,
    "sandbox_status" TEXT NOT NULL DEFAULT 'none',
    "sandbox_period_end" TIMESTAMPTZ(3),

    CONSTRAINT "billing_profiles_pkey" PRIMARY KEY ("member_id")
);

-- CreateTable
CREATE TABLE "billing_simulations" (
    "id" UUID NOT NULL,
    "actor_id" UUID NOT NULL,
    "member_id" UUID NOT NULL,
    "action" TEXT NOT NULL,
    "receipt_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "billing_simulations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "billing_lots" (
    "id" UUID NOT NULL,
    "member_id" UUID NOT NULL,
    "payment_id" TEXT NOT NULL,
    "amount_cents" INTEGER NOT NULL,
    "expires_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "billing_lots_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "billing_reservations" (
    "order_id" TEXT NOT NULL,
    "member_id" UUID NOT NULL,
    "amount_cents" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'RESERVED',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closed_at" TIMESTAMPTZ(3),

    CONSTRAINT "billing_reservations_pkey" PRIMARY KEY ("order_id")
);

-- CreateTable
CREATE TABLE "billing_allocations" (
    "order_id" TEXT NOT NULL,
    "lot_id" UUID NOT NULL,
    "amount_cents" INTEGER NOT NULL,

    CONSTRAINT "billing_allocations_pkey" PRIMARY KEY ("order_id","lot_id")
);

-- CreateTable
CREATE TABLE "billing_receipts" (
    "id" UUID NOT NULL,
    "member_id" UUID NOT NULL,
    "operation_key" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "amount_cents" INTEGER NOT NULL,
    "lot_id" UUID,
    "order_id" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "billing_receipts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "billing_events" (
    "event_id" TEXT NOT NULL,
    "receipt_id" UUID NOT NULL,
    "received_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "billing_events_pkey" PRIMARY KEY ("event_id")
);

-- CreateTable
CREATE TABLE "stripe_test_customers" (
    "member_id" UUID NOT NULL,
    "customer_id" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "stripe_test_customers_pkey" PRIMARY KEY ("member_id")
);

-- CreateTable
CREATE TABLE "stripe_test_checkouts" (
    "request_id" UUID NOT NULL,
    "member_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "session_id" TEXT,
    "checkout_expires_at" TIMESTAMPTZ(3) NOT NULL,
    "subscription_id" TEXT,
    "status" TEXT,
    "period_end" TIMESTAMPTZ(3),
    "cancel_at_period_end" BOOLEAN NOT NULL DEFAULT false,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "stripe_test_checkouts_pkey" PRIMARY KEY ("request_id")
);

-- CreateTable
CREATE TABLE "stripe_test_events" (
    "id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "processed_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "stripe_test_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "billing_orders" (
    "id" UUID NOT NULL,
    "member_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "brief" TEXT NOT NULL,
    "target_seconds" INTEGER NOT NULL,
    "style" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'REQUESTED',
    "quote_version" INTEGER NOT NULL DEFAULT 0,
    "price_cents" INTEGER,
    "credit_cents" INTEGER NOT NULL DEFAULT 0,
    "sample_order_id" UUID,
    "credited_sample_id" UUID,
    "revision_limit" INTEGER NOT NULL DEFAULT 0,
    "revisions_used" INTEGER NOT NULL DEFAULT 0,
    "delivery_days" INTEGER,
    "expires_at" TIMESTAMPTZ(3),
    "accepted_at" TIMESTAMPTZ(3),
    "started_at" TIMESTAMPTZ(3),
    "preview_version" INTEGER,
    "approved_version" INTEGER,
    "revision_notes" TEXT,
    "delivered_at" TIMESTAMPTZ(3),
    "cancelled_at" TIMESTAMPTZ(3),
    "reason" TEXT,
    "support_minutes" INTEGER NOT NULL DEFAULT 0,
    "operator_cost_cents" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "billing_orders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "billing_order_events" (
    "id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "actor_id" UUID NOT NULL,
    "action" TEXT NOT NULL,
    "details" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "billing_order_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "billing_deliveries" (
    "id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "kind" TEXT NOT NULL,
    "source_id" UUID NOT NULL,
    "asset_id" UUID NOT NULL,
    "checksum" TEXT NOT NULL,
    "size_bytes" BIGINT NOT NULL,
    "snapshot" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "billing_deliveries_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "billing_lots_payment_id_key" ON "billing_lots"("payment_id");

-- CreateIndex
CREATE INDEX "billing_lots_member_id_expires_at_idx" ON "billing_lots"("member_id", "expires_at");

-- CreateIndex
CREATE INDEX "billing_reservations_member_id_status_idx" ON "billing_reservations"("member_id", "status");

-- CreateIndex
CREATE INDEX "billing_allocations_lot_id_idx" ON "billing_allocations"("lot_id");

-- CreateIndex
CREATE UNIQUE INDEX "billing_receipts_operation_key_key" ON "billing_receipts"("operation_key");

-- CreateIndex
CREATE INDEX "billing_receipts_member_id_created_at_idx" ON "billing_receipts"("member_id", "created_at");

-- CreateIndex
CREATE INDEX "billing_receipts_lot_id_kind_idx" ON "billing_receipts"("lot_id", "kind");

-- CreateIndex
CREATE INDEX "billing_events_receipt_id_idx" ON "billing_events"("receipt_id");

-- CreateIndex
CREATE UNIQUE INDEX "stripe_test_customers_customer_id_key" ON "stripe_test_customers"("customer_id");

-- CreateIndex
CREATE UNIQUE INDEX "stripe_test_checkouts_session_id_key" ON "stripe_test_checkouts"("session_id");

-- CreateIndex
CREATE UNIQUE INDEX "stripe_test_checkouts_subscription_id_key" ON "stripe_test_checkouts"("subscription_id");

-- CreateIndex
CREATE INDEX "stripe_test_checkouts_member_id_kind_created_at_idx" ON "stripe_test_checkouts"("member_id", "kind", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "billing_orders_credited_sample_id_key" ON "billing_orders"("credited_sample_id");

-- CreateIndex
CREATE INDEX "billing_orders_member_id_created_at_idx" ON "billing_orders"("member_id", "created_at");

-- CreateIndex
CREATE INDEX "billing_orders_status_updated_at_idx" ON "billing_orders"("status", "updated_at");

-- CreateIndex
CREATE INDEX "billing_order_events_order_id_created_at_idx" ON "billing_order_events"("order_id", "created_at");

-- CreateIndex
CREATE INDEX "billing_deliveries_asset_id_idx" ON "billing_deliveries"("asset_id");

-- CreateIndex
CREATE UNIQUE INDEX "billing_deliveries_order_id_version_key" ON "billing_deliveries"("order_id", "version");

-- AddForeignKey
ALTER TABLE "billing_profiles" ADD CONSTRAINT "billing_profiles_member_id_fkey" FOREIGN KEY ("member_id") REFERENCES "studio_members"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "billing_lots" ADD CONSTRAINT "billing_lots_member_id_fkey" FOREIGN KEY ("member_id") REFERENCES "studio_members"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "billing_reservations" ADD CONSTRAINT "billing_reservations_member_id_fkey" FOREIGN KEY ("member_id") REFERENCES "studio_members"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "billing_allocations" ADD CONSTRAINT "billing_allocations_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "billing_reservations"("order_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "billing_allocations" ADD CONSTRAINT "billing_allocations_lot_id_fkey" FOREIGN KEY ("lot_id") REFERENCES "billing_lots"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "billing_receipts" ADD CONSTRAINT "billing_receipts_member_id_fkey" FOREIGN KEY ("member_id") REFERENCES "studio_members"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "billing_receipts" ADD CONSTRAINT "billing_receipts_lot_id_fkey" FOREIGN KEY ("lot_id") REFERENCES "billing_lots"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "billing_receipts" ADD CONSTRAINT "billing_receipts_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "billing_reservations"("order_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "billing_events" ADD CONSTRAINT "billing_events_receipt_id_fkey" FOREIGN KEY ("receipt_id") REFERENCES "billing_receipts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "billing_orders" ADD CONSTRAINT "billing_orders_member_id_fkey" FOREIGN KEY ("member_id") REFERENCES "studio_members"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "billing_order_events" ADD CONSTRAINT "billing_order_events_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "billing_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "billing_deliveries" ADD CONSTRAINT "billing_deliveries_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "billing_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Adding buyers must never grant existing production roles any extra access.
ALTER TABLE "studio_members" DROP CONSTRAINT "studio_member_role", ADD CONSTRAINT "studio_member_role" CHECK ("role" IN ('OWNER','PRODUCER','REVIEWER','CLIENT'));
ALTER TABLE "studio_invites" DROP CONSTRAINT "studio_invite_role", ADD CONSTRAINT "studio_invite_role" CHECK ("role" IN ('OWNER','PRODUCER','REVIEWER','CLIENT'));
ALTER TABLE "studio_binding" ADD CONSTRAINT "billing_scope" CHECK (billing_mode IS NULL OR (kind='customer' AND accounts AND billing_mode IN ('sandbox','stripe_test')));
ALTER TABLE "billing_lots" ADD CONSTRAINT "lot_positive" CHECK (amount_cents > 0);
ALTER TABLE "billing_receipts" ADD CONSTRAINT "receipt_positive" CHECK (amount_cents > 0);
ALTER TABLE "billing_reservations" ADD CONSTRAINT "reservation_positive" CHECK (amount_cents > 0 AND status IN ('RESERVED','SETTLED','RELEASED'));
ALTER TABLE "billing_allocations" ADD CONSTRAINT "allocation_positive" CHECK (amount_cents > 0);
ALTER TABLE "billing_orders" ADD CONSTRAINT "order_amounts" CHECK (price_cents >= 0 AND credit_cents >= 0 AND operator_cost_cents >= 0 AND support_minutes >= 0 AND revision_limit >= 0 AND revisions_used >= 0);
