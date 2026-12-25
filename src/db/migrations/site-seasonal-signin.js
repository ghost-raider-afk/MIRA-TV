export async function migrateSiteSeasonalSignIn(pool) {
  await pool.query('ALTER TABLE site_settings ADD COLUMN IF NOT EXISTS signin_seasonal_enabled BOOLEAN NOT NULL DEFAULT FALSE');
}
