-- AlterTable
ALTER TABLE "users" ADD COLUMN "reports_to_id" TEXT;

-- CreateIndex
CREATE INDEX "users_reports_to_id_idx" ON "users"("reports_to_id");
