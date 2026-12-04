-- CreateTable
CREATE TABLE "requirement_links" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "requirement_id" TEXT NOT NULL,
    "related_requirement_id" TEXT NOT NULL,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "requirement_links_requirement_id_fkey" FOREIGN KEY ("requirement_id") REFERENCES "requirements" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "requirement_links_related_requirement_id_fkey" FOREIGN KEY ("related_requirement_id") REFERENCES "requirements" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE UNIQUE INDEX "requirement_links_requirement_id_related_requirement_id_key" ON "requirement_links"("requirement_id", "related_requirement_id");

-- CreateIndex
CREATE INDEX "requirement_links_related_requirement_id_idx" ON "requirement_links"("related_requirement_id");
