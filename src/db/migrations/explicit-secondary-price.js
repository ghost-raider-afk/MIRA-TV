// Themed classic layouts previously always drew both prices, even when their
// stored toggle was false. Freeze that existing appearance before making the
// toggle authoritative for every classic theme.
export function preserveSecondaryPrice(settings) {
  const preset = settings?.theme?.preset_id;
  if (settings?.table_style === 'readable' || !['premium', 'chalk', 'brand-premium'].includes(preset) ||
    settings.show_secondary_price === true) return settings;
  return { ...settings, show_secondary_price: true };
}

export async function migrateExplicitSecondaryPrice(queryable) {
  for (const [table, key] of [['screen_drafts', 'screen_id'], ['menu_theme_templates', 'id']]) {
    const { rows } = await queryable.query(`SELECT ${key}, settings_json FROM ${table}`);
    for (const row of rows) {
      const current = typeof row.settings_json === 'string' ? JSON.parse(row.settings_json) : row.settings_json;
      const next = preserveSecondaryPrice(current);
      if (next === current) continue;
      await queryable.query(`UPDATE ${table} SET settings_json=$1 WHERE ${key}=$2`, [JSON.stringify(next), row[key]]);
    }
  }
}
