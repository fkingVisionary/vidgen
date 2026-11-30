-- How a channel's videos are written (script-style.ts). Every existing guide version keeps the documentary style.
ALTER TABLE "channel_style_guides" ADD COLUMN "script_style" TEXT NOT NULL DEFAULT 'DOCUMENTARY';
