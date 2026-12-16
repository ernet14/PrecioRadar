import assert from "node:assert/strict";
import test from "node:test";
import { normalizeProductName } from "../src/lib/utils/text";
import type { ProviderProduct, StoreProvider } from "../src/providers/stores/types";
import {
  persistProductOfferViewResult,
  persistSearchResultGroups,
} from "../src/services/priceSnapshotService";
import { getProductDetailResultBySlug } from "../src/services/productService";
import { searchProducts } from "../src/services/searchService";

type StoredStore = {
  id: string;
  slug: string;
  name: string;
  baseUrl: string;
  deletedAt: Date | null;
  isDemo: boolean;
  active: boolean;
};

type StoredCategory = {
  id: string;
  slug: string;
  name: string;
  deletedAt: Date | null;
};

type StoredProduct = {
  id: string;
  slug: string;
  name: string;
  normalizedName: string;
  brand: string | null;
  model: string | null;
  categoryId: string;
  imageUrl: string | null;
  aiDescription: string | null;
  isDemo: boolean;
  deletedAt: Date | null;
  updatedAt: Date;
};

type StoredOffer = {
  id: string;
  productId: string;
  storeId: string;
  externalId: string;
  title: string;
  price: number;
  currency: string;
  productUrl: string;
  imageUrl: string | null;
  available: boolean;
  condition: "NEW";
  isDemo: boolean;
  lastCheckedAt: Date;
  updatedAt: Date;
};

type StoredHistory = {
  id: string;
  productId: string;
  storeId: string;
  offerId: string;
  price: number;
  currency: string;
  source: string;
  isDemo: boolean;
  recordedAt: Date;
};

