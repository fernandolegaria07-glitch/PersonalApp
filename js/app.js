import {
  ACCOUNT_TYPES,
  TRANSACTION_KINDS,
  resolveDoubleEntry,
  getTransactionLines,
  getTransactionTotalAmount,
  getLiabilityCreditsInTx,
  getNextAccountCode,
  checkAccountDeletionIntegrity,
  buildTAccounts,
  computeDashboardSummary,
  computeWeeklyReport,
  round2,
  formatCurrency,
  getTodayISO,
  getCurrentMonthISO,
  getWeekStartISO,
  addDaysISO,
  createSampleData,
  getFullHistoryTransactions,
} from './accounting.js';
import {
  initStorage,
  saveState,
  flushPendingSave,
  getInitialState,
  getStorageInfo,
  exportBackupJSON,
  exportBackupSQLite,
  parseBackupJSON,
  parseBackupSQLite,
  EncryptedBackupError,
  onSaveStatus,
  clearStrandedLocalChanges,
  cleanIcon,
} from './storage.js';
import { initLockScreen, lockNow } from './lock-screen.js';
import {
  renderBackupReminderHTML,
  bindBackupReminder,
  renderSecuritySettingsHTML,
  bindSecuritySettings,
  openDecryptBackupModal,
  markBackupDone,
} from './views-security.js';
import { withDerivedCache } from './derived-cache.js';
import { buildExpenseClassifier, suggestExpenseAccount } from './expense-classifier.js';
import { detectExpenseAnomalies, dismissAnomaly, ANOMALY_LABELS } from './expense-anomalies.js';
import { forecastMonthSpending } from './spending-forecast.js';
import {
  computePortfolioSummary,
  getGbmAvailableBalance,
  refreshAllMarketData,
  getAutoRefreshIntervalMs,
  applyMarketRefresh,
  refreshMarketHistory,
  recordPortfolioSnapshot,
  fetchUsdMxnRate,
  evaluatePriceAlerts,
} from './investments.js';
import {
  exportPendingToOFX,
  exportLedgerToCSV,
  processRecurringRules,
  getExpenseBudgetImpact,
  getDueAndUpcomingAlerts,
  computeMonthlyCashFlowCalendar,
  generateAlertICS,
  triggerTestNotification,
} from './finance-modules.js';
import { renderMetasView, renderGoalsSummaryHTML } from './views-goals.js';
import { processYieldAccounts } from './yield-accounts.js';

/* =========================================================
   CARGA DIFERIDA DE SECCIONES
   Inversiones, Registro/Presupuestos/Amortización/Proyección/Informes y Rendimientos se cargan
   la primera vez que se necesitan (el Resumen abre sin esperarlas). El service worker ya las
   guarda para usar sin internet.
   ========================================================= */
const LAZY_VIEWS = {
  extra: () => import('./views-extra.js'),
  yield: () => import('./views-yield.js'),
  inv: () => import('./views-investments.js'),
  analysis: () => import('./views-analysis.js'),
};
const TAB_VIEW = {
  registro: 'extra',
  presupuestos: 'extra',
  amortizacion: 'extra',
  proyeccion: 'extra',
  informes: 'extra',
  rendimientos: 'yield',
  inversiones: 'inv',
  analisis: 'analysis',
};
const loadedViews = {};
const loadingViews = {};

function loadView(key) {
  if (loadedViews[key]) return Promise.resolve(loadedViews[key]);
  if (!loadingViews[key]) {
    loadingViews[key] = LAZY_VIEWS[key]()
      .then((mod) => {
        // Inversiones recibe lo que comparte con el resto de la app
        if (key === 'inv') mod.initInvestmentsView(getInvestmentsDeps());
        loadedViews[key] = mod;
        return mod;
      })
      .finally(() => {
        delete loadingViews[key];
      });
  }
  return loadingViews[key];
}

/** Ejecuta fn(módulo) en cuanto la sección esté cargada (al instante si ya lo está). */
function withView(key, fn) {
  const mod = loadedViews[key];
  if (mod) return fn(mod);
  return loadView(key)
    .then(fn)
    .catch((err) => {
      console.error(err);
      showToast('No se pudo abrir esta sección. Revisa tu conexión e inténtalo de nuevo.');
    });
}

/** Después de mostrar el Resumen, precarga las secciones en ratos libres para que abran al instante. */
function preloadViewsWhenIdle() {
  const idle = window.requestIdleCallback || ((cb) => setTimeout(cb, 1200));
  const keys = Object.keys(LAZY_VIEWS);
  const next = () => {
    const key = keys.shift();
    if (!key) return;
    loadView(key)
      .catch(() => {})
      .finally(() => idle(next, { timeout: 3000 }));
  };
  setTimeout(() => idle(next, { timeout: 3000 }), 1500);
}

const TASK_CATEGORIES = ['Escuela', 'Finanzas', 'Personal', 'Trabajo', 'Otro'];

const appState = getInitialState();

const ui = {
  tab: 'resumen', // 'resumen' | 'registro' | 'contabilidad' | 'presupuestos' | 'amortizacion' | 'informes' | 'inversiones' | 'tareas'
  regSubTab: 'capturar', // 'capturar' | 'recurrentes'
  capKind: 'gasto',
  capMultiMode: false,
  capConcept: '',
  capAmount: '',
  capDate: getTodayISO(),
  capPrimaryId: '',
  capSecondaryId: '',
  capNotes: '',
  capMultiLines: [],
  contaSubTab: 'cuentas-t', // 'cuentas-t' | 'diario'
  tFilterType: 'all',
  tActivityFilter: 'active', // 'all' | 'active' | 'settled'
  tMonthFilter: 'all',
  tViewMode: 'cards', // 'cards' | 'balanza'
  movSearch: '',
  movKindFilter: 'all',
  movMonthFilter: 'all',
  movOnlyPending: false,
  budgetMonth: getCurrentMonthISO(),
  amortSubTab: 'planes', // 'planes' | 'notificaciones'
  amortOnlyPending: false,
  infSubTab: 'balance', // 'balance' | 'resultados' | 'semanal' | 'cierre'
  erMonthFilter: 'all',
  selectedClosedPeriodId: '',
  taskFilter: 'pendientes',
  taskCategory: 'all',
  reportWeekStart: getWeekStartISO(),
  invViewMode: 'portafolio',
  invTypeFilter: 'all',
  invChartRange: '1M',
  invReportMonth: getCurrentMonthISO(),
  invRefreshing: false,
  invLastAutoRefresh: 0,
  projMonth: getCurrentMonthISO(),
  projSelectedDate: getTodayISO(),
  projIncludeRec: true,
  projIncludeAmort: true,
  projCustomStart: null,
};

const els = {
  headerTitle: document.getElementById('header-title'),
  headerSubtitle: document.getElementById('header-subtitle'),
  main: document.getElementById('main-content'),
  fab: document.getElementById('fab-add'),
  btnMenu: document.getElementById('btn-menu'),
  btnSettings: document.getElementById('btn-settings'),
  drawerBackdrop: document.getElementById('drawer-backdrop'),
  btnCloseDrawer: document.getElementById('btn-close-drawer'),
  drawerItems: document.querySelectorAll('[data-drawer-tab]'),
  drawerOpenSettings: document.getElementById('drawer-open-settings'),
  drawerExportOfx: document.getElementById('drawer-export-ofx'),
  drawerExportCsv: document.getElementById('drawer-export-csv'),
  drawerPendingBadge: document.getElementById('drawer-pending-badge'),
  drawerAlertsBadge: document.getElementById('drawer-alerts-badge'),
  drawerProjBadge: document.getElementById('drawer-proj-badge'),
  drawerInvBadge: document.getElementById('drawer-inv-badge'),
  drawerTasksBadge: document.getElementById('drawer-tasks-badge'),
  tabItems: document.querySelectorAll('.tab-item'),
  tabPendingBadge: document.getElementById('tab-pending-badge'),
  modalBackdrop: document.getElementById('modal-backdrop'),
  modalSheet: document.getElementById('modal-sheet'),
  toast: document.getElementById('toast'),
  backupInput: document.getElementById('backup-file-input'),
  sqliteInput: document.getElementById('sqlite-file-input'),
};

let toastTimer = null;

/* =========================================================
   INIT & SERVICE WORKER
   ========================================================= */
function getInvestmentsDeps() {
  return {
    appState,
    ui,
    els,
    checkAndNotifyPriceAlerts,
    closeModal,
    openModal,
    escapeHTML,
    formatCompactAmount,
    formatDateShort,
    formatMonthLabel,
    getAccount,
    navigateToTab,
    persistAndRender,
    render,
    renderDeltaBadge,
    showToast,
  };
}

async function init() {
  bindGlobalEvents();
  registerServiceWorker();

  const boot = await initStorage();
  Object.assign(appState, boot.state);

  // Avisos de almacenamiento: nunca perder datos en silencio
  onSaveStatus((ok) => {
    if (ok) hideStorageBanner('save');
    else showStorageBanner('save');
  });
  if (boot.engine === 'localstorage' && boot.databaseUnavailable) {
    showStorageBanner('boot');
  } else if (boot.strandedLocal) {
    showStorageBanner('stranded', boot.strandedLocal);
  }

  applyTheme();

  // Paso 8: PIN de bloqueo. La pantalla de bloqueo tapa la app hasta escribir el PIN correcto.
  initLockScreen({
    getSecurity: () => appState.security,
    saveSecurity: (s) => {
      appState.security = s;
      saveState(appState);
    },
    onWipe: wipeAllDataAndReload,
  });
  if (appState.security?.pin) lockNow();

  // CU-14: Verificar y generar asientos recurrentes vencidos al abrir la app
  const generatedRec = processRecurringRules(appState, getTodayISO());
  // Rendimientos de Mercado Pago, DiDi, Nu...: registrar los meses ya terminados
  const yieldRes = processYieldAccounts(appState, getTodayISO());
  if (generatedRec > 0 || yieldRes.count > 0) saveState(appState);
  if (generatedRec > 0) {
    setTimeout(() => showToast(`🔁 ${generatedRec} asiento(s) recurrente(s) generado(s)`), 500);
  } else if (yieldRes.count > 0) {
    setTimeout(() => showToast(`🌱 Rendimientos registrados: ${signedCurrency(yieldRes.total, '+')}`), 500);
  } else if (boot.migrated) {
    setTimeout(() => showToast('🗄️ Datos migrados automáticamente a SQLite local'), 450);
  }

  render();
  // Las demás secciones se cargan en ratos libres, después de mostrar el Resumen
  preloadViewsWhenIdle();

  // Revisión automática de alertas de precio al abrir la app si hay alertas activas
  const hasActivePriceAlerts = (appState.priceAlerts || []).some((a) => a.enabled !== false);
  if (hasActivePriceAlerts && appState.investments.length > 0 && navigator.onLine !== false) {
    setTimeout(() => {
      maybeAutoRefreshMarketAndAlerts(true);
    }, 1400);
  }
}

function registerServiceWorker() {
  if ('serviceWorker' in navigator) {
    // Primera visita: la página ya viene de la red, no hace falta recargarla cuando el SW toma el control
    const hadController = Boolean(navigator.serviceWorker.controller);
    let refreshing = false;
    let retryTimer = null;

    const isUserMidEdit = () => {
      if (!els.modalBackdrop.classList.contains('hidden')) return true;
      const a = document.activeElement;
      return Boolean(a?.matches?.('input, textarea, select') && !a.closest('#lock-screen'));
    };

    // Versión nueva: recarga, pero no a media captura. Espera a que cierres el modal o salgas de la app.
    const reloadWhenIdle = async () => {
      retryTimer = null;
      if (document.visibilityState === 'visible' && isUserMidEdit()) {
        retryTimer = setTimeout(reloadWhenIdle, 1500);
        return;
      }
      await flushPendingSave().catch(() => {});
      window.location.reload();
    };

    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController || refreshing) return;
      refreshing = true;
      reloadWhenIdle();
    });
    document.addEventListener('visibilitychange', () => {
      if (refreshing && retryTimer && document.visibilityState === 'hidden') {
        clearTimeout(retryTimer);
        reloadWhenIdle();
      }
    });

    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js').then((reg) => {
        reg.update().catch(() => {});
      }).catch((err) => {
        console.warn('Service Worker no registrado:', err);
      });
    });
  }
}

function applyTheme() {
  const root = document.documentElement;
  if (appState.theme === 'auto') {
    root.removeAttribute('data-theme');
  } else {
    root.setAttribute('data-theme', appState.theme);
  }
}

function persistAndRender(toastMessage = null) {
  recordPortfolioSnapshot(appState);
  saveState(appState);
  render();
  if (toastMessage) showToast(toastMessage);
}

/* ---------- Aviso fijo de almacenamiento ---------- */
let storageBannerKind = null;

function hideStorageBanner(kind) {
  if (kind && storageBannerKind !== kind) return;
  document.getElementById('storage-banner')?.remove();
  storageBannerKind = null;
}

/**
 * kind: 'save' (un guardado falló), 'boot' (la base de datos no abrió),
 * 'stranded' (cambios capturados cuando la base no abrió; `extra` = esos datos).
 */
function showStorageBanner(kind, extra = null) {
  // El aviso de que no se abrió la base es el más importante: no lo tapa otro
  if (storageBannerKind === 'boot' && kind !== 'boot') return;
  document.getElementById('storage-banner')?.remove();
  storageBannerKind = kind;

  const texts = {
    save: '⚠️ No se pudieron guardar tus últimos cambios en este teléfono. Descarga un respaldo ahora para no perderlos.',
    boot: '⚠️ No se pudo abrir tu base de datos. Tus datos siguen guardados en este teléfono, pero no se muestran y lo que captures ahora podría no aparecer después. Cierra la app por completo y vuelve a abrirla.',
    stranded: '⚠️ Encontramos cambios que capturaste una vez que tu base de datos no abrió. Descárgalos como respaldo para revisarlos o restaurarlos desde Ajustes.',
  };
  const banner = document.createElement('div');
  banner.id = 'storage-banner';
  banner.className = 'storage-banner';
  banner.setAttribute('role', 'alert');
  const p = document.createElement('p');
  p.textContent = texts[kind] || texts.save;
  const actions = document.createElement('div');
  actions.className = 'storage-banner-actions';
  const addBtn = (label, onClick, secondary = false) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    if (secondary) b.className = 'storage-banner-secondary';
    b.addEventListener('click', onClick);
    actions.appendChild(b);
  };

  if (kind === 'boot') {
    addBtn('Reintentar', () => window.location.reload());
  } else if (kind === 'stranded') {
    addBtn('Descargar respaldo', async () => {
      const saved = await exportBackupJSON(extra).catch(() => false);
      if (saved) {
        clearStrandedLocalChanges();
        hideStorageBanner('stranded');
        showToast('Respaldo descargado');
      }
    });
    addBtn('Descartar', () => {
      if (!confirm('¿Descartar esos cambios? No se podrán recuperar.')) return;
      clearStrandedLocalChanges();
      hideStorageBanner('stranded');
    }, true);
  } else {
    addBtn('Descargar respaldo', async () => {
      const saved = await exportBackupJSON(appState).catch(() => false);
      if (saved) showToast('Respaldo descargado');
    });
    addBtn('Reintentar guardar', () => saveState(appState), true);
  }
  banner.append(p, actions);
  document.body.appendChild(banner);
}

function showToast(msg) {
  clearTimeout(toastTimer);
  els.toast.textContent = msg;
  els.toast.classList.remove('hidden');
  toastTimer = setTimeout(() => {
    els.toast.classList.add('hidden');
  }, 2400);
}

/** "+$1.00" / "-$1.00", pero "$0.00" sin signo cuando no hay nada. */
function signedCurrency(amount, sign) {
  return Math.abs(Number(amount) || 0) < 0.005 ? formatCurrency(0) : `${sign}${formatCurrency(amount)}`;
}

function escapeHTML(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function formatDateShort(iso) {
  if (!iso) return '';
  const parts = iso.split('-');
  if (parts.length !== 3) return iso;
  const months = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
  const mIdx = Math.max(0, Math.min(11, Number(parts[1]) - 1));
  return `${Number(parts[2])} ${months[mIdx]}`;
}

function formatMonthLabel(ym) {
  if (ym === 'all') return 'Todo el historial';
  const [y, m] = ym.split('-');
  const months = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];
  return `${months[Number(m) - 1] || m} ${y}`;
}

function getAvailableMonths() {
  const set = new Set([getCurrentMonthISO()]);
  appState.transactions.forEach((tx) => {
    if (tx.date && tx.date.length >= 7) set.add(tx.date.slice(0, 7));
  });
  return [...set].sort().reverse();
}

function getAccount(id) {
  return appState.accounts.find((a) => a.id === id);
}

function openDrawer() {
  els.drawerBackdrop?.classList.remove('hidden');
  document.body.style.overflow = 'hidden';
}

function closeDrawer() {
  els.drawerBackdrop?.classList.add('hidden');
  if (els.modalBackdrop.classList.contains('hidden')) {
    document.body.style.overflow = '';
  }
}

function navigateToTab(tab) {
  ui.tab = tab;
  closeDrawer();
  if (tab === 'rendimientos' || tab === 'metas') {
    // Si cambió el mes con la app abierta, registrar los rendimientos del mes que terminó
    const yieldRes = processYieldAccounts(appState, getTodayISO());
    if (yieldRes.count > 0) {
      saveState(appState);
      showToast(`🌱 Rendimientos registrados: ${signedCurrency(yieldRes.total, '+')}`);
    }
  }
  render();
  window.scrollTo({ top: 0, behavior: 'instant' });
  if (tab === 'inversiones') {
    if (recordPortfolioSnapshot(appState)) saveState(appState);
    // Con activos, la actualización de precios ya trae el dólar: no pedirlo dos veces
    if (!(appState.investments || []).length) maybeAutoRefreshFx();
    maybeAutoRefreshMarketAndAlerts(false);
  }
  syncMarketAutoRefresh();
}

async function maybeAutoRefreshFx() {
  const last = appState.marketSettings?.usdMxnUpdatedAt || 0;
  const fifteenMins = 15 * 60 * 1000;
  if (Date.now() - last < fifteenMins) return;
  const fx = await fetchUsdMxnRate(appState.marketSettings);
  if (fx && fx.rate > 0) {
    appState.marketSettings.usdMxn = fx.rate;
    appState.marketSettings.usdMxnUpdatedAt = Date.now();
    appState.marketSettings.usdMxnSource = fx.source;
    saveState(appState);
    if (ui.tab === 'inversiones') render();
  }
}

