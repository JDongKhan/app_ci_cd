-- AlterTable
ALTER TABLE "apps" ADD COLUMN "parent_app_id" TEXT;

-- CreateIndex
CREATE INDEX "apps_parent_app_id_idx" ON "apps"("parent_app_id");
