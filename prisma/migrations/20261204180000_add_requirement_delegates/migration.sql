-- CreateTable
CREATE TABLE "requirement_delegates" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "requirement_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "granted_by_id" TEXT NOT NULL,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "requirement_delegates_requirement_id_fkey" FOREIGN KEY ("requirement_id") REFERENCES "requirements" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "requirement_delegates_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "requirement_delegates_granted_by_id_fkey" FOREIGN KEY ("granted_by_id") REFERENCES "users" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE UNIQUE INDEX "requirement_delegates_requirement_id_user_id_scope_key" ON "requirement_delegates"("requirement_id", "user_id", "scope");

-- CreateIndex
CREATE INDEX "requirement_delegates_user_id_idx" ON "requirement_delegates"("user_id");