function checkAndNotifyPriceAlerts(notifyUser = true) {
  const { evaluated, triggeredActive } = evaluatePriceAlerts(
    appState.priceAlerts,
    appState.investments,
    appState.marketQuotes,
    appState.marketSettings
  );

  const newlyTriggered = [];
  const now = Date.now();
  // Una alerta suena UNA vez cuando se cumple. Si sigue cumpliéndose y no la marcaste "Entendido",
  // recuerda una vez al día (antes: cada hora con la app abierta).
  const reminderMs = 24 * 60 * 60 * 1000;
  let changed = false;

  for (const item of evaluated) {
    const raw = (appState.priceAlerts || []).find((a) => a.id === item.id);
    if (!raw) continue;
    const hasData = item.currentPrice !== null || item.dayChangePct !== null;

    if (!item.isHit) {
      // La condición dejó de cumplirse (con precio a la vista): queda lista para avisar la próxima vez
      if (hasData && (raw.hitActive || raw.dismissed || raw.lastTriggeredAt)) {
        raw.hitActive = false;
        raw.dismissed = false;
        raw.lastTriggeredAt = null; // el próximo cruce cuenta como nuevo
        changed = true;
      }
      continue;
    }
    if (raw.dismissed) continue;

    // Alertas de versiones anteriores: si ya sonó hace poco, no repetir al actualizar la app
    if (!raw.hitActive && raw.lastTriggeredAt && now - raw.lastTriggeredAt < reminderMs) {
      raw.hitActive = true;
      changed = true;
      continue;
    }
    if (!raw.hitActive || now - (raw.lastTriggeredAt || 0) > reminderMs) {
      raw.hitActive = true;
      raw.lastTriggeredAt = now;
      changed = true;
      newlyTriggered.push(item);
    }
  }

  if (changed) saveState(appState);
  if (newlyTriggered.length > 0 && notifyUser) {
    const first = newlyTriggered[0];
    const tickers = [...new Set(newlyTriggered.map((x) => x.ticker))].join(', ');
    const msg = newlyTriggered.length === 1
      ? first.message
      : `🔔 ${newlyTriggered.length} alertas de precio activadas (${tickers})`;
    showToast(msg);
    if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
      triggerTestNotification({ title: '📈 Alerta de precio · BalanceT', body: msg });
    }
  }

  return triggeredActive;
}

/** Devuelve true si volvió a dibujar la pantalla con precios nuevos. */
async function maybeAutoRefreshMarketAndAlerts(silent = true) {
  if (ui.invRefreshing) return false;
  if (!appState.investments || appState.investments.length === 0) return false;
  // Evita repetir la descarga al cambiar de pestaña muchas veces seguidas;
  // es un poco menor que el intervalo automático para que el temporizador no se la salte.
  const minGap = getAutoRefreshIntervalMs(appState.marketSettings) - 5000;
  if (Date.now() - (ui.invLastAutoRefresh || 0) < minGap) {
    checkAndNotifyPriceAlerts(!silent);
    return false;
  }
  ui.invLastAutoRefresh = Date.now();
  ui.invRefreshing = true;
  try {
    const before = { quotes: appState.marketQuotes, history: appState.marketHistory };
    // Cotizaciones e históricos no dependen entre sí: se descargan al mismo tiempo
    const [result, histRes] = await Promise.all([
      refreshAllMarketData(appState.investments, appState.marketQuotes, appState.marketSettings),
      refreshMarketHistory(appState.investments, appState.marketHistory, appState.marketSettings),
    ]);
    // Solo lo descargado: no pisar claves de API ni cambios hechos mientras se descargaba
    applyMarketRefresh(appState, before, result, histRes);
    ui.invRefreshing = false;
    recordPortfolioSnapshot(appState);
    saveState(appState);
    checkAndNotifyPriceAlerts(true);
    if (ui.tab === 'inversiones' || ui.tab === 'resumen') {
      render();
      return true;
    }
  } catch {
    // Silencioso si está offline
  } finally {
    ui.invRefreshing = false;
  }
  return false;
}

/* ---------- Precios automáticos mientras la pestaña Inversiones está a la vista ---------- */
let marketAutoTimer = null;

function shouldAutoRefreshMarket() {
  return (
    ui.tab === 'inversiones' &&
    document.visibilityState === 'visible' &&
    (appState.investments || []).length > 0
  );
}

/** Arranca o detiene el temporizador según la pestaña y si la app está en pantalla. */
function syncMarketAutoRefresh() {
  if (!shouldAutoRefreshMarket()) {
    clearTimeout(marketAutoTimer);
    marketAutoTimer = null;
    return;
  }
  if (marketAutoTimer) return;
  marketAutoTimer = setTimeout(async () => {
    marketAutoTimer = null;
    if (!shouldAutoRefreshMarket()) return;
    const redrawn = navigator.onLine !== false && (await maybeAutoRefreshMarketAndAlerts(true));
    // Sin conexión o sin cambios: se vuelve a dibujar igual para que "hace X min" avance
    if (!redrawn && shouldAutoRefreshMarket() && !ui.invRefreshing) render();
    syncMarketAutoRefresh();
  }, getAutoRefreshIntervalMs(appState.marketSettings));
}

function bindGlobalEvents() {
  // Guardar de inmediato cualquier cambio pendiente cuando la app pasa a segundo plano o se cierra
  // (en iPhone, cambiar de app dispara "visibilitychange"; cerrar la PWA dispara "pagehide").
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushPendingSave();
    // Al volver a la app con Inversiones abierta: precios al momento y se reanuda el temporizador
    if (document.visibilityState === 'visible' && shouldAutoRefreshMarket()) {
      maybeAutoRefreshMarketAndAlerts(true);
    }
    syncMarketAutoRefresh();
  });
  window.addEventListener('pagehide', () => {
    flushPendingSave();
  });

  els.tabItems.forEach((btn) => {
    btn.addEventListener('click', () => navigateToTab(btn.dataset.tab));
  });

  els.btnMenu?.addEventListener('click', openDrawer);
  els.btnCloseDrawer?.addEventListener('click', closeDrawer);
  els.drawerBackdrop?.addEventListener('click', (e) => {
    if (e.target === els.drawerBackdrop) closeDrawer();
  });

  els.drawerItems.forEach((btn) => {
    btn.addEventListener('click', () => navigateToTab(btn.dataset.drawerTab));
  });

  els.drawerOpenSettings?.addEventListener('click', () => {
    closeDrawer();
    openSettingsModal();
  });

  els.drawerExportOfx?.addEventListener('click', () => {
    closeDrawer();
    handleExportOFX();
  });

  els.drawerExportCsv?.addEventListener('click', () => {
    closeDrawer();
    handleExportCSV();
  });

  els.fab.addEventListener('click', () => {
    if (ui.tab === 'tareas') {
      openTaskModal();
    } else if (ui.tab === 'inversiones') {
      withView('inv', (m) => m.openInvestmentModal());
    } else if (ui.tab === 'proyeccion') {
      withView('extra', (m) => m.openCashflowItemModal(getViewsContext(), null, ui.projSelectedDate, 'ingreso'));
    } else if (ui.tab === 'amortizacion' && ui.amortSubTab === 'notificaciones') {
      openAlertModal(null);
    } else {
      openTransactionModal();
    }
  });

  els.btnSettings.addEventListener('click', openSettingsModal);

  els.modalBackdrop.addEventListener('click', (e) => {
    if (e.target === els.modalBackdrop) closeModal();
  });

  document.addEventListener('keydown', (e) => {
    // Con la pantalla de PIN puesta, el teclado no debe tocar nada de lo que hay detrás
    if (document.body.classList.contains('is-locked')) return;
    trapModalTab(e);
    if (e.key === 'Escape') {
      if (!els.modalBackdrop.classList.contains('hidden')) closeModal();
      else if (els.drawerBackdrop && !els.drawerBackdrop.classList.contains('hidden')) closeDrawer();
    }
  });

  els.backupInput.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = parseBackupJSON(text);
      openRestoreConfirmModal(parsed);
    } catch (err) {
      if (err instanceof EncryptedBackupError) {
        openDecryptBackupModal(getViewsContext(), err.envelope, (payload) => {
          try {
            openRestoreConfirmModal(parseBackupJSON(payload));
          } catch (inner) {
            alert(inner.message || 'El respaldo descifrado no es válido.');
          }
        });
        return;
      }
      alert(err.message || 'No se pudo leer el archivo de respaldo.');
    }
  });

  els.sqliteInput?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const buf = await file.arrayBuffer();
      const parsed = await parseBackupSQLite(buf);
      openRestoreConfirmModal(parsed);
    } catch (err) {
      alert(err.message || 'No se pudo leer el archivo SQLite (.sqlite / .db).');
    }
  });
}

function handleExportOFX() {
  const { exportedCount } = exportPendingToOFX(appState);
  if (exportedCount === 0) {
    showToast('No hay asientos "Por revisar" pendientes para exportar');
    return;
  }
  persistAndRender(`OFX descargado (${exportedCount} asientos marcados como Revisados)`);
}

function handleExportCSV() {
  if (appState.transactions.length === 0) {
    showToast('No hay asientos en el Diario para exportar');
    return;
  }
  exportLedgerToCSV(appState.transactions, appState.accounts);
  showToast('Libro Diario CSV descargado');
}

function openRestoreConfirmModal(parsed) {
  const s = parsed.summary;
  openModal();
  els.modalSheet.innerHTML = `
    <div class="sheet-handle"></div>
    <div class="sheet-header">
      <h2 class="sheet-title">⚠️ Confirmar restauración</h2>
      <button class="sheet-close" id="close-modal" type="button" aria-label="Cerrar">✕</button>
    </div>
    <p class="fs-13_5 c-secondary m-0-0-12 lh-1_45">
      Al restaurar este respaldo <strong>se reemplazarán todos tus datos actuales</strong> por el contenido del archivo:
    </p>
    <div class="card bg-surface-2 p-12 mb-14 fs-12_5 lh-1_6">
      <div>• <strong>${s.accounts}</strong> cuentas contables</div>
      <div>• <strong>${s.transactions}</strong> asientos activos · <strong>${s.closedPeriods}</strong> ejercicios cerrados</div>
      <div>• <strong>${s.budgets}</strong> presupuestos · <strong>${s.recurringRules}</strong> reglas recurrentes</div>
      <div>• <strong>${s.amortizationPlans}</strong> planes de amortización · <strong>${s.alerts}</strong> alertas</div>
      <div>• <strong>${s.investments}</strong> inversiones · <strong>${s.tasks}</strong> tareas</div>
    </div>
    <div class="btn-row">
      <button id="btn-cancel-restore" class="btn btn-secondary flex-1" type="button">Cancelar</button>
      <button id="btn-confirm-restore" class="btn btn-danger flex-1" type="button">Sí, reemplazar y restaurar</button>
    </div>
  `;
  document.getElementById('close-modal').addEventListener('click', closeModal);
  document.getElementById('btn-cancel-restore').addEventListener('click', closeModal);
  document.getElementById('btn-confirm-restore').addEventListener('click', () => {
    // El PIN y la configuración de bloqueo son de este teléfono: no vienen en el respaldo
    const deviceSecurity = appState.security;
    const deviceKeys = {
      finnhubKey: appState.marketSettings?.finnhubKey || '',
      twelveDataKey: appState.marketSettings?.twelveDataKey || '',
    };
    Object.assign(appState, parsed.state);
    appState.security = deviceSecurity;
    // Los respaldos sin cifrar no traen las claves de API: si vienen vacías, se quedan las de este teléfono
    for (const [field, value] of Object.entries(deviceKeys)) {
      if (value && !appState.marketSettings[field]) appState.marketSettings[field] = value;
    }
    applyTheme();
    closeModal();
    persistAndRender('Respaldo completo y alertas restaurados');
  });
}

function getViewsContext() {
  return {
    appState,
    ui,
    els,
    escapeHTML,
    formatDateShort,
    formatMonthLabel,
    persistAndRender,
    showToast,
    openModal,
    closeModal,
    openTransactionModal,
    navigateToTab,
    renderTxRowHTML,
    bindTxRowEvents,
    openAlertModal,
    renderReporteSemanal: (targetEl) => renderReporte(targetEl),
  };
}

/* =========================================================
   MAIN RENDER ROUTER
   ========================================================= */
// Cada dibujado usa un caché temporal: el portafolio, Cuentas T y la proyección se calculan una sola vez
// aunque varias partes de la pantalla los pidan (ver derived-cache.js).
function render() {
  const out = withDerivedCache(renderUncached);
  // Ej.: al agregar la primera inversión ya estando en la pestaña, el temporizador arranca aquí
  syncMarketAutoRefresh();
  return out;
}

/** "Olvidé mi PIN": borra los datos de este teléfono (sin PIN) y recarga para restaurar un respaldo. */
async function wipeAllDataAndReload() {
  const fresh = getInitialState();
  for (const k of Object.keys(appState)) delete appState[k];
  Object.assign(appState, fresh);
  saveState(appState);
  await flushPendingSave().catch(() => {});
  window.location.reload();
}

function renderUncached() {
  els.tabItems.forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === ui.tab);
  });
  els.drawerItems.forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.drawerTab === ui.tab);
  });
  // En Análisis financiero no hay nada que agregar con el botón +
  els.fab.classList.toggle('hidden', ui.tab === 'analisis');

  // Badges: asientos por revisar, alertas vencidas/próximas, inversiones, tareas
  const pendingReviewCount = appState.transactions.filter((t) => (t.reviewStatus || 'pending') !== 'reviewed').length;
  const setBadge = (el, count) => {
    if (!el) return;
    if (count > 0) {
      el.textContent = count > 99 ? '99+' : String(count);
      el.classList.remove('hidden');
    } else {
      el.classList.add('hidden');
    }
  };
  setBadge(els.tabPendingBadge, pendingReviewCount);
  setBadge(els.drawerPendingBadge, pendingReviewCount);
  setBadge(els.drawerAlertsBadge, getDueAndUpcomingAlerts(appState.alerts, 3).length);
  const currProjSummary = computeMonthlyCashFlowCalendar(appState, getCurrentMonthISO(), {
    includeRecurring: true,
    includeAmortization: true,
  });
  if (els.drawerProjBadge) {
    if (currProjSummary.maxShortfall > 0) {
      els.drawerProjBadge.textContent = '!';
      els.drawerProjBadge.classList.remove('hidden');
    } else {
      els.drawerProjBadge.classList.add('hidden');
    }
  }
  const activePriceHitsCount = evaluatePriceAlerts(
    appState.priceAlerts,
    appState.investments,
    appState.marketQuotes,
    appState.marketSettings
  ).triggeredActive.length;
  setBadge(els.drawerInvBadge, activePriceHitsCount > 0 ? activePriceHitsCount : (appState.investments?.length || 0));
  if (els.drawerInvBadge) {
    els.drawerInvBadge.classList.toggle('danger', activePriceHitsCount > 0);
  }
  setBadge(els.drawerTasksBadge, appState.tasks.filter((t) => !t.completed).length);

  // Update header
  const titles = {
    resumen: ['Resumen', 'Tu patrimonio, alertas y accesos'],
    registro: ['Registro', 'Captura simple, multi-cuenta y recurrentes'],
    contabilidad: ['Contabilidad', 'Cuentas T unificadas y Libro Diario'],
    presupuestos: ['Presupuestos', 'Límites mensuales por cuenta de gasto'],
    amortizacion: ['Amortización', 'Planes de pago y alertas de pasivos'],
    proyeccion: ['Proyección', 'Calendario mensual de flujo de dinero'],
    informes: ['Informes', 'Balance, Resultados, Cierre y Semanal'],
    inversiones: ['Inversiones', 'Portafolio, alertas de precio y reporte'],
    rendimientos: ['Cuentas que rinden', 'Mercado Pago, DiDi, Nu y más'],
    metas: ['Metas de ahorro', 'Cuánto apartar y si vas a tiempo'],
    analisis: ['Análisis financiero', 'Razones de una empresa desde su PDF'],
    tareas: ['Tareas', 'Pendientes y recordatorios'],
  };
  const [title, subtitle] = titles[ui.tab] || titles.resumen;
  els.headerTitle.textContent = title;
  els.headerSubtitle.textContent = subtitle;

  const viewKey = TAB_VIEW[ui.tab];
  if (viewKey && !loadedViews[viewKey]) {
    // Primera vez que se abre esta sección: se carga y se dibuja en cuanto esté lista
    const tab = ui.tab;
    els.main.innerHTML = '<div class="empty-state" role="status" aria-live="polite"><p class="empty-desc">Cargando…</p></div>';
    loadView(viewKey)
      .then(() => {
        if (ui.tab === tab) render();
      })
      .catch((err) => {
        console.error(err);
        if (ui.tab !== tab) return;
        els.main.innerHTML = `
          <div class="empty-state">
            <h3 class="empty-title">No se pudo abrir esta sección</h3>
            <p class="empty-desc">Revisa tu conexión e inténtalo de nuevo.</p>
            <button id="btn-retry-view" class="btn btn-primary btn-sm" type="button">Reintentar</button>
          </div>`;
        document.getElementById('btn-retry-view')?.addEventListener('click', render);
      });
    return;
  }

  const ctx = getViewsContext();
  const ex = loadedViews.extra;
  if (ui.tab === 'resumen') renderResumen();
  else if (ui.tab === 'registro') ex.renderRegistroView(ctx);
  else if (ui.tab === 'contabilidad') renderContabilidad();
  else if (ui.tab === 'presupuestos') ex.renderPresupuestosView(ctx);
  else if (ui.tab === 'amortizacion') ex.renderAmortizacionView(ctx);
  else if (ui.tab === 'proyeccion') ex.renderProyeccionView(ctx);
  else if (ui.tab === 'informes') ex.renderInformesView(ctx);
  else if (ui.tab === 'inversiones') loadedViews.inv.renderInversiones();
  else if (ui.tab === 'rendimientos') loadedViews.yield.renderRendimientosView(ctx);
  else if (ui.tab === 'metas') renderMetasView(ctx);
  else if (ui.tab === 'analisis') loadedViews.analysis.renderAnalisisView(ctx);
  else if (ui.tab === 'tareas') renderTareas();
}

/* =========================================================
   VIEW 1: RESUMEN (DASHBOARD)
   ========================================================= */
/**
 * Encabezado del Resumen: patrimonio TOTAL (efectivo + inversiones a valor de hoy − deudas)
 * y una barra que muestra de qué está hecho.
 */
function renderNetWorthHeroHTML(summary, portfolio, gbmCash) {
  const cash = round2(summary.totalAssets);
  const invest = round2(portfolio.totalCurrentValueMXN + gbmCash);
  const debts = round2(summary.totalLiabilities);
  const total = round2(cash + invest - debts);
  const parts = [
    { key: 'cash', label: 'Efectivo y bancos', value: cash, color: '#7dd3fc' },
    { key: 'inv', label: 'Inversiones', value: invest, color: '#6ee7b7' },
    { key: 'debt', label: 'Deudas', value: debts, color: '#fda4af', negative: true },
  ];
  const gross = parts.reduce((s, p) => s + Math.max(0, p.value), 0);

  return `
    <section class="card hero-card">
      <div class="hero-label">Patrimonio total</div>
      <div class="hero-amount num">${formatCurrency(total)}</div>
      <div class="hero-sub">Lo que tienes (efectivo + inversiones a valor de hoy) menos lo que debes</div>
      ${gross > 0 ? `
        <div class="nw-bar" role="img" aria-label="Composición del patrimonio">
          ${parts.filter((p) => p.value > 0).map((p) => `
            <span class="nw-seg ${p.negative ? 'neg' : ''}" style="flex:${p.value}; background:${p.color};"></span>
          `).join('')}
        </div>
      ` : ''}
      <div class="nw-legend">
        ${parts.map((p) => `
          <div class="nw-legend-item">
            <span class="nw-dot" style="background:${p.color};"></span>
            <span class="nw-legend-label">${p.label}</span>
            <strong class="num">${p.negative && p.value > 0 ? '−' : ''}${formatCurrency(Math.abs(p.value))}</strong>
          </div>
        `).join('')}
      </div>
    </section>
  `;
}

