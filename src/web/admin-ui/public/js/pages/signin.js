import { API } from '../core/config.js';
import { api } from '../core/api.js';
import { element, setMessage, setPending } from '../core/dom.js';
import { applyPresentation } from '../core/presentation.js';

function revealPresentation() {
  document.documentElement.dataset.signinPresentation = 'ready';
}

function homeForSession(session) {
  return session?.role === 'manager' ? '/manager' : '/';
}

export function initialiseSignIn() {
  const form = element('signin-form');
  const submit = element('signin-submit');
  if (!(form instanceof HTMLFormElement) || !(submit instanceof HTMLButtonElement)) return;

  let interacting = false;
  let redirecting = false;
  const markInteraction = () => { interacting = true; };
  form.addEventListener('input', markInteraction, { once: true });
  form.addEventListener('pointerdown', markInteraction, { once: true });
  form.addEventListener('keydown', markInteraction, { once: true });
  const canStartSeasonal = () => !interacting && !redirecting && form.isConnected && !document.hidden && !window.matchMedia('(prefers-reduced-motion: reduce)').matches && !element('username').value && !element('password').value;

  void api.get(API.publicConfig)
    .then((site) => {
      applyPresentation(site);
      if (site?.signin_seasonal_enabled === true && canStartSeasonal()) {
        void import('./signin/seasonal/index.js').then(({ mountSeasonalSignIn }) => mountSeasonalSignIn(form, canStartSeasonal, site.signin_seasonal_text)).catch (() => undefined);
      }
    })
    .catch (() => undefined)
    .finally(revealPresentation);

  void api.get(API.session).then((session) => {
    redirecting = true;
    window.location.replace(homeForSession(session));
  }).catch (() => undefined);
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    interacting = true;
    setPending(submit, true, 'Выполняется вход…');
    try {
      await api.post(API.login, {
        username: element('username').value.trim(),
        password: element('password').value
      });
      const session = await api.get(API.session);
      try { window.sessionStorage.setItem('mira-login-greeting', session.username); } catch { /* Storage may be blocked. */ }
      redirecting = true;
      window.location.replace(homeForSession(session));
    } catch (error) {
      setMessage('signin-message', error.message);
    } finally {
      setPending(submit, false, 'Выполняется вход…');
    }
  });
  submit.disabled = false;
  form.dataset.hydrated = 'true';
}
