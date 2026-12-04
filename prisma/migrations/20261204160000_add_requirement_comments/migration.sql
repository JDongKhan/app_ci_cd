-- CreateTable
CREATE TABLE "requirement_comments" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "requirement_id" TEXT NOT NULL,
    "author_id" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" DATETIME NOT NULL,
    CONSTRAINT "requirement_comments_requirement_id_fkey" FOREIGN KEY ("requirement_id") REFERENCES "requirements" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "requirement_comments_author_id_fkey" FOREIGN KEY ("author_id") REFERENCES "users" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX "requirement_comments_requirement_id_idx" ON "requirement_comments"("requirement_id");
