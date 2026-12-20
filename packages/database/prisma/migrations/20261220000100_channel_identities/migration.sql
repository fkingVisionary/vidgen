-- Separate from the original default kit and from each immutable order snapshot.
ALTER TABLE "studio_members" ADD COLUMN "identity_library" JSONB;
