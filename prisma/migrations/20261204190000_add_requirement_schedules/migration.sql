-- AlterTable
ALTER TABLE "requirements" ADD COLUMN "dev_start_at" DATETIME;
ALTER TABLE "requirements" ADD COLUMN "dev_end_at" DATETIME;
ALTER TABLE "requirements" ADD COLUMN "qa_start_at" DATETIME;
ALTER TABLE "requirements" ADD COLUMN "qa_end_at" DATETIME;

-- 原有开始/结束时间迁移为研发排期
UPDATE "requirements" SET "dev_start_at" = "start_at", "dev_end_at" = "due_at";
