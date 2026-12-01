-- Long videos run 8 to 15 minutes by default (under 8 minutes a video cannot carry mid-roll ads).
ALTER TABLE "channels" ALTER COLUMN "target_minutes_max" SET DEFAULT 15;