function renderResumen() {
  const currentMonth = getCurrentMonthISO();
  const summary = computeDashboardSummary(appState.transactions, appState.accounts, currentMonth);
  const thisWeek = computeWeeklyReport(appState.transactions, appState.accounts, getWeekStartISO());
  const portfolio = computePortfolioSummary(appState.investments, appState.marketQuotes, appState.marketSettings);
  const gbmCashSummary = getGbmAvailableBalance(appState.transactions, appState.accounts);
  const dueAlerts = getDueAndUpcomingAlerts(appState.alerts, 3);
  const { triggeredActive: priceAlertHits } = evaluatePriceAlerts(
    appState.priceAlerts,
    appState.investments,
    appState.marketQuotes,
    appState.marketSettings
  );
  const monthProj = computeMonthlyCashFlowCalendar(appState, currentMonth, {
    includeRecurring: true,
    includeAmortization: true,
  });
  const today = getTodayISO();
  const anomalies = detectExpenseAnomalies(appState.transactions, appState.accounts, { today });
  const spendForecast = forecastMonthSpending(getFullHistoryTransactions(appState), appState.accounts, { today, budgets: appState.budgets });
  const pendingTasks = appState.tasks
    .filter((t) => !t.completed)
    .sort((a, b) => {
      const pOrder = { alta: 0, media: 1, baja: 2 };
      const dateA = a.dueDate || '9999-99-99';
      const dateB = b.dueDate || '9999-99-99';
      if (dateA !== dateB) return dateA.localeCompare(dateB);
      return (pOrder[a.priority] ?? 1) - (pOrder[b.priority] ?? 1);
    });

  const recentTxs = [...appState.transactions]
    .sort((a, b) => (b.date || '').localeCompare(a.date || '') || (b.createdAt || 0) - (a.createdAt || 0))
    .slice(0, 5);

  els.main.innerHTML = `
    ${renderBackupReminderHTML(appState)}

    ${priceAlertHits.length > 0 ? `
      <div id="go-price-alerts-banner" class="alert-banner-card overdue" role="button" tabindex="0">
        <div>
          <div class="fw-750 fs-13_5">📈 ${priceAlertHits.length} ${priceAlertHits.length === 1 ? 'alerta de precio activada' : 'alertas de precio activadas'}</div>
          <div class="fs-12 c-secondary mt-2">${escapeHTML(priceAlertHits[0].message)}</div>
        </div>
        <span class="fw-800">→</span>
      </div>
    ` : ''}

    ${dueAlerts.length > 0 ? `
      <div id="go-alerts-banner" class="alert-banner-card ${dueAlerts.some((a) => a.isOverdue) ? 'overdue' : ''}" role="button" tabindex="0">
        <div>
          <div class="fw-750 fs-13_5">🔔 ${dueAlerts.length} ${dueAlerts.length === 1 ? 'alerta de Pasivo próxima' : 'alertas de Pasivo próximas'}</div>
          <div class="fs-12 c-secondary mt-2">${escapeHTML(dueAlerts[0].title)} ${dueAlerts[0].amount ? `· ${formatCurrency(dueAlerts[0].amount)}` : ''}</div>
        </div>
        <span class="fw-800">→</span>
      </div>
    ` : ''}

    ${anomalies.length > 0 ? `
      <div id="go-anomalies-banner" class="alert-banner-card ${anomalies.some((a) => a.flags.some((f) => f.severity === 'alta')) ? 'overdue' : ''}" role="button" tabindex="0">
        <div>
          <div class="fw-750 fs-13_5">🕵️ ${anomalies.length} ${anomalies.length === 1 ? 'gasto raro para revisar' : 'gastos raros para revisar'}</div>
          <div class="fs-12 c-secondary mt-2">${escapeHTML(anomalies[0].flags[0].reason)}</div>
        </div>
        <span class="fw-800">→</span>
      </div>
    ` : ''}

    ${renderNetWorthHeroHTML(summary, portfolio, gbmCashSummary)}

    <section class="quick-actions">
      <button class="quick-btn" data-quick="gasto" type="button">
        <div class="quick-icon bg-red-soft c-red">↓</div>
        <span>Gasto</span>
      </button>
      <button class="quick-btn" data-quick="ingreso" type="button">
        <div class="quick-icon bg-green-soft c-green">↑</div>
        <span>Ingreso</span>
      </button>
      <button class="quick-btn" data-quick="presupuestos" type="button">
        <div class="quick-icon bg-accent-soft c-accent">🎯</div>
        <span>Presup.</span>
      </button>
      <button class="quick-btn" data-quick="amortizacion" type="button">
        <div class="quick-icon bg-amber-soft c-amber">📆</div>
        <span>Amortiz.</span>
      </button>
    </section>

    <section class="kpi-grid">
      <div class="kpi-card">
        <div class="kpi-title">Ingresos (${formatMonthLabel(currentMonth).split(' ')[0]})</div>
        <div class="kpi-value num text-green">${signedCurrency(summary.monthIncome, '+')}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-title">Gastos (${formatMonthLabel(currentMonth).split(' ')[0]})</div>
        <div class="kpi-value num text-red">${signedCurrency(summary.monthExpenses, '-')}</div>
      </div>
    </section>

    ${renderSpendForecastHTML(spendForecast)}

    <button id="go-reporte-banner" class="report-banner" type="button">
      <div>
        <div class="report-banner-title">📊 Reporte y análisis de esta semana</div>
        <div class="report-banner-sub">
          ${thisWeek.current.count === 0
            ? 'Sin movimientos esta semana · Toca para ver semanas anteriores'
            : `${thisWeek.current.count} ${thisWeek.current.count === 1 ? 'movimiento' : 'movimientos'} · Gastos ${formatCurrency(thisWeek.current.expenses)} · Balance ${thisWeek.current.net >= 0 ? '+' : ''}${formatCurrency(thisWeek.current.net)}`}
        </div>
      </div>
      <span class="fs-18 c-accent fw-700">→</span>
    </button>

    <button id="go-inv-banner" class="report-banner bg-grad-green-accent" type="button">
      <div>
        <div class="report-banner-title">📈 Mis Inversiones (GBM+)</div>
        <div class="report-banner-sub">
          ${portfolio.holdings.length === 0 && gbmCashSummary === 0
            ? 'Registra tus acciones, ETFs, CETES o cripto y sigue tus ganancias'
            : `Portafolio: ${formatCurrency(portfolio.totalCurrentValueMXN)} · Disp. GBM+: ${formatCurrency(gbmCashSummary)} · Total: ${formatCurrency(round2(portfolio.totalCurrentValueMXN + gbmCashSummary))}`}
        </div>
      </div>
      <span class="fs-18 c-green fw-700">→</span>
    </button>

    <button id="go-proj-banner" class="report-banner" style="background: ${monthProj.maxShortfall > 0 ? 'linear-gradient(135deg, var(--red-soft), var(--amber-soft))' : 'linear-gradient(135deg, var(--accent-soft), var(--green-soft))'};" type="button">
      <div>
        <div class="report-banner-title">📅 Proyección de flujo (${formatMonthLabel(currentMonth).split(' ')[0]})</div>
        <div class="report-banner-sub">
          ${monthProj.maxShortfall > 0
            ? `⚠️ Te faltarán ${formatCurrency(monthProj.maxShortfall)} el ${formatDateShort(monthProj.minBalanceDay?.date)} · Cierre est.: ${formatCurrency(monthProj.endingBalance)}`
            : `Saldo estimado a fin de mes: ${formatCurrency(monthProj.endingBalance)} · Mínimo: ${formatCurrency(monthProj.minBalance)}`}
        </div>
      </div>
      <span style="font-size:18px; color:${monthProj.maxShortfall > 0 ? 'var(--red)' : 'var(--accent)'}; font-weight:700;">→</span>
    </button>

    ${summary.liquidAccounts.length > 0 ? `
      <section>
        <div class="section-head">
          <h2 class="section-title">Saldos por cuenta</h2>
          <button class="link-btn" id="go-cuentas-t" type="button">Ver Cuentas T →</button>
        </div>
        <div class="accounts-strip">
          ${summary.liquidAccounts.map((item) => {
            const isPasivo = item.account.type === 'pasivo';
            return `
              <div class="account-chip">
                <div class="account-chip-head">${item.account.icon} ${escapeHTML(item.account.name)}</div>
                <div class="account-chip-val num ${isPasivo && item.balanceSigned > 0 ? 'text-amber' : ''}">
                  ${isPasivo && item.balanceSigned > 0 ? '-' : ''}${formatCurrency(Math.abs(item.balanceSigned))}
                </div>
              </div>
            `;
          }).join('')}
        </div>
      </section>
    ` : ''}

    <section>
      <div class="section-head">
        <h2 class="section-title">Tareas pendientes (${pendingTasks.length})</h2>
        <button class="link-btn" id="go-tareas" type="button">Ver todas →</button>
      </div>
      ${pendingTasks.length === 0 ? `
        <div class="card text-center p-18 c-secondary fs-13_5">
          No tienes tareas pendientes. ¡Todo al día!
        </div>
      ` : `
        <div class="list-stack">
          ${pendingTasks.slice(0, 3).map((t) => renderTaskRowHTML(t, today)).join('')}
        </div>
      `}
    </section>

    ${renderGoalsSummaryHTML(appState, escapeHTML)}

    <section>
      <div class="section-head">
        <h2 class="section-title">Últimos movimientos</h2>
        <button class="link-btn" id="go-movimientos" type="button">Ver Diario →</button>
      </div>
      ${recentTxs.length === 0 ? `
        <div class="empty-state">
          <div class="empty-icon">📒</div>
          <h3 class="empty-title">Empieza tus finanzas con Cuentas T</h3>
          <p class="empty-desc">Registra tu saldo inicial, un ingreso o un gasto y tus Cuentas T se llenarán automáticamente con partida doble.</p>
          <div class="btn-row">
            <button id="btn-first-tx" class="btn btn-primary btn-sm flex-1" type="button">+ Primer movimiento</button>
            <button id="btn-load-demo" class="btn btn-secondary btn-sm flex-1" type="button">Cargar ejemplo</button>
          </div>
        </div>
      ` : `
        <div class="list-stack">
          ${recentTxs.map((tx) => renderTxRowHTML(tx)).join('')}
        </div>
      `}
    </section>
  `;

  document.getElementById('go-price-alerts-banner')?.addEventListener('click', () => {
    ui.invViewMode = 'portafolio';
    navigateToTab('inversiones');
  });

  const anomaliesBanner = document.getElementById('go-anomalies-banner');
  anomaliesBanner?.addEventListener('click', openAnomaliesModal);
  anomaliesBanner?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openAnomaliesModal(); }
  });

  document.getElementById('go-alerts-banner')?.addEventListener('click', () => {
    ui.amortSubTab = 'notificaciones';
    navigateToTab('amortizacion');
  });

  els.main.querySelectorAll('[data-quick]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const q = btn.dataset.quick;
      if (q === 'presupuestos') navigateToTab('presupuestos');
      else if (q === 'amortizacion') navigateToTab('amortizacion');
      else openTransactionModal(null, q);
    });
  });

  document.getElementById('go-cuentas-t')?.addEventListener('click', () => {
    ui.contaSubTab = 'cuentas-t';
    navigateToTab('contabilidad');
  });
  document.getElementById('go-reporte-banner')?.addEventListener('click', () => {
    ui.infSubTab = 'semanal';
    navigateToTab('informes');
  });
  document.getElementById('go-inv-banner')?.addEventListener('click', () => navigateToTab('inversiones'));
  document.getElementById('go-proj-banner')?.addEventListener('click', () => navigateToTab('proyeccion'));
  document.getElementById('go-tareas')?.addEventListener('click', () => navigateToTab('tareas'));
  bindBackupReminder(getViewsContext());
  document.getElementById('go-metas')?.addEventListener('click', () => navigateToTab('metas'));
  document.getElementById('go-movimientos')?.addEventListener('click', () => {
    ui.contaSubTab = 'diario';
    navigateToTab('contabilidad');
  });
  document.getElementById('btn-first-tx')?.addEventListener('click', () => openTransactionModal(null, 'saldo_inicial'));
  document.getElementById('btn-load-demo')?.addEventListener('click', loadDemoData);

  bindTxRowEvents();
  bindTaskRowEvents();
}

/* =========================================================
   VIEW 2: CONTABILIDAD UNIFICADA (CUENTAS T + LIBRO DIARIO)
   ========================================================= */
function renderContabilidad() {
  const pendingCount = appState.transactions.filter((t) => (t.reviewStatus || 'pending') !== 'reviewed').length;
  els.main.innerHTML = `
    <div class="segmented">
      <button class="seg-btn ${ui.contaSubTab === 'cuentas-t' ? 'active' : ''}" data-contasub="cuentas-t" type="button">⚖️ Cuentas T</button>
      <button class="seg-btn ${ui.contaSubTab === 'diario' ? 'active' : ''}" data-contasub="diario" type="button">📒 Libro Diario${pendingCount > 0 ? ` (${pendingCount})` : ''}</button>
    </div>
    <div id="conta-sub-container" class="d-flex flex-col gap-14"></div>
  `;

  els.main.querySelectorAll('[data-contasub]').forEach((btn) => {
    btn.addEventListener('click', () => {
      ui.contaSubTab = btn.dataset.contasub;
      renderContabilidad();
    });
  });

  const container = document.getElementById('conta-sub-container');
  if (ui.contaSubTab === 'cuentas-t') renderCuentasT(container);
  else renderMovimientos(container);
}

function renderCuentasT(targetEl = els.main) {
  const months = getAvailableMonths();
  const { tAccounts, totals } = buildTAccounts(appState.transactions, appState.accounts, ui.tMonthFilter);

  const filtered = tAccounts.filter((item) => {
    const hasActivity = item.debits.length > 0 || item.credits.length > 0;
    const isZero = Math.abs(item.balanceSigned) < 0.01;
    if (ui.tActivityFilter === 'active' && !hasActivity) return false;
    if (ui.tActivityFilter === 'settled' && (!hasActivity || !isZero)) return false;
    if (ui.tFilterType !== 'all' && item.account.type !== ui.tFilterType) return false;
    return true;
  });

  targetEl.innerHTML = `
    <div class="balance-banner ${totals.isBalanced ? 'balanced' : ''}">
      <div>
        <div class="balance-banner-title">
          ${totals.isBalanced ? '✅ Partida doble cuadrada' : '⚠️ Revisar cuadre'}
        </div>
        <div class="c-secondary mt-2">
          ${tAccounts.filter((t) => t.debits.length > 0 || t.credits.length > 0).length} de ${tAccounts.length} cuentas con movimientos
        </div>
      </div>
      <div class="balance-banner-nums num">
        <div>Debe: <strong>${formatCurrency(totals.totalDebit)}</strong></div>
        <div>Haber: <strong>${formatCurrency(totals.totalCredit)}</strong></div>
      </div>
    </div>

    <div class="segmented">
      <button class="seg-btn ${ui.tViewMode === 'cards' ? 'active' : ''}" data-tview="cards" type="button">Esquemas (Cuentas T)</button>
      <button class="seg-btn ${ui.tViewMode === 'balanza' ? 'active' : ''}" data-tview="balanza" type="button">Balanza de Comprobación</button>
    </div>

    <div class="search-bar">
      <select id="t-month-select" class="select" aria-label="Filtrar por mes">
        <option value="all" ${ui.tMonthFilter === 'all' ? 'selected' : ''}>Todo el periodo</option>
        ${months.map((m) => `<option value="${m}" ${ui.tMonthFilter === m ? 'selected' : ''}>${formatMonthLabel(m)}</option>`).join('')}
      </select>
      <button id="btn-new-account-t" class="btn btn-primary btn-sm nowrap" type="button">+ Cuenta</button>
    </div>

    ${ui.tViewMode === 'cards' ? `
      <div class="filter-scroll">
        ${[
          ['all', 'Todas'],
          ['active', 'Con movimientos'],
          ['settled', 'Saldadas ($0.00)'],
        ].map(([k, lbl]) => `
          <button class="pill ${ui.tActivityFilter === k ? 'active' : ''}" data-tact="${k}" type="button">${lbl}</button>
        `).join('')}
      </div>

      <div class="filter-scroll">
        ${[
          ['all', 'Todos los tipos'],
          ['activo', '1xx Activo'],
          ['pasivo', '2xx Pasivo'],
          ['capital', '3xx Capital'],
          ['ingresos', '4xx Ingresos'],
          ['gastos', '5xx Gastos'],
        ].map(([key, label]) => `
          <button class="pill ${ui.tFilterType === key ? 'active' : ''}" data-ttype="${key}" type="button">${label}</button>
        `).join('')}
      </div>

      ${filtered.length === 0 ? `
        <div class="empty-state">
          <div class="empty-icon">⚖️</div>
          <h3 class="empty-title">Sin cuentas en este filtro</h3>
          <p class="empty-desc">Cambia el filtro a "Todas" para ver tu catálogo completo o registra un movimiento nuevo.</p>
          <div class="btn-row">
            <button id="t-show-all" class="btn btn-secondary btn-sm flex-1" type="button">Ver catálogo completo</button>
            <button id="t-add-first" class="btn btn-primary btn-sm flex-1" type="button">+ Movimiento</button>
          </div>
        </div>
      ` : `
        <div class="t-grid">
          ${filtered.map((item) => renderSingleTAccountHTML(item)).join('')}
        </div>
      `}
    ` : renderBalanzaHTML(tAccounts, totals)}
  `;

  targetEl.querySelectorAll('[data-tview]').forEach((btn) => {
    btn.addEventListener('click', () => {
      ui.tViewMode = btn.dataset.tview;
      renderCuentasT(targetEl);
    });
  });

  document.getElementById('t-month-select')?.addEventListener('change', (e) => {
    ui.tMonthFilter = e.target.value;
    renderCuentasT(targetEl);
  });

  document.getElementById('btn-new-account-t')?.addEventListener('click', () => openAccountEditorModal(null));
  document.getElementById('t-show-all')?.addEventListener('click', () => {
    ui.tActivityFilter = 'all';
    ui.tFilterType = 'all';
    renderCuentasT(targetEl);
  });

  targetEl.querySelectorAll('[data-tact]').forEach((btn) => {
    btn.addEventListener('click', () => {
      ui.tActivityFilter = btn.dataset.tact;
      renderCuentasT(targetEl);
    });
  });

  targetEl.querySelectorAll('[data-ttype]').forEach((btn) => {
    btn.addEventListener('click', () => {
      ui.tFilterType = btn.dataset.ttype;
      renderCuentasT(targetEl);
    });
  });

  document.getElementById('t-add-first')?.addEventListener('click', () => openTransactionModal());

  targetEl.querySelectorAll('[data-t-tx]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const tx = appState.transactions.find((t) => t.id === btn.dataset.tTx);
      if (tx) openTransactionModal(tx);
    });
  });

  targetEl.querySelectorAll('[data-edit-acc]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const acc = getAccount(btn.dataset.editAcc);
      if (acc) openAccountEditorModal(acc);
    });
  });

  targetEl.querySelectorAll('[data-del-acc-t]').forEach((btn) => {
    btn.addEventListener('click', () => handleDeleteAccountWithIntegrity(btn.dataset.delAccT));
  });

  targetEl.querySelectorAll('[data-notify-sa]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const item = tAccounts.find((t) => t.account.id === btn.dataset.notifySa);
      if (!item) return;
      openAlertModal(null, {
        targetType: 'saldo_acreedor',
        accountId: item.account.id,
        amount: item.saldoAcreedor,
        title: `Liquidar Saldo Acreedor: ${item.account.name}`,
      });
    });
  });
}

