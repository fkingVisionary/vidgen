-- Animation Engine (Revision 1): the library layer — channels with versioned style guides, review notes that become
-- guide rules, the per-channel cast library (characters, poses, props, sets) and the shared music library.
-- Additive only: new enums and tables, a nullable projects.channel_id, and media_assets gains channel_id with
-- project_id relaxed to nullable (a library asset belongs to no project). Every existing row and value is unchanged.
-- CreateEnum
CREATE TYPE "ChannelStatus" AS ENUM ('ACTIVE', 'PAUSED', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "ReviewNoteStatus" AS ENUM ('OPEN', 'RULED', 'DISMISSED');

-- CreateEnum
CREATE TYPE "CastBasis" AS ENUM ('FICTION', 'RECONSTRUCTION', 'GENERIC', 'REAL_LABELLED');

-- CreateEnum
CREATE TYPE "CastAssetStatus" AS ENUM ('DRAFT', 'APPROVED', 'RETIRED');

-- CreateEnum
CREATE TYPE "MusicSource" AS ENUM ('YOUTUBE_AUDIO_LIBRARY', 'EMPORIUM', 'ELEVENLABS', 'OTHER');

-- CreateEnum
CREATE TYPE "MusicTone" AS ENUM ('serious', 'curious', 'dramatic', 'tense', 'melancholy', 'wonder', 'playful', 'novelty', 'uplifting', 'dark');

-- CreateEnum
CREATE TYPE "MusicClaimStatus" AS ENUM ('NONE', 'CLAIMED', 'CLEARED');

-- AlterTable
ALTER TABLE "media_assets" ADD COLUMN     "channel_id" UUID,
ALTER COLUMN "project_id" DROP NOT NULL;

-- AlterTable
ALTER TABLE "projects" ADD COLUMN     "channel_id" UUID;

-- CreateTable
CREATE TABLE "channels" (
    "id" UUID NOT NULL,
    "slug" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "niche" TEXT,
    "status" "ChannelStatus" NOT NULL DEFAULT 'ACTIVE',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "channels_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "channel_style_guides" (
    "id" UUID NOT NULL,
    "channel_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "visual_style" JSONB NOT NULL,
    "caption_style" JSONB NOT NULL,
    "music_tone" JSONB NOT NULL,
    "pacing" JSONB NOT NULL,
    "rules" JSONB NOT NULL DEFAULT '[]',
    "note" TEXT,
    "based_on_id" UUID,
    "created_by" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "channel_style_guides_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "review_notes" (
    "id" UUID NOT NULL,
    "channel_id" UUID NOT NULL,
    "project_id" UUID,
    "target_kind" TEXT NOT NULL,
    "target_ref" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "author" TEXT NOT NULL,
    "status" "ReviewNoteStatus" NOT NULL DEFAULT 'OPEN',
    "rule_id" TEXT,
    "guide_id" UUID,
    "resolved_by" TEXT,
    "resolved_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "review_notes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cast_characters" (
    "id" UUID NOT NULL,
    "channel_id" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "basis" "CastBasis" NOT NULL,
    "likeness_rule" TEXT NOT NULL,
    "name_label" BOOLEAN NOT NULL DEFAULT false,
    "generic_figure" TEXT,
    "style_guide_id" UUID NOT NULL,
    "prompt" TEXT NOT NULL,
    "negative_prompt" TEXT,
    "seed" INTEGER NOT NULL,
    "base_asset_id" UUID NOT NULL,
    "base_original_asset_id" UUID NOT NULL,
    "bbox" JSONB NOT NULL,
    "cost_usd" DECIMAL(14,6),
    "provider_call_id" UUID,
    "status" "CastAssetStatus" NOT NULL DEFAULT 'DRAFT',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cast_characters_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cast_poses" (
    "id" UUID NOT NULL,
    "character_id" UUID NOT NULL,
    "pose_key" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "prompt" TEXT NOT NULL,
    "negative_prompt" TEXT,
    "seed" INTEGER NOT NULL,
    "sprite_asset_id" UUID NOT NULL,
    "original_asset_id" UUID NOT NULL,
    "reference_asset_id" UUID,
    "bbox" JSONB NOT NULL,
    "cost_usd" DECIMAL(14,6),
    "provider_call_id" UUID,
    "status" "CastAssetStatus" NOT NULL DEFAULT 'DRAFT',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cast_poses_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cast_props" (
    "id" UUID NOT NULL,
    "channel_id" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "style_guide_id" UUID NOT NULL,
    "prompt" TEXT NOT NULL,
    "negative_prompt" TEXT,
    "seed" INTEGER NOT NULL,
    "sprite_asset_id" UUID NOT NULL,
    "original_asset_id" UUID NOT NULL,
    "bbox" JSONB NOT NULL,
    "cost_usd" DECIMAL(14,6),
    "provider_call_id" UUID,
    "status" "CastAssetStatus" NOT NULL DEFAULT 'DRAFT',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cast_props_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cast_sets" (
    "id" UUID NOT NULL,
    "channel_id" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "style_guide_id" UUID NOT NULL,
    "prompt" TEXT NOT NULL,
    "negative_prompt" TEXT,
    "seed" INTEGER NOT NULL,
    "image_asset_id" UUID NOT NULL,
    "original_asset_id" UUID NOT NULL,
    "cost_usd" DECIMAL(14,6),
    "provider_call_id" UUID,
    "status" "CastAssetStatus" NOT NULL DEFAULT 'DRAFT',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cast_sets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "music_tracks" (
    "id" UUID NOT NULL,
    "source" "MusicSource" NOT NULL,
    "source_key" TEXT,
    "title" TEXT NOT NULL,
    "artist" TEXT,
    "licence" TEXT NOT NULL,
    "attribution" TEXT,
    "origin_url" TEXT,
    "tones" "MusicTone"[],
    "energy" INTEGER NOT NULL,
    "instrumentation" TEXT[],
    "duration_ms" INTEGER NOT NULL,
    "loudness_lufs" DOUBLE PRECISION,
    "asset_id" UUID NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "claim_status" "MusicClaimStatus" NOT NULL DEFAULT 'NONE',
    "created_by" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "music_tracks_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "channels_slug_key" ON "channels"("slug");

-- CreateIndex
CREATE UNIQUE INDEX "channel_style_guides_channel_id_version_key" ON "channel_style_guides"("channel_id", "version");

-- CreateIndex
CREATE INDEX "review_notes_channel_id_status_idx" ON "review_notes"("channel_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "cast_characters_channel_id_key_key" ON "cast_characters"("channel_id", "key");

-- CreateIndex
CREATE UNIQUE INDEX "cast_poses_character_id_pose_key_key" ON "cast_poses"("character_id", "pose_key");

-- CreateIndex
CREATE UNIQUE INDEX "cast_props_channel_id_key_key" ON "cast_props"("channel_id", "key");

-- CreateIndex
CREATE UNIQUE INDEX "cast_sets_channel_id_key_key" ON "cast_sets"("channel_id", "key");

-- CreateIndex
CREATE UNIQUE INDEX "music_tracks_source_key_key" ON "music_tracks"("source_key");

-- CreateIndex
CREATE UNIQUE INDEX "music_tracks_asset_id_key" ON "music_tracks"("asset_id");

-- CreateIndex
CREATE INDEX "music_tracks_enabled_idx" ON "music_tracks"("enabled");

-- CreateIndex
CREATE INDEX "media_assets_channel_id_kind_idx" ON "media_assets"("channel_id", "kind");

-- CreateIndex
CREATE INDEX "projects_channel_id_idx" ON "projects"("channel_id");

-- AddForeignKey
ALTER TABLE "projects" ADD CONSTRAINT "projects_channel_id_fkey" FOREIGN KEY ("channel_id") REFERENCES "channels"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "media_assets" ADD CONSTRAINT "media_assets_channel_id_fkey" FOREIGN KEY ("channel_id") REFERENCES "channels"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "channel_style_guides" ADD CONSTRAINT "channel_style_guides_channel_id_fkey" FOREIGN KEY ("channel_id") REFERENCES "channels"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "channel_style_guides" ADD CONSTRAINT "channel_style_guides_based_on_id_fkey" FOREIGN KEY ("based_on_id") REFERENCES "channel_style_guides"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "review_notes" ADD CONSTRAINT "review_notes_channel_id_fkey" FOREIGN KEY ("channel_id") REFERENCES "channels"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "review_notes" ADD CONSTRAINT "review_notes_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "review_notes" ADD CONSTRAINT "review_notes_guide_id_fkey" FOREIGN KEY ("guide_id") REFERENCES "channel_style_guides"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cast_characters" ADD CONSTRAINT "cast_characters_channel_id_fkey" FOREIGN KEY ("channel_id") REFERENCES "channels"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cast_characters" ADD CONSTRAINT "cast_characters_style_guide_id_fkey" FOREIGN KEY ("style_guide_id") REFERENCES "channel_style_guides"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cast_characters" ADD CONSTRAINT "cast_characters_base_asset_id_fkey" FOREIGN KEY ("base_asset_id") REFERENCES "media_assets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cast_characters" ADD CONSTRAINT "cast_characters_base_original_asset_id_fkey" FOREIGN KEY ("base_original_asset_id") REFERENCES "media_assets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cast_poses" ADD CONSTRAINT "cast_poses_character_id_fkey" FOREIGN KEY ("character_id") REFERENCES "cast_characters"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cast_poses" ADD CONSTRAINT "cast_poses_sprite_asset_id_fkey" FOREIGN KEY ("sprite_asset_id") REFERENCES "media_assets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cast_poses" ADD CONSTRAINT "cast_poses_original_asset_id_fkey" FOREIGN KEY ("original_asset_id") REFERENCES "media_assets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cast_poses" ADD CONSTRAINT "cast_poses_reference_asset_id_fkey" FOREIGN KEY ("reference_asset_id") REFERENCES "media_assets"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cast_props" ADD CONSTRAINT "cast_props_channel_id_fkey" FOREIGN KEY ("channel_id") REFERENCES "channels"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cast_props" ADD CONSTRAINT "cast_props_style_guide_id_fkey" FOREIGN KEY ("style_guide_id") REFERENCES "channel_style_guides"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cast_props" ADD CONSTRAINT "cast_props_sprite_asset_id_fkey" FOREIGN KEY ("sprite_asset_id") REFERENCES "media_assets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cast_props" ADD CONSTRAINT "cast_props_original_asset_id_fkey" FOREIGN KEY ("original_asset_id") REFERENCES "media_assets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cast_sets" ADD CONSTRAINT "cast_sets_channel_id_fkey" FOREIGN KEY ("channel_id") REFERENCES "channels"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cast_sets" ADD CONSTRAINT "cast_sets_style_guide_id_fkey" FOREIGN KEY ("style_guide_id") REFERENCES "channel_style_guides"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cast_sets" ADD CONSTRAINT "cast_sets_image_asset_id_fkey" FOREIGN KEY ("image_asset_id") REFERENCES "media_assets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cast_sets" ADD CONSTRAINT "cast_sets_original_asset_id_fkey" FOREIGN KEY ("original_asset_id") REFERENCES "media_assets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "music_tracks" ADD CONSTRAINT "music_tracks_asset_id_fkey" FOREIGN KEY ("asset_id") REFERENCES "media_assets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Checks the schema cannot express.
ALTER TABLE "music_tracks" ADD CONSTRAINT "music_tracks_energy_check" CHECK ("energy" BETWEEN 1 AND 5);
ALTER TABLE "music_tracks" ADD CONSTRAINT "music_tracks_duration_check" CHECK ("duration_ms" > 0);
ALTER TABLE "channel_style_guides" ADD CONSTRAINT "channel_style_guides_version_check" CHECK ("version" >= 1);
