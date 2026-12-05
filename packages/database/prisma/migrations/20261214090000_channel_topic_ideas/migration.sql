-- Topic ideas for the New video sheet (TOPICS-1). Additive only: one new table, nothing else changes.
--
-- channel_topic_ideas: one row per channel, its current set of topic ideas (a few words each, never stories), made by
-- the AI provider from the channel's guide and replaced by the next set. making_since is the claim that keeps two sets
-- from being made at once; failed_at and failure say why the last attempt failed. The provider calls are in
-- provider_calls, as every call is.

-- CreateTable
CREATE TABLE "channel_topic_ideas" (
    "channel_id" UUID NOT NULL,
    "topics" JSONB NOT NULL DEFAULT '[]',
    "generated_at" TIMESTAMPTZ(3),
    "model" TEXT,
    "mock" BOOLEAN NOT NULL DEFAULT false,
    "cost_usd" DECIMAL(14,6),
    "requested_by" TEXT,
    "making_since" TIMESTAMPTZ(3),
    "failed_at" TIMESTAMPTZ(3),
    "failure" TEXT,

    CONSTRAINT "channel_topic_ideas_pkey" PRIMARY KEY ("channel_id")
);

-- AddForeignKey
ALTER TABLE "channel_topic_ideas" ADD CONSTRAINT "channel_topic_ideas_channel_id_fkey" FOREIGN KEY ("channel_id") REFERENCES "channels"("id") ON DELETE CASCADE ON UPDATE CASCADE;
