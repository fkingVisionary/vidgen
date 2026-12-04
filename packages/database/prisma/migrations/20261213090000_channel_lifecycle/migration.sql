-- Channel lifecycle (dashboard package S2). Additive only: two columns on channels, one new table.
--
-- channels.internal: an internal channel (the look bench's) is never in the owner's lists, pickers or inbox. Code sets
-- it; no HTTP route can. channels.folded_into_id: the channel an archived channel was folded into (null: none).
-- channel_status_changes: every pause, resume, archive and bring-back, with who, when and why (append-only).
--
-- A boolean with a constant default does not rewrite the table (PostgreSQL 11 and later).

-- AlterTable
ALTER TABLE "channels" ADD COLUMN     "folded_into_id" UUID,
ADD COLUMN     "internal" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "channel_status_changes" (
    "id" UUID NOT NULL,
    "channel_id" UUID NOT NULL,
    "from_status" "ChannelStatus" NOT NULL,
    "to_status" "ChannelStatus" NOT NULL,
    "from_level" "AutonomyLevel" NOT NULL,
    "actor" TEXT NOT NULL,
    "reason" TEXT,
    "folded_into_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "channel_status_changes_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "channel_status_changes_channel_id_created_at_idx" ON "channel_status_changes"("channel_id", "created_at");

-- AddForeignKey
ALTER TABLE "channels" ADD CONSTRAINT "channels_folded_into_id_fkey" FOREIGN KEY ("folded_into_id") REFERENCES "channels"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "channel_status_changes" ADD CONSTRAINT "channel_status_changes_channel_id_fkey" FOREIGN KEY ("channel_id") REFERENCES "channels"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- The look bench's two channels are internal (a no-op where they do not exist yet: the bench marks them on its next run).
UPDATE "channels" SET "internal" = true WHERE "slug" IN ('look-bench', 'look-bench-say-what');
