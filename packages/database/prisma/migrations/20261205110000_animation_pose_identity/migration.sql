-- Data only. Poses were drawn from the character's costume but not its face, so the guide lost his beard between
-- poses. Poses now carry the face and are checked against the base drawing: every pose is retired to be redrawn.
UPDATE "cast_poses" SET "status" = 'RETIRED', "updated_at" = now() WHERE "status" <> 'RETIRED';
-- The FICTION guide "Thijs" was split as if his name were a plural ("Thij 1", "Thij 2", "Thij 3"): retire the split.
UPDATE "cast_characters" SET "status" = 'RETIRED', "updated_at" = now()
  WHERE "status" <> 'RETIRED' AND "basis" = 'FICTION' AND "description" LIKE 'one single %';
