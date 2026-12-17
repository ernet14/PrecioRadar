-- Migración aditiva: alerta por cualquier baja desde precio base (ANY_DROP)
-- y reintentos por canal sin duplicar notificaciones entregadas (AlertDelivery).
-- No modifica ni elimina datos existentes.

ALTER TYPE "AlertType" ADD VALUE IF NOT EXISTS 'ANY_DROP';

ALTER TABLE "Alert" ADD COLUMN IF NOT EXISTS "referencePrice" DECIMAL(14,2);

CREATE TABLE IF NOT EXISTS "AlertDelivery" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "alertId" UUID NOT NULL,
  "userId" UUID NOT NULL,
  "bucket" TEXT NOT NULL,
  "channel" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "attempts" INTEGER NOT NULL DEFAULT 1,
  "lastError" TEXT,
  "payload" JSONB NOT NULL,
  "nextRetryAt" TIMESTAMP(3),
  "sentAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "AlertDelivery_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "AlertDelivery_alertId_fkey" FOREIGN KEY ("alertId") REFERENCES "Alert"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "AlertDelivery_alertId_bucket_channel_key" ON "AlertDelivery"("alertId", "bucket", "channel");
CREATE INDEX IF NOT EXISTS "AlertDelivery_status_nextRetryAt_idx" ON "AlertDelivery"("status", "nextRetryAt");
CREATE INDEX IF NOT EXISTS "AlertDelivery_userId_createdAt_idx" ON "AlertDelivery"("userId", "createdAt");

ALTER TABLE IF EXISTS "AlertDelivery" ENABLE ROW LEVEL SECURITY;
