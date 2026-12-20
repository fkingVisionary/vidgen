CREATE TABLE "studio_engine_imports" (
  "plan_key" TEXT PRIMARY KEY,
  "digest" TEXT NOT NULL,
  "project_id" UUID NOT NULL,
  "seconds" INTEGER[] NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "studio_engine_imports_project_id_fkey" FOREIGN KEY ("project_id")
    REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "studio_engine_imports_project_id_key" ON "studio_engine_imports"("project_id");
