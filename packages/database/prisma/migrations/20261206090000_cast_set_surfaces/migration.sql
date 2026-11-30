-- Where objects can rest in a set picture (floor line, table and counter tops), read once by a vision call.
ALTER TABLE "cast_sets" ADD COLUMN "surfaces" JSONB;
-- Props that are parts of a place (windows, doors) and props sized by guesswork are retired: drawn again as objects.
UPDATE "cast_props" SET "status" = 'RETIRED', "updated_at" = now() WHERE "status" <> 'RETIRED' AND "key" ~* '(window|pane|door|wall|roof|house|building|bridge|fireplace|chimney|street|canal|stair|gate|shop|tavern|room|shutter)';
