export async function migrateSiteSeasonalText(pool) {
  await pool.query("ALTER TABLE site_settings ADD COLUMN IF NOT EXISTS signin_seasonal_text VARCHAR(32) NOT NULL DEFAULT '2027'");
}
