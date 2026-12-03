-- A project created without a target length of its own follows its pinned format's minutes. Additive only: every
-- existing project keeps the target it has (true: its target is its own).
ALTER TABLE "projects" ADD COLUMN "target_minutes_explicit" BOOLEAN NOT NULL DEFAULT true;
