-- Data only. The asset QA was too strict (a background judged by the sprite rules, a keyed sprite shown on grey called
-- "a grey background", small brief details): it rejected good pictures and left scenes without their main character.
-- It now fails only real defects; every item it REJECTED is retired so the next render paints it again.
UPDATE "cast_poses" SET "status" = 'RETIRED', "updated_at" = now() WHERE "status" = 'REJECTED';
UPDATE "cast_characters" SET "status" = 'RETIRED', "updated_at" = now() WHERE "status" = 'REJECTED';
UPDATE "cast_props" SET "status" = 'RETIRED', "updated_at" = now() WHERE "status" = 'REJECTED';
UPDATE "cast_sets" SET "status" = 'RETIRED', "updated_at" = now() WHERE "status" = 'REJECTED';