function createFakePrisma() {
  const stores = new Map<string, StoredStore>();
  const categories = new Map<string, StoredCategory>();
  const products = new Map<string, StoredProduct>();
  const offers = new Map<string, StoredOffer>();
  const history: StoredHistory[] = [];
  let seq = 1;

  const nextId = (prefix: string) => `${prefix}-${seq++}`;

  const client = {
    store: {
      async upsert({ where, create }: { where: { slug: string }; create: { slug: string; name: string; baseUrl: string } }) {
        const existing = Array.from(stores.values()).find((s) => s.slug === where.slug);
        if (existing) return existing;
        const created: StoredStore = {
          id: nextId("store"),
          slug: create.slug,
          name: create.name,
          baseUrl: create.baseUrl,
          deletedAt: null,
          isDemo: false,
          active: true,
        };
        stores.set(created.id, created);
        return created;
      },
      async findFirst({ where }: { where: { slug: string } }) {
        return Array.from(stores.values()).find((s) => s.slug === where.slug && !s.deletedAt) ?? null;
      },
    },
    category: {
      async upsert({ where, create }: { where: { slug: string }; create: { slug: string; name: string } }) {
        const existing = Array.from(categories.values()).find((c) => c.slug === where.slug);
        if (existing) return existing;
        const created: StoredCategory = {
          id: nextId("cat"),
          slug: create.slug,
          name: create.name,
          deletedAt: null,
        };
        categories.set(created.id, created);
        return created;
      },
    },
    product: {
      async findUnique({ where }: { where: { slug: string } }) {
        const product = Array.from(products.values()).find((p) => p.slug === where.slug);
        if (!product) return null;
        return {
          ...product,
          offers: Array.from(offers.values()).filter((o) => o.productId === product.id && !o.isDemo),
        };
      },
      async findFirst({ where }: { where: { slug: string; deletedAt?: null; isDemo?: boolean } }) {
        const product = Array.from(products.values()).find(
          (p) =>
            p.slug === where.slug &&
            (where.deletedAt === undefined || p.deletedAt === null) &&
            (where.isDemo === undefined || p.isDemo === where.isDemo),
        );
        if (!product) return null;
        return {
          ...product,
          category: categories.get(product.categoryId) ?? null,
          offers: Array.from(offers.values())
            .filter((o) => o.productId === product.id && !o.isDemo)
            .map((o) => ({ ...o, store: stores.get(o.storeId)! })),
        };
      },
      async findMany() {
        return [];
      },
      async upsert({
        where,
        create,
        update,
      }: {
        where: { slug: string };
        create: {
          slug: string;
          name: string;
          normalizedName: string;
          brand: string | null;
          model: string | null;
          categoryId: string;
          imageUrl: string | null;
          isDemo: boolean;
        };
        update: { imageUrl?: string | null };
      }) {
        const existing = Array.from(products.values()).find((p) => p.slug === where.slug);
        if (existing) {
          if (update.imageUrl !== undefined) existing.imageUrl = update.imageUrl;
          existing.updatedAt = new Date();
          return existing;
        }
        const created: StoredProduct = {
          id: nextId("prod"),
          slug: create.slug,
          name: create.name,
          normalizedName: create.normalizedName,
          brand: create.brand,
          model: create.model,
          categoryId: create.categoryId,
          imageUrl: create.imageUrl,
          aiDescription: null,
          isDemo: create.isDemo,
          deletedAt: null,
          updatedAt: new Date(),
        };
        products.set(created.id, created);
        return created;
      },
      async update({ where, data }: { where: { id: string }; data: Partial<StoredProduct> }) {
        const existing = products.get(where.id)!;
        Object.assign(existing, data, { updatedAt: new Date() });
        return existing;
      },
    },
    productOffer: {
      async findFirst({ where }: { where: { storeId: string; externalId: string } }) {
        const found = Array.from(offers.values()).find(
          (o) => o.storeId === where.storeId && o.externalId === where.externalId,
        );
        if (!found) return null;
        const prod = products.get(found.productId)!;
        return {
          ...found,
          product: {
            ...prod,
            offers: Array.from(offers.values()).filter((o) => o.productId === prod.id && !o.isDemo),
          },
        };
      },
      async create({ data }: { data: Omit<StoredOffer, "id" | "updatedAt"> }) {
        const created: StoredOffer = {
          ...data,
          id: nextId("offer"),
          updatedAt: new Date(),
        };
        offers.set(created.id, created);
        return created;
      },
      async update({ where, data }: { where: { id: string }; data: Partial<StoredOffer> }) {
        const existing = offers.get(where.id)!;
        Object.assign(existing, data, { updatedAt: new Date() });
        return existing;
      },
    },
    priceHistory: {
      async findFirst({ where }: { where: { offerId: string; recordedAt?: { gte: Date } } }) {
        return (
          history.find(
            (h) =>
              h.offerId === where.offerId &&
              (!where.recordedAt?.gte || h.recordedAt >= where.recordedAt.gte),
          ) ?? null
        );
      },
      async create({ data }: { data: Omit<StoredHistory, "id"> }) {
        const created: StoredHistory = { ...data, id: nextId("ph") };
        history.push(created);
        return created;
      },
      async findMany({ where }: { where: { offerId: { in: string[] } } }) {
        return history
          .filter((h) => where.offerId.in.includes(h.offerId) && !h.isDemo)
          .sort((a, b) => a.recordedAt.getTime() - b.recordedAt.getTime());
      },
    },
  };

  return {
    client: client as unknown as NonNullable<
      Parameters<typeof persistProductOfferViewResult>[1]
    >["prismaClient"],
    history,
    offers,
    products,
    stores,
    categories,
  };
}

function makeProduct(overrides: Partial<ProviderProduct> & { name: string; storeSlug: string; externalId: string; price: number }): ProviderProduct {
  const storeName =
    overrides.storeName ??
    overrides.storeSlug.charAt(0).toUpperCase() + overrides.storeSlug.slice(1);
  return {
    provider: overrides.storeSlug,
    storeName,
    title: overrides.title ?? overrides.name,
    normalizedName: normalizeProductName(overrides.name),
    brand: overrides.brand ?? null,
    model: overrides.model ?? null,
    ean: overrides.ean ?? null,
    categorySlug: overrides.categorySlug ?? "notebooks",
    imageUrl: overrides.imageUrl ?? null,
    productUrl:
      overrides.productUrl ??
      `https://www.${overrides.storeSlug}.com.ar/item-${overrides.externalId}/p`,
    currency: "ARS",
    condition: "NEW",
    available: overrides.available ?? true,
    isDemo: false,
    lastCheckedAt: overrides.lastCheckedAt ?? new Date("2026-12-16T12:00:00.000Z"),
    ...overrides,
  };
}

