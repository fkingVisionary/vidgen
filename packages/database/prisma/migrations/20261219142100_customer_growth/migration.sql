-- CreateTable
CREATE TABLE "studio_prospects" (
    "id" UUID NOT NULL,
    "token_hash" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "campaign" TEXT NOT NULL,
    "referral" TEXT NOT NULL,
    "segment" TEXT NOT NULL,
    "config" JSONB,
    "niche" TEXT,
    "email" TEXT,
    "display_name" TEXT,
    "contact" BOOLEAN NOT NULL DEFAULT false,
    "status" TEXT NOT NULL DEFAULT 'visited',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "configured_at" TIMESTAMPTZ(3),
    "applied_at" TIMESTAMPTZ(3),
    "joined_at" TIMESTAMPTZ(3),
    "member_id" UUID,
    "invite_id" UUID,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "studio_prospects_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "studio_campaigns" (
    "id" TEXT NOT NULL,
    "cost_cents" INTEGER NOT NULL DEFAULT 0,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "studio_campaigns_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "studio_plans" (
    "member_id" UUID NOT NULL,
    "tier" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "price_cents" INTEGER NOT NULL,
    "slots" INTEGER NOT NULL,
    "next_tier" TEXT,
    "next_price_cents" INTEGER,
    "next_slots" INTEGER,
    "period_end" TIMESTAMPTZ(3),
    "retry_at" TIMESTAMPTZ(3),
    "failures" INTEGER NOT NULL DEFAULT 0,
    "fail_next" BOOLEAN NOT NULL DEFAULT false,
    "version" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "studio_plans_pkey" PRIMARY KEY ("member_id")
);

-- CreateTable
CREATE TABLE "studio_plan_events" (
    "id" UUID NOT NULL,
    "member_id" UUID NOT NULL,
    "digest" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "tier" TEXT,
    "amount_cents" INTEGER NOT NULL DEFAULT 0,
    "feedback" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "studio_plan_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "studio_prospects_token_hash_key" ON "studio_prospects"("token_hash");

-- CreateIndex
CREATE UNIQUE INDEX "studio_prospects_member_id_key" ON "studio_prospects"("member_id");

-- CreateIndex
CREATE UNIQUE INDEX "studio_prospects_invite_id_key" ON "studio_prospects"("invite_id");

-- CreateIndex
CREATE INDEX "studio_prospects_status_updated_at_idx" ON "studio_prospects"("status", "updated_at");

-- CreateIndex
CREATE INDEX "studio_prospects_email_idx" ON "studio_prospects"("email");

-- CreateIndex
CREATE INDEX "studio_prospects_campaign_created_at_idx" ON "studio_prospects"("campaign", "created_at");

-- CreateIndex
CREATE INDEX "studio_plans_status_period_end_idx" ON "studio_plans"("status", "period_end");

-- CreateIndex
CREATE INDEX "studio_plans_retry_at_idx" ON "studio_plans"("retry_at");

-- CreateIndex
CREATE INDEX "studio_plan_events_member_id_created_at_idx" ON "studio_plan_events"("member_id", "created_at");

-- AddForeignKey
ALTER TABLE "studio_prospects" ADD CONSTRAINT "studio_prospects_member_id_fkey" FOREIGN KEY ("member_id") REFERENCES "studio_members"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "studio_plans" ADD CONSTRAINT "studio_plans_member_id_fkey" FOREIGN KEY ("member_id") REFERENCES "studio_members"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "studio_plan_events" ADD CONSTRAINT "studio_plan_events_member_id_fkey" FOREIGN KEY ("member_id") REFERENCES "studio_members"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