/**
 * Etiquetas de una Cuenta T. En modo simple se usa lenguaje cotidiano según el tipo de cuenta
 * (lo que significa "Debe" cambia: en un activo es dinero que entra, en una deuda es lo que pagaste).
 */
const SIMPLE_T_LABELS = {
  activo: { debe: 'Entró', haber: 'Salió', md: 'Total entró', ma: 'Total salió', sd: 'Te queda', sa: 'Sobregiro' },
  pasivo: { debe: 'Pagaste', haber: 'Se cargó a la deuda', md: 'Total pagado', ma: 'Total cargado', sd: 'A tu favor', sa: 'Debes' },
  capital: { debe: 'Disminuyó', haber: 'Aportaste', md: 'Total disminuido', ma: 'Total aportado', sd: 'Capital negativo', sa: 'Tu capital' },
  ingresos: { debe: 'Ajustes', haber: 'Recibiste', md: 'Total ajustes', ma: 'Total recibido', sd: 'Ajuste neto', sa: 'Ingreso neto' },
  gastos: { debe: 'Gastaste', haber: 'Devoluciones', md: 'Total gastado', ma: 'Total devuelto', sd: 'Gasto neto', sa: 'A tu favor' },
};
const ACCOUNTING_T_LABELS = { debe: 'Debe (Cargos)', haber: 'Haber (Abonos)', md: 'MD', ma: 'MA', sd: 'SD', sa: 'SA' };

function getTLabels(accountType) {
  return appState.simpleMode ? (SIMPLE_T_LABELS[accountType] || SIMPLE_T_LABELS.activo) : ACCOUNTING_T_LABELS;
}

function renderSingleTAccountHTML(item) {
  const { account, typeMeta, debits, credits, totalDebit, totalCredit, saldoDeudor, saldoAcreedor, isSettled, pendingItems } = item;
  const natureLabel = typeMeta.nature === 'deudora' ? 'Deudora' : 'Acreedora';
  const L = getTLabels(account.type);

  return `
    <article class="t-card">
      <div class="t-header">
        <div class="t-name-wrap">
          <span class="code-pill">${escapeHTML(account.code || '—')}</span>
          <span>${account.icon}</span>
          <span class="t-name">${escapeHTML(account.name)}</span>
        </div>
        <div class="d-flex items-center gap-4">
          <button class="mini-icon-btn w-26 h-26 fs-12" data-edit-acc="${account.id}" type="button" title="Editar cuenta">✎</button>
          <button class="mini-icon-btn danger w-26 h-26 fs-12" data-del-acc-t="${account.id}" type="button" title="Eliminar cuenta">🗑</button>
        </div>
      </div>

      <div class="d-flex justify-between items-center p-5-2-2 fs-11">
        <span class="type-badge" style="color:${typeMeta.color}; background:${typeMeta.badgeBg};">${typeMeta.label}${appState.simpleMode ? '' : ` · ${natureLabel}`}</span>
        ${account.type === 'pasivo' && saldoAcreedor > 0 ? `
          <button class="link-btn fs-11_5 p-1-4" data-notify-sa="${account.id}" type="button">🔔 ${appState.simpleMode ? 'Recordarme pagar' : 'Notificar SA'}</button>
        ` : ''}
      </div>

      <div class="t-columns-head">
        <div class="t-col-label">${L.debe}</div>
        <div class="t-col-label">${L.haber}</div>
      </div>

      <div class="t-body">
        <div class="t-side debit">
          ${debits.length === 0 ? '<div class="t-empty-slot">—</div>' : debits.map((d) => `
            <button class="t-entry" data-t-tx="${d.txId}" type="button" title="${escapeHTML(d.concept)}">
              <span class="t-entry-num">#${d.entryNumber}</span>
              <span class="t-entry-amt num">${formatCurrency(d.amount)}</span>
            </button>
          `).join('')}
        </div>
        <div class="t-side credit">
          ${credits.length === 0 ? '<div class="t-empty-slot">—</div>' : credits.map((c) => `
            <button class="t-entry" data-t-tx="${c.txId}" type="button" title="${escapeHTML(c.concept)}">
              <span class="t-entry-num">#${c.entryNumber}</span>
              <span class="t-entry-amt num">${formatCurrency(c.amount)}</span>
            </button>
          `).join('')}
        </div>
      </div>

      <div class="t-totals num">
        <div class="t-total-cell">
          <span class="t-total-tag">${L.md}</span>
          <span>${formatCurrency(totalDebit)}</span>
        </div>
        <div class="t-total-cell">
          <span class="t-total-tag">${L.ma}</span>
          <span>${formatCurrency(totalCredit)}</span>
        </div>
      </div>

      ${isSettled ? `
        <div class="t-settled">Cuenta saldada ($0.00)</div>
      ` : (saldoDeudor > 0 || saldoAcreedor > 0) ? `
        <div class="t-saldo num">
          <div class="t-saldo-cell">
            ${saldoDeudor > 0 ? `<span class="t-total-tag text-accent">${L.sd}</span><span class="text-accent">${formatCurrency(saldoDeudor)}</span>` : '<span></span>'}
          </div>
          <div class="t-saldo-cell">
            ${saldoAcreedor > 0 ? (() => {
              // En modo simple, lo que debes se ve en rojo (el verde contable del SA confunde: "Debes" no es algo bueno)
              const saClass = appState.simpleMode && account.type === 'pasivo' ? 'text-red' : 'text-green';
              return `<span class="t-total-tag ${saClass}">${L.sa}</span><span class="${saClass}">${formatCurrency(saldoAcreedor)}</span>`;
            })() : '<span></span>'}
          </div>
        </div>
      ` : ''}

      ${account.type === 'pasivo' && pendingItems && pendingItems.length > 0 ? `
        <div class="pending-liab-box">
          <div class="pending-liab-title">Partidas pendientes por liquidar (${pendingItems.length})</div>
          ${pendingItems.map((pi) => `
            <div class="pending-liab-item">
              <span class="ov-hidden ellipsis nowrap">• ${escapeHTML(pi.concept)} (${formatDateShort(pi.date)})</span>
              <strong class="num text-amber">${formatCurrency(pi.pendingAmount)}</strong>
            </div>
          `).join('')}
        </div>
      ` : ''}
    </article>
  `;
}

function renderBalanzaHTML(tAccounts, totals) {
  const active = tAccounts.filter((t) => t.debits.length > 0 || t.credits.length > 0);
  if (active.length === 0) {
    return `
      <div class="empty-state">
        <div class="empty-icon">📊</div>
        <h3 class="empty-title">Sin movimientos para la balanza</h3>
        <p class="empty-desc">Cuando registres movimientos, aquí verás tu Balanza de Comprobación cuadrada al centavo.</p>
      </div>
    `;
  }

  return `
    ${appState.simpleMode ? `
      <p class="simple-explainer">
        La balanza revisa que tus cuentas cuadren: cada peso que registras sale de un lado y entra a otro.
        <strong>${totals.isBalanced ? '✔ Todo cuadra.' : '⚠️ Hay una diferencia: revisa tus últimos movimientos.'}</strong>
      </p>
    ` : ''}
    <div class="table-wrap">
      <table class="balanza-table num">
        <thead>
          <tr>
            <th>Cuenta</th>
            <th>Mov. Debe</th>
            <th>Mov. Haber</th>
            <th>Saldo Deudor</th>
            <th>Saldo Acreedor</th>
          </tr>
        </thead>
        <tbody>
          ${active.map((t) => `
            <tr>
              <td>[${escapeHTML(t.account.code || '')}] ${t.account.icon} ${escapeHTML(t.account.name)}</td>
              <td>${formatCurrency(t.totalDebit)}</td>
              <td>${formatCurrency(t.totalCredit)}</td>
              <td class="${t.saldoDeudor > 0 ? 'text-accent' : 'text-muted'}">${t.saldoDeudor > 0 ? formatCurrency(t.saldoDeudor) : '—'}</td>
              <td class="${t.saldoAcreedor > 0 ? 'text-green' : 'text-muted'}">${t.saldoAcreedor > 0 ? formatCurrency(t.saldoAcreedor) : '—'}</td>
            </tr>
          `).join('')}
        </tbody>
        <tfoot>
          <tr>
            <td>Sumas Iguales</td>
            <td>${formatCurrency(totals.totalDebit)}</td>
            <td>${formatCurrency(totals.totalCredit)}</td>
            <td class="text-accent">${formatCurrency(totals.sumSaldoDeudor)}</td>
            <td class="text-green">${formatCurrency(totals.sumSaldoAcreedor)}</td>
          </tr>
        </tfoot>
      </table>
    </div>
  `;
}

/* =========================================================
   VIEW 3: LIBRO DIARIO (CU-15, CU-16, CU-17, CU-18)
   ========================================================= */
function renderMovimientos(targetEl = els.main) {
  const months = getAvailableMonths();
  const q = ui.movSearch.trim().toLowerCase();

  const filtered = [...appState.transactions]
    .filter((tx) => {
      if (ui.movOnlyPending && (tx.reviewStatus || 'pending') === 'reviewed') return false;
      if (ui.movKindFilter !== 'all' && tx.kind !== ui.movKindFilter) return false;
      if (ui.movMonthFilter !== 'all' && !(tx.date || '').startsWith(ui.movMonthFilter)) return false;
      if (q) {
        const lineNames = getTransactionLines(tx)
          .map((l) => getAccount(l.accountId)?.name?.toLowerCase() || '')
          .join(' ');
        const match =
          (tx.concept || '').toLowerCase().includes(q) ||
          (tx.notes || '').toLowerCase().includes(q) ||
          lineNames.includes(q);
        if (!match) return false;
      }
      return true;
    })
    .sort((a, b) => (b.date || '').localeCompare(a.date || '') || (b.createdAt || 0) - (a.createdAt || 0));

  const pendingTotal = appState.transactions.filter((t) => (t.reviewStatus || 'pending') !== 'reviewed').length;

  targetEl.innerHTML = `
    <div class="btn-row mt-0">
      <button id="btn-diario-ofx" class="btn btn-secondary btn-sm flex-1" type="button">🏦 OFX Pend. (${pendingTotal})</button>
      <button id="btn-diario-csv" class="btn btn-secondary btn-sm flex-1" type="button">📄 Exportar CSV</button>
    </div>

    <div class="search-bar">
      <input id="mov-search" aria-label="Buscar en el libro diario" class="input" type="search" placeholder="Buscar concepto o cuenta..." value="${escapeHTML(ui.movSearch)}" />
      <select id="mov-month" class="select w-auto maxw-45p" aria-label="Mes">
        <option value="all" ${ui.movMonthFilter === 'all' ? 'selected' : ''}>Todos</option>
        ${months.map((m) => `<option value="${m}" ${ui.movMonthFilter === m ? 'selected' : ''}>${formatMonthLabel(m)}</option>`).join('')}
      </select>
    </div>

    <div class="filter-scroll">
      <button class="pill ${ui.movOnlyPending ? 'active' : ''}" id="btn-only-pending" type="button">
        ${ui.movOnlyPending ? '✓ Solo Por Revisar' : `Solo Por Revisar (${pendingTotal})`}
      </button>
      ${[
        ['all', 'Todos'],
        ['gasto', 'Gastos'],
        ['ingreso', 'Ingresos'],
        ['transferencia', 'Transferencias'],
        ['pago_deuda', 'Pagos deuda'],
        ['poliza', 'Pólizas'],
        ['saldo_inicial', 'Iniciales'],
      ].map(([key, label]) => `
        <button class="pill ${ui.movKindFilter === key ? 'active' : ''}" data-mkind="${key}" type="button">${label}</button>
      `).join('')}
    </div>

    ${filtered.length === 0 ? `
      <div class="empty-state">
        <div class="empty-icon">🧾</div>
        <h3 class="empty-title">Sin asientos encontrados</h3>
        <p class="empty-desc">Cambia los filtros o captura un asiento nuevo desde la pestaña Capturar o el botón +.</p>
      </div>
    ` : `
      <div class="list-stack">
        ${filtered.map((tx) => renderTxRowHTML(tx)).join('')}
      </div>
    `}
  `;

  document.getElementById('btn-diario-ofx')?.addEventListener('click', handleExportOFX);
  document.getElementById('btn-diario-csv')?.addEventListener('click', handleExportCSV);

  document.getElementById('btn-only-pending')?.addEventListener('click', () => {
    ui.movOnlyPending = !ui.movOnlyPending;
    renderMovimientos(targetEl);
  });

  document.getElementById('mov-search')?.addEventListener('input', (e) => {
    ui.movSearch = e.target.value;
    renderMovimientos(targetEl);
    const inp = document.getElementById('mov-search');
    if (inp) {
      inp.focus();
      inp.setSelectionRange(inp.value.length, inp.value.length);
    }
  });

  document.getElementById('mov-month')?.addEventListener('change', (e) => {
    ui.movMonthFilter = e.target.value;
    renderMovimientos(targetEl);
  });

  targetEl.querySelectorAll('[data-mkind]').forEach((btn) => {
    btn.addEventListener('click', () => {
      ui.movKindFilter = btn.dataset.mkind;
      renderMovimientos(targetEl);
    });
  });

  bindTxRowEvents();
}

function renderTxRowHTML(tx) {
  const kindMeta = TRANSACTION_KINDS[tx.kind] || TRANSACTION_KINDS.poliza;
  const lines = getTransactionLines(tx);
  const debits = lines.filter((l) => l.side === 'debit');
  const credits = lines.filter((l) => l.side === 'credit');
  const firstDebitAcc = getAccount(debits[0]?.accountId || tx.debitAccountId);
  const totalAmt = getTransactionTotalAmount(tx);
  const isReviewed = (tx.reviewStatus || 'pending') === 'reviewed';
  const liabCredits = getLiabilityCreditsInTx(tx, appState.accounts);

  const debitTxt = debits.map((l) => getAccount(l.accountId)?.name || '?').join(' + ');
  const creditTxt = credits.map((l) => getAccount(l.accountId)?.name || '?').join(' + ');

  const amountPrefix = tx.kind === 'gasto' ? '-' : tx.kind === 'ingreso' ? '+' : '';
  const amountColorClass =
    tx.kind === 'gasto' ? 'text-red' : tx.kind === 'ingreso' ? 'text-green' : 'text-accent';

  return `
    <div class="tx-row" data-tx-id="${tx.id}" role="button" tabindex="0">
      <div class="tx-icon" style="background: ${kindMeta.color}20; color: ${kindMeta.color};">
        ${lines.length > 2 ? '🧩' : (firstDebitAcc?.icon || kindMeta.icon)}
      </div>
      <div class="tx-main">
        <div class="tx-title">${escapeHTML(tx.concept || kindMeta.label)}</div>
        <div class="tx-asiento">
          Debe: ${escapeHTML(debitTxt || '?')} · Haber: ${escapeHTML(creditTxt || '?')}
        </div>
        <div class="tx-actions-inline">
          <button class="review-pill ${isReviewed ? 'reviewed' : 'pending'}" data-toggle-review="${tx.id}" type="button">
            ${isReviewed ? '✓ Revisado' : '⏳ Por revisar'}
          </button>
          ${lines.length > 2 ? `<span class="tag">${lines.length} cuentas</span>` : ''}
          ${liabCredits.length > 0 ? `
            <button class="review-pill bg-accent-soft c-accent" data-tx-alert="${tx.id}" type="button">🔔 Alerta</button>
          ` : ''}
        </div>
      </div>
      <div class="tx-right">
        <div class="tx-amount num ${amountColorClass}">${amountPrefix}${formatCurrency(totalAmt)}</div>
        <div class="tx-date">${formatDateShort(tx.date)}</div>
      </div>
    </div>
  `;
}

function bindTxRowEvents() {
  els.main.querySelectorAll('[data-toggle-review]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const tx = appState.transactions.find((t) => t.id === btn.dataset.toggleReview);
      if (!tx) return;
      tx.reviewStatus = (tx.reviewStatus || 'pending') === 'reviewed' ? 'pending' : 'reviewed';
      persistAndRender(tx.reviewStatus === 'reviewed' ? 'Marcado como Revisado' : 'Marcado como Por revisar');
    });
  });

  els.main.querySelectorAll('[data-tx-alert]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const tx = appState.transactions.find((t) => t.id === btn.dataset.txAlert);
      if (!tx) return;
      const liabCredits = getLiabilityCreditsInTx(tx, appState.accounts);
      const first = liabCredits[0];
      if (!first) return;
      openAlertModal(null, {
        targetType: 'operacion',
        accountId: first.accountId,
        txId: tx.id,
        amount: first.amount,
        title: `Pagar ${first.account.name}: ${tx.concept}`,
      });
    });
  });

  els.main.querySelectorAll('[data-tx-id]').forEach((row) => {
    row.addEventListener('click', () => {
      const tx = appState.transactions.find((t) => t.id === row.dataset.txId);
      if (tx) openTransactionModal(tx);
    });
  });
}

/* =========================================================
   VIEW 3B: REPORTE SEMANAL Y ANÁLISIS AUTOMÁTICO
   ========================================================= */
function formatCompactAmount(val) {
  const n = Number(val) || 0;
  if (n <= 0) return '';
  if (n >= 1000) return `$${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k`;
  return `$${Math.round(n)}`;
}

function formatWeekRangeLabel(startISO, endISO) {
  const startYear = startISO.slice(0, 4);
  const endYear = endISO.slice(0, 4);
  const startStr = formatDateShort(startISO);
  const endStr = formatDateShort(endISO);
  return startYear === endYear ? `${startStr} – ${endStr} ${endYear}` : `${startStr} ${startYear} – ${endStr} ${endYear}`;
}

function getWeekStatusBadge(weekStartISO) {
  const curr = getWeekStartISO();
  if (weekStartISO === curr) return 'Esta semana';
  if (weekStartISO === addDaysISO(curr, -7)) return 'Semana pasada';
  if (weekStartISO > curr) return 'Semana futura';
  return 'Historial';
}

function buildWeeklyReportPlainText(report) {
  const range = formatWeekRangeLabel(report.weekStartISO, report.weekEndISO);
  const lines = [
    `📊 REPORTE SEMANAL · BalanceT`,
    `Semana: ${range}`,
    ``,
    `• Ingresos: ${signedCurrency(report.current.income, '+')}`,
    `• Gastos: -${formatCurrency(report.current.expenses)}`,
    `• Balance neto: ${report.current.net >= 0 ? '+' : ''}${formatCurrency(report.current.net)}`,
    `• Promedio diario de gasto: ${formatCurrency(report.avgDailyExpense)}`,
    `• Movimientos totales: ${report.current.count}`,
  ];

  if (report.savingsRate !== null) {
    lines.push(`• Tasa de ahorro: ${report.savingsRate}%`);
  }
  if (report.current.debtPayments > 0) {
    lines.push(`• Pagos a deudas: ${formatCurrency(report.current.debtPayments)}`);
  }

  if (report.expenseCategories.length > 0) {
    lines.push(``, `🏷️ Top gastos por categoría:`);
    report.expenseCategories.slice(0, 5).forEach((cat) => {
      lines.push(`  - ${cat.account.name}: ${formatCurrency(cat.total)} (${cat.pct}%)`);
    });
  }

  if (report.insights.length > 0) {
    lines.push(``, `💡 Análisis:`);
    report.insights.forEach((ins) => {
      lines.push(`  • ${ins.title}: ${ins.text}`);
    });
  }

  return lines.join('\n');
}