function createProvider(name: string, products: ProviderProduct[]): StoreProvider {
  return {
    name,
    async searchProducts() {
      return products;
    },
    async searchProductsByEan(ean: string) {
      return products.filter((p) => (p.ean ?? "").replace(/\D/g, "") === ean);
    },
    async getProductByUrl() {
      return null;
    },
    async getCurrentPrice() {
      return null;
    },
    normalizeProductData(data: unknown) {
      return data as ProviderProduct;
    },
  };
}

const emptyProvider = createProvider("empty", []);

test("resultado real recién encontrado persiste antes de responder y abre ficha al primer clic y al recargar", async () => {
  const db = createFakePrisma();
  const rtx5070 = makeProduct({
    storeSlug: "cetrogar",
    storeName: "Cetrogar",
    externalId: "6691",
    name: "Placa de Video 12GB MSI RTX5070 Ventus 2x OC",
    brand: "MSI",
    ean: "215258",
    categorySlug: "componentes-pc",
    price: 2_403_799,
  });

  const search = await searchProducts("RTX 5070", {
    mercadoLibreProvider: emptyProvider,
    vtexProviders: [createProvider("cetrogar", [rtx5070])],
    persistGroups: (groups) =>
      persistSearchResultGroups(groups, {
        persistOffer: (offer, opts) =>
          persistProductOfferViewResult(offer, { ...opts, prismaClient: db.client }),
      }),
  });

  assert.equal(search.usedDemoFallback, false);
  assert.equal(search.persistenceStatus, "ok");
  assert.equal(search.exactMatches.length, 1);

  const item = search.exactMatches[0];
  assert.equal(item.detailAvailable, true);
  assert.equal(item.product.slug, "placa-de-video-12gb-msi-rtx5070-ventus-2x-oc");

  // Primer clic en «Ver comparación»
  const firstOpen = await getProductDetailResultBySlug(item.product.slug, {
    prismaClient: db.client,
    enableLiveFallback: false,
  });
  assert.equal(firstOpen.status, "found");
  assert.equal(firstOpen.source, "database");
  assert.equal(firstOpen.product.name, rtx5070.name);
  assert.equal(firstOpen.product.bestOffer.price, 2_403_799);

  // Recarga / URL directa
  const reload = await getProductDetailResultBySlug(item.product.slug, {
    prismaClient: db.client,
    enableLiveFallback: false,
  });
  assert.equal(reload.status, "found");
  assert.equal(reload.source, "database");
  assert.equal(reload.product.slug, item.product.slug);
});

test("búsqueda por EAN y apertura directa por enlace ean-... agrupa ambas tiendas correctamente", async () => {
  const db = createFakePrisma();
  const jumboLenovo = makeProduct({
    storeSlug: "jumbo",
    storeName: "Jumbo",
    externalId: "52197",
    name: "Notebook Lenovo 294946y G450",
    brand: "LENOVO",
    ean: "884942526060",
    price: 1_450_000,
  });
  const veaLenovo = makeProduct({
    storeSlug: "vea",
    storeName: "Vea",
    externalId: "52197",
    name: "Notebook Lenovo G450 294946y",
    brand: "LENOVO",
    ean: "884942526060",
    price: 1_510_000,
  });

  const providers = [
    createProvider("jumbo", [jumboLenovo]),
    createProvider("vea", [veaLenovo]),
  ];

  // Búsqueda directa por EAN
  const search = await searchProducts("884942526060", {
    mercadoLibreProvider: emptyProvider,
    vtexProviders: providers,
    persistGroups: (groups) =>
      persistSearchResultGroups(groups, {
        persistOffer: (offer, opts) =>
          persistProductOfferViewResult(offer, { ...opts, prismaClient: db.client }),
      }),
  });

  assert.equal(search.usedDemoFallback, false);
  assert.equal(search.exactMatches.length, 1);
  assert.equal(search.exactMatches[0].product.slug, "ean-884942526060");
  assert.equal(search.exactMatches[0].product.offers.length, 2);
  assert.equal(search.exactMatches[0].detailAvailable, true);

  // Ambos stores se persistieron (aunque tenían distinto normalizedName)
  const detail = await getProductDetailResultBySlug("ean-884942526060", {
    prismaClient: db.client,
    enableLiveFallback: false,
  });
  assert.equal(detail.status, "found");
  assert.equal(detail.product.offers.length, 2);
  assert.deepEqual(
    detail.product.offers.map((o) => o.storeSlug),
    ["jumbo", "vea"],
  );

  // También funciona por URL directa sobre una base vacía vía live lookup EAN
  const emptyDb = createFakePrisma();
  const directLive = await getProductDetailResultBySlug("ean-884942526060", {
    prismaClient: emptyDb.client,
    vtexProviders: providers,
    persistGroups: (groups) =>
      persistSearchResultGroups(groups, {
        persistOffer: (offer, opts) =>
          persistProductOfferViewResult(offer, { ...opts, prismaClient: emptyDb.client }),
      }),
  });
  assert.equal(directLive.status, "found");
  assert.equal(directLive.product.offers.length, 2);

  // Recarga posterior lee directamente desde la base
  const afterDirectReload = await getProductDetailResultBySlug("ean-884942526060", {
    prismaClient: emptyDb.client,
    enableLiveFallback: false,
  });
  assert.equal(afterDirectReload.status, "found");
  assert.equal(afterDirectReload.source, "database");
  assert.equal(afterDirectReload.product.offers.length, 2);
});

