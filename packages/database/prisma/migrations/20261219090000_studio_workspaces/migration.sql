-- CreateTable
CREATE TABLE "studio_binding" (
    "slot" INTEGER NOT NULL DEFAULT 1,
    "workspace_id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "accounts" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "studio_binding_pkey" PRIMARY KEY ("slot")
);

-- CreateTable
CREATE TABLE "studio_heartbeats" (
    "id" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "seen_at" TIMESTAMPTZ(3) NOT NULL,
    "started_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "studio_heartbeats_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "studio_members" (
    "id" UUID NOT NULL,
    "email" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "password_hash" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "studio_members_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "studio_invites" (
    "id" UUID NOT NULL,
    "email" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "token_hash" TEXT NOT NULL,
    "invited_by" TEXT NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "studio_invites_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "studio_sessions" (
    "token_hash" TEXT NOT NULL,
    "member_id" UUID NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "studio_sessions_pkey" PRIMARY KEY ("token_hash")
);

-- CreateTable
CREATE TABLE "studio_reviews" (
    "id" UUID NOT NULL,
    "cut_id" UUID,
    "render_id" UUID,
    CONSTRAINT "studio_review_one_version" CHECK (num_nonnulls("cut_id", "render_id") = 1),
    "reviewer_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revoked_at" TIMESTAMPTZ(3),

    CONSTRAINT "studio_reviews_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "studio_review_notes" (
    "id" UUID NOT NULL,
    "review_id" UUID NOT NULL,
    "at_ms" INTEGER NOT NULL,
    "text" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "studio_review_notes_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "studio_heartbeats_role_seen_at_idx" ON "studio_heartbeats"("role", "seen_at");

-- CreateIndex
CREATE UNIQUE INDEX "studio_members_email_key" ON "studio_members"("email");

-- CreateIndex
CREATE UNIQUE INDEX "studio_invites_email_key" ON "studio_invites"("email");

-- CreateIndex
CREATE UNIQUE INDEX "studio_invites_token_hash_key" ON "studio_invites"("token_hash");

-- CreateIndex
CREATE INDEX "studio_sessions_member_id_idx" ON "studio_sessions"("member_id");

-- CreateIndex
CREATE INDEX "studio_sessions_expires_at_idx" ON "studio_sessions"("expires_at");

-- CreateIndex
CREATE INDEX "studio_reviews_reviewer_id_revoked_at_idx" ON "studio_reviews"("reviewer_id", "revoked_at");

-- CreateIndex
CREATE UNIQUE INDEX "studio_reviews_cut_id_reviewer_id_key" ON "studio_reviews"("cut_id", "reviewer_id");

-- CreateIndex
CREATE INDEX "studio_review_notes_review_id_at_ms_idx" ON "studio_review_notes"("review_id", "at_ms");

-- CreateIndex
CREATE INDEX "project_events_job_id_created_at_idx" ON "project_events"("job_id", "created_at");

-- CreateIndex
CREATE INDEX "provider_calls_started_at_idx" ON "provider_calls"("started_at");

-- AddForeignKey
ALTER TABLE "studio_sessions" ADD CONSTRAINT "studio_sessions_member_id_fkey" FOREIGN KEY ("member_id") REFERENCES "studio_members"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "studio_reviews" ADD CONSTRAINT "studio_reviews_reviewer_id_fkey" FOREIGN KEY ("reviewer_id") REFERENCES "studio_members"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "studio_reviews" ADD CONSTRAINT "studio_reviews_cut_id_fkey" FOREIGN KEY ("cut_id") REFERENCES "episode_cuts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "studio_review_notes" ADD CONSTRAINT "studio_review_notes_review_id_fkey" FOREIGN KEY ("review_id") REFERENCES "studio_reviews"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Do not permit multiple active studio identities in a single database.
ALTER TABLE "studio_binding" ADD CONSTRAINT "studio_singleton" CHECK ("slot" = 1 AND "kind" IN ('owner', 'customer'));
ALTER TABLE "studio_members" ADD CONSTRAINT "studio_member_role" CHECK ("role" IN ('OWNER', 'PRODUCER', 'REVIEWER'));
ALTER TABLE "studio_invites" ADD CONSTRAINT "studio_invite_role" CHECK ("role" IN ('OWNER', 'PRODUCER', 'REVIEWER'));

CREATE UNIQUE INDEX "studio_reviews_render_id_reviewer_id_key" ON "studio_reviews"("render_id", "reviewer_id");
ALTER TABLE "studio_reviews" ADD CONSTRAINT "studio_reviews_render_id_fkey" FOREIGN KEY ("render_id") REFERENCES "animation_renders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "studio_deliveries" (
    "id" UUID PRIMARY KEY,
    "cut_id" UUID REFERENCES "episode_cuts"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    "render_id" UUID REFERENCES "animation_renders"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    "asset_id" UUID NOT NULL,
    "checksum" TEXT NOT NULL,
    "size_bytes" BIGINT NOT NULL,
    "approved_by" TEXT NOT NULL,
    "approved_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "withdrawn_by" TEXT,
    "withdrawn_at" TIMESTAMPTZ(3),
    CONSTRAINT "delivery_one_version" CHECK (num_nonnulls("cut_id", "render_id") = 1),
    CONSTRAINT "delivery_withdrawal" CHECK (("withdrawn_at" IS NULL) = ("withdrawn_by" IS NULL))
);
CREATE INDEX "studio_deliveries_cut_id_withdrawn_at_idx" ON "studio_deliveries"("cut_id", "withdrawn_at");
CREATE INDEX "studio_deliveries_render_id_withdrawn_at_idx" ON "studio_deliveries"("render_id", "withdrawn_at");
