-- The Packager: a finished video's titles, description with chapters, tags and thumbnail.

-- CreateTable
CREATE TABLE "video_packages" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "render_id" UUID NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "titles" JSONB NOT NULL,
    "chosen_title" TEXT,
    "description" TEXT NOT NULL,
    "chapters" JSONB NOT NULL,
    "tags" JSONB NOT NULL,
    "thumbnail_text" TEXT,
    "thumbnail_asset_id" UUID,
    "notes" JSONB NOT NULL DEFAULT '[]',
    "provider_call_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "video_packages_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "video_packages_project_id_created_at_idx" ON "video_packages"("project_id", "created_at");

-- AddForeignKey
ALTER TABLE "video_packages" ADD CONSTRAINT "video_packages_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