function renderDeltaBadge(pct, diff, lowerIsBetter = false) {
  if (pct === null) {
    if (diff > 0) {
      return `<span class="delta-badge delta-neutral">Sin datos sem. ant.</span>`;
    }
    return `<span class="delta-badge delta-neutral">Sin cambio</span>`;
  }
  if (pct === 0) {
    return `<span class="delta-badge delta-neutral">0% vs sem. ant.</span>`;
  }
  const arrow = pct > 0 ? '▲' : '▼';
  const isGood = lowerIsBetter ? pct < 0 : pct > 0;
  const cls = isGood ? 'delta-good' : 'delta-bad';
  return `<span class="delta-badge ${cls}">${arrow} ${Math.abs(pct)}% vs sem. ant.</span>`;
}

function renderReporte(targetEl = els.main) {
  const report = computeWeeklyReport(appState.transactions, appState.accounts, ui.reportWeekStart);
  const rangeLabel = formatWeekRangeLabel(report.weekStartISO, report.weekEndISO);
  const statusBadge = getWeekStatusBadge(report.weekStartISO);
  const isCurrentWeek = report.isCurrentWeek;

  targetEl.innerHTML = `
    <div class="week-nav">
      <button id="week-prev" class="week-nav-btn" type="button" aria-label="Semana anterior">‹</button>
      <div class="week-nav-center">
        <div class="week-nav-range">${escapeHTML(rangeLabel)}</div>
        <div class="week-nav-sub">
          <span class="week-badge">${escapeHTML(statusBadge)}</span>
          ${!isCurrentWeek ? `<button id="week-today" class="link-btn fs-11_5 p-0" type="button">Ir a hoy</button>` : ''}
        </div>
      </div>
      <button id="week-next" class="week-nav-btn" type="button" aria-label="Semana siguiente">›</button>
    </div>

    <section class="card report-hero">
      <div class="report-hero-top">
        <div class="hero-label">Balance neto semanal</div>
        ${report.savingsRate !== null ? `
          <div class="savings-pill">Ahorro: ${report.savingsRate}%</div>
        ` : `
          <div class="savings-pill">${report.current.count} ${report.current.count === 1 ? 'mov.' : 'movs.'}</div>
        `}
      </div>
      <div class="report-hero-amount num">
        ${report.current.net >= 0 ? '+' : ''}${formatCurrency(report.current.net)}
      </div>
      <div class="hero-grid">
        <div class="hero-mini">
          <span>Ingresos semana</span>
          <strong class="num">${signedCurrency(report.current.income, '+')}</strong>
        </div>
        <div class="hero-mini">
          <span>Gastos semana</span>
          <strong class="num">${signedCurrency(report.current.expenses, '-')}</strong>
        </div>
      </div>
    </section>

    <section class="kpi-grid">
      <div class="kpi-card">
        <div class="kpi-title">Gastos vs sem. ant.</div>
        <div class="kpi-value num text-red">${formatCurrency(report.current.expenses)}</div>
        ${renderDeltaBadge(report.deltas.expensesPct, report.deltas.expensesDiff, true)}
      </div>
      <div class="kpi-card">
        <div class="kpi-title">Ingresos vs sem. ant.</div>
        <div class="kpi-value num text-green">${formatCurrency(report.current.income)}</div>
        ${renderDeltaBadge(report.deltas.incomePct, report.deltas.incomeDiff, false)}
      </div>
      <div class="kpi-card">
        <div class="kpi-title">Promedio diario</div>
        <div class="kpi-value num">${formatCurrency(report.avgDailyExpense)}</div>
        <span class="delta-badge delta-neutral">En ${report.elapsedDays} ${report.elapsedDays === 1 ? 'día' : 'días'}</span>
      </div>
      <div class="kpi-card">
        <div class="kpi-title">Pagos a deuda / Transf.</div>
        <div class="kpi-value num text-accent">${formatCurrency(report.current.debtPayments + report.current.transfers)}</div>
        <span class="delta-badge delta-neutral">${report.current.countByKind.pago_deuda} deuda · ${report.current.countByKind.transferencia} transf.</span>
      </div>
    </section>

    <section class="card">
      <div class="section-head mb-4">
        <h2 class="section-title">Actividad día por día</h2>
        <div class="chart-legend">
          <span><i class="legend-dot bg-green"></i>Ingresos</span>
          <span><i class="legend-dot bg-red"></i>Gastos</span>
        </div>
      </div>
      <div class="weekly-chart">
        ${report.daily.map((d) => {
          const maxV = report.maxDailyValue || 1;
          const incH = d.income > 0 ? Math.max(8, Math.round((d.income / maxV) * 100)) : 0;
          const expH = d.expenses > 0 ? Math.max(8, Math.round((d.expenses / maxV) * 100)) : 0;
          const isPeak = report.peakExpenseDay && report.peakExpenseDay.date === d.date && d.expenses > 0;
          const topLabel = d.expenses > 0 ? formatCompactAmount(d.expenses) : (d.income > 0 ? formatCompactAmount(d.income) : '');
          return `
            <div class="chart-day ${d.isToday ? 'is-today' : ''} ${isPeak ? 'is-peak' : ''}">
              <div class="chart-day-amt num">${topLabel || '&nbsp;'}</div>
              <div class="chart-bars">
                <div class="chart-bar income ${incH === 0 ? 'zero' : ''}" style="height:${incH || 4}%;" title="Ingresos ${d.fullLabel}: ${formatCurrency(d.income)}"></div>
                <div class="chart-bar expense ${expH === 0 ? 'zero' : ''}" style="height:${expH || 4}%;" title="Gastos ${d.fullLabel}: ${formatCurrency(d.expenses)}"></div>
              </div>
              <div class="chart-day-label">${d.shortLabel}</div>
            </div>
          `;
        }).join('')}
      </div>
    </section>

    <section>
      <div class="section-head">
        <h2 class="section-title">Análisis inteligente</h2>
        <span class="fs-12 c-muted fw-600">Automático</span>
      </div>
      <div class="insights-stack">
        ${report.insights.map((ins) => `
          <article class="insight-card tone-${ins.tone}">
            <div class="insight-icon">${ins.icon}</div>
            <div class="insight-body">
              <div class="insight-title">${escapeHTML(ins.title)}</div>
              <div class="insight-text">${escapeHTML(ins.text)}</div>
            </div>
          </article>
        `).join('')}
      </div>
    </section>

    ${report.expenseCategories.length > 0 ? `
      <section class="card">
        <div class="section-head">
          <h2 class="section-title">Gastos por categoría</h2>
          <span class="num fs-13 fw-750 c-red">${formatCurrency(report.current.expenses)}</span>
        </div>
        <div class="breakdown-list">
          ${report.expenseCategories.map((cat) => `
            <div class="breakdown-item">
              <div class="breakdown-head">
                <div class="breakdown-name">
                  <span>${cat.account.icon}</span>
                  <span>${escapeHTML(cat.account.name)}</span>
                </div>
                <div class="num fw-750">
                  ${formatCurrency(cat.total)} <span class="breakdown-meta">(${cat.pct}%)</span>
                </div>
              </div>
              <div class="breakdown-track">
                <div class="breakdown-fill expense" style="width:${Math.max(4, cat.pct)}%"></div>
              </div>
            </div>
          `).join('')}
        </div>
      </section>
    ` : ''}

    ${report.paymentMethods.length > 0 ? `
      <section class="card">
        <div class="section-head">
          <h2 class="section-title">Medios de pago usados</h2>
          <span class="breakdown-meta">${report.current.countByKind.gasto} ${report.current.countByKind.gasto === 1 ? 'gasto' : 'gastos'}</span>
        </div>
        <div class="breakdown-list">
          ${report.paymentMethods.map((pm) => `
            <div class="breakdown-item">
              <div class="breakdown-head">
                <div class="breakdown-name">
                  <span>${pm.account.icon}</span>
                  <span>${escapeHTML(pm.account.name)}</span>
                </div>
                <div class="num fw-750">
                  ${formatCurrency(pm.total)} <span class="breakdown-meta">(${pm.pct}%)</span>
                </div>
              </div>
              <div class="breakdown-track">
                <div class="breakdown-fill payment" style="width:${Math.max(4, pm.pct)}%"></div>
              </div>
            </div>
          `).join('')}
        </div>
      </section>
    ` : ''}

    ${report.incomeCategories.length > 0 ? `
      <section class="card">
        <div class="section-head">
          <h2 class="section-title">Ingresos por origen</h2>
          <span class="num fs-13 fw-750 c-green">${signedCurrency(report.current.income, '+')}</span>
        </div>
        <div class="breakdown-list">
          ${report.incomeCategories.map((inc) => `
            <div class="breakdown-item">
              <div class="breakdown-head">
                <div class="breakdown-name">
                  <span>${inc.account.icon}</span>
                  <span>${escapeHTML(inc.account.name)}</span>
                </div>
                <div class="num fw-750">
                  ${formatCurrency(inc.total)} <span class="breakdown-meta">(${inc.pct}%)</span>
                </div>
              </div>
              <div class="breakdown-track">
                <div class="breakdown-fill income" style="width:${Math.max(4, inc.pct)}%"></div>
              </div>
            </div>
          `).join('')}
        </div>
      </section>
    ` : ''}

    <div class="btn-row mt-0">
      <button id="btn-copy-report" class="btn btn-secondary btn-sm flex-1" type="button">📋 Copiar reporte</button>
      <button id="btn-share-report" class="btn btn-primary btn-sm flex-1" type="button">📤 Compartir</button>
    </div>

    <section>
      <div class="section-head">
        <h2 class="section-title">Movimientos de la semana (${report.transactions.length})</h2>
      </div>
      ${report.transactions.length === 0 ? `
        <div class="empty-state">
          <div class="empty-icon">🗓️</div>
          <h3 class="empty-title">Sin movimientos esta semana</h3>
          <p class="empty-desc">Usa las flechas ‹ › arriba para revisar otras semanas o registra un movimiento nuevo con el botón +.</p>
          <button id="btn-report-add" class="btn btn-primary btn-sm" type="button">+ Registrar movimiento</button>
        </div>
      ` : `
        <div class="list-stack">
          ${report.transactions.map((tx) => renderTxRowHTML(tx)).join('')}
        </div>
      `}
    </section>
  `;

  document.getElementById('week-prev')?.addEventListener('click', () => {
    ui.reportWeekStart = addDaysISO(ui.reportWeekStart, -7);
    renderReporte(targetEl);
  });

  document.getElementById('week-next')?.addEventListener('click', () => {
    ui.reportWeekStart = addDaysISO(ui.reportWeekStart, 7);
    renderReporte(targetEl);
  });

  document.getElementById('week-today')?.addEventListener('click', () => {
    ui.reportWeekStart = getWeekStartISO();
    renderReporte(targetEl);
  });

  document.getElementById('btn-report-add')?.addEventListener('click', () => openTransactionModal());

  const reportText = buildWeeklyReportPlainText(report);

  document.getElementById('btn-copy-report')?.addEventListener('click', async () => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(reportText);
      } else {
        const ta = document.createElement('textarea');
        ta.value = reportText;
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      }
      showToast('Reporte semanal copiado');
    } catch {
      showToast('No se pudo copiar el reporte');
    }
  });

  document.getElementById('btn-share-report')?.addEventListener('click', async () => {
    if (navigator.share) {
      try {
        await navigator.share({
          title: `Reporte Semanal · ${rangeLabel}`,
          text: reportText,
        });
        return;
      } catch (err) {
        if (err?.name === 'AbortError') return;
      }
    }
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(reportText);
        showToast('Reporte copiado para compartir');
      }
    } catch {
      showToast('No se pudo compartir');
    }
  });

  bindTxRowEvents();
}


/* =========================================================
   VIEW 4: TAREAS (SECCIÓN INDEPENDIENTE)
   ========================================================= */
function renderTareas() {
  const today = getTodayISO();
  const total = appState.tasks.length;
  const doneCount = appState.tasks.filter((t) => t.completed).length;
  const pct = total === 0 ? 0 : Math.round((doneCount / total) * 100);

  const filtered = [...appState.tasks]
    .filter((t) => {
      if (ui.taskCategory !== 'all' && t.category !== ui.taskCategory) return false;
      if (ui.taskFilter === 'pendientes') return !t.completed;
      if (ui.taskFilter === 'completadas') return t.completed;
      if (ui.taskFilter === 'hoy') return !t.completed && t.dueDate === today;
      if (ui.taskFilter === 'vencidas') return !t.completed && t.dueDate && t.dueDate < today;
      return true;
    })
    .sort((a, b) => {
      if (a.completed !== b.completed) return a.completed ? 1 : -1;
      const dA = a.dueDate || '9999-99-99';
      const dB = b.dueDate || '9999-99-99';
      if (dA !== dB) return dA.localeCompare(dB);
      const pOrder = { alta: 0, media: 1, baja: 2 };
      return (pOrder[a.priority] ?? 1) - (pOrder[b.priority] ?? 1);
    });

  els.main.innerHTML = `
    <section class="card">
      <div class="d-flex justify-between items-center">
        <div>
          <div class="fs-13 c-secondary fw-600">Progreso de tareas</div>
          <div class="fs-20 fw-800 mt-2">${doneCount} de ${total} completadas</div>
        </div>
        <div class="num fs-22 fw-800 c-accent">${pct}%</div>
      </div>
      <div class="progress-bar-track">
        <div class="progress-bar-fill" style="width:${pct}%"></div>
      </div>
    </section>

    <div class="filter-scroll">
      ${[
        ['pendientes', 'Pendientes'],
        ['hoy', 'Hoy'],
        ['vencidas', 'Vencidas'],
        ['todas', 'Todas'],
        ['completadas', 'Completadas'],
      ].map(([key, label]) => `
        <button class="pill ${ui.taskFilter === key ? 'active' : ''}" data-taskfilter="${key}" type="button">${label}</button>
      `).join('')}
    </div>

    <div class="filter-scroll">
      <button class="pill ${ui.taskCategory === 'all' ? 'active' : ''}" data-taskcat="all" type="button">Todas las etiquetas</button>
      ${TASK_CATEGORIES.map((cat) => `
        <button class="pill ${ui.taskCategory === cat ? 'active' : ''}" data-taskcat="${cat}" type="button">${cat}</button>
      `).join('')}
    </div>

    ${filtered.length === 0 ? `
      <div class="empty-state">
        <div class="empty-icon">✅</div>
        <h3 class="empty-title">Sin tareas en esta vista</h3>
        <p class="empty-desc">Agrega tareas de la escuela, recordatorios de pagos o pendientes personales con el botón +.</p>
        <button id="btn-empty-task" class="btn btn-primary btn-sm" type="button">+ Nueva tarea</button>
      </div>
    ` : `
      <div class="list-stack">
        ${filtered.map((t) => renderTaskRowHTML(t, today)).join('')}
      </div>
    `}
  `;

  els.main.querySelectorAll('[data-taskfilter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      ui.taskFilter = btn.dataset.taskfilter;
      renderTareas();
    });
  });

  els.main.querySelectorAll('[data-taskcat]').forEach((btn) => {
    btn.addEventListener('click', () => {
      ui.taskCategory = btn.dataset.taskcat;
      renderTareas();
    });
  });

  document.getElementById('btn-empty-task')?.addEventListener('click', () => openTaskModal());

  bindTaskRowEvents();
}

function renderTaskRowHTML(task, today) {
  const isOverdue = !task.completed && task.dueDate && task.dueDate < today;
  const isToday = !task.completed && task.dueDate && task.dueDate === today;
  const prioLabels = { alta: 'Alta', media: 'Media', baja: 'Baja' };

  return `
    <div class="task-row ${task.completed ? 'completed' : ''}">
      <button class="task-check ${task.completed ? 'checked' : ''}" data-toggle-task="${task.id}" type="button" aria-label="Marcar tarea">
        ${task.completed ? '✓' : ''}
      </button>
      <div class="task-body" data-edit-task="${task.id}" role="button" tabindex="0">
        <div class="task-title">${escapeHTML(task.title)}</div>
        ${task.notes ? `<div class="task-notes">${escapeHTML(task.notes)}</div>` : ''}
        <div class="task-tags">
          <span class="tag">${escapeHTML(task.category || 'Personal')}</span>
          <span class="tag prio-${task.priority || 'media'}">Prioridad ${prioLabels[task.priority] || 'Media'}</span>
          ${task.dueDate ? `
            <span class="tag ${isOverdue ? 'overdue' : isToday ? 'due-today' : ''}">
              ${isOverdue ? 'Vencida · ' : isToday ? 'Hoy · ' : ''}${formatDateShort(task.dueDate)}
            </span>
          ` : ''}
        </div>
      </div>
    </div>
  `;
}

function bindTaskRowEvents() {
  els.main.querySelectorAll('[data-toggle-task]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const task = appState.tasks.find((t) => t.id === btn.dataset.toggleTask);
      if (!task) return;
      task.completed = !task.completed;
      persistAndRender(task.completed ? 'Tarea completada' : 'Tarea marcada como pendiente');
    });
  });

  els.main.querySelectorAll('[data-edit-task]').forEach((el) => {
    const open = () => {
      const task = appState.tasks.find((t) => t.id === el.dataset.editTask);
      if (task) openTaskModal(task);
    };
    el.addEventListener('click', open);
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        open();
      }
    });
  });
}

/* =========================================================
   MODAL: NUEVO / EDITAR ASIENTO (SIMPLE + MULTI-CUENTA + PRESUPUESTO)
   ========================================================= */
