-- Data only (no schema change). Two kinds of library item are retired so the next render paints them again with the
-- fixed prompts (nothing is deleted: old renders keep their assets):
-- 1. Every prop: props were drawn with the CHARACTER style anchor as the reference, which turned objects into
--    characters (a window and a door with faces, arms and legs). Props are now drawn as objects from the set anchor.
UPDATE "cast_props" SET "status" = 'RETIRED', "updated_at" = now() WHERE "status" <> 'RETIRED';
-- 2. Every REJECTED item: a rejection is otherwise final under the same style guide, so these stayed missing (the
--    bare grey scenes). A retry is now told the reasons of the attempt before it.
UPDATE "cast_poses" SET "status" = 'RETIRED', "updated_at" = now() WHERE "status" = 'REJECTED';
UPDATE "cast_characters" SET "status" = 'RETIRED', "updated_at" = now() WHERE "status" = 'REJECTED';
UPDATE "cast_sets" SET "status" = 'RETIRED', "updated_at" = now() WHERE "status" = 'REJECTED';
