-- Migración aditiva e idempotente (Search Engine v2 — Etapas 4, 5, 6 y 7).
-- NO elimina tablas ni datos existentes. Para aplicar en producción usar
-- ejecución manual + `prisma migrate resolve --applied 20261217000000_search_engine_v2`.

-- 1. Product: identificadores, demanda y programación de descubrimiento
ALTER TABLE "Product"
  ADD COLUMN IF NOT EXISTS "ean" TEXT,
  ADD COLUMN IF NOT EXISTS "mpn" TEXT,
  ADD COLUMN IF NOT EXISTS "variantKey" TEXT,
  ADD COLUMN IF NOT EXISTS "searchHits" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "lastSearchedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "nextDiscoveryAt" TIMESTAMP(3);

CREATE INDEX IF NOT EXISTS "Product_ean_idx" ON "Product"("ean");
CREATE INDEX IF NOT EXISTS "Product_searchHits_idx" ON "Product"("searchHits");
CREATE INDEX IF NOT EXISTS "Product_nextDiscoveryAt_idx" ON "Product"("nextDiscoveryAt");

-- 2. ProductOffer: desglose real de precios, metadatos y control de fallos
ALTER TABLE "ProductOffer"
  ADD COLUMN IF NOT EXISTS "listPrice" DECIMAL(14,2),
  ADD COLUMN IF NOT EXISTS "cashPrice" DECIMAL(14,2),
  ADD COLUMN IF NOT EXISTS "transferPrice" DECIMAL(14,2),
  ADD COLUMN IF NOT EXISTS "installmentsCount" INTEGER,
  ADD COLUMN IF NOT EXISTS "installmentAmount" DECIMAL(14,2),
  ADD COLUMN IF NOT EXISTS "installmentsInterestFree" BOOLEAN,
  ADD COLUMN IF NOT EXISTS "totalFinancedPrice" DECIMAL(14,2),
  ADD COLUMN IF NOT EXISTS "shippingCost" DECIMAL(14,2),
  ADD COLUMN IF NOT EXISTS "freeShipping" BOOLEAN,
  ADD COLUMN IF NOT EXISTS "ean" TEXT,
  ADD COLUMN IF NOT EXISTS "sku" TEXT,
  ADD COLUMN IF NOT EXISTS "matchConfidence" INTEGER NOT NULL DEFAULT 100,
  ADD COLUMN IF NOT EXISTS "priceVerified" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS "lastError" TEXT,
  ADD COLUMN IF NOT EXISTS "consecutiveFailures" INTEGER NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS "ProductOffer_ean_idx" ON "ProductOffer"("ean");
CREATE INDEX IF NOT EXISTS "ProductOffer_available_lastCheckedAt_idx" ON "ProductOffer"("available", "lastCheckedAt");

-- 3. SearchLog: término normalizado y conteo de resultados (sin PII)
ALTER TABLE "SearchLog"
  ADD COLUMN IF NOT EXISTS "normalizedQuery" TEXT,
  ADD COLUMN IF NOT EXISTS "resultsCount" INTEGER NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS "SearchLog_normalizedQuery_createdAt_idx" ON "SearchLog"("normalizedQuery", "createdAt");
CREATE INDEX IF NOT EXISTS "SearchLog_resultsCount_createdAt_idx" ON "SearchLog"("resultsCount", "createdAt");

-- 4. SearchSynonym
CREATE TABLE IF NOT EXISTS "SearchSynonym" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "term" TEXT NOT NULL,
  "canonicalTerm" TEXT NOT NULL,
  "hits" INTEGER NOT NULL DEFAULT 1,
  "source" TEXT NOT NULL DEFAULT 'learned',
  "active" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "SearchSynonym_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "SearchSynonym_term_key" ON "SearchSynonym"("term");
CREATE INDEX IF NOT EXISTS "SearchSynonym_active_hits_idx" ON "SearchSynonym"("active", "hits");
CREATE INDEX IF NOT EXISTS "SearchSynonym_canonicalTerm_idx" ON "SearchSynonym"("canonicalTerm");

-- 5. DiscoveredMerchant
CREATE TABLE IF NOT EXISTS "DiscoveredMerchant" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "host" TEXT NOT NULL,
  "seenCount" INTEGER NOT NULL DEFAULT 1,
  "sampleQueries" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "status" TEXT NOT NULL DEFAULT 'candidate',
  "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "DiscoveredMerchant_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "DiscoveredMerchant_host_key" ON "DiscoveredMerchant"("host");
CREATE INDEX IF NOT EXISTS "DiscoveredMerchant_status_seenCount_idx" ON "DiscoveredMerchant"("status", "seenCount");

-- 6. DiscoveryJob (cola persistente de descubrimiento)
CREATE TABLE IF NOT EXISTS "DiscoveryJob" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "jobType" TEXT NOT NULL,
  "dedupeKey" TEXT NOT NULL,
  "payload" JSONB NOT NULL,
  "providerSlug" TEXT,
  "priority" INTEGER NOT NULL DEFAULT 50,
  "status" TEXT NOT NULL DEFAULT 'pending',
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "maxAttempts" INTEGER NOT NULL DEFAULT 3,
  "runAfter" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "lockedAt" TIMESTAMP(3),
  "lockedBy" TEXT,
  "lastError" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "DiscoveryJob_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "DiscoveryJob_dedupeKey_key" ON "DiscoveryJob"("dedupeKey");
CREATE INDEX IF NOT EXISTS "DiscoveryJob_status_runAfter_priority_idx" ON "DiscoveryJob"("status", "runAfter", "priority");
CREATE INDEX IF NOT EXISTS "DiscoveryJob_providerSlug_status_runAfter_idx" ON "DiscoveryJob"("providerSlug", "status", "runAfter");

-- 7. RLS deny-all para nuevas tablas (consistente con 20260527120000_harden_rls)
ALTER TABLE IF EXISTS "SearchSynonym" ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS "DiscoveredMerchant" ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS "DiscoveryJob" ENABLE ROW LEVEL SECURITY;
