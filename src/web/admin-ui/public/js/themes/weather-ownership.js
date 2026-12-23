// Both the server contract and the canonical renderer resolve the same source.
// A migrated weather element is configuration input, not a second widget.
export function hasWeatherCoordinates(settings) {
  const valid = (value, limit) => value !== null && value !== undefined && value !== ''
    && Number.isFinite(Number(value)) && Math.abs(Number(value)) <= limit;
  return valid(settings?.latitude, 90) && valid(settings?.longitude, 180);
}

export function resolveThemeWeatherSource(theme, scene) {
  const utility = theme?.utility_slot;
  if (!theme || ['legacy', 'constructor'].includes(theme.preset_id) || utility?.mode !== 'weather') return null;
  const source = utility.weather && typeof utility.weather === 'object' ? utility.weather : {};
  let resolved = source;
  if (!hasWeatherCoordinates(source) && utility.weather_element_id) {
    const elements = Array.isArray(scene?.elements) ? scene.elements : [];
    const legacy = elements.find((element) =>
      element?.id === utility.weather_element_id && element?.type === 'weather'
    );
    if (legacy?.weather) resolved = { ...source, ...legacy.weather };
  }
  return { ...resolved, enabled: resolved.enabled !== false };
}

export function themeOwnsWeather(settings) {
  return Boolean(settings && settings.enabled === true && hasWeatherCoordinates(settings));
}
