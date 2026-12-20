export const SAFE_CONTENT_ASSET = /^asset-([0-9a-f]{64})\.(jpg|png|webp|mp4|webm)$/i;
export const SAFE_SCENE_ASSET = /^scene-[0-9a-f-]{36}\.(?:jpg|png|webp|mp4|webm)$/i;
export const SAFE_BACKGROUND = /^background-[0-9a-f-]{36}\.(?:jpg|png|webp)$/i;

export function collectAssetUrls(value, prefixes, result = new Set()) {
  if (typeof value === 'string') {
    if (prefixes.some((prefix) => value.startsWith(prefix))) result.add(value);
    return result;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectAssetUrls(item, prefixes, result);
    return result;
  }
  if (!value || typeof value !== 'object') return result;
  for (const item of Object.values(value)) collectAssetUrls(item, prefixes, result);
  return result;
}

const MANAGED_ASSET_NAMES = [
  ['/site-assets/content/', SAFE_CONTENT_ASSET],
  ['/site-assets/scene/', SAFE_SCENE_ASSET],
  ['/site-assets/screens/', SAFE_BACKGROUND]
];

export const MANAGED_ASSET_PREFIXES = Object.freeze(MANAGED_ASSET_NAMES.map(([prefix]) => prefix));

export function isManagedAssetReference(url) {
  return typeof url === 'string' && MANAGED_ASSET_NAMES.some(([prefix, pattern]) =>
    url.startsWith(prefix) && pattern.test(url.slice(prefix.length)));
}
