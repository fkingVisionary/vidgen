-- One project's events of one type, in time order. Additive only: one index on project_events, no column or row
-- changes.
--
-- The Judge panel's actions, the autopilot's last action since a status change, the progress loader's own event types
-- and an episode's holds, answers and budget grants each ask for (project_id, type) ordered or bounded by created_at.
-- With only (project_id, created_at) every one of them walks all of the project's events and filters by type.
--
-- A plain CREATE INDEX holds off writes to project_events while it builds (not reads). Where the table is large,
-- build the same index by hand first with CREATE INDEX CONCURRENTLY under this name: this statement then does nothing.

-- CreateIndex
CREATE INDEX IF NOT EXISTS "project_events_project_id_type_created_at_idx" ON "project_events"("project_id", "type", "created_at");