/** IA local: tarjeta "Este mes vas para…" del Resumen. */
function renderSpendForecastHTML(f) {
  if (!f) return '';
  const monthName = (m) => formatMonthLabel(m).split(' ')[0].toLowerCase();
  const pct = f.forecast > 0 ? Math.min(100, Math.round((f.spentSoFar / f.forecast) * 100)) : 0;
  const vs = f.vsLastMonthPct === null ? '' : `
    <div class="fs-12 mt-6 ${f.vsLastMonthPct > 0 ? 'c-red' : 'text-green'}">
      ${f.vsLastMonthPct > 0 ? '↑' : f.vsLastMonthPct < 0 ? '↓' : '='} ${Math.abs(f.vsLastMonthPct)}% vs ${monthName(f.lastMonth.month)} (${formatCurrency(f.lastMonth.total)})
    </div>`;
  const cats = f.categories.slice(0, 4).map((c) => `
    <div class="d-flex justify-between fs-12_5 mt-6">
      <span>${c.account.icon} ${escapeHTML(c.account.name)}</span>
      <span class="num ${c.overBudget ? 'c-red fw-750' : ''}">
        ${formatCurrency(c.forecast)}${c.budget ? ` / ${formatCurrency(c.budget)}${c.overBudget ? ' ⚠️' : ''}` : ''}
      </span>
    </div>
  `).join('');
  const how = f.method === 'ritmo'
    ? 'Con tu ritmo de este mes (aún no hay 2 meses completos de historial).'
    : `${Math.round(f.weightPace * 100)}% tu ritmo de este mes + ${100 - Math.round(f.weightPace * 100)}% tu historial (${formatCurrency(f.baseline)}).`;
  return `
    <section id="spend-forecast" class="card">
      <div class="fs-12 c-secondary">🔮 Predicción de tu IA · ${formatMonthLabel(f.month)}</div>
      <div class="fw-800 fs-20 mt-2">Vas para <span class="num">${formatCurrency(f.forecast)}</span></div>
      <div class="fs-12 c-secondary mt-2">
        Entre <span class="num">${formatCurrency(f.low)}</span> y <span class="num">${formatCurrency(f.high)}</span>
        · llevas <span class="num">${formatCurrency(f.spentSoFar)}</span> (día ${f.dayOfMonth} de ${f.totalDays})
      </div>
      <div class="progress-bar-track"><div class="progress-bar-fill" style="width:${pct}%"></div></div>
      ${vs}
      ${cats ? `<div class="mt-8">${cats}</div>` : ''}
      <div class="fs-11_5 c-secondary mt-8">
        ${how}${f.backtest ? ` En tus meses pasados se equivocó ±${Math.round(f.backtest.medianErrorPct)}% en promedio.` : ''}
      </div>
    </section>
  `;
}

/** IA local: lista de gastos raros con "Está bien" (no volver a avisar) o "Ver asiento". */
function openAnomaliesModal() {
  const render = () => {
    const list = detectExpenseAnomalies(appState.transactions, appState.accounts, { today: getTodayISO() });
    if (!list.length) {
      closeModal();
      return;
    }
    els.modalSheet.innerHTML = `
      <div class="sheet-handle"></div>
      <div class="sheet-header">
        <h2 class="sheet-title">🕵️ Gastos raros</h2>
        <button class="sheet-close" id="close-modal" type="button" aria-label="Cerrar">✕</button>
      </div>
      <p class="fs-12 c-secondary m-0-0-14">
        Tu IA compara cada gasto de los últimos 30 días con tus gastos anteriores, dentro del teléfono.
        Si todo está bien, márcalo y no volverá a avisar.
      </p>
      ${list.map((a) => `
        <div class="card mb-12" data-anomaly="${escapeHTML(a.txId)}">
          <div class="d-flex justify-between items-center gap-8">
            <strong>${a.account.icon} ${escapeHTML(a.concept || 'Sin concepto')}</strong>
            <span class="num fw-750 text-red">${formatCurrency(a.amount)}</span>
          </div>
          <div class="fs-12 c-secondary mt-2">${escapeHTML(a.date)} · ${escapeHTML(a.account.name)}</div>
          ${a.flags.map((f) => `
            <div class="fs-12_5 mt-8"><strong>${ANOMALY_LABELS[f.type].icon} ${ANOMALY_LABELS[f.type].title}.</strong> ${escapeHTML(f.reason)}</div>
          `).join('')}
          <div class="btn-row mt-8">
            <button class="btn btn-secondary flex-1" data-anomaly-view="${escapeHTML(a.txId)}" type="button">Ver asiento</button>
            <button class="btn btn-primary flex-1" data-anomaly-ok="${escapeHTML(a.txId)}" type="button">✓ Está bien</button>
          </div>
        </div>
      `).join('')}
    `;
    document.getElementById('close-modal').addEventListener('click', closeModal);
    els.modalSheet.querySelectorAll('[data-anomaly-ok]').forEach((btn) => btn.addEventListener('click', () => {
      const item = list.find((a) => a.txId === btn.dataset.anomalyOk);
      const idx = appState.transactions.findIndex((t) => t.id === btn.dataset.anomalyOk);
      if (!item || idx < 0) return;
      appState.transactions[idx] = dismissAnomaly(appState.transactions[idx], item.flags.map((f) => f.type));
      persistAndRender('Listo, no volverá a avisar de ese gasto');
      render();
    }));
    els.modalSheet.querySelectorAll('[data-anomaly-view]').forEach((btn) => btn.addEventListener('click', () => {
      const tx = appState.transactions.find((t) => t.id === btn.dataset.anomalyView);
      if (tx) openTransactionModal(tx);
    }));
  };
  openModal();
  render();
}

function openTransactionModal(existingTx = null, defaultKind = 'gasto', prefill = null) {
  const isEdit = Boolean(existingTx);
  const existingLines = existingTx ? getTransactionLines(existingTx) : [];
  let isMulti = existingLines.length > 2;
  let selectedKind = existingTx?.kind || defaultKind;
  let multiLines = isMulti
    ? existingLines.map((l) => ({ accountId: l.accountId, side: l.side, amount: String(l.amount) }))
    : [
        { accountId: existingTx?.debitAccountId || appState.accounts[0]?.id || '', side: 'debit', amount: existingTx ? String(existingTx.amount) : (prefill?.amount ? String(prefill.amount) : '') },
        { accountId: existingTx?.creditAccountId || appState.accounts[1]?.id || '', side: 'credit', amount: existingTx ? String(existingTx.amount) : (prefill?.amount ? String(prefill.amount) : '') },
      ];
  // IA local: aprende de tus gastos para sugerir la categoría según el concepto (solo en asientos nuevos).
  // Si eliges la categoría a mano, la sugerencia ya no la cambia.
  const expenseModel = isEdit ? null : buildExpenseClassifier(appState.transactions, appState.accounts);
  let primaryChosenByHand = false;
  let suggestTimer = null;

  const renderModalContent = (preserveValues = null) => {
    const accounts = [...appState.accounts].sort((a, b) =>
      String(a.code || '999').localeCompare(String(b.code || '999'), undefined, { numeric: true })
    );
    const activos = accounts.filter((a) => a.type === 'activo');
    const pasivos = accounts.filter((a) => a.type === 'pasivo');
    const ingresos = accounts.filter((a) => a.type === 'ingresos');
    const gastos = accounts.filter((a) => a.type === 'gastos');
    const activosYPasivos = [...activos, ...pasivos];

    let primaryLabel = 'Categoría de gasto';
    let secondaryLabel = 'Pagado con';
    let primaryOptions = gastos;
    let secondaryOptions = activosYPasivos;
    let showSecondary = true;

    if (selectedKind === 'ingreso') {
      primaryLabel = 'Origen del ingreso';
      secondaryLabel = 'Entra a la cuenta';
      primaryOptions = ingresos;
      secondaryOptions = activos;
    } else if (selectedKind === 'transferencia') {
      primaryLabel = 'Cuenta origen (sale)';
      secondaryLabel = 'Cuenta destino (entra)';
      primaryOptions = activos;
      secondaryOptions = activos;
    } else if (selectedKind === 'pago_deuda') {
      primaryLabel = 'Deuda / Tarjeta a pagar';
      secondaryLabel = 'Pagado desde';
      primaryOptions = pasivos;
      secondaryOptions = activos;
    } else if (selectedKind === 'saldo_inicial') {
      primaryLabel = 'Cuenta (Activo o Deuda inicial)';
      primaryOptions = activosYPasivos;
      showSecondary = false;
    } else if (selectedKind === 'poliza') {
      primaryLabel = 'Cargo (Debe)';
      secondaryLabel = 'Abono (Haber)';
      primaryOptions = accounts;
      secondaryOptions = accounts;
    }

    const currentAmount = preserveValues?.amount ?? (existingTx ? String(getTransactionTotalAmount(existingTx)) : (prefill?.amount ?? ''));
    const currentConcept = preserveValues?.concept ?? (existingTx?.concept || prefill?.concept || '');
    const currentDate = preserveValues?.date ?? (existingTx?.date || prefill?.date || getTodayISO());
    const currentNotes = preserveValues?.notes ?? (existingTx?.notes || prefill?.notes || '');

    const defaultPrimary = preserveValues?.primaryAccountId
      || (existingTx && existingTx.kind === selectedKind ? (existingTx.primaryAccountId || existingTx.debitAccountId) : null)
      || primaryOptions[0]?.id || '';

    let defaultSecondary = preserveValues?.secondaryAccountId
      || (existingTx && existingTx.kind === selectedKind ? (existingTx.secondaryAccountId || existingTx.creditAccountId) : null)
      || secondaryOptions[0]?.id || '';

    if (selectedKind === 'transferencia' && defaultSecondary === defaultPrimary && secondaryOptions.length > 1) {
      defaultSecondary = secondaryOptions[1].id;
    }

    els.modalSheet.innerHTML = `
      <div class="sheet-handle"></div>
      <div class="sheet-header">
        <h2 class="sheet-title">${isEdit ? 'Editar asiento' : 'Nuevo asiento'}</h2>
        <div class="d-flex items-center gap-6">
          <button id="btn-modal-multi" class="pill ${isMulti ? 'active' : ''} p-4-10 fs-11_5" type="button">
            ${isMulti ? '✓ Multi' : '🧩 Multi'}
          </button>
          <button class="sheet-close" id="close-modal" type="button" aria-label="Cerrar">✕</button>
        </div>
      </div>

      ${!isMulti ? `
        <div class="filter-scroll mb-12">
          ${Object.entries(TRANSACTION_KINDS).map(([k, meta]) => `
            <button class="pill ${selectedKind === k ? 'active' : ''}" data-txkind="${k}" type="button">${meta.shortLabel}</button>
          `).join('')}
        </div>
      ` : ''}

      <form id="tx-form">
        <div class="form-group">
          <label class="form-label" for="tx-concept">Concepto</label>
          <input id="tx-concept" class="input" type="text" placeholder="Ej. Comida, Beca, Pago tarjeta..." required value="${escapeHTML(currentConcept)}" />
        </div>

        ${!isMulti ? `
          <div class="form-row">
            <div class="form-group">
              <label class="form-label" for="tx-amount">Monto ($ MXN)</label>
              <input id="tx-amount" class="input num" type="number" inputmode="decimal" step="0.01" min="0.01" placeholder="0.00" required value="${escapeHTML(currentAmount)}" />
            </div>
            <div class="form-group">
              <label class="form-label" for="tx-date">Fecha</label>
              <input id="tx-date" class="input" type="date" required value="${escapeHTML(currentDate)}" />
            </div>
          </div>

          <div class="${showSecondary ? 'form-row' : ''}">
            <div class="form-group">
              <label class="form-label" for="tx-primary">${primaryLabel}</label>
              <select id="tx-primary" class="select">
                ${primaryOptions.map((a) => `<option value="${a.id}" ${a.id === defaultPrimary ? 'selected' : ''}>${a.icon} [${escapeHTML(a.code || '')}] ${escapeHTML(a.name)}</option>`).join('')}
              </select>
              ${expenseModel && selectedKind === 'gasto' ? '<small id="tx-ai-hint" class="d-block mt-4 fs-11_5 c-secondary" aria-live="polite"></small>' : ''}
            </div>
            ${showSecondary ? `
              <div class="form-group">
                <label class="form-label" for="tx-secondary">${secondaryLabel}</label>
                <select id="tx-secondary" class="select">
                  ${secondaryOptions.map((a) => `<option value="${a.id}" ${a.id === defaultSecondary ? 'selected' : ''}>${a.icon} [${escapeHTML(a.code || '')}] ${escapeHTML(a.name)}</option>`).join('')}
                </select>
              </div>
            ` : ''}
          </div>

          ${selectedKind === 'poliza' || selectedKind === 'transferencia' ? `
            <div class="invert-row">
              <button id="tx-invert-btn" class="link-btn fs-12" type="button">⇄ Invertir Cargo y Abono</button>
            </div>
          ` : ''}

          <div id="tx-budget-box"></div>

          <div class="asiento-preview">
            <div class="asiento-preview-title">Asiento automático en Cuentas T</div>
            <div class="asiento-grid">
              <div class="asiento-side">
                <small>Cargo (Debe)</small>
                <strong id="prev-debit-name">—</strong>
                <span id="prev-debit-amt" class="num text-accent">$0.00</span>
              </div>
              <div class="asiento-side">
                <small>Abono (Haber)</small>
                <strong id="prev-credit-name">—</strong>
                <span id="prev-credit-amt" class="num text-green">$0.00</span>
              </div>
            </div>
          </div>
        ` : `
          <div class="form-group">
            <label class="form-label" for="tx-date">Fecha</label>
            <input id="tx-date" class="input" type="date" required value="${escapeHTML(currentDate)}" />
          </div>
          <div class="d-flex justify-between items-center mb-6">
            <span class="form-label">Líneas multi-cuenta (Debe = Haber)</span>
            <button id="tx-add-mline" class="link-btn fs-12" type="button">+ Cuenta</button>
          </div>
          ${multiLines.map((l, idx) => `
            <div class="multi-line-row">
              <select class="select" data-m-acc="${idx}">
                ${accounts.map((a) => `<option value="${a.id}" ${a.id === l.accountId ? 'selected' : ''}>${a.icon} [${escapeHTML(a.code || '')}] ${escapeHTML(a.name)}</option>`).join('')}
              </select>
              <select class="select" data-m-side="${idx}">
                <option value="debit" ${l.side === 'debit' ? 'selected' : ''}>Cargo</option>
                <option value="credit" ${l.side === 'credit' ? 'selected' : ''}>Abono</option>
              </select>
              <input class="input num" data-m-amt="${idx}" type="number" inputmode="decimal" step="0.01" min="0.01" placeholder="0.00" value="${escapeHTML(l.amount)}" />
              <button class="mini-icon-btn danger op-35" data-m-del="${idx}" type="button" ${multiLines.length <= 2 ? 'disabled' : ''}>✕</button>
            </div>
          `).join('')}
          <div id="tx-multi-bal" class="balance-banner" style="margin:8px 0 12px;"></div>
        `}

        <div class="form-group">
          <label class="form-label" for="tx-notes">Notas (opcional)</label>
          <input id="tx-notes" class="input" type="text" placeholder="Detalle adicional..." value="${escapeHTML(currentNotes)}" />
        </div>

        <button class="btn btn-primary" type="submit">${isEdit ? 'Guardar cambios' : 'Guardar asiento'}</button>
        ${isEdit ? `
          <div class="btn-row">
            <button id="tx-delete" class="btn btn-danger" type="button">Eliminar asiento</button>
          </div>
        ` : ''}
      </form>
    `;

    const draft = () => ({
      amount: document.getElementById('tx-amount')?.value || '',
      concept: document.getElementById('tx-concept')?.value || '',
      date: document.getElementById('tx-date')?.value || getTodayISO(),
      notes: document.getElementById('tx-notes')?.value || '',
      primaryAccountId: document.getElementById('tx-primary')?.value || '',
      secondaryAccountId: document.getElementById('tx-secondary')?.value || '',
    });

    const updatePreview = () => {
      if (!isMulti) {
        const amount = Number(document.getElementById('tx-amount').value) || 0;
        const primaryAccountId = document.getElementById('tx-primary')?.value || '';
        const secondaryAccountId = document.getElementById('tx-secondary')?.value || '';
        const { debitAccountId, creditAccountId } = resolveDoubleEntry({
          kind: selectedKind,
          primaryAccountId,
          secondaryAccountId,
          accounts: appState.accounts,
        });
        const debitAcc = getAccount(debitAccountId);
        const creditAcc = getAccount(creditAccountId);
        document.getElementById('prev-debit-name').textContent = debitAcc ? `${debitAcc.icon} ${debitAcc.name}` : '—';
        document.getElementById('prev-credit-name').textContent = creditAcc ? `${creditAcc.icon} ${creditAcc.name}` : '—';
        document.getElementById('prev-debit-amt').textContent = formatCurrency(amount);
        document.getElementById('prev-credit-amt').textContent = formatCurrency(amount);

        const bgBox = document.getElementById('tx-budget-box');
        if (bgBox) {
          const monthISO = (document.getElementById('tx-date')?.value || getTodayISO()).slice(0, 7);
          const txsWithoutSelf = isEdit ? appState.transactions.filter((t) => t.id !== existingTx.id) : appState.transactions;
          const impact = debitAcc?.type === 'gastos'
            ? getExpenseBudgetImpact(debitAcc.id, amount, txsWithoutSelf, appState.accounts, appState.budgets, monthISO)
            : null;
          bgBox.innerHTML = impact ? `
            <div class="budget-indicator level-${impact.projectedLevel}">
              <div class="d-flex justify-between fw-700">
                <span>🎯 Presupuesto ${escapeHTML(impact.account.name)}</span>
                <span class="num">${impact.projectedPct}% (${impact.projectedRemaining >= 0 ? 'Disp. ' + formatCurrency(impact.projectedRemaining) : 'Excedido ' + formatCurrency(Math.abs(impact.projectedRemaining))})</span>
              </div>
            </div>
          ` : '';
        }
      } else {
        const sumD = round2(multiLines.filter((l) => l.side === 'debit').reduce((s, l) => s + (Number(l.amount) || 0), 0));
        const sumC = round2(multiLines.filter((l) => l.side === 'credit').reduce((s, l) => s + (Number(l.amount) || 0), 0));
        const diff = round2(sumD - sumC);
        const ok = sumD > 0 && Math.abs(diff) < 0.01;
        const bar = document.getElementById('tx-multi-bal');
        if (bar) {
          bar.className = `balance-banner ${ok ? 'balanced' : ''}`;
          bar.innerHTML = `
            <div class="balance-banner-title">${ok ? '✅ Cuadrado' : '⚖️ Dif. ' + formatCurrency(Math.abs(diff))}</div>
            <div class="balance-banner-nums num">Debe: <strong>${formatCurrency(sumD)}</strong> · Haber: <strong>${formatCurrency(sumC)}</strong></div>
          `;
        }
      }
    };

    document.getElementById('close-modal').addEventListener('click', closeModal);
    document.getElementById('btn-modal-multi')?.addEventListener('click', () => {
      const d = draft();
      isMulti = !isMulti;
      renderModalContent(d);
    });
    document.getElementById('tx-invert-btn')?.addEventListener('click', () => {
      const d = draft();
      renderModalContent({ ...d, primaryAccountId: d.secondaryAccountId, secondaryAccountId: d.primaryAccountId });
    });

    const applySuggestion = () => {
      const hint = document.getElementById('tx-ai-hint');
      const select = document.getElementById('tx-primary');
      if (!hint || !select || primaryChosenByHand) return;
      const concept = document.getElementById('tx-concept')?.value || '';
      const s = suggestExpenseAccount(expenseModel, concept);
      const acc = s && primaryOptions.some((a) => a.id === s.accountId) ? getAccount(s.accountId) : null;
      if (!acc) { hint.textContent = ''; return; }
      if (select.value !== acc.id) {
        select.value = acc.id;
        updatePreview();
      }
      hint.textContent = `🤖 Sugerido por tu IA: ${acc.icon} ${acc.name} (${Math.round(s.confidence * 100)}% segura)`;
    };

    document.getElementById('tx-concept')?.addEventListener('input', () => {
      clearTimeout(suggestTimer);
      suggestTimer = setTimeout(applySuggestion, 180);
    });
    document.getElementById('tx-amount')?.addEventListener('input', updatePreview);
    document.getElementById('tx-primary')?.addEventListener('change', () => {
      primaryChosenByHand = true;
      const hint = document.getElementById('tx-ai-hint');
      if (hint) hint.textContent = '';
      updatePreview();
    });
    document.getElementById('tx-secondary')?.addEventListener('change', updatePreview);
    document.getElementById('tx-date')?.addEventListener('change', updatePreview);

    document.getElementById('tx-add-mline')?.addEventListener('click', () => {
      const d = draft();
      multiLines.push({ accountId: accounts[0]?.id || '', side: 'credit', amount: '' });
      renderModalContent(d);
    });
    els.modalSheet.querySelectorAll('[data-m-acc]').forEach((s) => s.addEventListener('change', (e) => { multiLines[Number(s.dataset.mAcc)].accountId = e.target.value; }));
    els.modalSheet.querySelectorAll('[data-m-side]').forEach((s) => s.addEventListener('change', (e) => { multiLines[Number(s.dataset.mSide)].side = e.target.value; updatePreview(); }));
    els.modalSheet.querySelectorAll('[data-m-amt]').forEach((i) => i.addEventListener('input', (e) => { multiLines[Number(i.dataset.mAmt)].amount = e.target.value; updatePreview(); }));
    els.modalSheet.querySelectorAll('[data-m-del]').forEach((b) => b.addEventListener('click', () => {
      if (multiLines.length <= 2) return;
      const d = draft();
      multiLines.splice(Number(b.dataset.mDel), 1);
      renderModalContent(d);
    }));

    els.modalSheet.querySelectorAll('[data-txkind]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const d = draft();
        selectedKind = btn.dataset.txkind;
        primaryChosenByHand = false;
        renderModalContent({ ...d, primaryAccountId: '', secondaryAccountId: '' });
      });
    });

    document.getElementById('tx-form').addEventListener('submit', (e) => {
      e.preventDefault();
      const concept = document.getElementById('tx-concept').value.trim();
      const date = document.getElementById('tx-date').value || getTodayISO();
      const notes = document.getElementById('tx-notes').value.trim();
      let payload;
      // Datos que el formulario no muestra pero otros módulos usan para reconocer el asiento
      // (rendimiento del mes, retención de ISR, regla recurrente, meta...). Se conservan al editar.
      const FORM_KEYS = new Set([
        'id', 'kind', 'date', 'amount', 'concept', 'primaryAccountId', 'secondaryAccountId',
        'debitAccountId', 'creditAccountId', 'lines', 'reviewStatus', 'notes', 'createdAt',
      ]);
      const keptExtras = existingTx
        ? Object.fromEntries(Object.entries(existingTx).filter(([k]) => !FORM_KEYS.has(k)))
        : {};

      if (!isMulti) {
        const amount = round2(Number(document.getElementById('tx-amount').value) || 0);
        const primaryAccountId = document.getElementById('tx-primary').value;
        const secondaryAccountId = document.getElementById('tx-secondary')?.value || '';
        if (amount <= 0) { showToast('Ingresa un monto mayor a 0'); return; }
        if ((selectedKind === 'transferencia' || selectedKind === 'poliza') && primaryAccountId === secondaryAccountId) {
          showToast('Elige cuentas diferentes');
          return;
        }
        const { debitAccountId, creditAccountId } = resolveDoubleEntry({
          kind: selectedKind,
          primaryAccountId,
          secondaryAccountId,
          accounts: appState.accounts,
        });
        payload = {
          ...keptExtras,
          id: existingTx?.id || `tx_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          kind: selectedKind,
          date,
          amount,
          concept,
          primaryAccountId,
          secondaryAccountId: showSecondary ? secondaryAccountId : creditAccountId,
          debitAccountId,
          creditAccountId,
          lines: [
            { accountId: debitAccountId, side: 'debit', amount },
            { accountId: creditAccountId, side: 'credit', amount },
          ],
          reviewStatus: existingTx?.reviewStatus || 'pending',
          notes,
          createdAt: existingTx?.createdAt || Date.now(),
        };
      } else {
        const cleanLines = multiLines
          .map((l) => ({ accountId: l.accountId, side: l.side, amount: round2(Number(l.amount) || 0) }))
          .filter((l) => l.accountId && l.amount > 0);
        const sumD = round2(cleanLines.filter((l) => l.side === 'debit').reduce((s, l) => s + l.amount, 0));
        const sumC = round2(cleanLines.filter((l) => l.side === 'credit').reduce((s, l) => s + l.amount, 0));
        if (cleanLines.length < 2 || sumD <= 0 || Math.abs(sumD - sumC) >= 0.01) {
          showToast('Suma de Cargos y Abonos deben ser iguales');
          return;
        }
        payload = {
          ...keptExtras,
          id: existingTx?.id || `tx_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          kind: 'poliza',
          date,
          amount: sumD,
          concept,
          debitAccountId: cleanLines.find((l) => l.side === 'debit')?.accountId || '',
          creditAccountId: cleanLines.find((l) => l.side === 'credit')?.accountId || '',
          lines: cleanLines,
          reviewStatus: existingTx?.reviewStatus || 'pending',
          notes,
          createdAt: existingTx?.createdAt || Date.now(),
        };
      }

      if (isEdit) {
        const idx = appState.transactions.findIndex((t) => t.id === existingTx.id);
        if (idx >= 0) appState.transactions[idx] = payload;
      } else {
        appState.transactions.push(payload);
        if (typeof prefill?.onSaved === 'function') {
          prefill.onSaved(payload);
        }
      }

      // IA local: avisar en el momento si el gasto nuevo se ve raro (el detalle queda en el Resumen)
      const anomaly = !isEdit && payload.kind === 'gasto'
        ? detectExpenseAnomalies(appState.transactions, appState.accounts, { today: getTodayISO() }).find((a) => a.txId === payload.id)
        : null;

      closeModal();
      persistAndRender(anomaly
        ? `⚠️ ${ANOMALY_LABELS[anomaly.flags[0].type].title}: revísalo en el Resumen`
        : (isEdit ? 'Asiento actualizado' : 'Asiento registrado (Por revisar)'));

      if (!isEdit) {
        const liabCredits = getLiabilityCreditsInTx(payload, appState.accounts);
        if (liabCredits.length > 0) {
          const first = liabCredits[0];
          openModal();
          els.modalSheet.innerHTML = `
            <div class="sheet-handle"></div>
            <div class="sheet-header">
              <h2 class="sheet-title">🔔 Abono a Pasivo</h2>
              <button class="sheet-close" id="close-modal" type="button" aria-label="Cerrar">✕</button>
            </div>
            <p class="fs-13_5 c-secondary m-0-0-14">
              Abonaste <strong class="num">${formatCurrency(first.amount)}</strong> a <strong>${escapeHTML(first.account.name)}</strong>. ¿Programar recordatorio de pago?
            </p>
            <div class="btn-row">
              <button id="skip-pa" class="btn btn-secondary flex-1" type="button">Ahora no</button>
              <button id="go-pa" class="btn btn-primary flex-1" type="button">🔔 Programar</button>
            </div>
          `;
          document.getElementById('close-modal').addEventListener('click', closeModal);
          document.getElementById('skip-pa').addEventListener('click', closeModal);
          document.getElementById('go-pa').addEventListener('click', () => {
            openAlertModal(null, {
              targetType: 'operacion',
              accountId: first.accountId,
              txId: payload.id,
              amount: first.amount,
              title: `Pagar ${first.account.name}: ${payload.concept}`,
            });
          });
        }
      }
    });

    document.getElementById('tx-delete')?.addEventListener('click', () => {
      // Asientos de compras y ventas de Inversiones: borrarlos aquí descuadra el portafolio
      // (y al borrar después la compra se creaba dinero de la nada).
      const linkedLot = (appState.investments || []).find((l) => l.ledgerTxId === existingTx.id);
      if (linkedLot) {
        alert(`Este asiento es la compra de ${linkedLot.ticker}. Para quitarlo, elimina la compra desde Inversiones: así se ajustan juntos tu portafolio y tus Cuentas T.`);
        return;
      }
      const linkedSale = (appState.investmentSales || []).find((s) => s.txId === existingTx.id);
      if (linkedSale) {
        alert(`Este asiento es la venta de ${linkedSale.ticker} y no se puede borrar aquí: tu portafolio y tus Cuentas T quedarían descuadrados.\n\nPara quitarla usa "↩︎ Deshacer" en Inversiones → Ventas realizadas.`);
        return;
      }
      const quota = existingTx.amortizationPayment;
      const quotaPlan = quota ? (appState.amortizationPlans || []).find((p) => p.id === quota.planId) : null;
      const quotaNote = quotaPlan ? `\n\nLa cuota ${quota.number} de "${quotaPlan.name}" volverá a quedar pendiente.` : '';
      if (!confirm(`¿Eliminar este asiento? Se quitará también de tus Cuentas T.${quotaNote}`)) return;
      appState.transactions = appState.transactions.filter((t) => t.id !== existingTx.id);
      // Pago de una cuota de amortización: sin asiento, la cuota ya no está pagada
      if (quotaPlan && quotaPlan.paidTxIds?.[quota.number] === existingTx.id) {
        quotaPlan.paidInstallments = (quotaPlan.paidInstallments || []).filter((n) => n !== quota.number);
        const links = { ...quotaPlan.paidTxIds };
        delete links[quota.number];
        quotaPlan.paidTxIds = links;
      }
      closeModal();
      persistAndRender('Asiento eliminado');
    });

    updatePreview();
    applySuggestion(); // concepto ya escrito (por ejemplo, al convertir una proyección de flujo)
  };

  openModal();
  renderModalContent();
}

