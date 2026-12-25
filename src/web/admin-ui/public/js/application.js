import { pageName } from './core/config.js';
import { loadAuthenticatedContext } from './core/session.js';
import { showLoginGreeting } from './core/greeting.js';
import { initialiseNotifications } from './core/notifications.js';
import { installFrontendDiagnostics, reportFrontendError } from './core/diagnostics.js';
import { installManagerGlobalErrorReporting } from './core/manager-error-report.js';
import { showToast } from './core/toasts.js';
import { createAppRouter } from './core/router.js';
import { state } from './core/state.js';
import { initialiseShell, refreshShellRoute } from './components/shell.js';

function resetTransientPageState(name) {
  if (name === 'locations') state.editingLocationId = null;
  if (name === 'catalog') {
    state.editingProductId = null;
    state.editingPackagingId = null;
  }
}

async function initialisePage(name) {
  resetTransientPageState(name);
  switch (name) {
    case 'overview': {
      const { initialiseDashboard } = await import('./pages/dashboard.js');
      return initialiseDashboard();
    }
    case 'settings': {
      const { initialiseSettings } = await import('./pages/settings.js');
      return initialiseSettings();
    }
    case 'events': {
      const { initialiseEvents } = await import('./pages/events.js');
      return initialiseEvents();
    }
    case 'profile': {
      const { initialiseProfile } = await import('./pages/profile.js');
      return initialiseProfile();
    }
    case 'locations': {
      const { initialiseLocations } = await import('./pages/locations.js');
      return initialiseLocations();
    }
    case 'screens': {
      const { initialiseScreens } = await import('./pages/screens.js');
      return initialiseScreens();
    }
    case 'connect-tv': {
      const { initialiseConnectTv } = await import('./pages/connect-tv.js');
      return initialiseConnectTv();
    }
    case 'screen-editor': {
      const { initialiseScreenEditor } = await import('./editor/editor.js');
      return initialiseScreenEditor();
    }
    case 'scene': {
      const [{ initialiseSceneEditor }, { initialiseSceneTvApply }] = await Promise.all([
        import('./pages/scene.js'),
        import('./pages/scene-tv-apply.js')
      ]);
      const sceneLifecycle = initialiseSceneEditor();
      const disposeTvApply = initialiseSceneTvApply();
      return {
        canLeave: () => sceneLifecycle?.canLeave?.(),
        dispose() {
          try {
            disposeTvApply?.();
          } finally {
            sceneLifecycle?.dispose?.();
          }
        }
      };
    }
    case 'catalog': {
      const { initialiseCatalog } = await import('./pages/catalog.js');
      return initialiseCatalog();
    }
    case 'trash': {
      const { initialiseTrash } = await import('./pages/trash.js');
      return initialiseTrash();
    }
    case 'approvals': {
      const { initialiseApprovals } = await import('./pages/approvals.js');
      return initialiseApprovals();
    }
    default:
      return undefined;
  }
}

async function initialiseApplication() {
  const current = pageName();
  if (current === 'signin') {
    const { initialiseSignIn } = await import('./pages/signin.js');
    initialiseSignIn();
    return;
  }
  if (current === 'manager') {
    try {
      await loadAuthenticatedContext();
      if (state.session?.role !== 'manager') return window.location.replace('/');
      installManagerGlobalErrorReporting(showToast);
      const { initialiseManagerView } = await import('./pages/manager.js');
      initialiseManagerView();
      initialiseNotifications();
      showLoginGreeting(state.session, state.user);
    } catch (error) {
      console.error('Manager view initialization failed', error);
      window.location.replace('/signin');
    }
    return;
  }
  installFrontendDiagnostics();
  try {
    await loadAuthenticatedContext();
    if (state.session?.role !== 'administrator') return window.location.replace('/manager');
    initialiseShell();
    initialiseNotifications();
    const router = createAppRouter({ mountPage: initialisePage, syncShell: refreshShellRoute });
    await router.start();
    showLoginGreeting(state.session, state.user);
  } catch (error) {
    reportFrontendError(error, { type: 'application', source: 'application.js' });
    console.error('Application initialization failed', error);
    window.location.replace('/signin');
  }
}

void initialiseApplication();
