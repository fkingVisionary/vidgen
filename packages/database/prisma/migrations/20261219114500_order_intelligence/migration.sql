-- AlterTable
ALTER TABLE "studio_members" ADD COLUMN     "brand_kit" JSONB;

-- AlterTable
ALTER TABLE "billing_orders" ADD COLUMN     "creative" JSONB,
ADD COLUMN     "forecast" JSONB,
ADD COLUMN     "scene_edits" JSONB;

-- AlterTable
ALTER TABLE "order_spend" ADD COLUMN     "stage" TEXT NOT NULL DEFAULT 'other';
