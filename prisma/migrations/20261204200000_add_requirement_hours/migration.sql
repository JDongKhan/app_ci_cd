-- AlterTable
ALTER TABLE "requirements" ADD COLUMN "dev_hours" REAL;
ALTER TABLE "requirements" ADD COLUMN "qa_hours" REAL;

-- 原有工时评估迁移为研发工时
UPDATE "requirements" SET "dev_hours" = "estimated_hours";
