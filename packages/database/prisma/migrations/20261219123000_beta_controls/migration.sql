-- Existing studios keep accepting work until an owner explicitly closes intake.
ALTER TABLE "studio_binding" ADD COLUMN "intake_closed" BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN "intake_version" INTEGER NOT NULL DEFAULT 0;

-- Legacy briefs have no request key. A key is scoped to the authenticated buyer.
ALTER TABLE "billing_orders" ADD COLUMN "request_id" UUID,
    ADD COLUMN "request_digest" TEXT,
    ADD CONSTRAINT "billing_request_pair" CHECK (("request_id" IS NULL) = ("request_digest" IS NULL));

CREATE UNIQUE INDEX "billing_orders_member_id_request_id_key" ON "billing_orders"("member_id", "request_id");
