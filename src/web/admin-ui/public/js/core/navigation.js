import { pageName } from './config.js';

export const ROUTE_DEFINITIONS = Object.freeze([
  Object.freeze({ path: '/', page: 'overview', section: 'overview', title: 'Мониторинг', prefetch: false }),
  Object.freeze({ path: '/locations', page: 'locations', section: 'monitors', title: 'Торговые точки', prefetch: true }),
  Object.freeze({ path: '/screens', page: 'screens', section: 'monitors', title: 'Мониторы', prefetch: true }),
  Object.freeze({ path: '/connect-tv', page: 'connect-tv', section: 'monitors', title: 'Подключить ТВ', prefetch: true }),
  Object.freeze({ path: '/screen-editor', page: 'screen-editor', section: 'monitors', title: 'Настройки монитора', prefetch: true }),
  Object.freeze({ path: '/scene', page: 'scene', section: 'scene', title: 'Редактор сцены', prefetch: true }),
  Object.freeze({ path: '/catalog', page: 'catalog', section: 'catalog', title: 'Каталог', prefetch: true }),
  Object.freeze({ path: '/trash', page: 'trash', section: 'settings', title: 'Корзина', prefetch: true }),
  Object.freeze({ path: '/approvals', page: 'approvals', section: 'approvals', title: 'Заявки', prefetch: true }),
  Object.freeze({ path: '/settings', page: 'settings', section: 'settings', title: 'Настройки сайта', prefetch: true }),
  Object.freeze({ path: '/events', page: 'events', section: 'settings', title: 'Журнал событий', prefetch: true }),
  Object.freeze({ path: '/profile', page: 'profile', section: 'settings', title: 'Профиль', prefetch: true })
]);

const ROUTE_BY_PAGE = new Map(ROUTE_DEFINITIONS.map((route) => [route.page, route]));
const ROUTE_BY_PATH = new Map(ROUTE_DEFINITIONS.map((route) => [route.path, route]));
const ROUTE_PATHS = new Set(ROUTE_DEFINITIONS.map((route) => route.path));

export function canonicalRoutePath(pathname) {
  const source = String(pathname || '/');
  if (source === '/index.html' || source === '/index') return '/';
  if (source === '/animation.html' || source === '/animation' || source === '/playlist.html' || source === '/playlist') return '/scene';
  if (source.endsWith('.html')) return source.slice(0, -5) || '/';
  return source;
}

export function routePageForPath(pathname, fallback = '') {
  return ROUTE_BY_PATH.get(canonicalRoutePath(pathname))?.page || fallback;
}

export function isAppRoutePath(pathname) {
  return ROUTE_PATHS.has(canonicalRoutePath(pathname));
}

export const PREFETCH_ROUTE_PATHS = Object.freeze(ROUTE_DEFINITIONS.filter((route) => route.prefetch).map((route) => route.path));

const CONTEXT_LINKS = Object.freeze({
  overview: Object.freeze([]),
  monitors: Object.freeze([['Мониторы', '/screens'], ['Торговые точки', '/locations'], ['Подключить ТВ', '/connect-tv']]),
  scene: Object.freeze([]),
  catalog: Object.freeze([]),
  approvals: Object.freeze([]),
  settings: Object.freeze([['Настройки сайта', '/settings'], ['Журнал событий', '/events'], ['Корзина', '/trash'], ['Профиль', '/profile']])
});

export function contextLinksForSection(section) {
  return CONTEXT_LINKS[section] || CONTEXT_LINKS.overview;
}

export const MANAGER_PRIMARY_ROUTES = Object.freeze([
  Object.freeze({ key: 'manager-locations', label: 'Торговые точки', href: '/manager#manager-locations' }),
  Object.freeze({ key: 'manager-catalog', label: 'Каталог', href: '/manager#manager-catalog-title' }),
  Object.freeze({ key: 'manager-requests', label: 'Мои заявки', href: '/manager#manager-proposals-title' })
]);

export const DESKTOP_PRIMARY_ROUTES = Object.freeze([
  Object.freeze({ key: 'overview', label: 'Мониторинг', href: '/' }),
  Object.freeze({ key: 'monitors', label: 'TV-сеть', href: '/screens' }),
  Object.freeze({ key: 'scene', label: 'Редактор сцены', href: '/scene' }),
  Object.freeze({ key: 'catalog', label: 'Каталог', href: '/catalog' }),
  Object.freeze({ key: 'approvals', label: 'Заявки', href: '/approvals' }),
  Object.freeze({ key: 'settings', label: 'Настройки', href: '/settings' })
]);

export const PRIMARY_ROUTES = Object.freeze([
  Object.freeze({ key: 'monitors', label: 'TV-сеть', href: '/screens', icon: 'monitor' }),
  Object.freeze({ key: 'scene', label: 'Редактор сцены', mobileLabel: 'Сцена', href: '/scene', icon: 'scene' }),
  Object.freeze({ key: 'catalog', label: 'Каталог', href: '/catalog', icon: 'catalog' }),
  Object.freeze({ key: 'approvals', label: 'Заявки', href: '/approvals', icon: 'approvals' }),
  Object.freeze({ key: 'settings', label: 'Настройки', href: '/settings', icon: 'settings' })
]);

export function navigationState(currentPage = pageName()) {
  const route = ROUTE_BY_PAGE.get(currentPage) || ROUTE_BY_PAGE.get('overview');
  const contextLinks = CONTEXT_LINKS[route.section] || CONTEXT_LINKS.overview;
  return {
    currentPage,
    section: route.section,
    title: route.title,
    contextLinks,
    hasContext: contextLinks.length > 0
  };
}

export function routeIsActive(href, currentPage = pageName()) {
  if (href === '/') return currentPage === 'overview';
  const target = new URL(href, window.location.origin);
  if (currentPage === 'screen-editor' && canonicalRoutePath(target.pathname) === '/screens') return true;
  if (canonicalRoutePath(window.location.pathname) !== canonicalRoutePath(target.pathname)) return false;
  if (!target.hash) return true;
  return window.location.hash === target.hash;
}
