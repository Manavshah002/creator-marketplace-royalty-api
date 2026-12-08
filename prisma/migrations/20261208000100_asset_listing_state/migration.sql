ALTER TABLE "Asset"
ADD COLUMN "isListed" BOOLEAN NOT NULL DEFAULT false;

UPDATE "Asset"
SET "isListed" = true
WHERE "status" = 'PUBLISHED';

CREATE INDEX "Asset_status_isListed_createdAt_idx"
ON "Asset"("status", "isListed", "createdAt");