/* =========================================================
   CU-21 & CU-22: EDITAR / CREAR CUENTA + INTEGRIDAD AL ELIMINAR
   ========================================================= */
function openAccountEditorModal(existingAcc = null) {
  const isEdit = Boolean(existingAcc);
  const defaultType = existingAcc?.type || 'activo';
  const defaultCode = existingAcc?.code || getNextAccountCode(appState.accounts, defaultType);

  openModal();
  els.modalSheet.innerHTML = `
    <div class="sheet-handle"></div>
    <div class="sheet-header">
      <h2 class="sheet-title">${isEdit ? 'Editar cuenta contable' : 'Nueva cuenta contable'}</h2>
      <button class="sheet-close" id="close-modal" type="button" aria-label="Cerrar">✕</button>
    </div>
    <form id="acc-edit-form">
      <div class="form-row">
        <div class="form-group">
          <label class="form-label" for="ae-code">Código (1xx–5xx)</label>
          <input id="ae-code" class="input num" type="text" required value="${escapeHTML(defaultCode)}" />
        </div>
        <div class="form-group">
          <label class="form-label" for="ae-icon">Ícono / Emoji</label>
          <input id="ae-icon" class="input" type="text" maxlength="4" value="${escapeHTML(existingAcc?.icon || '🏷️')}" />
        </div>
      </div>
      <div class="form-group">
        <label class="form-label" for="ae-name">Nombre de la cuenta</label>
        <input id="ae-name" class="input" type="text" required placeholder="Ej. Nu Débito, Renta, Clientes..." value="${escapeHTML(existingAcc?.name || '')}" />
      </div>
      <div class="form-group">
        <label class="form-label" for="ae-type">Tipo / Clasificación</label>
        <select id="ae-type" class="select">
          ${Object.entries(ACCOUNT_TYPES).map(([k, m]) => `<option value="${k}" ${k === defaultType ? 'selected' : ''}>${m.prefix}xx · ${m.label} (${m.nature})</option>`).join('')}
        </select>
      </div>
      <button class="btn btn-primary" type="submit">${isEdit ? 'Guardar cambios' : 'Crear cuenta'}</button>
    </form>
  `;

  document.getElementById('close-modal').addEventListener('click', closeModal);
  if (!isEdit) {
    document.getElementById('ae-type').addEventListener('change', (e) => {
      document.getElementById('ae-code').value = getNextAccountCode(appState.accounts, e.target.value);
    });
  }

  document.getElementById('acc-edit-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const code = document.getElementById('ae-code').value.trim();
    const name = document.getElementById('ae-name').value.trim();
    const type = document.getElementById('ae-type').value;
    const icon = document.getElementById('ae-icon').value.trim() || '🏷️';
    if (!name) return;

    if (isEdit) {
      existingAcc.code = code || existingAcc.code;
      existingAcc.name = name;
      existingAcc.type = type;
      existingAcc.icon = icon;
    } else {
      appState.accounts.push({
        id: `acc_custom_${Date.now()}`,
        code: code || getNextAccountCode(appState.accounts, type),
        name,
        type,
        icon,
        builtin: false,
      });
    }
    closeModal();
    persistAndRender(isEdit ? 'Cuenta actualizada' : `Cuenta "${name}" creada`);
  });
}

function handleDeleteAccountWithIntegrity(accountId) {
  const check = checkAccountDeletionIntegrity(accountId, appState);
  if (!check.canDelete) {
    alert(check.reason);
    return;
  }

  const hasLinks = check.linkedPresets.length > 0 || check.linkedRecurring.length > 0;
  if (!hasLinks) {
    if (!confirm(`¿Eliminar la cuenta saldada "${check.account?.name || ''}"?`)) return;
    appState.accounts = appState.accounts.filter((a) => a.id !== accountId);
    appState.budgets = appState.budgets.filter((b) => b.accountId !== accountId);
    persistAndRender('Cuenta eliminada');
    return;
  }

  const otherAccounts = appState.accounts.filter((a) => a.id !== accountId);
  openModal();
  els.modalSheet.innerHTML = `
    <div class="sheet-handle"></div>
    <div class="sheet-header">
      <h2 class="sheet-title">⚠️ Cuenta vinculada a plantillas</h2>
      <button class="sheet-close" id="close-modal" type="button" aria-label="Cerrar">✕</button>
    </div>
    <p class="fs-13_5 c-secondary m-0-0-12 lh-1_45">
      La cuenta saldada <strong>${escapeHTML(check.account?.name || '')}</strong> está usada en
      <strong>${check.linkedPresets.length} opción(es) predeterminada(s)</strong>${check.linkedRecurring.length > 0 ? ` y <strong>${check.linkedRecurring.length} regla(s) recurrente(s)</strong>` : ''}.
      ¿Qué deseas hacer antes de borrarla?
    </p>

    <div class="form-group">
      <label class="form-label" for="reassign-acc">Reasignarlas a otra cuenta existente:</label>
      <select id="reassign-acc" class="select">
        ${otherAccounts.map((a) => `<option value="${a.id}">${a.icon} [${escapeHTML(a.code || '')}] ${escapeHTML(a.name)}</option>`).join('')}
      </select>
    </div>

    <div class="btn-row flex-col">
      <button id="btn-reassign-del" class="btn btn-primary" type="button">🔄 Reasignar y eliminar cuenta</button>
      <button id="btn-cascade-del" class="btn btn-danger" type="button">🗑️ Eliminar también las opciones vinculadas</button>
    </div>
  `;

  document.getElementById('close-modal').addEventListener('click', closeModal);
  document.getElementById('btn-reassign-del').addEventListener('click', () => {
    const newId = document.getElementById('reassign-acc').value;
    appState.presets.forEach((p) => {
      (p.lines || []).forEach((l) => { if (l.accountId === accountId) l.accountId = newId; });
    });
    appState.recurringRules.forEach((r) => {
      if (r.debitAccountId === accountId) r.debitAccountId = newId;
      if (r.creditAccountId === accountId) r.creditAccountId = newId;
    });
    appState.accounts = appState.accounts.filter((a) => a.id !== accountId);
    appState.budgets = appState.budgets.filter((b) => b.accountId !== accountId);
    closeModal();
    persistAndRender('Opciones reasignadas y cuenta eliminada');
  });

  document.getElementById('btn-cascade-del').addEventListener('click', () => {
    const linkedPIds = new Set(check.linkedPresets.map((p) => p.id));
    const linkedRIds = new Set(check.linkedRecurring.map((r) => r.id));
    appState.presets = appState.presets.filter((p) => !linkedPIds.has(p.id));
    appState.recurringRules = appState.recurringRules.filter((r) => !linkedRIds.has(r.id));
    appState.accounts = appState.accounts.filter((a) => a.id !== accountId);
    appState.budgets = appState.budgets.filter((b) => b.accountId !== accountId);
    closeModal();
    persistAndRender('Cuenta y opciones vinculadas eliminadas');
  });
}

/* =========================================================
   CU-31: MODAL DE ALERTAS / NOTIFICACIONES DE PASIVO
   ========================================================= */
function openAlertModal(existing = null, prefill = null) {
  const isEdit = Boolean(existing);
  const src = existing || prefill || {};
  const { tAccounts } = buildTAccounts(appState.transactions, appState.accounts, 'all');
  const pasivos = tAccounts.filter((t) => t.account.type === 'pasivo');
  const defaultDatetime = src.datetime || `${addDaysISO(getTodayISO(), 1)}T09:00`;

  openModal();
  els.modalSheet.innerHTML = `
    <div class="sheet-handle"></div>
    <div class="sheet-header">
      <h2 class="sheet-title">${isEdit ? 'Editar alerta' : '🔔 Programar alerta de Pasivo'}</h2>
      <button class="sheet-close" id="close-modal" type="button" aria-label="Cerrar">✕</button>
    </div>
    <form id="alert-form">
      <div class="form-row">
        <div class="form-group">
          <label class="form-label" for="al-type">Tipo de aviso</label>
          <select id="al-type" class="select">
            <option value="operacion" ${(src.targetType || 'operacion') === 'operacion' ? 'selected' : ''}>Operación individual (Abono)</option>
            <option value="saldo_acreedor" ${src.targetType === 'saldo_acreedor' ? 'selected' : ''}>Saldo Acreedor completo (SA)</option>
          </select>
        </div>
        <div class="form-group">
          <label class="form-label" for="al-acc">Cuenta de Pasivo</label>
          <select id="al-acc" class="select">
            ${pasivos.map((p) => `<option value="${p.account.id}" ${p.account.id === src.accountId ? 'selected' : ''}>${p.account.icon} ${escapeHTML(p.account.name)} (${formatCurrency(p.saldoAcreedor)})</option>`).join('')}
          </select>
        </div>
      </div>

      <div class="form-group">
        <label class="form-label" for="al-title">Título del recordatorio</label>
        <input id="al-title" class="input" type="text" required placeholder="Ej. Pagar fecha límite TDC" value="${escapeHTML(src.title || '')}" />
      </div>

      <div class="form-row">
        <div class="form-group">
          <label class="form-label" for="al-amount">Monto ($ MXN)</label>
          <input id="al-amount" class="input num" type="number" inputmode="decimal" step="0.01" min="0" value="${src.amount || ''}" />
        </div>
        <div class="form-group">
          <label class="form-label" for="al-dt">Fecha y hora exacta</label>
          <input id="al-dt" class="input" type="datetime-local" required value="${escapeHTML(defaultDatetime)}" />
        </div>
      </div>

      <div class="form-group">
        <label class="form-label" for="al-notes">Notas (opcional)</label>
        <input id="al-notes" class="input" type="text" placeholder="CLABE, referencia, corte..." value="${escapeHTML(src.notes || '')}" />
      </div>

      <button class="btn btn-primary" type="submit">${isEdit ? 'Guardar alerta' : 'Programar alerta'}</button>
      <div class="btn-row mt-8">
        <button id="al-export-ics" class="btn btn-secondary btn-sm flex-1" type="button">📅 Guardar y abrir en Calendario iPhone</button>
      </div>
    </form>
  `;

  document.getElementById('close-modal').addEventListener('click', closeModal);
  document.getElementById('al-type').addEventListener('change', (e) => {
    if (e.target.value === 'saldo_acreedor') {
      const accId = document.getElementById('al-acc').value;
      const found = pasivos.find((p) => p.account.id === accId);
      if (found) {
        document.getElementById('al-amount').value = found.saldoAcreedor || '';
        if (!document.getElementById('al-title').value) {
          document.getElementById('al-title').value = `Pagar Saldo Acreedor: ${found.account.name}`;
        }
      }
    }
  });

  const saveAlertPayload = () => {
    const accId = document.getElementById('al-acc')?.value || '';
    const acc = getAccount(accId);
    const payload = {
      id: existing?.id || `al_${Date.now()}`,
      targetType: document.getElementById('al-type').value,
      accountId: accId,
      accountName: acc?.name || 'Pasivo',
      txId: src.txId || null,
      planId: existing?.planId || null,
      title: document.getElementById('al-title').value.trim() || 'Recordatorio de Pasivo',
      amount: round2(Number(document.getElementById('al-amount').value) || 0),
      datetime: document.getElementById('al-dt').value,
      leadDays: existing?.leadDays || 0,
      notes: document.getElementById('al-notes').value.trim(),
      dismissed: false,
    };
    if (isEdit) {
      const idx = appState.alerts.findIndex((a) => a.id === existing.id);
      if (idx >= 0) appState.alerts[idx] = payload;
    } else {
      appState.alerts.push(payload);
    }
    return payload;
  };

  document.getElementById('alert-form').addEventListener('submit', (e) => {
    e.preventDefault();
    saveAlertPayload();
    closeModal();
    persistAndRender(isEdit ? 'Alerta actualizada' : 'Alerta programada');
  });

  document.getElementById('al-export-ics').addEventListener('click', () => {
    const p = saveAlertPayload();
    generateAlertICS(p);
    closeModal();
    persistAndRender('Alerta guardada y archivo .ics descargado');
  });
}