test("búsqueda mantiene separadas variantes Gigabyte 1 TB y 1,5 TB y agrupa mismo Lenovo en dos tiendas", async () => {
  const db = createFakePrisma();
  const giga1tb = makeProduct({
    storeSlug: "oncity",
    storeName: "OnCity",
    externalId: "155089",
    name: "Notebook Gigabyte Gaming A16 i7-13620H 32GB 1TB RTX 5070",
    brand: "Gigabyte",
    ean: "810162142902-32-1000",
    price: 5_493_538,
  });
  const giga15tb = makeProduct({
    storeSlug: "oncity",
    storeName: "OnCity",
    externalId: "155095",
    name: "Notebook Gigabyte Gaming A16 i7-13620H 32GB 1.5TB RTX 5070",
    brand: "Gigabyte",
    ean: "810162142902-32-1500",
    price: 5_703_589,
  });

  const gigaSearch = await searchProducts("Gigabyte RTX 5070", {
    mercadoLibreProvider: emptyProvider,
    vtexProviders: [createProvider("oncity", [giga1tb, giga15tb])],
    persistGroups: (groups) =>
      persistSearchResultGroups(groups, {
        persistOffer: (offer, opts) =>
          persistProductOfferViewResult(offer, { ...opts, prismaClient: db.client }),
      }),
  });

  assert.equal(gigaSearch.exactMatches.length, 2);
  assert.notEqual(
    gigaSearch.exactMatches[0].product.slug,
    gigaSearch.exactMatches[1].product.slug,
  );
  assert.equal(gigaSearch.exactMatches[0].product.offers.length, 1);
  assert.equal(gigaSearch.exactMatches[1].product.offers.length, 1);
  assert.equal(
    gigaSearch.exactMatches.some((item) => item.product.slug === "gigabyte-13620h"),
    false,
  );

  // Mismo producto en dos tiendas con títulos distintos y mismo EAN
  const cetrogarLenovo = makeProduct({
    storeSlug: "cetrogar",
    storeName: "Cetrogar",
    externalId: "2295",
    name: "Notebook Lenovo IPSlim 3 15ABR8 15.6 R7 8/512GB W11 FHD",
    brand: "Lenovo",
    ean: "199275047121",
    price: 1_999_999,
  });
  const naldoLenovo = makeProduct({
    storeSlug: "naldo",
    storeName: "Naldo",
    externalId: "51015",
    name: 'Notebook Lenovo Ips 3 15abr8 R7 5825u 15.6" 8/512gb',
    brand: "LENOVO",
    ean: "199275047121",
    price: 2_929_999,
  });

  const lenovoSearch = await searchProducts("notebook Lenovo", {
    mercadoLibreProvider: emptyProvider,
    vtexProviders: [
      createProvider("cetrogar", [cetrogarLenovo]),
      createProvider("naldo", [naldoLenovo]),
    ],
    persistGroups: (groups) =>
      persistSearchResultGroups(groups, {
        persistOffer: (offer, opts) =>
          persistProductOfferViewResult(offer, { ...opts, prismaClient: db.client }),
      }),
  });

  assert.equal(lenovoSearch.exactMatches.length, 1);
  assert.equal(lenovoSearch.exactMatches[0].product.slug, "ean-199275047121");
  assert.equal(lenovoSearch.exactMatches[0].product.offers.length, 2);
});

