export async function migrateCatalogLocationPrices(queryable) {
  await queryable.query(`
    CREATE TABLE IF NOT EXISTS catalog_location_prices (
      product_id BIGINT NOT NULL REFERENCES catalog_products(id) ON DELETE CASCADE,
      location_id BIGINT NOT NULL REFERENCES locations(id) ON DELETE CASCADE,
      price_primary TEXT NOT NULL,
      PRIMARY KEY (product_id, location_id)
    );
    CREATE INDEX IF NOT EXISTS catalog_location_prices_location_idx
      ON catalog_location_prices (location_id, product_id);
  `);
}