/* =========================================================
   MODAL: NUEVA / EDITAR TAREA
   ========================================================= */
function openTaskModal(existingTask = null) {
  const isEdit = Boolean(existingTask);
  openModal();

  els.modalSheet.innerHTML = `
    <div class="sheet-handle"></div>
    <div class="sheet-header">
      <h2 class="sheet-title">${isEdit ? 'Editar tarea' : 'Nueva tarea'}</h2>
      <button class="sheet-close" id="close-modal" type="button" aria-label="Cerrar">✕</button>
    </div>

    <form id="task-form">
      <div class="form-group">
        <label class="form-label" for="task-title">¿Qué tienes que hacer?</label>
        <input id="task-title" class="input" type="text" placeholder="Ej. Pagar internet, estudiar examen..." required value="${escapeHTML(existingTask?.title || '')}" />
      </div>

      <div class="form-row">
        <div class="form-group">
          <label class="form-label" for="task-category">Etiqueta</label>
          <select id="task-category" class="select">
            ${TASK_CATEGORIES.map((c) => `<option value="${c}" ${(existingTask?.category || 'Personal') === c ? 'selected' : ''}>${c}</option>`).join('')}
          </select>
        </div>
        <div class="form-group">
          <label class="form-label" for="task-priority">Prioridad</label>
          <select id="task-priority" class="select">
            <option value="alta" ${existingTask?.priority === 'alta' ? 'selected' : ''}>🔴 Alta</option>
            <option value="media" ${(existingTask?.priority || 'media') === 'media' ? 'selected' : ''}>🟡 Media</option>
            <option value="baja" ${existingTask?.priority === 'baja' ? 'selected' : ''}>🔵 Baja</option>
          </select>
        </div>
      </div>

      <div class="form-group">
        <label class="form-label" for="task-due">Fecha límite (opcional)</label>
        <input id="task-due" class="input" type="date" value="${escapeHTML(existingTask?.dueDate || '')}" />
      </div>

      <div class="form-group">
        <label class="form-label" for="task-notes">Notas (opcional)</label>
        <textarea id="task-notes" class="textarea" placeholder="Detalles, links o subtareas...">${escapeHTML(existingTask?.notes || '')}</textarea>
      </div>

      <button class="btn btn-primary" type="submit">${isEdit ? 'Guardar cambios' : 'Agregar tarea'}</button>
      ${isEdit ? `
        <div class="btn-row">
          <button id="task-delete" class="btn btn-danger" type="button">Eliminar tarea</button>
        </div>
      ` : ''}
    </form>
  `;

  document.getElementById('close-modal').addEventListener('click', closeModal);

  document.getElementById('task-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const title = document.getElementById('task-title').value.trim();
    if (!title) return;

    const payload = {
      id: existingTask?.id || `task_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      title,
      category: document.getElementById('task-category').value,
      priority: document.getElementById('task-priority').value,
      dueDate: document.getElementById('task-due').value,
      notes: document.getElementById('task-notes').value.trim(),
      completed: existingTask?.completed || false,
      createdAt: existingTask?.createdAt || Date.now(),
    };

    if (isEdit) {
      const idx = appState.tasks.findIndex((t) => t.id === existingTask.id);
      if (idx >= 0) appState.tasks[idx] = payload;
    } else {
      appState.tasks.push(payload);
    }

    closeModal();
    persistAndRender(isEdit ? 'Tarea actualizada' : 'Tarea agregada');
  });

  document.getElementById('task-delete')?.addEventListener('click', () => {
    if (!confirm('¿Eliminar esta tarea?')) return;
    appState.tasks = appState.tasks.filter((t) => t.id !== existingTask.id);
    closeModal();
    persistAndRender('Tarea eliminada');
  });

  if (!isEdit) {
    setTimeout(() => document.getElementById('task-title')?.focus(), 120);
  }
}

/* =========================================================
   MODAL: AJUSTES, CUENTAS PERSONALIZADAS Y RESPALDO
   ========================================================= */
function openSettingsModal() {
  openModal();
  renderSettingsContent();
}

function formatBytesHuman(bytes) {
  const b = Number(bytes) || 0;
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`;
  return `${(b / (1024 * 1024)).toFixed(2)} MB`;
}

function renderSettingsContent() {
  flushPendingSave(); // la escritura en la base es inmediata; así el diagnóstico muestra datos al día
  const storageInfo = getStorageInfo();
  const isSqlite = storageInfo.engine === 'sqlite';
  const dbSizeLabel = formatBytesHuman(storageInfo.sizeBytes);
  const dbCountsText = storageInfo.counts
    ? `${storageInfo.counts.accounts} cuentas · ${storageInfo.counts.transactions} asientos · ${storageInfo.counts.investments} inv. · ${storageInfo.counts.tasks} tareas`
    : `${appState.accounts.length} cuentas · ${appState.transactions.length} asientos`;

  els.modalSheet.innerHTML = `
    <div class="sheet-handle"></div>
    <div class="sheet-header">
      <h2 class="sheet-title">Ajustes y respaldo</h2>
      <button class="sheet-close" id="close-modal" type="button" aria-label="Cerrar">✕</button>
    </div>

    <div class="settings-group">
      <div class="settings-group-title">Apariencia</div>
      <div class="segmented">
        <button class="seg-btn ${appState.theme === 'auto' ? 'active' : ''}" data-set-theme="auto" type="button">Automático</button>
        <button class="seg-btn ${appState.theme === 'light' ? 'active' : ''}" data-set-theme="light" type="button">Claro</button>
        <button class="seg-btn ${appState.theme === 'dark' ? 'active' : ''}" data-set-theme="dark" type="button">Oscuro</button>
      </div>
      <div class="settings-group-title mt-12">Lenguaje de Cuentas T</div>
      <div class="segmented">
        <button class="seg-btn ${appState.simpleMode ? 'active' : ''}" data-set-simple="1" type="button">Simple (Entró / Salió)</button>
        <button class="seg-btn ${!appState.simpleMode ? 'active' : ''}" data-set-simple="0" type="button">Contable (Debe / Haber)</button>
      </div>
    </div>

    <div class="settings-group">
      <div class="settings-group-title">Base de datos local</div>
      <div class="card bg-surface-2 p-12 mb-10 fs-12_5 lh-1_5">
        <div class="d-flex justify-between items-center gap-8">
          <strong>${isSqlite ? '🗄️ SQLite (WASM) + IndexedDB' : '💾 LocalStorage (respaldo)'}</strong>
          <span class="type-badge" style="color:${isSqlite ? '#16a34a' : '#d97706'}; background:${isSqlite ? 'rgba(22,163,74,0.14)' : 'rgba(217,119,6,0.15)'};">${dbSizeLabel}</span>
        </div>
        <div class="c-secondary mt-4">
          ${dbCountsText}<br>
          ${isSqlite ? 'Sin límite de 5 MB · 100% privado en tu dispositivo.' : 'Modo compatibilidad activo.'}
        </div>
      </div>
      ${isSqlite ? `
        <div class="btn-row">
          <button id="btn-export-sqlite" class="btn btn-primary btn-sm flex-1" type="button">🗄️ Exportar .sqlite</button>
          <button id="btn-import-sqlite" class="btn btn-secondary btn-sm flex-1" type="button">📥 Restaurar .sqlite</button>
        </div>
      ` : ''}
    </div>

    ${renderSecuritySettingsHTML(appState)}

    <div class="settings-group">
      <div class="settings-group-title">Portabilidad, respaldo y actualizaciones</div>
      <div class="btn-row">
        <button id="btn-export-json" class="btn ${isSqlite ? 'btn-secondary' : 'btn-primary'} btn-sm flex-1" type="button">⬇ Respaldo JSON</button>
        <button id="btn-import-json" class="btn btn-secondary btn-sm flex-1" type="button">⬆ Restaurar JSON</button>
      </div>
      <div class="btn-row mt-8">
        <button id="btn-settings-ofx" class="btn btn-secondary btn-sm flex-1" type="button">🏦 Exportar OFX</button>
        <button id="btn-settings-csv" class="btn btn-secondary btn-sm flex-1" type="button">📄 Exportar CSV</button>
      </div>
      <div class="btn-row mt-8">
        <button id="btn-check-update" class="btn btn-secondary btn-sm flex-1" type="button">🔄 Buscar actualización de la app</button>
      </div>
    </div>

    <div class="settings-group">
      <div class="settings-group-title">Agregar cuenta propia para tus Cuentas T</div>
      <form id="new-account-form" class="bg-surface-2 p-12 rounded-14">
        <div class="form-row">
          <div class="form-group mb-8">
            <label class="form-label" for="acc-name">Nombre</label>
            <input id="acc-name" class="input" type="text" placeholder="Ej. Nu Débito, Gym..." required />
          </div>
          <div class="form-group mb-8">
            <label class="form-label" for="acc-type">Clasificación</label>
            <select id="acc-type" class="select">
              <option value="activo">Activo (Dinero)</option>
              <option value="pasivo">Pasivo (Deuda / TDC)</option>
              <option value="ingresos">Ingresos</option>
              <option value="gastos">Gastos</option>
              <option value="capital">Capital</option>
            </select>
          </div>
        </div>
        <div class="form-row items-end-kw">
          <div class="form-group mb-0">
            <label class="form-label" for="acc-icon">Emoji</label>
            <input id="acc-icon" class="input" type="text" value="🏷️" maxlength="4" />
          </div>
          <button class="btn btn-primary btn-sm h-44 w-full" type="submit">+ Crear cuenta</button>
        </div>
      </form>

      <div class="mt-10 maxh-180 ovy-auto">
        ${appState.accounts.map((acc) => {
          const meta = ACCOUNT_TYPES[acc.type] || ACCOUNT_TYPES.activo;
          return `
            <div class="account-manage-item">
              <div class="d-flex items-center gap-8 minw-0">
                <span>${acc.icon}</span>
                <span class="fs-13_5 fw-600 ov-hidden ellipsis nowrap">${escapeHTML(acc.name)}</span>
                <span class="type-badge" style="color:${meta.color}; background:${meta.badgeBg};">${meta.label}</span>
              </div>
              ${!acc.builtin ? `<button class="link-btn text-red" data-del-acc="${acc.id}" type="button">Quitar</button>` : ''}
            </div>
          `;
        }).join('')}
      </div>
    </div>

    <div class="settings-group">
      <div class="settings-group-title">Instalar permanente en iPhone</div>
      <div class="ios-guide">
        1. Abre esta app desde su URL en <strong>Safari</strong>.<br>
        2. Toca el botón <strong>Compartir</strong> (cuadro con flecha arriba).<br>
        3. Elige <strong>Agregar a inicio</strong>.<br>
        Quedará como una app permanente en tu pantalla de inicio y funcionará incluso sin internet.
      </div>
    </div>

    <div class="settings-group mb-0">
      <div class="settings-group-title">Pruebas y reinicio</div>
      <div class="btn-row">
        <button id="btn-settings-demo" class="btn btn-secondary btn-sm flex-1" type="button">Cargar ejemplo</button>
        <button id="btn-settings-reset" class="btn btn-danger btn-sm flex-1" type="button">Borrar todo</button>
      </div>
    </div>
  `;

  document.getElementById('close-modal').addEventListener('click', closeModal);

  els.modalSheet.querySelectorAll('[data-set-simple]').forEach((btn) => {
    btn.addEventListener('click', () => {
      appState.simpleMode = btn.dataset.setSimple === '1';
      saveState(appState);
      renderSettingsContent();
      render();
    });
  });

  els.modalSheet.querySelectorAll('[data-set-theme]').forEach((btn) => {
    btn.addEventListener('click', () => {
      appState.theme = btn.dataset.setTheme;
      applyTheme();
      saveState(appState);
      renderSettingsContent();
    });
  });

  document.getElementById('btn-export-sqlite')?.addEventListener('click', async () => {
    try {
      if (await exportBackupSQLite(appState)) {
        markBackupDone(appState);
        saveState(appState);
        showToast('Base de datos .sqlite guardada');
        renderSettingsContent();
      }
    } catch (err) {
      alert(err.message || 'No se pudo exportar la base SQLite.');
    }
  });

  document.getElementById('btn-import-sqlite')?.addEventListener('click', () => {
    els.sqliteInput?.click();
  });

  document.getElementById('btn-export-json').addEventListener('click', async () => {
    if (await exportBackupJSON(appState)) {
      markBackupDone(appState);
      saveState(appState);
      showToast('Respaldo JSON guardado');
      renderSettingsContent();
    }
  });

  bindSecuritySettings({
    appState,
    els,
    saveState,
    showToast,
    openModal,
    closeModal,
    persistAndRender,
    rerenderSettings: renderSettingsContent,
  });

  document.getElementById('btn-import-json').addEventListener('click', () => {
    els.backupInput.click();
  });

  document.getElementById('btn-settings-ofx')?.addEventListener('click', () => {
    closeModal();
    handleExportOFX();
  });

  document.getElementById('btn-settings-csv')?.addEventListener('click', () => {
    closeModal();
    handleExportCSV();
  });

  document.getElementById('btn-check-update')?.addEventListener('click', async () => {
    await flushPendingSave().catch(() => {});
    try {
      if ('serviceWorker' in navigator) {
        const reg = await navigator.serviceWorker.getRegistration();
        if (reg) await reg.update();
      }
      if ('caches' in window) {
        const keys = await caches.keys();
        await Promise.all(keys.map((k) => caches.delete(k)));
      }
      showToast('Recargando versión más reciente...');
      setTimeout(() => window.location.reload(), 450);
    } catch {
      window.location.reload();
    }
  });

  document.getElementById('new-account-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const name = document.getElementById('acc-name').value.trim();
    const type = document.getElementById('acc-type').value;
    const icon = cleanIcon(document.getElementById('acc-icon').value, '🏷️');
    if (!name) return;

    appState.accounts.push({
      id: `acc_custom_${Date.now()}`,
      code: getNextAccountCode(appState.accounts, type),
      name,
      type,
      icon,
      builtin: false,
    });
    saveState(appState);
    render();
    renderSettingsContent();
    showToast(`Cuenta "${name}" creada`);
  });

  els.modalSheet.querySelectorAll('[data-del-acc]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.delAcc;
      closeModal();
      handleDeleteAccountWithIntegrity(id);
    });
  });

  document.getElementById('btn-settings-demo').addEventListener('click', () => {
    closeModal();
    loadDemoData();
  });

  document.getElementById('btn-settings-reset').addEventListener('click', () => {
    if (!confirm('¿Seguro que quieres borrar todos tus movimientos, tareas y cuentas personalizadas?')) return;
    Object.assign(appState, getInitialState());
    applyTheme();
    closeModal();
    persistAndRender('Datos borrados');
  });
}

function loadDemoData() {
  if (appState.transactions.length > 0 || appState.tasks.length > 0) {
    if (!confirm('Esto reemplazará los movimientos y tareas actuales por datos de ejemplo. ¿Continuar?')) return;
  }
  const sample = createSampleData();
  appState.transactions = sample.transactions;
  appState.tasks = sample.tasks;
  persistAndRender('Datos de ejemplo cargados');
}

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
let modalReturnFocus = null;

function isModalOpen() {
  return !els.modalBackdrop.classList.contains('hidden');
}

/** Lleva el foco al modal y le da nombre accesible. Va diferido: muchos llamadores llenan el modal después de abrirlo. */
function focusModal() {
  if (!isModalOpen()) return;
  const sheet = els.modalSheet;
  const title = sheet.querySelector('.sheet-title, h2');
  if (title) {
    if (!title.id) title.id = 'modal-title';
    els.modalBackdrop.setAttribute('aria-labelledby', title.id);
  } else {
    els.modalBackdrop.removeAttribute('aria-labelledby');
  }
  if (sheet.contains(document.activeElement)) return;
  const auto = sheet.querySelector('[autofocus]');
  if (auto) {
    auto.focus();
    return;
  }
  // La hoja y no el primer campo: en iPhone enfocar un campo abre el teclado sin que lo pidas
  sheet.setAttribute('tabindex', '-1');
  sheet.focus({ preventScroll: true });
}

/** Tab y Shift+Tab dan la vuelta dentro del modal en lugar de irse a la pantalla de atrás. */
function trapModalTab(e) {
  if (e.key !== 'Tab' || !isModalOpen()) return;
  const items = [...els.modalSheet.querySelectorAll(FOCUSABLE)].filter((el) => el.offsetParent !== null);
  if (items.length === 0) {
    e.preventDefault();
    return;
  }
  // Se mueve a mano siempre: Safari se salta los botones con Tab y podría salirse del modal
  e.preventDefault();
  const idx = items.indexOf(document.activeElement);
  let next;
  if (idx === -1) next = e.shiftKey ? items.length - 1 : 0;
  else next = (idx + (e.shiftKey ? -1 : 1) + items.length) % items.length;
  items[next].focus();
}

function openModal() {
  if (!isModalOpen()) {
    const active = document.activeElement;
    modalReturnFocus = active && active !== document.body ? active : null;
  }
  els.modalBackdrop.classList.remove('hidden');
  document.body.style.overflow = 'hidden';
  setTimeout(focusModal, 0);
}

function closeModal() {
  els.modalBackdrop.classList.add('hidden');
  document.body.style.overflow = '';
  const back = modalReturnFocus;
  modalReturnFocus = null;
  if (back && back.isConnected && typeof back.focus === 'function') back.focus({ preventScroll: true });
}

init();