test("si falla la base al buscar o al abrir la ficha, no usa demo ni dice «producto no encontrado»", async () => {
  const rtx5070 = makeProduct({
    storeSlug: "cetrogar",
    storeName: "Cetrogar",
    externalId: "6691",
    name: "Placa de Video 12GB MSI RTX5070 Ventus 2x OC",
    brand: "MSI",
    ean: "215258",
    categorySlug: "componentes-pc",
    price: 2_403_799,
  });

  // 1) Búsqueda con persistencia fallida: conserva resultado real y link a tienda, sin demo
  const failedSearch = await searchProducts("RTX 5070", {
    mercadoLibreProvider: emptyProvider,
    vtexProviders: [createProvider("cetrogar", [rtx5070])],
    persistGroups: async (groups) => ({
      databaseStatus: "error",
      failedSlugs: new Set(groups.map((g) => g.slug)),
      persistedSlugs: new Map(),
    }),
  });

  assert.equal(failedSearch.usedDemoFallback, false);
  assert.equal(failedSearch.persistenceStatus, "error");
  assert.equal(failedSearch.exactMatches[0].detailAvailable, false);
  assert.equal(failedSearch.exactMatches[0].bestOffer?.productUrl, rtx5070.productUrl);
  assert.match(failedSearch.exactMatches[0].detailUnavailableReason ?? "", /tienda/i);

  // 2) Ficha con error temporal de DB: devuelve database_error (ni not_found ni demo)
  const brokenPrisma = {
    product: {
      async findFirst() {
        throw new Error("Authentication failed against the database server");
      },
    },
  } as unknown as NonNullable<Parameters<typeof getProductDetailResultBySlug>[1]>["prismaClient"];

  // Incluso para un slug que existe en mockStoreProducts, una falla de DB NO cae a demo
  const lookup = await getProductDetailResultBySlug("samsung-galaxy-a55-5g-256gb", {
    prismaClient: brokenPrisma,
  });
  assert.deepEqual(lookup, { status: "database_error", reason: "query_failed" });
});

test("una URL inválida sigue devolviendo not_found", async () => {
  const db = createFakePrisma();
  const lookup = await getProductDetailResultBySlug("producto-que-no-existe-xyz", {
    prismaClient: db.client,
    vtexProviders: [emptyProvider],
  });

  assert.deepEqual(lookup, { status: "not_found" });
});

test("preserva enlaces válidos existentes (msi-rtx5070) sin romperlos ni reasignar historial por nombre", async () => {
  const db = createFakePrisma();
  const rtx5070 = makeProduct({
    storeSlug: "cetrogar",
    storeName: "Cetrogar",
    externalId: "6691",
    name: "Placa de Video 12GB MSI RTX5070 Ventus 2x OC",
    brand: "MSI",
    ean: "215258",
    categorySlug: "componentes-pc",
    price: 2_403_799,
  });

  // Simulamos que msi-rtx5070 ya existía en producción desde antes del fix
  const initial = await persistProductOfferViewResult(rtx5070, {
    preferredSlug: "msi-rtx5070",
    canonicalKey: null,
    prismaClient: db.client,
  });
  assert.deepEqual(initial, { ok: true, slug: "msi-rtx5070" });

  // Nueva búsqueda con el slug por nombre NO huérfana msi-rtx5070
  const search = await searchProducts("RTX 5070", {
    mercadoLibreProvider: emptyProvider,
    vtexProviders: [createProvider("cetrogar", [rtx5070])],
    persistGroups: (groups) =>
      persistSearchResultGroups(groups, {
        persistOffer: (offer, opts) =>
          persistProductOfferViewResult(offer, { ...opts, prismaClient: db.client }),
      }),
  });

  assert.equal(search.exactMatches[0].product.slug, "msi-rtx5070");
  const legacyDetail = await getProductDetailResultBySlug("msi-rtx5070", {
    prismaClient: db.client,
    enableLiveFallback: false,
  });
  assert.equal(legacyDetail.status, "found");
  assert.equal(legacyDetail.product.offers.length, 1);
});
