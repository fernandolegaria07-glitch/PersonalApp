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
import {
  ASSET_TYPES,
  POPULAR_ASSETS,
  PORTFOLIO_CHART_RANGES,
  normalizeTicker,
  roundQty,
  consumeLotsFIFO,
  findLotLedgerTx,
  syncLotLedgerOnEdit,
  removeLotFromLedger,
  formatMoneyByCurrency,
  computePortfolioSummary,
  computeMonthlyInvestmentReport,
  getGbmAvailableBalance,
  getAccountBalanceFromLedger,
  executeInvestmentSale,
  refreshAllMarketData,
  refreshMarketHistory,
  recordPortfolioSnapshot,
  buildPortfolioChartSeries,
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
import {
  renderRegistroView,
  renderPresupuestosView,
  renderAmortizacionView,
  renderInformesView,
  renderProyeccionView,
  openCashflowItemModal,
} from './views-extra.js';
import { renderRendimientosView } from './views-yield.js';
import { renderMetasView, renderGoalsSummaryHTML } from './views-goals.js';
import { processYieldAccounts } from './yield-accounts.js';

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
async function init() {
  bindGlobalEvents();
  registerServiceWorker();

  const boot = await initStorage();
  Object.assign(appState, boot.state);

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
    setTimeout(() => showToast(`🌱 Rendimientos registrados: +${formatCurrency(yieldRes.total)}`), 500);
  } else if (boot.migrated) {
    setTimeout(() => showToast('🗄️ Datos migrados automáticamente a SQLite local'), 450);
  }

  render();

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
    let refreshing = false;
    navigator.serviceWorker.addEventListener('controllerchange', async () => {
      if (refreshing) return;
      refreshing = true;
      await flushPendingSave().catch(() => {});
      window.location.reload();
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

function showToast(msg) {
  clearTimeout(toastTimer);
  els.toast.textContent = msg;
  els.toast.classList.remove('hidden');
  toastTimer = setTimeout(() => {
    els.toast.classList.add('hidden');
  }, 2400);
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
      showToast(`🌱 Rendimientos registrados: +${formatCurrency(yieldRes.total)}`);
    }
  }
  render();
  window.scrollTo({ top: 0, behavior: 'instant' });
  if (tab === 'inversiones') {
    if (recordPortfolioSnapshot(appState)) saveState(appState);
    maybeAutoRefreshFx();
    maybeAutoRefreshMarketAndAlerts(false);
  }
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
    if (ui.tab === 'inversiones') renderInversiones();
  }
}

function checkAndNotifyPriceAlerts(notifyUser = true) {
  const { triggeredActive } = evaluatePriceAlerts(
    appState.priceAlerts,
    appState.investments,
    appState.marketQuotes,
    appState.marketSettings
  );

  const newlyTriggered = [];
  const now = Date.now();
  const cooldownMs = 60 * 60 * 1000; // 1 hora antes de volver a sonar si no fue descartada

  for (const item of triggeredActive) {
    const raw = (appState.priceAlerts || []).find((a) => a.id === item.id);
    if (!raw) continue;
    const shouldNotify = !raw.lastTriggeredAt || (now - raw.lastTriggeredAt > cooldownMs);
    if (shouldNotify) {
      raw.lastTriggeredAt = now;
      raw.dismissed = false;
      newlyTriggered.push(item);
    }
  }

  if (newlyTriggered.length > 0) {
    saveState(appState);
    if (notifyUser) {
      const first = newlyTriggered[0];
      const msg = newlyTriggered.length === 1
        ? first.message
        : `🔔 ${newlyTriggered.length} alertas de acciones activadas (${newlyTriggered.map((x) => x.ticker).join(', ')})`;
      showToast(msg);
      if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
        triggerTestNotification('📈 Alerta de precio · BalanceT', msg);
      }
    }
  }

  return triggeredActive;
}

async function maybeAutoRefreshMarketAndAlerts(silent = true) {
  if (ui.invRefreshing) return;
  if (!appState.investments || appState.investments.length === 0) return;
  const twoMins = 2 * 60 * 1000;
  if (Date.now() - (ui.invLastAutoRefresh || 0) < twoMins) {
    checkAndNotifyPriceAlerts(!silent);
    return;
  }
  ui.invLastAutoRefresh = Date.now();
  try {
    // Cotizaciones e históricos no dependen entre sí: se descargan al mismo tiempo
    const [result, histRes] = await Promise.all([
      refreshAllMarketData(appState.investments, appState.marketQuotes, appState.marketSettings),
      refreshMarketHistory(appState.investments, appState.marketHistory, appState.marketSettings),
    ]);
    appState.marketQuotes = result.marketQuotes;
    appState.marketSettings = result.marketSettings;
    appState.marketHistory = histRes.marketHistory;
    recordPortfolioSnapshot(appState);
    saveState(appState);
    checkAndNotifyPriceAlerts(true);
    if (ui.tab === 'inversiones' || ui.tab === 'resumen') render();
  } catch {
    // Silencioso si está offline
  }
}

function bindGlobalEvents() {
  // Guardar de inmediato cualquier cambio pendiente cuando la app pasa a segundo plano o se cierra
  // (en iPhone, cambiar de app dispara "visibilitychange"; cerrar la PWA dispara "pagehide").
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushPendingSave();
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
      openInvestmentModal();
    } else if (ui.tab === 'proyeccion') {
      openCashflowItemModal(getViewsContext(), null, ui.projSelectedDate, 'ingreso');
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
      <button class="sheet-close" id="close-modal" type="button">✕</button>
    </div>
    <p style="font-size:13.5px; color:var(--text-secondary); margin:0 0 12px; line-height:1.45;">
      Al restaurar este respaldo <strong>se reemplazarán todos tus datos actuales</strong> por el contenido del archivo:
    </p>
    <div class="card" style="background:var(--surface-2); padding:12px; margin-bottom:14px; font-size:12.5px; line-height:1.6;">
      <div>• <strong>${s.accounts}</strong> cuentas contables</div>
      <div>• <strong>${s.transactions}</strong> asientos activos · <strong>${s.closedPeriods}</strong> ejercicios cerrados</div>
      <div>• <strong>${s.budgets}</strong> presupuestos · <strong>${s.recurringRules}</strong> reglas recurrentes</div>
      <div>• <strong>${s.amortizationPlans}</strong> planes de amortización · <strong>${s.alerts}</strong> alertas</div>
      <div>• <strong>${s.investments}</strong> inversiones · <strong>${s.tasks}</strong> tareas</div>
    </div>
    <div class="btn-row">
      <button id="btn-cancel-restore" class="btn btn-secondary" style="flex:1" type="button">Cancelar</button>
      <button id="btn-confirm-restore" class="btn btn-danger" style="flex:1" type="button">Sí, reemplazar y restaurar</button>
    </div>
  `;
  document.getElementById('close-modal').addEventListener('click', closeModal);
  document.getElementById('btn-cancel-restore').addEventListener('click', closeModal);
  document.getElementById('btn-confirm-restore').addEventListener('click', () => {
    // El PIN y la configuración de bloqueo son de este teléfono: no vienen en el respaldo
    const deviceSecurity = appState.security;
    Object.assign(appState, parsed.state);
    appState.security = deviceSecurity;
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
  return withDerivedCache(renderUncached);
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
    tareas: ['Tareas', 'Pendientes y recordatorios'],
  };
  const [title, subtitle] = titles[ui.tab] || titles.resumen;
  els.headerTitle.textContent = title;
  els.headerSubtitle.textContent = subtitle;

  const ctx = getViewsContext();
  if (ui.tab === 'resumen') renderResumen();
  else if (ui.tab === 'registro') renderRegistroView(ctx);
  else if (ui.tab === 'contabilidad') renderContabilidad();
  else if (ui.tab === 'presupuestos') renderPresupuestosView(ctx);
  else if (ui.tab === 'amortizacion') renderAmortizacionView(ctx);
  else if (ui.tab === 'proyeccion') renderProyeccionView(ctx);
  else if (ui.tab === 'informes') renderInformesView(ctx);
  else if (ui.tab === 'inversiones') renderInversiones();
  else if (ui.tab === 'rendimientos') renderRendimientosView(ctx);
  else if (ui.tab === 'metas') renderMetasView(ctx);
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

/** Distribución del portafolio como dona + leyenda (valor, % y rendimiento por tipo de activo). */
function renderAllocationDonutHTML(portfolio) {
  const items = portfolio.allocationByType.filter((i) => i.currentValueMXN > 0);
  const total = items.reduce((s, i) => s + i.currentValueMXN, 0);
  const R = 42;
  const C = 2 * Math.PI * R;
  let offset = 0;
  const GAP = items.length > 1 ? 1.5 : 0; // separación visual entre segmentos

  const arcs = items.map((i) => {
    const len = total > 0 ? (i.currentValueMXN / total) * C : 0;
    const dash = Math.max(0, len - GAP);
    const arc = `<circle cx="60" cy="60" r="${R}" fill="none" stroke="${i.meta.color}" stroke-width="15"
      stroke-dasharray="${dash.toFixed(2)} ${(C - dash).toFixed(2)}" stroke-dashoffset="${(-offset).toFixed(2)}"
      transform="rotate(-90 60 60)" />`;
    offset += len;
    return arc;
  }).join('');

  return `
    <div class="alloc-donut-wrap">
      <svg class="alloc-donut" viewBox="0 0 120 120" role="img" aria-label="Distribución del portafolio por tipo de activo">
        <circle cx="60" cy="60" r="${R}" fill="none" stroke="var(--surface-2)" stroke-width="15" />
        ${arcs}
        <text x="60" y="56" text-anchor="middle" class="alloc-donut-label">Total</text>
        <text x="60" y="71" text-anchor="middle" class="alloc-donut-value">${escapeHTML(formatCompactMXN(total))}</text>
      </svg>
      <div class="alloc-legend">
        ${items.map((i) => `
          <div class="alloc-legend-row">
            <span class="nw-dot" style="background:${i.meta.color};"></span>
            <span class="alloc-legend-name">${i.meta.icon} ${i.meta.plural}</span>
            <span class="alloc-legend-pct num">${i.pct}%</span>
            <span class="alloc-legend-val num">${formatCurrency(i.currentValueMXN)}
              <small class="${i.returnPct >= 0 ? 'text-green' : 'text-red'}">${i.returnPct >= 0 ? '+' : ''}${i.returnPct}%</small>
            </span>
          </div>
        `).join('')}
      </div>
    </div>
  `;
}

/** $1.2 M · $85.4 k · $940 — para espacios pequeños como el centro de la dona. */
function formatCompactMXN(value) {
  const v = Number(value) || 0;
  const abs = Math.abs(v);
  if (abs >= 1e6) return `$${(v / 1e6).toFixed(abs >= 1e7 ? 0 : 1)} M`;
  if (abs >= 1e3) return `$${(v / 1e3).toFixed(abs >= 1e5 ? 0 : 1)} k`;
  return `$${Math.round(v)}`;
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
          <div style="font-weight:750; font-size:13.5px;">📈 ${priceAlertHits.length} ${priceAlertHits.length === 1 ? 'alerta de precio activada' : 'alertas de precio activadas'}</div>
          <div style="font-size:12px; color:var(--text-secondary); margin-top:2px;">${escapeHTML(priceAlertHits[0].message)}</div>
        </div>
        <span style="font-weight:800;">→</span>
      </div>
    ` : ''}

    ${dueAlerts.length > 0 ? `
      <div id="go-alerts-banner" class="alert-banner-card ${dueAlerts.some((a) => a.isOverdue) ? 'overdue' : ''}" role="button" tabindex="0">
        <div>
          <div style="font-weight:750; font-size:13.5px;">🔔 ${dueAlerts.length} ${dueAlerts.length === 1 ? 'alerta de Pasivo próxima' : 'alertas de Pasivo próximas'}</div>
          <div style="font-size:12px; color:var(--text-secondary); margin-top:2px;">${escapeHTML(dueAlerts[0].title)} ${dueAlerts[0].amount ? `· ${formatCurrency(dueAlerts[0].amount)}` : ''}</div>
        </div>
        <span style="font-weight:800;">→</span>
      </div>
    ` : ''}

    ${renderNetWorthHeroHTML(summary, portfolio, gbmCashSummary)}

    <section class="quick-actions">
      <button class="quick-btn" data-quick="gasto" type="button">
        <div class="quick-icon" style="background: var(--red-soft); color: var(--red);">↓</div>
        <span>Gasto</span>
      </button>
      <button class="quick-btn" data-quick="ingreso" type="button">
        <div class="quick-icon" style="background: var(--green-soft); color: var(--green);">↑</div>
        <span>Ingreso</span>
      </button>
      <button class="quick-btn" data-quick="presupuestos" type="button">
        <div class="quick-icon" style="background: var(--accent-soft); color: var(--accent);">🎯</div>
        <span>Presup.</span>
      </button>
      <button class="quick-btn" data-quick="amortizacion" type="button">
        <div class="quick-icon" style="background: var(--amber-soft); color: var(--amber);">📆</div>
        <span>Amortiz.</span>
      </button>
    </section>

    <section class="kpi-grid">
      <div class="kpi-card">
        <div class="kpi-title">Ingresos (${formatMonthLabel(currentMonth).split(' ')[0]})</div>
        <div class="kpi-value num text-green">+${formatCurrency(summary.monthIncome)}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-title">Gastos (${formatMonthLabel(currentMonth).split(' ')[0]})</div>
        <div class="kpi-value num text-red">-${formatCurrency(summary.monthExpenses)}</div>
      </div>
    </section>

    <button id="go-reporte-banner" class="report-banner" type="button">
      <div>
        <div class="report-banner-title">📊 Reporte y análisis de esta semana</div>
        <div class="report-banner-sub">
          ${thisWeek.current.count === 0
            ? 'Sin movimientos esta semana · Toca para ver semanas anteriores'
            : `${thisWeek.current.count} ${thisWeek.current.count === 1 ? 'movimiento' : 'movimientos'} · Gastos ${formatCurrency(thisWeek.current.expenses)} · Balance ${thisWeek.current.net >= 0 ? '+' : ''}${formatCurrency(thisWeek.current.net)}`}
        </div>
      </div>
      <span style="font-size:18px; color:var(--accent); font-weight:700;">→</span>
    </button>

    <button id="go-inv-banner" class="report-banner" style="background: linear-gradient(135deg, var(--green-soft), var(--accent-soft));" type="button">
      <div>
        <div class="report-banner-title">📈 Mis Inversiones (GBM+)</div>
        <div class="report-banner-sub">
          ${portfolio.holdings.length === 0 && gbmCashSummary === 0
            ? 'Registra tus acciones, ETFs, CETES o cripto y sigue tus ganancias'
            : `Portafolio: ${formatCurrency(portfolio.totalCurrentValueMXN)} · Disp. GBM+: ${formatCurrency(gbmCashSummary)} · Total: ${formatCurrency(round2(portfolio.totalCurrentValueMXN + gbmCashSummary))}`}
        </div>
      </div>
      <span style="font-size:18px; color:var(--green); font-weight:700;">→</span>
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
        <div class="card" style="text-align:center; padding: 18px; color: var(--text-secondary); font-size: 13.5px;">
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
            <button id="btn-first-tx" class="btn btn-primary btn-sm" style="flex:1" type="button">+ Primer movimiento</button>
            <button id="btn-load-demo" class="btn btn-secondary btn-sm" style="flex:1" type="button">Cargar ejemplo</button>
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
    <div id="conta-sub-container" style="display:flex; flex-direction:column; gap:14px;"></div>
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
        <div style="color: var(--text-secondary); margin-top: 2px;">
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
      <button id="btn-new-account-t" class="btn btn-primary btn-sm" type="button" style="white-space:nowrap;">+ Cuenta</button>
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
            <button id="t-show-all" class="btn btn-secondary btn-sm" style="flex:1" type="button">Ver catálogo completo</button>
            <button id="t-add-first" class="btn btn-primary btn-sm" style="flex:1" type="button">+ Movimiento</button>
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
        <div style="display:flex; align-items:center; gap:4px;">
          <button class="mini-icon-btn" data-edit-acc="${account.id}" type="button" title="Editar cuenta" style="width:26px; height:26px; font-size:12px;">✎</button>
          <button class="mini-icon-btn danger" data-del-acc-t="${account.id}" type="button" title="Eliminar cuenta" style="width:26px; height:26px; font-size:12px;">🗑</button>
        </div>
      </div>

      <div style="display:flex; justify-content:space-between; align-items:center; padding:5px 2px 2px; font-size:11px;">
        <span class="type-badge" style="color:${typeMeta.color}; background:${typeMeta.badgeBg};">${typeMeta.label}${appState.simpleMode ? '' : ` · ${natureLabel}`}</span>
        ${account.type === 'pasivo' && saldoAcreedor > 0 ? `
          <button class="link-btn" data-notify-sa="${account.id}" type="button" style="font-size:11.5px; padding:1px 4px;">🔔 ${appState.simpleMode ? 'Recordarme pagar' : 'Notificar SA'}</button>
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
              <span style="overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">• ${escapeHTML(pi.concept)} (${formatDateShort(pi.date)})</span>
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
    <div class="btn-row" style="margin-top:0;">
      <button id="btn-diario-ofx" class="btn btn-secondary btn-sm" style="flex:1" type="button">🏦 OFX Pend. (${pendingTotal})</button>
      <button id="btn-diario-csv" class="btn btn-secondary btn-sm" style="flex:1" type="button">📄 Exportar CSV</button>
    </div>

    <div class="search-bar">
      <input id="mov-search" class="input" type="search" placeholder="Buscar concepto o cuenta..." value="${escapeHTML(ui.movSearch)}" />
      <select id="mov-month" class="select" style="width:auto; max-width: 45%;" aria-label="Mes">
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
            <button class="review-pill" style="background:var(--accent-soft); color:var(--accent);" data-tx-alert="${tx.id}" type="button">🔔 Alerta</button>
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
    `• Ingresos: +${formatCurrency(report.current.income)}`,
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
          ${!isCurrentWeek ? `<button id="week-today" class="link-btn" style="font-size:11.5px; padding:0;" type="button">Ir a hoy</button>` : ''}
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
          <strong class="num">+${formatCurrency(report.current.income)}</strong>
        </div>
        <div class="hero-mini">
          <span>Gastos semana</span>
          <strong class="num">-${formatCurrency(report.current.expenses)}</strong>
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
      <div class="section-head" style="margin-bottom:4px;">
        <h2 class="section-title">Actividad día por día</h2>
        <div class="chart-legend">
          <span><i class="legend-dot" style="background:var(--green);"></i>Ingresos</span>
          <span><i class="legend-dot" style="background:var(--red);"></i>Gastos</span>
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
        <span style="font-size:12px; color:var(--text-muted); font-weight:600;">Automático</span>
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
          <span class="num" style="font-size:13px; font-weight:750; color:var(--red);">${formatCurrency(report.current.expenses)}</span>
        </div>
        <div class="breakdown-list">
          ${report.expenseCategories.map((cat) => `
            <div class="breakdown-item">
              <div class="breakdown-head">
                <div class="breakdown-name">
                  <span>${cat.account.icon}</span>
                  <span>${escapeHTML(cat.account.name)}</span>
                </div>
                <div class="num" style="font-weight:750;">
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
                <div class="num" style="font-weight:750;">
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
          <span class="num" style="font-size:13px; font-weight:750; color:var(--green);">+${formatCurrency(report.current.income)}</span>
        </div>
        <div class="breakdown-list">
          ${report.incomeCategories.map((inc) => `
            <div class="breakdown-item">
              <div class="breakdown-head">
                <div class="breakdown-name">
                  <span>${inc.account.icon}</span>
                  <span>${escapeHTML(inc.account.name)}</span>
                </div>
                <div class="num" style="font-weight:750;">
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

    <div class="btn-row" style="margin-top:0;">
      <button id="btn-copy-report" class="btn btn-secondary btn-sm" style="flex:1" type="button">📋 Copiar reporte</button>
      <button id="btn-share-report" class="btn btn-primary btn-sm" style="flex:1" type="button">📤 Compartir</button>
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
   VIEW 5: INVERSIONES (PORTAFOLIO + REPORTE MENSUAL)
   ========================================================= */
function shiftMonthISO(ym, deltaMonths) {
  const [y, m] = ym.split('-').map(Number);
  const dt = new Date(y, (m || 1) - 1 + deltaMonths, 1);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}`;
}

function buildMonthlyInvestmentReportText(rep) {
  const monthLabel = formatMonthLabel(rep.monthISO);
  const p = rep.portfolio;
  const lines = [
    `📈 REPORTE MENSUAL DE INVERSIONES · BalanceT`,
    `Mes: ${monthLabel}`,
    `Tipo de cambio USD/MXN: $${p.usdMxn.toFixed(2)}`,
    ``,
    `• Invertido en ${monthLabel}: ${formatCurrency(rep.monthInvestedMXN)} (${rep.monthLots.length} ops.)`,
    `• Valor actual de lo invertido ese mes: ${formatCurrency(rep.monthCurrentValueMXN)} (${rep.monthGainMXN >= 0 ? '+' : ''}${formatCurrency(rep.monthGainMXN)} / ${rep.monthReturnPct >= 0 ? '+' : ''}${rep.monthReturnPct}%)`,
    ``,
    `💼 PORTAFOLIO TOTAL:`,
    `• Total invertido: ${formatCurrency(p.totalInvestedMXN)}`,
    `• Valor actual: ${formatCurrency(p.totalCurrentValueMXN)}`,
    `• Ganancia / Pérdida: ${p.totalGainMXN >= 0 ? '+' : ''}${formatCurrency(p.totalGainMXN)} (${p.totalReturnPct >= 0 ? '+' : ''}${p.totalReturnPct}%)`,
  ];

  if (p.holdings.length > 0) {
    lines.push(``, `🏢 Desempeño por activo:`);
    p.holdings.forEach((h) => {
      const sign = h.gainMXN >= 0 ? '+' : '';
      lines.push(`  - ${h.ticker} (${h.name}): Invertido ${formatCurrency(h.totalInvestedMXN)} → Actual ${formatCurrency(h.currentValueMXN)} (${sign}${formatCurrency(h.gainMXN)} / ${h.returnPct >= 0 ? '+' : ''}${h.returnPct}%)`);
    });
  }

  if (rep.insights.length > 0) {
    lines.push(``, `💡 Análisis:`);
    rep.insights.forEach((ins) => {
      lines.push(`  • ${ins.title}: ${ins.text}`);
    });
  }

  return lines.join('\n');
}

async function handleRefreshMarketQuotes() {
  if (ui.invRefreshing) return;
  ui.invRefreshing = true;
  renderInversiones();

  try {
    // Cotizaciones e históricos no dependen entre sí: se descargan al mismo tiempo
    const [result, histRes] = await Promise.all([
      refreshAllMarketData(appState.investments, appState.marketQuotes, appState.marketSettings),
      refreshMarketHistory(appState.investments, appState.marketHistory, appState.marketSettings),
    ]);
    appState.marketQuotes = result.marketQuotes;
    appState.marketSettings = result.marketSettings;
    appState.marketHistory = histRes.marketHistory;
    recordPortfolioSnapshot(appState);
    saveState(appState);

    const triggeredAlerts = checkAndNotifyPriceAlerts(true);

    const parts = [];
    if (result.fxUpdated) parts.push(`USD/MXN $${result.marketSettings.usdMxn.toFixed(2)}`);
    if (result.updatedCount > 0) parts.push(`${result.updatedCount} precios en vivo`);

    if (triggeredAlerts.length === 0) {
      if (result.skippedEquitiesNeedKey > 0) {
        showToast(
          parts.length > 0
            ? `${parts.join(' · ')} · Conecta API gratis para acciones/ETFs`
            : 'Conecta tu clave gratis en ⚡ API para acciones/ETFs en vivo'
        );
      } else if (parts.length > 0) {
        showToast(`Actualizado: ${parts.join(' · ')}`);
      } else {
        showToast('Sin conexión o sin activos por actualizar');
      }
    }
  } catch {
    showToast('No se pudieron consultar precios ahora');
  } finally {
    ui.invRefreshing = false;
    if (ui.tab === 'inversiones') renderInversiones();
  }
}

function renderInversiones() {
  return withDerivedCache(renderInversionesUncached);
}

function renderInversionesUncached() {
  const portfolio = computePortfolioSummary(appState.investments, appState.marketQuotes, appState.marketSettings);
  const hasSicProxy = Boolean(String(appState.marketSettings?.sicProxyUrl || '').trim());
  const hasEquityApi = Boolean(
    hasSicProxy ||
    String(appState.marketSettings?.finnhubKey || '').trim() ||
    String(appState.marketSettings?.twelveDataKey || '').trim()
  );

  els.main.innerHTML = `
    <div class="segmented">
      <button class="seg-btn ${ui.invViewMode === 'portafolio' ? 'active' : ''}" data-invview="portafolio" type="button">💼 Mi Portafolio</button>
      <button class="seg-btn ${ui.invViewMode === 'reporte_mensual' ? 'active' : ''}" data-invview="reporte_mensual" type="button">📊 Reporte Mensual</button>
    </div>

    ${ui.invViewMode === 'portafolio'
      ? renderInvPortfolioHTML(portfolio, hasEquityApi)
      : renderInvMonthlyReportHTML(hasEquityApi)}
  `;

  els.main.querySelectorAll('[data-invview]').forEach((btn) => {
    btn.addEventListener('click', () => {
      ui.invViewMode = btn.dataset.invview;
      renderInversiones();
    });
  });

  if (ui.invViewMode === 'portafolio') {
    bindInvPortfolioEvents(portfolio);
  } else {
    bindInvMonthlyReportEvents();
  }
}

function formatDateWithYearShort(iso) {
  if (!iso) return '';
  const parts = String(iso).split('-');
  if (parts.length !== 3) return iso;
  const months = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
  const mIdx = Math.max(0, Math.min(11, Number(parts[1]) - 1));
  const currYear = String(new Date().getFullYear());
  return parts[0] === currYear
    ? `${Number(parts[2])} ${months[mIdx]}`
    : `${Number(parts[2])} ${months[mIdx]} ${parts[0].slice(2)}`;
}

function buildPortfolioChartLayout(chart) {
  const W = 340;
  const H = 132;
  const padTop = 24;
  const padBottom = 10;
  const padX = 4;
  const pts = chart?.points || [];
  if (pts.length < 2) return null;

  const minVal = chart.minVal;
  const maxVal = chart.maxVal;
  const span = maxVal - minVal;
  const yMin = span < 0.01 ? minVal - 1 : minVal - span * 0.08;
  const yMax = span < 0.01 ? maxVal + 1 : maxVal + span * 0.1;
  const yRange = Math.max(0.01, yMax - yMin);
  const innerW = W - padX * 2;
  const innerH = H - padTop - padBottom;

  const coords = pts.map((p, i) => {
    const x = padX + (i / (pts.length - 1)) * innerW;
    const y = padTop + (1 - (p.valueMXN - yMin) / yRange) * innerH;
    return { x: Number(x.toFixed(2)), y: Number(y.toFixed(2)), point: p };
  });

  const baselineY = chart.startValue > 0
    ? Number((padTop + (1 - (chart.startValue - yMin) / yRange) * innerH).toFixed(2))
    : null;

  return { W, H, padTop, padBottom, coords, baselineY };
}

function buildPortfolioChartSVG(chart) {
  const layout = buildPortfolioChartLayout(chart);
  if (!layout) return '';
  const { W, H, padTop, padBottom, coords, baselineY } = layout;
  const lineColor = chart.isPositive ? '#6ee7b7' : '#fda4af';
  const fillTop = chart.isPositive ? 'rgba(110, 231, 183, 0.34)' : 'rgba(253, 164, 175, 0.34)';
  const fillBottom = chart.isPositive ? 'rgba(110, 231, 183, 0.0)' : 'rgba(253, 164, 175, 0.0)';

  const linePath = coords
    .map((c, idx) => `${idx === 0 ? 'M' : 'L'}${c.x},${c.y}`)
    .join(' ');

  // Tramos con precio real (línea sólida) vs. estimados (punteada): un tramo es estimado si su punto final lo es
  let realPath = '';
  let estPath = '';
  for (let i = 1; i < coords.length; i += 1) {
    const seg = `M${coords[i - 1].x},${coords[i - 1].y} L${coords[i].x},${coords[i].y} `;
    if (coords[i].point.isEstimated) estPath += seg;
    else realPath += seg;
  }

  const first = coords[0];
  const last = coords[coords.length - 1];
  const bottomY = H - padBottom;
  const areaPath = `${linePath} L${last.x},${bottomY} L${first.x},${bottomY} Z`;

  return `
    <svg class="inv-chart-svg" id="inv-chart-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">
      <defs>
        <linearGradient id="inv-area-grad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="${fillTop}" />
          <stop offset="100%" stop-color="${fillBottom}" />
        </linearGradient>
      </defs>
      ${baselineY !== null ? `
        <line x1="0" y1="${baselineY}" x2="${W}" y2="${baselineY}"
          stroke="rgba(255,255,255,0.28)" stroke-width="1" stroke-dasharray="3 4" />
      ` : ''}
      <path d="${areaPath}" fill="url(#inv-area-grad)" />
      ${realPath ? `<path d="${realPath}" fill="none" stroke="${lineColor}" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" />` : ''}
      ${estPath ? `<path d="${estPath}" fill="none" stroke="${lineColor}" stroke-width="2.2" stroke-linecap="round" stroke-dasharray="4 5" opacity="0.75" />` : ''}
      <circle cx="${last.x}" cy="${last.y}" r="6.5" fill="${lineColor}" opacity="0.26" id="inv-chart-live-ring" />
      <circle cx="${last.x}" cy="${last.y}" r="3.4" fill="#ffffff" stroke="${lineColor}" stroke-width="2" id="inv-chart-live-dot" />
      <line id="inv-chart-crosshair" x1="${last.x}" y1="${padTop - 8}" x2="${last.x}" y2="${bottomY}"
        stroke="rgba(255,255,255,0.75)" stroke-width="1.3" stroke-dasharray="2 3" style="display:none;" />
      <circle id="inv-chart-dot-ring" cx="${last.x}" cy="${last.y}" r="8" fill="rgba(255,255,255,0.28)" style="display:none;" />
      <circle id="inv-chart-dot" cx="${last.x}" cy="${last.y}" r="4.2" fill="#ffffff" stroke="${lineColor}" stroke-width="2.4" style="display:none;" />
    </svg>
  `;
}

function bindPortfolioChartInteractions(chart, portfolio) {
  const canvas = document.getElementById('inv-chart-canvas');
  const layout = buildPortfolioChartLayout(chart);
  if (!canvas || !layout) return;

  const crosshair = document.getElementById('inv-chart-crosshair');
  const dotRing = document.getElementById('inv-chart-dot-ring');
  const dot = document.getElementById('inv-chart-dot');
  const liveRing = document.getElementById('inv-chart-live-ring');
  const liveDot = document.getElementById('inv-chart-live-dot');
  const tooltip = document.getElementById('inv-chart-tooltip');

  const labelEl = document.getElementById('inv-hero-label');
  const amountEl = document.getElementById('inv-hero-amount');
  const pillEl = document.getElementById('inv-hero-pill');
  const deltaEl = document.getElementById('inv-hero-delta');
  const miniInvLabel = document.getElementById('inv-mini-invested-label');
  const miniInvVal = document.getElementById('inv-mini-invested');
  const miniGainLabel = document.getElementById('inv-mini-gain-label');
  const miniGainVal = document.getElementById('inv-mini-gain');

  const { coords, W } = layout;
  let activePointerId = null;

  const resetToLive = () => {
    if (crosshair) crosshair.style.display = 'none';
    if (dotRing) dotRing.style.display = 'none';
    if (dot) dot.style.display = 'none';
    if (liveRing) liveRing.style.display = '';
    if (liveDot) liveDot.style.display = '';
    if (tooltip) tooltip.classList.remove('visible');

    const gainSign = portfolio.totalGainMXN >= 0 ? '+' : '';
    const pctSign = portfolio.totalReturnPct >= 0 ? '+' : '';
    const periodSign = chart.periodDeltaMXN >= 0 ? '+' : '';
    const periodPctSign = chart.periodDeltaPct >= 0 ? '+' : '';
    const periodArrow = chart.periodDeltaMXN >= 0 ? '▲' : '▼';

    if (labelEl) labelEl.textContent = 'Valor actual del portafolio';
    if (amountEl) amountEl.textContent = formatCurrency(portfolio.totalCurrentValueMXN);
    if (pillEl) pillEl.textContent = `${pctSign}${portfolio.totalReturnPct}% total`;
    if (deltaEl) {
      deltaEl.className = `inv-hero-delta ${chart.isPositive ? 'up' : 'down'} num`;
      deltaEl.innerHTML = `<span>${periodArrow} ${periodSign}${formatCurrency(chart.periodDeltaMXN)} (${periodPctSign}${chart.periodDeltaPct}%)</span><span style="opacity:0.82;">· ${escapeHTML(chart.rangeLabel)}</span>`;
    }
    if (miniInvLabel) miniInvLabel.textContent = 'Total invertido (suma)';
    if (miniInvVal) miniInvVal.textContent = formatCurrency(portfolio.totalInvestedMXN);
    if (miniGainLabel) miniGainLabel.textContent = portfolio.totalGainMXN >= 0 ? 'Ganancia total' : 'Pérdida total';
    if (miniGainVal) miniGainVal.textContent = `${gainSign}${formatCurrency(portfolio.totalGainMXN)}`;
  };

  const scrubAtClientX = (clientX) => {
    const rect = canvas.getBoundingClientRect();
    if (!rect.width) return;
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const idx = Math.round(ratio * (coords.length - 1));
    const c = coords[idx];
    if (!c) return;
    const p = c.point;

    if (liveRing) liveRing.style.display = 'none';
    if (liveDot) liveDot.style.display = 'none';
    if (crosshair) {
      crosshair.setAttribute('x1', c.x);
      crosshair.setAttribute('x2', c.x);
      crosshair.style.display = '';
    }
    if (dotRing) {
      dotRing.setAttribute('cx', c.x);
      dotRing.setAttribute('cy', c.y);
      dotRing.style.display = '';
    }
    if (dot) {
      dot.setAttribute('cx', c.x);
      dot.setAttribute('cy', c.y);
      dot.style.display = '';
    }

    const dateLabel = p.isToday ? 'Hoy · En vivo' : formatDateWithYearShort(p.date);
    if (tooltip) {
      const pctX = (c.x / W) * 100;
      const clampedPct = Math.max(14, Math.min(86, pctX));
      tooltip.style.left = `${clampedPct}%`;
      tooltip.textContent = dateLabel;
      tooltip.classList.add('visible');
    }

    // Rendimiento real acumulado desde el inicio del plazo hasta la fecha seleccionada (sin contar depósitos nuevos como ganancia)
    const firstPt = chart.points[0];
    const startGain = firstPt ? firstPt.gainMXN : 0;
    const netDepToPoint = round2(p.investedMXN - (firstPt?.investedMXN || 0));
    const capBaseToPoint = round2(chart.startValue + Math.max(0, netDepToPoint));
    const deltaVal = round2(p.gainMXN - startGain);
    const deltaPct = capBaseToPoint > 0 ? round2((deltaVal / capBaseToPoint) * 100) : 0;
    const isUp = deltaVal >= 0;
    const dSign = isUp ? '+' : '';
    const arrow = isUp ? '▲' : '▼';

    const gainReturnPct = p.investedMXN > 0 ? round2((p.gainMXN / p.investedMXN) * 100) : 0;
    const gSign = p.gainMXN >= 0 ? '+' : '';

    if (labelEl) labelEl.textContent = p.isToday ? 'Valor actual del portafolio' : `Valor al ${dateLabel}`;
    if (amountEl) amountEl.textContent = formatCurrency(p.valueMXN);
    if (pillEl) pillEl.textContent = `${gainReturnPct >= 0 ? '+' : ''}${gainReturnPct}% ese día`;
    if (deltaEl) {
      deltaEl.className = `inv-hero-delta ${isUp ? 'up' : 'down'} num`;
      deltaEl.innerHTML = `<span>${arrow} ${dSign}${formatCurrency(deltaVal)} (${dSign}${deltaPct}%)</span><span style="opacity:0.82;">· ${escapeHTML(dateLabel)}</span>`;
    }
    if (miniInvLabel) miniInvLabel.textContent = 'Invertido a esa fecha';
    if (miniInvVal) miniInvVal.textContent = formatCurrency(p.investedMXN);
    if (miniGainLabel) miniGainLabel.textContent = p.gainMXN >= 0 ? 'Ganancia a esa fecha' : 'Pérdida a esa fecha';
    if (miniGainVal) miniGainVal.textContent = `${gSign}${formatCurrency(p.gainMXN)}`;
  };

  canvas.addEventListener('pointerdown', (e) => {
    activePointerId = e.pointerId;
    try {
      canvas.setPointerCapture(e.pointerId);
    } catch {
      // Fallback
    }
    scrubAtClientX(e.clientX);
  });

  canvas.addEventListener('pointermove', (e) => {
    if (activePointerId === e.pointerId || e.pointerType === 'mouse') {
      scrubAtClientX(e.clientX);
    }
  });

  const endScrub = (e) => {
    if (activePointerId !== null && e.pointerId === activePointerId) {
      try {
        canvas.releasePointerCapture(e.pointerId);
      } catch {
        // Ignore
      }
      activePointerId = null;
    }
    resetToLive();
  };

  canvas.addEventListener('pointerup', endScrub);
  canvas.addEventListener('pointercancel', endScrub);
  canvas.addEventListener('pointerleave', (e) => {
    if (activePointerId === null) resetToLive();
  });
}

function renderInvPortfolioHTML(portfolio, hasEquityApi) {
  const filteredHoldings = portfolio.holdings.filter((h) => {
    if (ui.invTypeFilter !== 'all' && h.assetType !== ui.invTypeFilter) return false;
    return true;
  });

  const gbmCash = getGbmAvailableBalance(appState.transactions, appState.accounts);
  const totalEnGbm = round2(portfolio.totalCurrentValueMXN + gbmCash);
  const sales = appState.investmentSales || [];
  const { evaluated: evalPriceAlerts, triggeredActive: priceHits } = evaluatePriceAlerts(
    appState.priceAlerts,
    appState.investments,
    appState.marketQuotes,
    appState.marketSettings
  );
  const notifPerm = typeof Notification !== 'undefined' ? Notification.permission : 'unsupported';
  const gainSign = portfolio.totalGainMXN >= 0 ? '+' : '';
  const pctSign = portfolio.totalReturnPct >= 0 ? '+' : '';
  const chart = buildPortfolioChartSeries(
    appState.investments,
    appState.marketQuotes,
    appState.marketSettings,
    ui.invChartRange,
    appState.portfolioHistory,
    appState.marketHistory
  );
  const periodSign = chart.periodDeltaMXN >= 0 ? '+' : '';
  const periodPctSign = chart.periodDeltaPct >= 0 ? '+' : '';
  const periodArrow = chart.periodDeltaMXN >= 0 ? '▲' : '▼';
  const chartSvgHTML = buildPortfolioChartSVG(chart);

  return `
    ${priceHits.length > 0 ? `
      <section class="price-alert-banner">
        <div style="display:flex; justify-content:space-between; align-items:center; gap:8px;">
          <strong style="font-size:13.5px;">🔔 ${priceHits.length === 1 ? '¡Se cumplió 1 alerta de precio!' : `¡Se cumplieron ${priceHits.length} alertas de precio!`}</strong>
        </div>
        ${priceHits.map((hit) => `
          <div class="price-alert-hit-row">
            <div style="min-width:0; font-size:12.5px; font-weight:700; line-height:1.35;">
              ${escapeHTML(hit.message)}
              ${hit.notes ? `<div style="font-size:11px; color:var(--text-secondary); font-weight:500;">${escapeHTML(hit.notes)}</div>` : ''}
            </div>
            <button class="btn btn-secondary btn-sm" data-dismiss-palert="${hit.id}" type="button" style="padding:5px 9px; font-size:11.5px; flex:0 0 auto;">✓ Entendido</button>
          </div>
        `).join('')}
      </section>
    ` : ''}

    <section class="card inv-hero" id="inv-hero-card">
      <div class="report-hero-top">
        <div id="inv-hero-label" class="hero-label">Valor actual del portafolio</div>
        <div id="inv-hero-pill" class="savings-pill">
          ${pctSign}${portfolio.totalReturnPct}% total
        </div>
      </div>
      <div id="inv-hero-amount" class="report-hero-amount num">${formatCurrency(portfolio.totalCurrentValueMXN)}</div>
      ${portfolio.holdings.some((h) => h.currency === 'USD') || portfolio.totalBuyCommissionMXN > 0
        ? renderGainBreakdownHTML({ ...portfolio, currency: portfolio.holdings.some((h) => h.currency === 'USD') ? 'USD' : 'MXN' })
        : ''}
      ${portfolio.holdings.length > 0 ? `
        <div id="inv-hero-delta" class="inv-hero-delta ${chart.isPositive ? 'up' : 'down'} num">
          <span>${periodArrow} ${periodSign}${formatCurrency(chart.periodDeltaMXN)} (${periodPctSign}${chart.periodDeltaPct}%)</span>
          <span style="opacity:0.82;">· ${escapeHTML(chart.rangeLabel)}</span>
        </div>

        <div class="inv-chart-wrap">
          <div id="inv-chart-canvas" class="inv-chart-canvas" aria-label="Gráfica interactiva del valor del portafolio">
            <div id="inv-chart-tooltip" class="inv-chart-tooltip"></div>
            ${chartSvgHTML}
          </div>
          <div class="inv-chart-axis num">
            <span>${chart.points[0] ? formatDateWithYearShort(chart.points[0].date) : ''}</span>
            <span>${chart.points.length > 2 ? formatDateWithYearShort(chart.points[Math.floor(chart.points.length / 2)].date) : ''}</span>
            <span>Hoy</span>
          </div>
          <div class="inv-range-bar" role="tablist" aria-label="Plazo de la gráfica">
            ${PORTFOLIO_CHART_RANGES.map((r) => `
              <button class="inv-range-btn ${ui.invChartRange === r.key ? 'active' : ''}" data-inv-range="${r.key}" type="button" role="tab" aria-selected="${ui.invChartRange === r.key ? 'true' : 'false'}">
                ${r.label}
              </button>
            `).join('')}
          </div>
          <div class="inv-chart-hint">
            <span>👆 Desliza el dedo sobre la gráfica</span>
            <span>${chart.hasRealMarketHistory
              ? (chart.hasEstimatedPoints ? '📡 Histórico parcial' : '📡 Histórico real')
              : (chart.hasSnapshots ? '🗄️ Historial guardado' : '📈 Evolución en vivo')}</span>
          </div>
          ${chart.hasEstimatedPoints ? `
            <div class="inv-chart-estimate-note">
              <svg width="22" height="6" aria-hidden="true"><line x1="1" y1="3" x2="21" y2="3" stroke="currentColor" stroke-width="2" stroke-dasharray="3 3" stroke-linecap="round" /></svg>
              <span>Línea punteada = incluye precios estimados (algún activo no tiene precio de mercado ese día)</span>
            </div>
          ` : ''}
        </div>
      ` : ''}
      <div class="hero-grid">
        <div class="hero-mini">
          <span id="inv-mini-invested-label">Total invertido (suma)</span>
          <strong id="inv-mini-invested" class="num">${formatCurrency(portfolio.totalInvestedMXN)}</strong>
        </div>
        <div class="hero-mini">
          <span id="inv-mini-gain-label">${portfolio.totalGainMXN >= 0 ? 'Ganancia total' : 'Pérdida total'}</span>
          <strong id="inv-mini-gain" class="num">${gainSign}${formatCurrency(portfolio.totalGainMXN)}</strong>
        </div>
      </div>
      <div class="inv-fx-bar">
        <span>💱 USD/MXN: <strong class="num">$${portfolio.usdMxn.toFixed(2)}</strong></span>
        <span>${String(appState.marketSettings?.sicProxyUrl || '').trim() ? '🇲🇽 BMV/SIC (MXN) y 🇺🇸 EE. UU. (USD) activos' : (hasEquityApi ? '🟢 API Bolsa EE. UU. conectada' : '⚡ Cripto y FX en vivo · Bolsa opcional')}</span>
      </div>
    </section>

    <section class="card" style="padding:13px 14px; border-left:4px solid var(--accent);">
      <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:8px;">
        <div>
          <div style="font-size:12px; color:var(--text-secondary); font-weight:650;">💼 Disponible para comprar (GBM+)</div>
          <div class="num" style="font-size:22px; font-weight:820; margin-top:2px; color:var(--accent);">${formatCurrency(gbmCash)}</div>
        </div>
        <div style="display:flex; flex-direction:column; gap:5px; align-items:flex-end;">
          <button id="btn-gbm-fund" class="btn btn-primary btn-sm" type="button" style="padding:6px 11px; font-size:12px;">
            ${gbmCash === 0 ? '+ Saldo / Fondear GBM+' : '+ Fondear GBM+'}
          </button>
          <button id="btn-gbm-withdraw" class="link-btn" type="button" style="font-size:11.5px; padding:1px 4px;">🏦 Retirar a Débito</button>
        </div>
      </div>
      <div style="margin-top:10px; padding-top:9px; border-top:1px solid var(--border); display:flex; justify-content:space-between; align-items:center; gap:8px;">
        <div>
          <div style="font-size:12px; font-weight:700; color:var(--text);">Total en GBM+ (Portafolio + Disponible)</div>
          <div style="font-size:11px; color:var(--text-muted);" class="num">${formatCurrency(portfolio.totalCurrentValueMXN)} + ${formatCurrency(gbmCash)}</div>
        </div>
        <strong class="num" style="font-size:17px; font-weight:820; color:var(--green);">${formatCurrency(totalEnGbm)}</strong>
      </div>
    </section>

    <div class="inv-action-row">
      <button id="btn-inv-add" class="btn btn-primary btn-sm" type="button">+ Comprar / Agregar</button>
      <button id="btn-inv-refresh" class="btn btn-secondary btn-sm" type="button" ${ui.invRefreshing ? 'disabled' : ''}>
        ${ui.invRefreshing ? '⏳ Consultando...' : '🔄 Precios'}
      </button>
      <button id="btn-inv-api" class="btn btn-secondary btn-sm" type="button" title="Configurar cotizaciones en vivo">⚡ API</button>
    </div>

    ${portfolio.holdings.length === 0 ? `
      <div class="empty-state">
        <div class="empty-icon">📈</div>
        <h3 class="empty-title">Empieza tu portafolio de inversiones</h3>
        <p class="empty-desc">Agrega acciones (AAPL, NVDA, WALMEX), ETFs (VOO, SPY, IVVPESO), FIBRAs, cripto o CETES / SOFIPOs para llevar cuánto has invertido y cuánto ganas o pierdes en tiempo real.</p>
        <div class="btn-row">
          <button id="btn-inv-first" class="btn btn-primary btn-sm" style="flex:1" type="button">+ Primera inversión</button>
          <button id="btn-inv-first-api" class="btn btn-secondary btn-sm" style="flex:1" type="button">⚡ Conectar bolsa</button>
        </div>
      </div>
    ` : `
      <div class="filter-scroll">
        <button class="pill ${ui.invTypeFilter === 'all' ? 'active' : ''}" data-invtype="all" type="button">Todos (${portfolio.holdings.length})</button>
        ${Object.entries(ASSET_TYPES).map(([key, meta]) => {
          const count = portfolio.holdings.filter((h) => h.assetType === key).length;
          if (count === 0) return '';
          return `<button class="pill ${ui.invTypeFilter === key ? 'active' : ''}" data-invtype="${key}" type="button">${meta.icon} ${meta.plural} (${count})</button>`;
        }).join('')}
      </div>

      ${portfolio.allocationByType.length > 0 ? `
        <section class="card">
          <div class="section-head">
            <h2 class="section-title">Distribución del portafolio</h2>
            <span class="breakdown-meta">${portfolio.holdings.length} ${portfolio.holdings.length === 1 ? 'activo' : 'activos'}</span>
          </div>
          ${renderAllocationDonutHTML(portfolio)}
        </section>
      ` : ''}

      <section>
        <div class="section-head">
          <h2 class="section-title">Tus activos (${filteredHoldings.length})</h2>
          <span class="breakdown-meta">Peso y rendimiento</span>
        </div>
        <div class="list-stack">
          ${filteredHoldings.map((h) => renderHoldingCardHTML(h)).join('')}
        </div>
      </section>

      <section>
        <div class="section-head">
          <h2 class="section-title">Historial de compras (${portfolio.lots.length})</h2>
          <span class="breakdown-meta">Toca para editar</span>
        </div>
        <div class="list-stack">
          ${portfolio.lots.slice(0, 12).map((lot) => renderInvestmentLotRowHTML(lot)).join('')}
        </div>
      </section>
    `}

    <section>
      <div class="section-head">
        <h2 class="section-title">🔔 Alertas de precio (${evalPriceAlerts.length})</h2>
        <button id="btn-new-palert" class="link-btn" type="button">+ Nueva alerta</button>
      </div>
      ${notifPerm === 'default' ? `
        <button id="btn-enable-price-notifs" class="btn btn-secondary btn-sm" style="width:100%; margin-bottom:10px;" type="button">
          🔔 Activar notificaciones del dispositivo
        </button>
      ` : ''}
      ${evalPriceAlerts.length === 0 ? `
        <div class="card" style="padding:14px; font-size:13px; color:var(--text-secondary); line-height:1.45;">
          Crea alertas para que te avise si una acción sube por arriba de un precio, baja a un precio objetivo o se mueve fuerte en el día (±%).
          <div style="margin-top:9px;">
            <button id="btn-first-palert" class="btn btn-secondary btn-sm" type="button">+ Crear mi primera alerta</button>
          </div>
        </div>
      ` : `
        <div class="list-stack">
          ${evalPriceAlerts.map((a) => {
            const condLabel = a.condition === 'above'
              ? `Sube ≥ ${formatMoneyByCurrency(a.targetValue, a.currency)}`
              : a.condition === 'below'
                ? `Baja ≤ ${formatMoneyByCurrency(a.targetValue, a.currency)}`
                : `Movimiento hoy ≥ ±${a.targetValue}%`;
            const statusPill = a.enabled === false
              ? '<span class="tag">Pausada</span>'
              : a.isHit && !a.dismissed
                ? '<span class="tag prio-alta">¡Activada!</span>'
                : a.isHit && a.dismissed
                  ? '<span class="tag prio-media">Vista</span>'
                  : '<span class="tag" style="background:var(--green-soft); color:var(--green); border-color:transparent;">Vigilando</span>';
            return `
              <article class="price-alert-card ${a.isHit && !a.dismissed ? 'triggered' : ''} ${a.enabled === false ? 'inactive' : ''}">
                <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:8px;">
                  <div>
                    <div style="font-size:14.5px; font-weight:780; display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
                      <span>${escapeHTML(a.ticker)}</span>
                      ${statusPill}
                    </div>
                    <div style="font-size:12.5px; color:var(--text-secondary); margin-top:2px;">${condLabel}</div>
                    ${a.notes ? `<div style="font-size:11.5px; color:var(--text-muted); margin-top:2px;">${escapeHTML(a.notes)}</div>` : ''}
                  </div>
                  <div style="text-align:right;" class="num">
                    <div style="font-size:11px; color:var(--text-muted);">Actual</div>
                    <strong style="font-size:13.5px;">${a.currentPrice !== null ? formatMoneyByCurrency(a.currentPrice, a.currency) : '—'}</strong>
                    ${typeof a.dayChangePct === 'number' ? `<div style="font-size:11px;" class="${a.dayChangePct >= 0 ? 'text-green' : 'text-red'}">${a.dayChangePct >= 0 ? '+' : ''}${a.dayChangePct}% hoy</div>` : ''}
                  </div>
                </div>
                <div style="display:flex; gap:10px; justify-content:flex-end; border-top:1px solid var(--border); padding-top:6px;">
                  ${a.dismissed ? `<button class="link-btn" data-reset-palert="${a.id}" type="button" style="font-size:12px;">↻ Reactivar aviso</button>` : ''}
                  <button class="link-btn" data-toggle-palert="${a.id}" type="button" style="font-size:12px;">${a.enabled === false ? '▶ Reanudar' : '⏸ Pausar'}</button>
                  <button class="link-btn" data-edit-palert="${a.id}" type="button" style="font-size:12px;">Editar</button>
                  <button class="link-btn text-red" data-del-palert="${a.id}" type="button" style="font-size:12px;">Eliminar</button>
                </div>
              </article>
            `;
          }).join('')}
        </div>
      `}
    </section>

    ${sales.length > 0 ? `
      <section>
        <div class="section-head">
          <h2 class="section-title">💸 Ventas realizadas (${sales.length})</h2>
          <span class="breakdown-meta">Neto después de impuestos</span>
        </div>
        <div class="list-stack">
          ${sales.slice(0, 10).map((s) => {
            const isGain = s.netGainLossMXN >= 0;
            const destAcc = getAccount(s.destinationAccountId);
            const fees = round2((Number(s.taxMXN) || 0) + (Number(s.commissionMXN) || 0));
            return `
              <div class="account-manage-item" style="flex-direction:column; align-items:stretch; gap:4px; padding:11px 13px;">
                <div style="display:flex; justify-content:space-between; align-items:center; gap:8px;">
                  <strong>💸 ${escapeHTML(s.ticker)} · ${escapeHTML(s.name)}</strong>
                  <strong class="num ${isGain ? 'text-green' : 'text-red'}">${isGain ? '+' : ''}${formatCurrency(s.netGainLossMXN)} (${s.returnPct >= 0 ? '+' : ''}${s.returnPct}%)</strong>
                </div>
                <div style="font-size:12px; color:var(--text-secondary); display:flex; justify-content:space-between; flex-wrap:wrap; gap:4px;">
                  <span>Bruto: ${formatCurrency(s.grossProceedsMXN)}${fees > 0 ? ` · Imp/Com: -${formatCurrency(fees)}` : ''}</span>
                  <span>Entró: <strong class="num">${formatCurrency(s.netProceedsMXN)}</strong> → ${escapeHTML(destAcc?.name || 'Cuenta')}</span>
                </div>
                <div style="font-size:11px; color:var(--text-muted);">${formatDateShort(s.date)} · ${s.quantitySold} tít. vendidos</div>
              </div>
            `;
          }).join('')}
        </div>
      </section>
    ` : ''}
  `;
}

/**
 * Desglose de la ganancia en pesos: cuánto viene del precio del activo, cuánto del tipo de cambio
 * y cuánto se fue en comisiones de compra. Solo se muestra cuando aporta información.
 */
function renderGainBreakdownHTML(g) {
  const isUsd = g.currency === 'USD';
  const comm = Number(g.buyCommissionMXN ?? g.totalBuyCommissionMXN) || 0;
  const priceGain = Number(g.priceGainMXN ?? g.totalPriceGainMXN) || 0;
  const fxGain = Number(g.fxGainMXN ?? g.totalFxGainMXN) || 0;
  const missing = Number(g.missingFxLots) || 0;
  if (!isUsd && comm <= 0 && Math.abs(fxGain) < 0.01 && missing === 0) return '';

  const part = (label, val) => `
    <span class="gain-split-item">
      <span>${label}</span>
      <strong class="num ${val >= 0 ? 'text-green' : 'text-red'}">${val >= 0 ? '+' : ''}${formatCurrency(val)}</strong>
    </span>`;

  return `
    <div class="gain-split">
      ${part('Por precio', priceGain)}
      ${isUsd || Math.abs(fxGain) >= 0.01 ? part('Por dólar', fxGain) : ''}
      ${comm > 0 ? part('Comisiones', -comm) : ''}
    </div>
    ${missing > 0 ? `
      <div class="gain-split-warn">
        ⚠️ ${missing === 1 ? '1 compra' : `${missing} compras`} sin tipo de cambio de compra: se usa el de hoy.
        Edítala en "Historial de compras" para ver tu ganancia real.
      </div>
    ` : ''}
  `;
}

function renderHoldingCardHTML(h) {
  const meta = ASSET_TYPES[h.assetType] || ASSET_TYPES.accion;
  const isGain = h.gainMXN >= 0;
  const gainColor = isGain ? 'text-green' : 'text-red';
  const sign = isGain ? '+' : '';
  const isFixed = h.assetType === 'renta_fija';

  const dayBadge = typeof h.dayChangePct === 'number'
    ? `<span class="tag ${h.dayChangePct >= 0 ? 'text-green' : 'text-red'}" style="border-color:transparent; background:${h.dayChangePct >= 0 ? 'var(--green-soft)' : 'var(--red-soft)'};">Hoy ${h.dayChangePct >= 0 ? '▲' : '▼'} ${Math.abs(h.dayChangePct)}%</span>`
    : '';

  const convertedNote = h.priceSource === 'live' && h.quoteOriginalPrice && h.quoteOriginalCurrency && h.quoteOriginalCurrency !== h.currency
    ? ` (${formatMoneyByCurrency(h.quoteOriginalPrice, h.quoteOriginalCurrency)} → ${h.currency})`
    : '';

  const sourceLabel = isFixed
    ? `Tasa anual ${h.annualRate}%`
    : h.priceSource === 'live'
      ? `<span class="live-dot"></span>En vivo${convertedNote}`
      : h.priceSource === 'manual'
        ? 'Precio manual'
        : 'Precio de compra';

  return `
    <article class="holding-card">
      <div class="holding-top">
        <div class="holding-left">
          <div class="holding-ticker-box" style="background:${meta.badgeBg}; color:${meta.color};">
            ${escapeHTML(h.ticker.slice(0, 6))}
          </div>
          <div class="holding-title-wrap">
            <div class="holding-ticker-line">
              <span class="holding-ticker">${escapeHTML(h.ticker)}</span>
              <span class="type-badge" style="color:${meta.color}; background:${meta.badgeBg};">${meta.label}</span>
              <span class="tag">${h.currency}</span>
            </div>
            <div class="holding-name">${escapeHTML(h.name)}</div>
          </div>
        </div>
        <div class="holding-right num">
          <div class="holding-val">${formatCurrency(h.currentValueMXN)}</div>
          <div class="holding-gain ${gainColor}">
            ${sign}${formatCurrency(h.gainMXN)} (${h.returnPct >= 0 ? '+' : ''}${h.returnPct}%)
          </div>
        </div>
      </div>

      <div class="holding-metrics num">
        <div class="holding-metric">
          <span>${isFixed ? 'Tasa anual' : 'Títulos'}</span>
          <strong>${isFixed ? `${h.annualRate}%` : h.totalQuantity}</strong>
        </div>
        <div class="holding-metric">
          <span>${isFixed ? 'Invertido' : 'Prom. compra'}</span>
          <strong>${isFixed ? formatCurrency(h.totalInvestedMXN) : formatMoneyByCurrency(h.avgBuyPriceNative, h.currency)}</strong>
        </div>
        <div class="holding-metric">
          <span>${isFixed ? 'Valor hoy' : 'Precio actual'}</span>
          <strong>${isFixed ? formatCurrency(h.currentValueMXN) : formatMoneyByCurrency(h.currentPriceNative, h.currency)}</strong>
        </div>
      </div>

      ${renderGainBreakdownHTML(h)}

      <div class="holding-foot">
        <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
          <span>${sourceLabel}</span>
          <span>·</span>
          <span>${h.weightPct}% del total</span>
          ${dayBadge}
        </div>
        <div style="display:flex; gap:4px; flex:0 0 auto; flex-wrap:wrap; justify-content:flex-end;">
          ${!isFixed ? `<button class="link-btn" data-alert-holding="${escapeHTML(h.key)}" type="button" style="font-size:12px;">🔔 Alerta</button>` : ''}
          <button class="link-btn" data-quick-price="${escapeHTML(h.key)}" type="button" style="font-size:12px;">✎ ${isFixed ? 'Tasa' : 'Precio'}</button>
          <button class="link-btn" data-buy-more="${escapeHTML(h.key)}" type="button" style="font-size:12px;">+ Comprar</button>
          <button class="link-btn text-green" data-sell-holding="${escapeHTML(h.key)}" type="button" style="font-size:12px;">💸 Vender</button>
        </div>
      </div>
    </article>
  `;
}

function renderInvestmentLotRowHTML(lot) {
  const meta = ASSET_TYPES[lot.assetType] || ASSET_TYPES.accion;
  const isGain = lot.gainMXN >= 0;
  return `
    <div class="tx-row" data-lot-id="${lot.id}" role="button" tabindex="0">
      <div class="tx-icon" style="background:${meta.badgeBg}; color:${meta.color};">${meta.icon}</div>
      <div class="tx-main">
        <div class="tx-title">${escapeHTML(lot.ticker)} · ${escapeHTML(lot.name)}</div>
        <div class="tx-meta">
          <span>${lot.assetType === 'renta_fija' ? `Tasa ${lot.annualRate || 0}% anual` : `${lot.quantity} × ${formatMoneyByCurrency(lot.buyPrice, lot.currency)}`}</span>
          <span>·</span>
          <span>${lot.currency}${lot.currency === 'USD' && !lot.missingBuyFx ? ` @ $${Number(lot.buyFx).toFixed(2)}` : ''}</span>
          ${lot.missingBuyFx ? '<span class="text-red" style="font-weight:700;">· ⚠️ Falta TC de compra</span>' : ''}
        </div>
        <div class="tx-asiento">
          Invertido: ${formatCurrency(lot.investedMXN)} · Hoy: ${formatCurrency(lot.currentValueMXN)}
        </div>
      </div>
      <div class="tx-right num">
        <div class="tx-amount ${isGain ? 'text-green' : 'text-red'}">${isGain ? '+' : ''}${formatCurrency(lot.gainMXN)}</div>
        <div class="tx-date">${formatDateShort(lot.date)}</div>
      </div>
    </div>
  `;
}

function renderInvMonthlyReportHTML(hasEquityApi) {
  const rep = computeMonthlyInvestmentReport(
    appState.investments,
    appState.marketQuotes,
    appState.marketSettings,
    ui.invReportMonth,
    appState.investmentSales
  );
  const gbmCash = getGbmAvailableBalance(appState.transactions, appState.accounts);
  const p = rep.portfolio;
  const isCurrMonth = rep.monthISO === getCurrentMonthISO();
  const mGainSign = rep.monthGainMXN >= 0 ? '+' : '';
  const pGainSign = p.totalGainMXN >= 0 ? '+' : '';

  return `
    <div class="week-nav">
      <button id="inv-month-prev" class="week-nav-btn" type="button" aria-label="Mes anterior">‹</button>
      <div class="week-nav-center">
        <div class="week-nav-range">${escapeHTML(formatMonthLabel(rep.monthISO))}</div>
        <div class="week-nav-sub">
          <span class="week-badge">${isCurrMonth ? 'Mes actual' : 'Reporte mensual'}</span>
          ${!isCurrMonth ? `<button id="inv-month-now" class="link-btn" style="font-size:11.5px; padding:0;" type="button">Ir a hoy</button>` : ''}
        </div>
      </div>
      <button id="inv-month-next" class="week-nav-btn" type="button" aria-label="Mes siguiente">›</button>
    </div>

    <section class="card inv-hero">
      <div class="report-hero-top">
        <div class="hero-label">Invertido en ${formatMonthLabel(rep.monthISO).split(' ')[0]}</div>
        <div class="savings-pill">${rep.monthLots.length} ${rep.monthLots.length === 1 ? 'compra' : 'compras'}</div>
      </div>
      <div class="report-hero-amount num">${formatCurrency(rep.monthInvestedMXN)}</div>
      <div class="hero-grid">
        <div class="hero-mini">
          <span>Valor actual (compras del mes)</span>
          <strong class="num">${formatCurrency(rep.monthCurrentValueMXN)}</strong>
        </div>
        <div class="hero-mini">
          <span>Ganancia / Pérdida del mes</span>
          <strong class="num">${mGainSign}${formatCurrency(rep.monthGainMXN)} (${rep.monthReturnPct >= 0 ? '+' : ''}${rep.monthReturnPct}%)</strong>
        </div>
      </div>
      <div class="inv-fx-bar">
        <span>💼 Portafolio global: <strong class="num">${formatCurrency(p.totalCurrentValueMXN)}</strong></span>
        <span class="num">${pGainSign}${formatCurrency(p.totalGainMXN)} (${p.totalReturnPct >= 0 ? '+' : ''}${p.totalReturnPct}%)</span>
      </div>
    </section>

    <div class="btn-row" style="margin-top:0;">
      <button id="btn-inv-rep-refresh" class="btn btn-secondary btn-sm" style="flex:1" type="button" ${ui.invRefreshing ? 'disabled' : ''}>
        ${ui.invRefreshing ? '⏳ Actualizando...' : '🔄 Actualizar precios'}
      </button>
      <button id="btn-inv-rep-api" class="btn btn-secondary btn-sm" type="button">⚡ ${hasEquityApi ? 'API OK' : 'Conectar API'}</button>
    </div>

    <section class="kpi-grid">
      <div class="kpi-card">
        <div class="kpi-title">Aportado vs mes ant.</div>
        <div class="kpi-value num">${formatCurrency(rep.monthInvestedMXN)}</div>
        ${renderDeltaBadge(rep.investedDeltaPct, rep.investedDeltaMXN, false)}
      </div>
      <div class="kpi-card">
        <div class="kpi-title">Ganancia / Pérdida total</div>
        <div class="kpi-value num ${p.totalGainMXN >= 0 ? 'text-green' : 'text-red'}">${pGainSign}${formatCurrency(p.totalGainMXN)}</div>
        <span class="delta-badge ${p.totalGainMXN >= 0 ? 'delta-good' : 'delta-bad'}">${p.totalReturnPct >= 0 ? '▲' : '▼'} ${Math.abs(p.totalReturnPct)}% global</span>
      </div>
      <div class="kpi-card">
        <div class="kpi-title">Mejor activo</div>
        <div class="kpi-value num text-green" style="font-size:17px;">${p.bestHolding ? escapeHTML(p.bestHolding.ticker) : '—'}</div>
        <span class="delta-badge delta-good">${p.bestHolding ? `${p.bestHolding.returnPct >= 0 ? '+' : ''}${p.bestHolding.returnPct}%` : 'Sin datos'}</span>
      </div>
      <div class="kpi-card">
        <div class="kpi-title">Menor desempeño</div>
        <div class="kpi-value num ${p.worstHolding && p.worstHolding.gainMXN < 0 ? 'text-red' : ''}" style="font-size:17px;">${p.worstHolding ? escapeHTML(p.worstHolding.ticker) : '—'}</div>
        <span class="delta-badge ${p.worstHolding && p.worstHolding.gainMXN < 0 ? 'delta-bad' : 'delta-neutral'}">${p.worstHolding ? `${p.worstHolding.returnPct >= 0 ? '+' : ''}${p.worstHolding.returnPct}%` : 'Sin datos'}</span>
      </div>
      <div class="kpi-card">
        <div class="kpi-title">Ganancia realizada (mes)</div>
        <div class="kpi-value num ${rep.monthRealizedGainMXN >= 0 ? 'text-green' : 'text-red'}" style="font-size:17px;">${rep.monthRealizedGainMXN >= 0 ? '+' : ''}${formatCurrency(rep.monthRealizedGainMXN)}</div>
        <span class="delta-badge delta-neutral">Imp/Com: ${formatCurrency(rep.monthTaxesAndFeesMXN)}</span>
      </div>
      <div class="kpi-card">
        <div class="kpi-title">Disponible GBM+</div>
        <div class="kpi-value num text-accent" style="font-size:17px;">${formatCurrency(gbmCash)}</div>
        <span class="delta-badge delta-neutral">Poder de compra</span>
      </div>
    </section>

    <section class="card">
      <div class="section-head" style="margin-bottom:4px;">
        <h2 class="section-title">Inversión mensual (últimos 6 meses)</h2>
        <span class="breakdown-meta">MXN</span>
      </div>
      <div class="inv-monthly-chart">
        ${rep.last6Months.map((item) => {
          const maxV = rep.max6MonthValue || 1;
          const hPct = item.investedMXN > 0 ? Math.max(10, Math.round((item.investedMXN / maxV) * 100)) : 4;
          return `
            <div class="inv-bar-col ${item.isSelected ? 'selected' : ''}">
              <div class="chart-day-amt num">${item.investedMXN > 0 ? formatCompactAmount(item.investedMXN) : '&nbsp;'}</div>
              <div class="inv-bar-track">
                <div class="inv-bar-fill" style="height:${hPct}%; ${item.investedMXN === 0 ? 'opacity:0.2;' : ''}"></div>
              </div>
              <div class="chart-day-label">${item.label}</div>
            </div>
          `;
        }).join('')}
      </div>
    </section>

    <section>
      <div class="section-head">
        <h2 class="section-title">Análisis mensual</h2>
        <span class="breakdown-meta">Automático</span>
      </div>
      <div class="insights-stack">
        ${rep.insights.map((ins) => `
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

    ${p.holdings.length > 0 ? `
      <section class="card">
        <div class="section-head">
          <h2 class="section-title">Empresas y ETFs · Ganancia / Pérdida</h2>
          <span class="breakdown-meta">En MXN</span>
        </div>
        <div class="breakdown-list">
          ${p.holdings.map((h) => {
            const meta = ASSET_TYPES[h.assetType] || ASSET_TYPES.accion;
            const isGain = h.gainMXN >= 0;
            const rateNote = h.assetType === 'renta_fija'
              ? `Tasa ${h.annualRate}% anual`
              : typeof h.dayChangePct === 'number'
                ? `Hoy ${h.dayChangePct >= 0 ? '+' : ''}${h.dayChangePct}%`
                : `Peso ${h.weightPct}%`;
            return `
              <div class="breakdown-item">
                <div class="breakdown-head">
                  <div class="breakdown-name">
                    <span>${meta.icon}</span>
                    <span>${escapeHTML(h.ticker)} · ${escapeHTML(h.name)}</span>
                  </div>
                  <div class="num ${isGain ? 'text-green' : 'text-red'}" style="font-weight:780; white-space:nowrap;">
                    ${isGain ? '+' : ''}${formatCurrency(h.gainMXN)} (${h.returnPct >= 0 ? '+' : ''}${h.returnPct}%)
                  </div>
                </div>
                <div style="display:flex; justify-content:space-between; font-size:11.5px; color:var(--text-secondary);">
                  <span>Invertido: ${formatCurrency(h.totalInvestedMXN)} → Actual: ${formatCurrency(h.currentValueMXN)}</span>
                  <span>${rateNote}</span>
                </div>
                <div class="breakdown-track">
                  <div class="breakdown-fill ${isGain ? 'income' : 'expense'}" style="width:${Math.max(5, h.weightPct)}%;"></div>
                </div>
              </div>
            `;
          }).join('')}
        </div>
      </section>
    ` : ''}

    <div class="btn-row" style="margin-top:0;">
      <button id="btn-copy-inv-report" class="btn btn-secondary btn-sm" style="flex:1" type="button">📋 Copiar reporte</button>
      <button id="btn-share-inv-report" class="btn btn-primary btn-sm" style="flex:1" type="button">📤 Compartir</button>
    </div>

    <section>
      <div class="section-head">
        <h2 class="section-title">Compras de ${formatMonthLabel(rep.monthISO).split(' ')[0]} (${rep.monthLots.length})</h2>
      </div>
      ${rep.monthLots.length === 0 ? `
        <div class="empty-state">
          <div class="empty-icon">📅</div>
          <h3 class="empty-title">Sin compras registradas en este mes</h3>
          <p class="empty-desc">Usa ‹ › arriba para ver otros meses o toca + para registrar una nueva compra.</p>
        </div>
      ` : `
        <div class="list-stack">
          ${rep.monthLots.map((lot) => renderInvestmentLotRowHTML(lot)).join('')}
        </div>
      `}
    </section>
  `;
}

function bindInvPortfolioEvents(portfolio) {
  const chart = buildPortfolioChartSeries(
    appState.investments,
    appState.marketQuotes,
    appState.marketSettings,
    ui.invChartRange,
    appState.portfolioHistory,
    appState.marketHistory
  );
  bindPortfolioChartInteractions(chart, portfolio);

  els.main.querySelectorAll('[data-inv-range]').forEach((btn) => {
    btn.addEventListener('click', () => {
      ui.invChartRange = btn.dataset.invRange;
      renderInversiones();
    });
  });

  document.getElementById('btn-gbm-fund')?.addEventListener('click', () => {
    const gbmCash = getGbmAvailableBalance(appState.transactions, appState.accounts);
    openGbmCashModal(gbmCash === 0 ? 'inicial' : 'fondear');
  });
  document.getElementById('btn-gbm-withdraw')?.addEventListener('click', () => openGbmCashModal('retirar'));
  document.getElementById('btn-inv-add')?.addEventListener('click', () => openInvestmentModal());
  document.getElementById('btn-inv-first')?.addEventListener('click', () => openInvestmentModal());
  document.getElementById('btn-inv-refresh')?.addEventListener('click', handleRefreshMarketQuotes);
  document.getElementById('btn-inv-api')?.addEventListener('click', openMarketApiModal);
  document.getElementById('btn-inv-first-api')?.addEventListener('click', openMarketApiModal);

  els.main.querySelectorAll('[data-invtype]').forEach((btn) => {
    btn.addEventListener('click', () => {
      ui.invTypeFilter = btn.dataset.invtype;
      renderInversiones();
    });
  });

  els.main.querySelectorAll('[data-quick-price]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const h = portfolio.holdings.find((x) => x.key === btn.dataset.quickPrice);
      if (h) openQuickPriceModal(h);
    });
  });

  els.main.querySelectorAll('[data-buy-more]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const h = portfolio.holdings.find((x) => x.key === btn.dataset.buyMore);
      if (h) {
        openInvestmentModal(null, {
          ticker: h.ticker,
          name: h.name,
          assetType: h.assetType,
          currency: h.currency,
          annualRate: h.annualRate,
          buyPrice: h.currentPriceNative,
        });
      }
    });
  });

  els.main.querySelectorAll('[data-sell-holding]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const h = portfolio.holdings.find((x) => x.key === btn.dataset.sellHolding);
      if (h) openSellInvestmentModal(h);
    });
  });

  els.main.querySelectorAll('[data-alert-holding]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const h = portfolio.holdings.find((x) => x.key === btn.dataset.alertHolding);
      if (h) openPriceAlertModal(null, h);
    });
  });

  document.getElementById('btn-new-palert')?.addEventListener('click', () => openPriceAlertModal(null, null));
  document.getElementById('btn-first-palert')?.addEventListener('click', () => openPriceAlertModal(null, null));

  document.getElementById('btn-enable-price-notifs')?.addEventListener('click', async () => {
    if (typeof Notification === 'undefined') {
      showToast('Este navegador no soporta notificaciones nativas');
      return;
    }
    const perm = await Notification.requestPermission();
    if (perm === 'granted') {
      showToast('🔔 Notificaciones activadas');
      renderInversiones();
    } else {
      showToast('Permiso de notificaciones no concedido');
    }
  });

  els.main.querySelectorAll('[data-dismiss-palert]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const a = (appState.priceAlerts || []).find((x) => x.id === btn.dataset.dismissPalert);
      if (!a) return;
      a.dismissed = true;
      persistAndRender('Alerta marcada como vista');
    });
  });

  els.main.querySelectorAll('[data-reset-palert]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const a = (appState.priceAlerts || []).find((x) => x.id === btn.dataset.resetPalert);
      if (!a) return;
      a.dismissed = false;
      a.lastTriggeredAt = null;
      persistAndRender('Aviso reactivado');
    });
  });

  els.main.querySelectorAll('[data-toggle-palert]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const a = (appState.priceAlerts || []).find((x) => x.id === btn.dataset.togglePalert);
      if (!a) return;
      a.enabled = a.enabled === false;
      persistAndRender(a.enabled ? 'Alerta reanudada' : 'Alerta pausada');
    });
  });

  els.main.querySelectorAll('[data-edit-palert]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const a = (appState.priceAlerts || []).find((x) => x.id === btn.dataset.editPalert);
      if (a) openPriceAlertModal(a, null);
    });
  });

  els.main.querySelectorAll('[data-del-palert]').forEach((btn) => {
    btn.addEventListener('click', () => {
      appState.priceAlerts = (appState.priceAlerts || []).filter((x) => x.id !== btn.dataset.delPalert);
      persistAndRender('Alerta eliminada');
    });
  });

  els.main.querySelectorAll('[data-lot-id]').forEach((row) => {
    row.addEventListener('click', () => {
      const lot = appState.investments.find((l) => l.id === row.dataset.lotId);
      if (lot) openInvestmentModal(lot);
    });
  });
}

function bindInvMonthlyReportEvents() {
  const rep = computeMonthlyInvestmentReport(
    appState.investments,
    appState.marketQuotes,
    appState.marketSettings,
    ui.invReportMonth,
    appState.investmentSales
  );

  document.getElementById('inv-month-prev')?.addEventListener('click', () => {
    ui.invReportMonth = shiftMonthISO(ui.invReportMonth, -1);
    renderInversiones();
  });

  document.getElementById('inv-month-next')?.addEventListener('click', () => {
    ui.invReportMonth = shiftMonthISO(ui.invReportMonth, 1);
    renderInversiones();
  });

  document.getElementById('inv-month-now')?.addEventListener('click', () => {
    ui.invReportMonth = getCurrentMonthISO();
    renderInversiones();
  });

  document.getElementById('btn-inv-rep-refresh')?.addEventListener('click', handleRefreshMarketQuotes);
  document.getElementById('btn-inv-rep-api')?.addEventListener('click', openMarketApiModal);

  const reportText = buildMonthlyInvestmentReportText(rep);

  document.getElementById('btn-copy-inv-report')?.addEventListener('click', async () => {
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
      showToast('Reporte de inversiones copiado');
    } catch {
      showToast('No se pudo copiar');
    }
  });

  document.getElementById('btn-share-inv-report')?.addEventListener('click', async () => {
    if (navigator.share) {
      try {
        await navigator.share({
          title: `Reporte Inversiones · ${formatMonthLabel(rep.monthISO)}`,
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

  els.main.querySelectorAll('[data-lot-id]').forEach((row) => {
    row.addEventListener('click', () => {
      const lot = appState.investments.find((l) => l.id === row.dataset.lotId);
      if (lot) openInvestmentModal(lot);
    });
  });
}

/* =========================================================
   MODALES DE INVERSIONES (AGREGAR, PRECIO MANUAL, API EN VIVO)
   ========================================================= */
function openInvestmentModal(existingLot = null, prefill = null) {
  const isEdit = Boolean(existingLot);
  const src = existingLot || prefill || {};
  let assetType = src.assetType || 'accion';
  const activosPago = appState.accounts.filter((a) => a.type === 'activo' && a.id !== 'acc_inversiones');

  // El caché evita recalcular Cuentas T completas por cada cuenta de la lista "Cuenta origen"
  const renderForm = (vals = null) => withDerivedCache(() => renderFormUncached(vals));
  const renderFormUncached = (vals = null) => {
    const isFixed = assetType === 'renta_fija';
    const tickerVal = vals?.ticker ?? src.ticker ?? '';
    const nameVal = vals?.name ?? src.name ?? '';
    const currencyVal = vals?.currency ?? src.currency ?? (isFixed ? 'MXN' : 'USD');
    const qtyVal = vals?.quantity ?? (existingLot ? String(existingLot.quantity) : '1');
    const buyPriceVal = vals?.buyPrice ?? (src.buyPrice ? String(src.buyPrice) : '');
    const totalVal = vals?.totalInvested ?? (existingLot ? String(existingLot.totalInvested) : '');
    const annualRateVal = vals?.annualRate ?? (src.annualRate ? String(src.annualRate) : '10.5');
    const dateVal = vals?.date ?? existingLot?.date ?? getTodayISO();
    const notesVal = vals?.notes ?? existingLot?.notes ?? '';
    const currentFx = Number(appState.marketSettings?.usdMxn) || 20;
    const fxVal = vals?.fxRate || (Number(existingLot?.fxRate) > 0 ? String(existingLot.fxRate) : String(currentFx));
    const fxMissing = isEdit && existingLot?.currency === 'USD' && !(Number(existingLot?.fxRate) > 0);

    els.modalSheet.innerHTML = `
      <div class="sheet-handle"></div>
      <div class="sheet-header">
        <h2 class="sheet-title">${isEdit ? 'Editar inversión' : 'Nueva inversión'}</h2>
        <button class="sheet-close" id="close-modal" type="button" aria-label="Cerrar">✕</button>
      </div>

      ${!isEdit ? `
        <div class="form-label" style="margin-bottom:6px;">Accesos rápidos (toca para llenar)</div>
        <div class="preset-chips">
          ${POPULAR_ASSETS.map((p, idx) => `
            <button class="preset-chip" data-preset="${idx}" type="button">${escapeHTML(p.ticker)} · ${p.currency}</button>
          `).join('')}
        </div>
      ` : ''}

      <form id="inv-form">
        <div class="form-row">
          <div class="form-group">
            <label class="form-label" for="inv-type">Tipo de activo</label>
            <select id="inv-type" class="select">
              ${Object.entries(ASSET_TYPES).map(([k, meta]) => `
                <option value="${k}" ${assetType === k ? 'selected' : ''}>${meta.icon} ${meta.label}</option>
              `).join('')}
            </select>
          </div>
          <div class="form-group">
            <label class="form-label" for="inv-currency">Moneda</label>
            <select id="inv-currency" class="select">
              <option value="USD" ${currencyVal === 'USD' ? 'selected' : ''}>USD (Dólares)</option>
              <option value="MXN" ${currencyVal === 'MXN' ? 'selected' : ''}>MXN (Pesos)</option>
            </select>
          </div>
        </div>

        <div class="form-row">
          <div class="form-group">
            <label class="form-label" for="inv-ticker">Símbolo / Ticker</label>
            <input id="inv-ticker" class="input" type="text" placeholder="Ej. VOO, AAPL, CETES..." required value="${escapeHTML(tickerVal)}" />
          </div>
          <div class="form-group">
            <label class="form-label" for="inv-name">Empresa / Instrumento</label>
            <input id="inv-name" class="input" type="text" placeholder="Ej. Vanguard S&P 500" required value="${escapeHTML(nameVal)}" />
          </div>
        </div>

        ${isFixed ? `
          <div class="form-row">
            <div class="form-group">
              <label class="form-label" for="inv-total">Monto invertido</label>
              <input id="inv-total" class="input num" type="number" inputmode="decimal" step="0.01" min="0.01" placeholder="5000.00" required value="${escapeHTML(totalVal)}" />
            </div>
            <div class="form-group">
              <label class="form-label" for="inv-rate">Tasa anual (%)</label>
              <input id="inv-rate" class="input num" type="number" inputmode="decimal" step="0.01" min="0" placeholder="10.50" required value="${escapeHTML(annualRateVal)}" />
            </div>
          </div>
          <p style="font-size:11.5px; color:var(--text-secondary); margin:-4px 0 10px; line-height:1.45;">
            💡 ¿Es Mercado Pago, DiDi, Nu u otra app donde depositas y retiras cuando quieres?
            Usa <button id="inv-go-yield" class="link-btn" type="button" style="font-size:11.5px; padding:0;">🌱 Cuentas que rinden</button>:
            maneja un solo saldo, cambios de tasa y topes.
          </p>
        ` : `
          <div class="form-row">
            <div class="form-group">
              <label class="form-label" for="inv-qty">Cantidad (títulos / unidades)</label>
              <input id="inv-qty" class="input num" type="number" inputmode="decimal" step="any" min="0.000001" placeholder="1" required value="${escapeHTML(qtyVal)}" />
            </div>
            <div class="form-group">
              <label class="form-label" for="inv-buy-price">Precio de compra (c/u)</label>
              <input id="inv-buy-price" class="input num" type="number" inputmode="decimal" step="any" min="0.000001" placeholder="0.00" required value="${escapeHTML(buyPriceVal)}" />
            </div>
          </div>
          <div class="form-group">
            <label class="form-label" for="inv-total">Total invertido en esa moneda (calculado automáticamente)</label>
            <input id="inv-total" class="input num" type="number" inputmode="decimal" step="0.01" min="0.01" placeholder="Se calcula al llenar cantidad × precio" value="${escapeHTML(totalVal)}" />
          </div>
        `}

        <div class="form-row">
          <div class="form-group">
            <label class="form-label" for="inv-date">Fecha de compra</label>
            <input id="inv-date" class="input" type="date" required value="${escapeHTML(dateVal)}" />
          </div>
          <div class="form-group">
            <label class="form-label" for="inv-notes">Notas (opcional)</label>
            <input id="inv-notes" class="input" type="text" placeholder="Ej. GBM+, Kuspit, Nu..." value="${escapeHTML(notesVal)}" />
          </div>
        </div>

        <div id="inv-fx-wrap" class="form-group ${currencyVal === 'USD' ? '' : 'hidden'}">
          <label class="form-label" for="inv-fx">Tipo de cambio de compra (MXN por 1 USD)</label>
          <input id="inv-fx" class="input num" type="number" inputmode="decimal" step="0.0001" min="1" value="${escapeHTML(fxVal)}" />
          <small style="color:${fxMissing ? 'var(--red)' : 'var(--text-secondary)'}; font-size:11.5px;">
            ${fxMissing
              ? '⚠️ Esta compra no tenía tipo de cambio guardado. Captura el que pagaste para que tu ganancia en pesos sea real.'
              : 'El dólar al que pagaste. Se usa para tu costo real en pesos (no cambia aunque el dólar suba o baje).'}
          </small>
        </div>

        ${!isEdit && activosPago.length > 0 ? `
          <label class="checkbox-row">
            <input id="inv-sync-ledger" type="checkbox" checked />
            <span>
              <strong>Descontar automáticamente de mi cuenta</strong><br>
              <small style="color:var(--text-secondary);">Resta el monto de tu <strong>GBM+ (Disponible)</strong> o Banco y lo pasa a 📈 Inversiones.</small>
            </span>
          </label>
          <div id="inv-source-wrap">
            <div class="form-row">
              <div class="form-group">
                <label class="form-label" for="inv-source-acc">Cuenta origen</label>
                <select id="inv-source-acc" class="select">
                  ${[...activosPago].sort((a, b) => (a.id === 'acc_gbm_cash' ? -1 : b.id === 'acc_gbm_cash' ? 1 : 0)).map((a) => {
                    const bal = getAccountBalanceFromLedger(a.id, appState.transactions, appState.accounts);
                    return `<option value="${a.id}" ${a.id === 'acc_gbm_cash' ? 'selected' : ''}>${a.icon} ${escapeHTML(a.name)} (${formatCurrency(bal)})</option>`;
                  }).join('')}
                </select>
              </div>
              <div class="form-group">
                <label class="form-label" for="inv-buy-comm">Comisión compra (MXN)</label>
                <input id="inv-buy-comm" class="input num" type="number" inputmode="decimal" step="0.01" min="0" placeholder="0.00" value="0" />
              </div>
            </div>
          </div>
        ` : ''}

        <button class="btn btn-primary" type="submit">${isEdit ? 'Guardar cambios' : 'Guardar inversión'}</button>
        ${isEdit ? `
          <div class="btn-row">
            <button id="inv-delete" class="btn btn-danger" type="button">Eliminar compra</button>
          </div>
        ` : ''}
      </form>
    `;

    document.getElementById('close-modal').addEventListener('click', closeModal);
    document.getElementById('inv-go-yield')?.addEventListener('click', () => {
      closeModal();
      navigateToTab('rendimientos');
    });

    document.getElementById('inv-type')?.addEventListener('change', (e) => {
      assetType = e.target.value;
      renderForm({
        ticker: document.getElementById('inv-ticker')?.value || '',
        name: document.getElementById('inv-name')?.value || '',
        currency: assetType === 'renta_fija' ? 'MXN' : (document.getElementById('inv-currency')?.value || 'USD'),
        quantity: document.getElementById('inv-qty')?.value || '1',
        buyPrice: document.getElementById('inv-buy-price')?.value || '',
        totalInvested: document.getElementById('inv-total')?.value || '',
        annualRate: document.getElementById('inv-rate')?.value || '10.5',
        date: document.getElementById('inv-date')?.value || getTodayISO(),
        notes: document.getElementById('inv-notes')?.value || '',
        fxRate: document.getElementById('inv-fx')?.value || '',
      });
    });

    document.getElementById('inv-currency')?.addEventListener('change', (e) => {
      document.getElementById('inv-fx-wrap')?.classList.toggle('hidden', e.target.value !== 'USD');
    });

    els.modalSheet.querySelectorAll('[data-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const p = POPULAR_ASSETS[Number(btn.dataset.preset)];
        if (!p) return;
        assetType = p.assetType;
        const cachedQuote = appState.marketQuotes?.[p.ticker];
        renderForm({
          ticker: p.ticker,
          name: p.name,
          currency: p.currency,
          quantity: '1',
          buyPrice: cachedQuote?.price ? String(cachedQuote.price) : '',
          totalInvested: cachedQuote?.price ? String(round2(cachedQuote.price)) : '',
          annualRate: p.annualRate ? String(p.annualRate) : '10.5',
          date: document.getElementById('inv-date')?.value || getTodayISO(),
          notes: '',
        });
      });
    });

    // Auto-sync qty * buyPrice <-> totalInvested
    const qtyEl = document.getElementById('inv-qty');
    const priceEl = document.getElementById('inv-buy-price');
    const totalEl = document.getElementById('inv-total');

    const syncTotalFromQtyPrice = () => {
      const q = Number(qtyEl?.value) || 0;
      const p = Number(priceEl?.value) || 0;
      if (q > 0 && p > 0 && totalEl) {
        totalEl.value = String(round2(q * p));
      }
    };
    qtyEl?.addEventListener('input', syncTotalFromQtyPrice);
    priceEl?.addEventListener('input', syncTotalFromQtyPrice);
    totalEl?.addEventListener('input', () => {
      const t = Number(totalEl.value) || 0;
      const q = Number(qtyEl?.value) || 0;
      if (t > 0 && q > 0 && priceEl && !isFixed) {
        priceEl.value = String(round2(t / q));
      }
    });

    const syncCheck = document.getElementById('inv-sync-ledger');
    const sourceWrap = document.getElementById('inv-source-wrap');
    syncCheck?.addEventListener('change', () => {
      sourceWrap?.classList.toggle('hidden', !syncCheck.checked);
    });

    document.getElementById('inv-form').addEventListener('submit', (e) => {
      e.preventDefault();
      const ticker = normalizeTicker(document.getElementById('inv-ticker').value);
      const name = document.getElementById('inv-name').value.trim() || ticker;
      const currency = document.getElementById('inv-currency').value;
      const date = document.getElementById('inv-date').value || getTodayISO();
      const notes = document.getElementById('inv-notes').value.trim();

      let quantity = 1;
      let buyPrice = 0;
      let totalInvested = 0;
      let annualRate = 0;

      if (isFixed) {
        totalInvested = round2(Number(document.getElementById('inv-total').value) || 0);
        annualRate = Number(document.getElementById('inv-rate').value) || 0;
        quantity = 1;
        buyPrice = totalInvested;
      } else {
        quantity = Number(document.getElementById('inv-qty').value) || 0;
        buyPrice = Number(document.getElementById('inv-buy-price').value) || 0;
        const manualTotal = Number(document.getElementById('inv-total').value) || 0;
        totalInvested = manualTotal > 0 ? round2(manualTotal) : round2(quantity * buyPrice);
      }

      if (!ticker || totalInvested <= 0 || quantity <= 0) {
        showToast('Revisa el símbolo y el monto invertido');
        return;
      }

      const fxInput = Number(document.getElementById('inv-fx')?.value) || 0;
      const fxRate = currency === 'USD'
        ? (fxInput > 1 ? Math.round(fxInput * 10000) / 10000 : (Number(appState.marketSettings?.usdMxn) || 20))
        : null;
      const syncLedger = !isEdit && Boolean(syncCheck?.checked);
      const buyCommMXN = syncLedger
        ? round2(Math.max(0, Number(document.getElementById('inv-buy-comm')?.value) || 0))
        : round2(Number(existingLot?.buyCommissionMXN) || 0);

      const payload = {
        id: existingLot?.id || `inv_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        ticker,
        name,
        assetType,
        currency,
        quantity: roundQty(quantity),
        buyPrice,
        totalInvested,
        annualRate,
        fxRate,
        buyCommissionMXN: buyCommMXN,
        ledgerTxId: existingLot?.ledgerTxId || null,
        ledgerSourceAccountId: existingLot?.ledgerSourceAccountId || null,
        currentPrice: existingLot?.currentPrice ?? null,
        date,
        notes,
        createdAt: existingLot?.createdAt || Date.now(),
      };

      let editLedgerMsg = '';
      if (isEdit) {
        const idx = appState.investments.findIndex((l) => l.id === existingLot.id);
        if (idx >= 0) appState.investments[idx] = payload;
        // Mantener Cuentas T al día con la compra editada (solo si estaba registrada en el libro)
        const sync = syncLotLedgerOnEdit(appState, existingLot, payload, Number(appState.marketSettings?.usdMxn) || 20);
        if (sync.action !== 'none' && Math.abs(sync.deltaMXN) >= 0.01) {
          const sign = sync.deltaMXN > 0 ? '+' : '';
          editLedgerMsg = sync.action === 'updated'
            ? ` · asiento ajustado (${sign}${formatCurrency(sync.deltaMXN)})`
            : ` · asiento de ajuste creado (${sign}${formatCurrency(sync.deltaMXN)})`;
        } else if (sync.action === 'updated') {
          editLedgerMsg = ' · asiento sincronizado';
        }
      } else {
        appState.investments.push(payload);

        // Registrar compra descontando de GBM+ (Disponible) o cuenta elegida en Cuentas T.
        // La comisión de compra forma parte del costo de adquisición (se suma a 104 Inversiones),
        // así el costo del portafolio y el saldo contable coinciden y el ISR se calcula sobre la ganancia real.
        if (syncLedger) {
          const sourceAccId = document.getElementById('inv-source-acc')?.value || 'acc_gbm_cash';
          const amountMXN = currency === 'USD' ? round2(totalInvested * fxRate) : totalInvested;
          const totalOutMXN = round2(amountMXN + buyCommMXN);
          const txId = `tx_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
          payload.ledgerTxId = txId;
          payload.ledgerSourceAccountId = sourceAccId;

          const lines = [
            { accountId: 'acc_inversiones', side: 'debit', amount: totalOutMXN },
            { accountId: sourceAccId, side: 'credit', amount: totalOutMXN },
          ];

          appState.transactions.push({
            id: txId,
            kind: 'transferencia',
            date,
            amount: totalOutMXN,
            concept: `Compra ${ticker} (${name})`,
            primaryAccountId: sourceAccId,
            secondaryAccountId: 'acc_inversiones',
            debitAccountId: 'acc_inversiones',
            creditAccountId: sourceAccId,
            lines,
            reviewStatus: 'pending',
            notes: [
              currency === 'USD' ? `${formatMoneyByCurrency(totalInvested, 'USD')} @ $${fxRate.toFixed(4)}` : '',
              buyCommMXN > 0 ? `Comisión (incluida en costo): ${formatCurrency(buyCommMXN)}` : '',
              notes,
            ].filter(Boolean).join(' · '),
            createdAt: Date.now(),
          });
        }
      }

      closeModal();
      persistAndRender(isEdit ? `Inversión actualizada${editLedgerMsg}` : `${ticker} agregado al portafolio`);
    });

    document.getElementById('inv-delete')?.addEventListener('click', () => {
      if (!confirm('¿Eliminar esta compra de tu portafolio?')) return;

      let ledgerMsg = '';
      if (existingLot.ledgerTxId) {
        const usdMxn = Number(appState.marketSettings?.usdMxn) || 20;
        const liveTx = findLotLedgerTx(appState, existingLot);
        const srcId = liveTx?.lines?.find((l) => l.side === 'credit')?.accountId || existingLot.ledgerSourceAccountId || 'acc_gbm_cash';
        const srcName = getAccount(srcId)?.name || 'tu cuenta';
        const undo = confirm(
          `Esta compra también está en tus Cuentas T.\n\n` +
          `Aceptar: quitarla también de Cuentas T (el dinero regresa a "${srcName}").\n` +
          `Cancelar: borrarla solo del portafolio y dejar Cuentas T como están.`
        );
        if (undo) {
          const res = removeLotFromLedger(appState, existingLot, usdMxn);
          if (res.action === 'deleted') ledgerMsg = ` · asiento eliminado (${formatCurrency(res.amountMXN)} regresan a ${srcName})`;
          else if (res.action === 'reversed') ledgerMsg = ` · reversa registrada (${formatCurrency(res.amountMXN)} regresan a ${srcName})`;
        }
      }

      appState.investments = appState.investments.filter((l) => l.id !== existingLot.id);
      closeModal();
      persistAndRender(`Compra eliminada${ledgerMsg}`);
    });
  };

  openModal();
  renderForm();
}

function openGbmCashModal(initialMode = 'fondear') {
  let mode = initialMode; // 'fondear' | 'inicial' | 'retirar'
  const otherActivos = appState.accounts.filter((a) => a.type === 'activo' && a.id !== 'acc_gbm_cash' && a.id !== 'acc_inversiones');

  const draw = () => withDerivedCache(drawUncached);
  const drawUncached = () => {
    const gbmBal = getGbmAvailableBalance(appState.transactions, appState.accounts);
    const defaultBankId = otherActivos.find((a) => a.id === 'acc_banco')?.id || otherActivos[0]?.id || '';

    els.modalSheet.innerHTML = `
      <div class="sheet-handle"></div>
      <div class="sheet-header">
        <h2 class="sheet-title">💼 Efectivo en GBM+</h2>
        <button class="sheet-close" id="close-modal" type="button">✕</button>
      </div>

      <div class="segmented" style="margin-bottom:14px;">
        <button class="seg-btn ${mode === 'fondear' ? 'active' : ''}" data-gbmmode="fondear" type="button">Fondear</button>
        <button class="seg-btn ${mode === 'inicial' ? 'active' : ''}" data-gbmmode="inicial" type="button">Saldo inicial</button>
        <button class="seg-btn ${mode === 'retirar' ? 'active' : ''}" data-gbmmode="retirar" type="button">Retirar</button>
      </div>

      <div style="font-size:12.5px; color:var(--text-secondary); margin-bottom:12px;">
        Disponible actual en GBM+: <strong class="num text-accent">${formatCurrency(gbmBal)}</strong>
      </div>

      <form id="gbm-cash-form">
        <div class="form-group">
          <label class="form-label" for="gbm-amt">Monto ($ MXN)</label>
          <input id="gbm-amt" class="input amount-input num" type="number" inputmode="decimal" step="0.01" min="0.01" required placeholder="${mode === 'inicial' ? '736.98' : '500.00'}" />
        </div>

        ${mode !== 'inicial' ? `
          <div class="form-group">
            <label class="form-label" for="gbm-other-acc">${mode === 'fondear' ? 'Sale de (tu tarjeta de débito / banco)' : 'Entra a (tu tarjeta de débito / banco)'}</label>
            <select id="gbm-other-acc" class="select">
              ${otherActivos.map((a) => {
                const bal = getAccountBalanceFromLedger(a.id, appState.transactions, appState.accounts);
                return `<option value="${a.id}" ${a.id === defaultBankId ? 'selected' : ''}>${a.icon} ${escapeHTML(a.name)} (${formatCurrency(bal)})</option>`;
              }).join('')}
            </select>
          </div>
        ` : `
          <p style="font-size:12px; color:var(--text-secondary); margin:0 0 12px;">
            Usa <strong>Saldo inicial</strong> para registrar el dinero que ya tenías disponible en GBM+ (por ejemplo $736.98) sin descontarlo de tu tarjeta de débito actual.
          </p>
        `}

        <div class="form-group">
          <label class="form-label" for="gbm-date">Fecha</label>
          <input id="gbm-date" class="input" type="date" required value="${getTodayISO()}" />
        </div>

        <button class="btn btn-primary" type="submit">
          ${mode === 'fondear' ? '💸 Transferir a GBM+' : mode === 'retirar' ? '🏦 Retirar a Banco / Débito' : '★ Registrar saldo inicial GBM+'}
        </button>
      </form>
    `;

    document.getElementById('close-modal').addEventListener('click', closeModal);
    els.modalSheet.querySelectorAll('[data-gbmmode]').forEach((b) => {
      b.addEventListener('click', () => {
        mode = b.dataset.gbmmode;
        draw();
      });
    });

    document.getElementById('gbm-cash-form').addEventListener('submit', (e) => {
      e.preventDefault();
      const amount = round2(Number(document.getElementById('gbm-amt').value) || 0);
      const date = document.getElementById('gbm-date').value || getTodayISO();
      if (amount <= 0) return;

      let tx;
      if (mode === 'inicial') {
        tx = {
          id: `tx_gbm_${Date.now()}`,
          kind: 'saldo_inicial',
          date,
          amount,
          concept: 'Saldo inicial disponible en GBM+',
          primaryAccountId: 'acc_gbm_cash',
          secondaryAccountId: 'acc_capital',
          debitAccountId: 'acc_gbm_cash',
          creditAccountId: 'acc_capital',
          lines: [
            { accountId: 'acc_gbm_cash', side: 'debit', amount },
            { accountId: 'acc_capital', side: 'credit', amount },
          ],
          reviewStatus: 'pending',
          notes: 'Poder de compra inicial en GBM+',
          createdAt: Date.now(),
        };
      } else if (mode === 'fondear') {
        const fromId = document.getElementById('gbm-other-acc').value;
        tx = {
          id: `tx_gbm_${Date.now()}`,
          kind: 'transferencia',
          date,
          amount,
          concept: 'Transferencia a GBM+ (Poder de compra)',
          primaryAccountId: fromId,
          secondaryAccountId: 'acc_gbm_cash',
          debitAccountId: 'acc_gbm_cash',
          creditAccountId: fromId,
          lines: [
            { accountId: 'acc_gbm_cash', side: 'debit', amount },
            { accountId: fromId, side: 'credit', amount },
          ],
          reviewStatus: 'pending',
          notes: 'Fondeo para comprar acciones/ETFs',
          createdAt: Date.now(),
        };
      } else {
        const toId = document.getElementById('gbm-other-acc').value;
        tx = {
          id: `tx_gbm_${Date.now()}`,
          kind: 'transferencia',
          date,
          amount,
          concept: 'Retiro de GBM+ a Banco / Débito',
          primaryAccountId: 'acc_gbm_cash',
          secondaryAccountId: toId,
          debitAccountId: toId,
          creditAccountId: 'acc_gbm_cash',
          lines: [
            { accountId: toId, side: 'debit', amount },
            { accountId: 'acc_gbm_cash', side: 'credit', amount },
          ],
          reviewStatus: 'pending',
          notes: 'Retiro desde cuenta GBM+',
          createdAt: Date.now(),
        };
      }

      appState.transactions.push(tx);
      closeModal();
      persistAndRender(
        mode === 'fondear'
          ? `+${formatCurrency(amount)} transferidos a GBM+`
          : mode === 'retirar'
            ? `${formatCurrency(amount)} retirados a tu cuenta`
            : `Saldo inicial de ${formatCurrency(amount)} registrado en GBM+`
      );
    });
  };

  openModal();
  draw();
}

function openSellInvestmentModal(holding) {
  const destActivos = appState.accounts
    .filter((a) => a.type === 'activo' && a.id !== 'acc_inversiones')
    .sort((a, b) => (a.id === 'acc_gbm_cash' ? -1 : b.id === 'acc_gbm_cash' ? 1 : a.id === 'acc_banco' ? -1 : 0));

  const defaultGross = holding.currentValueMXN;
  const estProfit = Math.max(0, round2(defaultGross - holding.totalInvestedMXN));
  const defaultTax = round2(estProfit * 0.10); // 10% ISR bolsa MX sugerido sobre ganancia

  openModal();
  els.modalSheet.innerHTML = `
    <div class="sheet-handle"></div>
    <div class="sheet-header">
      <h2 class="sheet-title">💸 Vender ${escapeHTML(holding.ticker)}</h2>
      <button class="sheet-close" id="close-modal" type="button">✕</button>
    </div>

    <div style="font-size:12.5px; color:var(--text-secondary); margin:0 0 12px;">
      ${escapeHTML(holding.name)} · Disponible: <strong class="num">${holding.totalQuantity}</strong> · Invertido: <strong class="num">${formatCurrency(holding.totalInvestedMXN)}</strong>
    </div>

    <form id="sell-inv-form">
      <div class="form-row">
        <div class="form-group">
          <label class="form-label" for="sell-qty">Cantidad a vender</label>
          <input id="sell-qty" class="input num" type="number" inputmode="decimal" step="any" min="0.000001" max="${holding.totalQuantity}" required value="${holding.totalQuantity}" />
        </div>
        <div class="form-group">
          <label class="form-label" for="sell-gross">Venta bruta total (MXN)</label>
          <input id="sell-gross" class="input num" type="number" inputmode="decimal" step="0.01" min="0.01" required value="${defaultGross}" />
        </div>
      </div>

      <div class="form-row">
        <div class="form-group">
          <label class="form-label" for="sell-tax">Impuestos / ISR (MXN)</label>
          <input id="sell-tax" class="input num" type="number" inputmode="decimal" step="0.01" min="0" value="${defaultTax}" />
        </div>
        <div class="form-group">
          <label class="form-label" for="sell-comm">Comisión broker (MXN)</label>
          <input id="sell-comm" class="input num" type="number" inputmode="decimal" step="0.01" min="0" value="0" />
        </div>
      </div>

      <div style="display:flex; gap:8px; margin:-4px 0 12px; flex-wrap:wrap;">
        <button id="btn-calc-isr10" class="preset-chip" type="button">Calcular 10% ISR</button>
        <button id="btn-calc-gbmfee" class="preset-chip" type="button">Comisión GBM (0.29%)</button>
        <button id="btn-zero-tax" class="preset-chip" type="button">Sin impuestos ($0)</button>
      </div>

      <div class="form-row">
        <div class="form-group">
          <label class="form-label" for="sell-dest">¿A dónde entra el dinero neto?</label>
          <select id="sell-dest" class="select">
            ${destActivos.map((a) => `<option value="${a.id}" ${a.id === 'acc_gbm_cash' ? 'selected' : ''}>${a.icon} ${escapeHTML(a.name)}</option>`).join('')}
          </select>
        </div>
        <div class="form-group">
          <label class="form-label" for="sell-date">Fecha de venta</label>
          <input id="sell-date" class="input" type="date" required value="${getTodayISO()}" />
        </div>
      </div>

      <div id="sell-preview-box" class="asiento-preview"></div>

      <label class="checkbox-row">
        <input id="sell-sync-ledger" type="checkbox" checked />
        <span>
          <strong>Sumar neto al Patrimonio Neto y Cuentas T</strong><br>
          <small style="color:var(--text-secondary);">Registra la ganancia/pérdida real, los impuestos pagados y deposita el dinero neto en la cuenta elegida.</small>
        </span>
      </label>

      <div class="form-group">
        <label class="form-label" for="sell-notes">Notas (opcional)</label>
        <input id="sell-notes" class="input" type="text" placeholder="Ej. Venta en GBM+..." />
      </div>

      <button class="btn btn-primary" type="submit">Confirmar venta</button>
    </form>
  `;

  const qtyInput = document.getElementById('sell-qty');
  const grossInput = document.getElementById('sell-gross');
  const taxInput = document.getElementById('sell-tax');
  const commInput = document.getElementById('sell-comm');
  const previewBox = document.getElementById('sell-preview-box');

  const estimateCostForQty = (q) => {
    if (!(q > 0)) return 0;
    const qty = Math.min(q, holding.totalQuantity);
    return consumeLotsFIFO(appState.investments, holding.key, qty, Number(appState.marketSettings?.usdMxn) || 20).costBasisMXN;
  };

  const updateSellPreview = () => {
    const q = Number(qtyInput.value) || 0;
    const gross = round2(Number(grossInput.value) || 0);
    const tax = round2(Math.max(0, Number(taxInput.value) || 0));
    const comm = round2(Math.max(0, Number(commInput.value) || 0));
    const cost = estimateCostForQty(q);
    const netCash = round2(gross - tax - comm);
    const netGain = round2(netCash - cost);
    const isGain = netGain >= 0;

    previewBox.innerHTML = `
      <div class="asiento-preview-title">Resumen real después de impuestos</div>
      <div class="asiento-grid">
        <div class="asiento-side">
          <small>Recibes neto</small>
          <strong class="num text-accent">${formatCurrency(netCash)}</strong>
          <span>Bruto ${formatCurrency(gross)} − Imp/Com ${formatCurrency(tax + comm)}</span>
        </div>
        <div class="asiento-side">
          <small>${isGain ? 'Ganancia neta' : 'Pérdida neta'}</small>
          <strong class="num ${isGain ? 'text-green' : 'text-red'}">${isGain ? '+' : ''}${formatCurrency(netGain)}</strong>
          <span>Costo invertido: ${formatCurrency(cost)}</span>
        </div>
      </div>
    `;
  };

  document.getElementById('close-modal').addEventListener('click', closeModal);

  qtyInput.addEventListener('input', () => {
    const q = Number(qtyInput.value) || 0;
    if (holding.totalQuantity > 0 && q > 0) {
      grossInput.value = String(round2((holding.currentValueMXN / holding.totalQuantity) * q));
    }
    updateSellPreview();
  });
  grossInput.addEventListener('input', updateSellPreview);
  taxInput.addEventListener('input', updateSellPreview);
  commInput.addEventListener('input', updateSellPreview);

  document.getElementById('btn-calc-isr10').addEventListener('click', () => {
    const q = Number(qtyInput.value) || 0;
    const gross = Number(grossInput.value) || 0;
    const comm = Number(commInput.value) || 0;
    const cost = estimateCostForQty(q);
    const taxable = Math.max(0, gross - cost - comm);
    taxInput.value = String(round2(taxable * 0.10));
    updateSellPreview();
  });

  document.getElementById('btn-calc-gbmfee').addEventListener('click', () => {
    const gross = Number(grossInput.value) || 0;
    commInput.value = String(round2(gross * 0.0029)); // 0.25% + 16% IVA = 0.29%
    updateSellPreview();
  });

  document.getElementById('btn-zero-tax').addEventListener('click', () => {
    taxInput.value = '0';
    updateSellPreview();
  });

  document.getElementById('sell-inv-form').addEventListener('submit', (e) => {
    e.preventDefault();
    try {
      const { saleRecord } = executeInvestmentSale(appState, {
        holdingKey: holding.key,
        quantityToSell: Number(qtyInput.value),
        grossProceedsMXN: Number(grossInput.value),
        commissionMXN: Number(commInput.value) || 0,
        taxMXN: Number(taxInput.value) || 0,
        destinationAccountId: document.getElementById('sell-dest').value,
        date: document.getElementById('sell-date').value || getTodayISO(),
        notes: document.getElementById('sell-notes').value.trim(),
        recordInLedger: document.getElementById('sell-sync-ledger').checked,
      });
      closeModal();
      const sign = saleRecord.netGainLossMXN >= 0 ? '+' : '';
      persistAndRender(`Venta registrada: ${formatCurrency(saleRecord.netProceedsMXN)} netos (${sign}${formatCurrency(saleRecord.netGainLossMXN)})`);
    } catch (err) {
      showToast(err.message || 'No se pudo registrar la venta');
    }
  });

  updateSellPreview();
}

function openQuickPriceModal(holding) {
  const isFixed = holding.assetType === 'renta_fija';
  openModal();
  els.modalSheet.innerHTML = `
    <div class="sheet-handle"></div>
    <div class="sheet-header">
      <h2 class="sheet-title">${isFixed ? `Tasa anual · ${escapeHTML(holding.ticker)}` : `Precio actual · ${escapeHTML(holding.ticker)}`}</h2>
      <button class="sheet-close" id="close-modal" type="button" aria-label="Cerrar">✕</button>
    </div>
    <p style="font-size:13px; color:var(--text-secondary); margin:0 0 12px;">
      ${escapeHTML(holding.name)} (${holding.currency})
    </p>
    <form id="quick-price-form">
      <div class="form-group">
        <label class="form-label" for="qp-value">${isFixed ? 'Nueva tasa anual (%)' : `Precio actual por unidad (${holding.currency})`}</label>
        <input id="qp-value" class="input amount-input num" type="number" inputmode="decimal" step="any" min="0.000001" required value="${isFixed ? (holding.annualRate || '') : (holding.currentPriceNative || '')}" />
      </div>
      <button class="btn btn-primary" type="submit">Actualizar</button>
    </form>
  `;

  document.getElementById('close-modal').addEventListener('click', closeModal);
  document.getElementById('quick-price-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const val = Number(document.getElementById('qp-value').value);
    if (!Number.isFinite(val) || val < 0) return;

    if (isFixed) {
      appState.investments.forEach((lot) => {
        if (normalizeTicker(lot.ticker) === holding.ticker && lot.assetType === 'renta_fija') {
          lot.annualRate = val;
        }
      });
    } else {
      appState.marketQuotes[holding.ticker] = {
        price: val,
        changePct: null,
        currency: holding.currency,
        source: 'manual',
        provider: 'Manual',
        updatedAt: Date.now(),
      };
      appState.investments.forEach((lot) => {
        if (normalizeTicker(lot.ticker) === holding.ticker) {
          lot.currentPrice = val;
        }
      });
    }

    closeModal();
    recordPortfolioSnapshot(appState);
    saveState(appState);
    const hits = checkAndNotifyPriceAlerts(true);
    render();
    if (hits.length === 0) showToast(`${holding.ticker} actualizado`);
  });

  setTimeout(() => document.getElementById('qp-value')?.focus(), 120);
}

function openPriceAlertModal(existingAlert = null, prefillHolding = null) {
  const isEdit = Boolean(existingAlert);
  const portfolio = computePortfolioSummary(appState.investments, appState.marketQuotes, appState.marketSettings);
  const holdings = portfolio.holdings.filter((h) => h.assetType !== 'renta_fija');

  let condition = existingAlert?.condition || 'above';
  let tickerVal = existingAlert?.ticker || prefillHolding?.ticker || holdings[0]?.ticker || '';
  let currencyVal = existingAlert?.currency || prefillHolding?.currency || holdings[0]?.currency || 'MXN';
  let targetVal = existingAlert
    ? String(existingAlert.targetValue)
    : prefillHolding?.currentPriceNative
      ? String(round2(prefillHolding.currentPriceNative * 1.05))
      : '';
  let notesVal = existingAlert?.notes || '';

  const draw = () => {
    const isPct = condition === 'pct_move';
    const matchingHolding = holdings.find((h) => h.ticker === normalizeTicker(tickerVal));
    const currentHint = matchingHolding
      ? `Precio actual de ${matchingHolding.ticker}: ${formatMoneyByCurrency(matchingHolding.currentPriceNative, matchingHolding.currency)}`
      : '';

    els.modalSheet.innerHTML = `
      <div class="sheet-handle"></div>
      <div class="sheet-header">
        <h2 class="sheet-title">${isEdit ? 'Editar alerta de precio' : '🔔 Nueva alerta de precio'}</h2>
        <button class="sheet-close" id="close-modal" type="button">✕</button>
      </div>

      ${!isEdit && holdings.length > 0 ? `
        <div class="form-label" style="margin-bottom:6px;">Tus acciones / ETFs</div>
        <div class="preset-chips">
          ${holdings.map((h) => `
            <button class="preset-chip" data-pa-pick="${escapeHTML(h.ticker)}" data-pa-curr="${h.currency}" data-pa-price="${h.currentPriceNative}" type="button">
              ${escapeHTML(h.ticker)} · ${formatMoneyByCurrency(h.currentPriceNative, h.currency)}
            </button>
          `).join('')}
        </div>
      ` : ''}

      <form id="price-alert-form">
        <div class="form-row">
          <div class="form-group">
            <label class="form-label" for="pa-ticker">Símbolo / Ticker</label>
            <input id="pa-ticker" class="input" type="text" required placeholder="Ej. TTWO, VOO, AAPL" value="${escapeHTML(tickerVal)}" />
          </div>
          <div class="form-group ${isPct ? 'hidden' : ''}">
            <label class="form-label" for="pa-currency">Moneda del objetivo</label>
            <select id="pa-currency" class="select">
              <option value="MXN" ${currencyVal === 'MXN' ? 'selected' : ''}>MXN (Pesos)</option>
              <option value="USD" ${currencyVal === 'USD' ? 'selected' : ''}>USD (Dólares)</option>
            </select>
          </div>
        </div>

        <div class="form-group">
          <label class="form-label" for="pa-condition">Avísame cuando...</label>
          <select id="pa-condition" class="select">
            <option value="above" ${condition === 'above' ? 'selected' : ''}>📈 Suba a o por encima de un precio</option>
            <option value="below" ${condition === 'below' ? 'selected' : ''}>📉 Baje a o por debajo de un precio</option>
            <option value="pct_move" ${condition === 'pct_move' ? 'selected' : ''}>⚡ Suba o baje fuerte hoy (±%)</option>
          </select>
        </div>

        <div class="form-group">
          <label class="form-label" for="pa-target">${isPct ? 'Cambio diario mínimo (±%)' : `Precio objetivo (${currencyVal})`}</label>
          <input id="pa-target" class="input amount-input num" type="number" inputmode="decimal" step="any" min="0.01" required placeholder="${isPct ? '3' : '4500.00'}" value="${escapeHTML(targetVal)}" />
          ${currentHint ? `<div style="font-size:11.5px; color:var(--text-secondary); margin-top:4px;">${escapeHTML(currentHint)}</div>` : ''}
        </div>

        <div class="form-group">
          <label class="form-label" for="pa-notes">Nota (opcional)</label>
          <input id="pa-notes" class="input" type="text" placeholder="Ej. Punto para vender o comprar más..." value="${escapeHTML(notesVal)}" />
        </div>

        <p style="font-size:11.5px; color:var(--text-secondary); margin:0 0 12px; line-height:1.4;">
          💡 Como BalanceT es 100% local (sin servidor externo), tus alertas se revisan automáticamente al abrir la app, entrar a Inversiones o tocar <strong>🔄 Precios</strong>.
        </p>

        <div class="btn-row">
          ${isEdit ? `<button id="btn-pa-del" class="btn btn-danger" type="button">Eliminar</button>` : ''}
          <button class="btn btn-primary" style="flex:1" type="submit">${isEdit ? 'Guardar alerta' : 'Crear alerta'}</button>
        </div>
      </form>
    `;

    const captureDraft = () => {
      tickerVal = document.getElementById('pa-ticker')?.value || '';
      currencyVal = document.getElementById('pa-currency')?.value || currencyVal;
      targetVal = document.getElementById('pa-target')?.value || '';
      notesVal = document.getElementById('pa-notes')?.value || '';
    };

    document.getElementById('close-modal').addEventListener('click', closeModal);

    els.modalSheet.querySelectorAll('[data-pa-pick]').forEach((chip) => {
      chip.addEventListener('click', () => {
        tickerVal = chip.dataset.paPick;
        currencyVal = chip.dataset.paCurr || 'MXN';
        const px = Number(chip.dataset.paPrice) || 0;
        if (condition === 'pct_move') targetVal = '3';
        else if (px > 0) targetVal = String(round2(condition === 'below' ? px * 0.95 : px * 1.05));
        draw();
      });
    });

    document.getElementById('pa-condition').addEventListener('change', (e) => {
      captureDraft();
      condition = e.target.value;
      if (condition === 'pct_move' && (!targetVal || Number(targetVal) > 50)) {
        targetVal = '3';
      }
      draw();
    });

    document.getElementById('pa-currency')?.addEventListener('change', (e) => {
      captureDraft();
      currencyVal = e.target.value;
      draw();
    });

    document.getElementById('btn-pa-del')?.addEventListener('click', () => {
      appState.priceAlerts = (appState.priceAlerts || []).filter((x) => x.id !== existingAlert.id);
      closeModal();
      persistAndRender('Alerta eliminada');
    });

    document.getElementById('price-alert-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      captureDraft();
      const ticker = normalizeTicker(tickerVal);
      const targetValue = round2(Number(targetVal) || 0);
      if (!ticker || targetValue <= 0) {
        showToast('Ingresa un símbolo y un valor objetivo válido');
        return;
      }

      if (!Array.isArray(appState.priceAlerts)) appState.priceAlerts = [];
      const payload = {
        id: existingAlert?.id || `pa_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        ticker,
        currency: currencyVal === 'USD' ? 'USD' : 'MXN',
        condition,
        targetValue,
        notes: notesVal.trim(),
        enabled: existingAlert ? existingAlert.enabled !== false : true,
        dismissed: false,
        lastTriggeredAt: null,
        createdAt: existingAlert?.createdAt || Date.now(),
      };

      if (isEdit) {
        const idx = appState.priceAlerts.findIndex((x) => x.id === existingAlert.id);
        if (idx >= 0) appState.priceAlerts[idx] = payload;
      } else {
        appState.priceAlerts.push(payload);
      }

      if (typeof Notification !== 'undefined' && Notification.permission === 'default') {
        Notification.requestPermission().catch(() => {});
      }

      closeModal();
      saveState(appState);
      const hits = checkAndNotifyPriceAlerts(true);
      render();
      if (hits.length === 0) showToast(isEdit ? 'Alerta actualizada' : `🔔 Alerta creada para ${ticker}`);
    });
  };

  openModal();
  draw();
}

function openMarketApiModal() {
  const s = appState.marketSettings || {};
  openModal();
  els.modalSheet.innerHTML = `
    <div class="sheet-handle"></div>
    <div class="sheet-header">
      <h2 class="sheet-title">Cotizaciones en tiempo real</h2>
      <button class="sheet-close" id="close-modal" type="button" aria-label="Cerrar">✕</button>
    </div>

    <div class="ios-guide" style="margin-bottom:14px;">
      <strong>🟢 Ya viene conectado por defecto (sin API keys):</strong><br>
      • Si registras un activo en <strong>MXN</strong> → consulta directo <strong>Bolsa Mexicana / SIC</strong> (<code>.MX</code>, igual que GBM+ Trading México).<br>
      • Si registras un activo en <strong>USD</strong> → consulta directo <strong>NYSE / NASDAQ (EE. UU.)</strong> y convierte el total con el dólar spot (<code>MXN=X</code>).<br>
      • ₿ <strong>Cripto</strong> (Binance / CoinGecko) y 🏛️ <strong>CETES / SOFIPOs</strong> automáticos.<br><br>
      <strong>Respaldo opcional (solo si algún día quieres agregar claves extra):</strong><br>
      Finnhub o Twelve Data.
    </div>

    <form id="market-api-form">
      <div class="form-group">
        <label class="form-label" for="api-sic-proxy">🇲🇽 URL Proxy SIC México / BMV (Recomendado · Gratis)</label>
        <input id="api-sic-proxy" class="input" type="url" placeholder="https://tu-proxy.tu-usuario.workers.dev" autocomplete="off" value="${escapeHTML(s.sicProxyUrl || '')}" />
      </div>
      <div class="form-group">
        <label class="form-label" for="api-usdmxn">Tipo de cambio USD/MXN (respaldo offline)</label>
        <input id="api-usdmxn" class="input num" type="number" inputmode="decimal" step="0.01" min="1" required value="${Number(s.usdMxn || 20).toFixed(2)}" />
      </div>
      <div class="form-group">
        <label class="form-label" for="api-finnhub">API Key de Finnhub (respaldo EE. UU.)</label>
        <input id="api-finnhub" class="input" type="text" placeholder="Pega tu API key de finnhub.io" autocomplete="off" value="${escapeHTML(s.finnhubKey || '')}" />
      </div>
      <div class="form-group">
        <label class="form-label" for="api-twelvedata">API Key de Twelve Data (respaldo EE. UU.)</label>
        <input id="api-twelvedata" class="input" type="text" placeholder="Pega tu API key de twelvedata.com" autocomplete="off" value="${escapeHTML(s.twelveDataKey || '')}" />
      </div>
      <button class="btn btn-primary" type="submit">Guardar y actualizar precios</button>
    </form>
  `;

  document.getElementById('close-modal').addEventListener('click', closeModal);
  document.getElementById('market-api-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const usdMxn = Number(document.getElementById('api-usdmxn').value) || 20;
    const sicProxyUrl = document.getElementById('api-sic-proxy').value.trim().replace(/\/+$/, '');
    appState.marketSettings = {
      ...appState.marketSettings,
      usdMxn,
      sicProxyUrl,
      finnhubKey: document.getElementById('api-finnhub').value.trim(),
      twelveDataKey: document.getElementById('api-twelvedata').value.trim(),
    };
    saveState(appState);
    closeModal();
    await handleRefreshMarketQuotes();
  });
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
      <div style="display:flex; justify-content:space-between; align-items:center;">
        <div>
          <div style="font-size:13px; color:var(--text-secondary); font-weight:600;">Progreso de tareas</div>
          <div style="font-size:20px; font-weight:800; margin-top:2px;">${doneCount} de ${total} completadas</div>
        </div>
        <div class="num" style="font-size:22px; font-weight:800; color:var(--accent);">${pct}%</div>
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
      <div class="task-body" data-edit-task="${task.id}">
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
    el.addEventListener('click', () => {
      const task = appState.tasks.find((t) => t.id === el.dataset.editTask);
      if (task) openTaskModal(task);
    });
  });
}

/* =========================================================
   MODAL: NUEVO / EDITAR ASIENTO (SIMPLE + MULTI-CUENTA + PRESUPUESTO)
   ========================================================= */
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
        <div style="display:flex; align-items:center; gap:6px;">
          <button id="btn-modal-multi" class="pill ${isMulti ? 'active' : ''}" type="button" style="padding:4px 10px; font-size:11.5px;">
            ${isMulti ? '✓ Multi' : '🧩 Multi'}
          </button>
          <button class="sheet-close" id="close-modal" type="button" aria-label="Cerrar">✕</button>
        </div>
      </div>

      ${!isMulti ? `
        <div class="filter-scroll" style="margin-bottom: 12px;">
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
              <button id="tx-invert-btn" class="link-btn" type="button" style="font-size:12px;">⇄ Invertir Cargo y Abono</button>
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
          <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:6px;">
            <span class="form-label">Líneas multi-cuenta (Debe = Haber)</span>
            <button id="tx-add-mline" class="link-btn" type="button" style="font-size:12px;">+ Cuenta</button>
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
              <button class="mini-icon-btn danger" data-m-del="${idx}" type="button" ${multiLines.length <= 2 ? 'disabled style="opacity:0.35;"' : ''}>✕</button>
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
              <div style="display:flex; justify-content:space-between; font-weight:700;">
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

    document.getElementById('tx-amount')?.addEventListener('input', updatePreview);
    document.getElementById('tx-primary')?.addEventListener('change', updatePreview);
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
        renderModalContent({ ...d, primaryAccountId: '', secondaryAccountId: '' });
      });
    });

    document.getElementById('tx-form').addEventListener('submit', (e) => {
      e.preventDefault();
      const concept = document.getElementById('tx-concept').value.trim();
      const date = document.getElementById('tx-date').value || getTodayISO();
      const notes = document.getElementById('tx-notes').value.trim();
      let payload;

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

      closeModal();
      persistAndRender(isEdit ? 'Asiento actualizado' : 'Asiento registrado (Por revisar)');

      if (!isEdit) {
        const liabCredits = getLiabilityCreditsInTx(payload, appState.accounts);
        if (liabCredits.length > 0) {
          const first = liabCredits[0];
          openModal();
          els.modalSheet.innerHTML = `
            <div class="sheet-handle"></div>
            <div class="sheet-header">
              <h2 class="sheet-title">🔔 Abono a Pasivo</h2>
              <button class="sheet-close" id="close-modal" type="button">✕</button>
            </div>
            <p style="font-size:13.5px; color:var(--text-secondary); margin:0 0 14px;">
              Abonaste <strong class="num">${formatCurrency(first.amount)}</strong> a <strong>${escapeHTML(first.account.name)}</strong>. ¿Programar recordatorio de pago?
            </p>
            <div class="btn-row">
              <button id="skip-pa" class="btn btn-secondary" style="flex:1" type="button">Ahora no</button>
              <button id="go-pa" class="btn btn-primary" style="flex:1" type="button">🔔 Programar</button>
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
      if (!confirm('¿Eliminar este asiento? Se quitará también de tus Cuentas T.')) return;
      appState.transactions = appState.transactions.filter((t) => t.id !== existingTx.id);
      closeModal();
      persistAndRender('Asiento eliminado');
    });

    updatePreview();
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
      <button class="sheet-close" id="close-modal" type="button">✕</button>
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
      <button class="sheet-close" id="close-modal" type="button">✕</button>
    </div>
    <p style="font-size:13.5px; color:var(--text-secondary); margin:0 0 12px; line-height:1.45;">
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

    <div class="btn-row" style="flex-direction:column;">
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
      <button class="sheet-close" id="close-modal" type="button">✕</button>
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
      <div class="btn-row" style="margin-top:8px;">
        <button id="al-export-ics" class="btn btn-secondary btn-sm" style="flex:1" type="button">📅 Guardar y abrir en Calendario iPhone</button>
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
      <div class="settings-group-title" style="margin-top:12px;">Lenguaje de Cuentas T</div>
      <div class="segmented">
        <button class="seg-btn ${appState.simpleMode ? 'active' : ''}" data-set-simple="1" type="button">Simple (Entró / Salió)</button>
        <button class="seg-btn ${!appState.simpleMode ? 'active' : ''}" data-set-simple="0" type="button">Contable (Debe / Haber)</button>
      </div>
    </div>

    <div class="settings-group">
      <div class="settings-group-title">Base de datos local</div>
      <div class="card" style="background:var(--surface-2); padding:12px; margin-bottom:10px; font-size:12.5px; line-height:1.5;">
        <div style="display:flex; justify-content:space-between; align-items:center; gap:8px;">
          <strong>${isSqlite ? '🗄️ SQLite (WASM) + IndexedDB' : '💾 LocalStorage (respaldo)'}</strong>
          <span class="type-badge" style="color:${isSqlite ? '#16a34a' : '#d97706'}; background:${isSqlite ? 'rgba(22,163,74,0.14)' : 'rgba(217,119,6,0.15)'};">${dbSizeLabel}</span>
        </div>
        <div style="color:var(--text-secondary); margin-top:4px;">
          ${dbCountsText}<br>
          ${isSqlite ? 'Sin límite de 5 MB · 100% privado en tu dispositivo.' : 'Modo compatibilidad activo.'}
        </div>
      </div>
      ${isSqlite ? `
        <div class="btn-row">
          <button id="btn-export-sqlite" class="btn btn-primary btn-sm" style="flex:1" type="button">🗄️ Exportar .sqlite</button>
          <button id="btn-import-sqlite" class="btn btn-secondary btn-sm" style="flex:1" type="button">📥 Restaurar .sqlite</button>
        </div>
      ` : ''}
    </div>

    ${renderSecuritySettingsHTML(appState)}

    <div class="settings-group">
      <div class="settings-group-title">Portabilidad, respaldo y actualizaciones</div>
      <div class="btn-row">
        <button id="btn-export-json" class="btn ${isSqlite ? 'btn-secondary' : 'btn-primary'} btn-sm" style="flex:1" type="button">⬇ Respaldo JSON</button>
        <button id="btn-import-json" class="btn btn-secondary btn-sm" style="flex:1" type="button">⬆ Restaurar JSON</button>
      </div>
      <div class="btn-row" style="margin-top:8px;">
        <button id="btn-settings-ofx" class="btn btn-secondary btn-sm" style="flex:1" type="button">🏦 Exportar OFX</button>
        <button id="btn-settings-csv" class="btn btn-secondary btn-sm" style="flex:1" type="button">📄 Exportar CSV</button>
      </div>
      <div class="btn-row" style="margin-top:8px;">
        <button id="btn-check-update" class="btn btn-secondary btn-sm" style="flex:1" type="button">🔄 Buscar actualización de la app</button>
      </div>
    </div>

    <div class="settings-group">
      <div class="settings-group-title">Agregar cuenta propia para tus Cuentas T</div>
      <form id="new-account-form" style="background: var(--surface-2); padding: 12px; border-radius: 14px;">
        <div class="form-row">
          <div class="form-group" style="margin-bottom:8px;">
            <label class="form-label" for="acc-name">Nombre</label>
            <input id="acc-name" class="input" type="text" placeholder="Ej. Nu Débito, Gym..." required />
          </div>
          <div class="form-group" style="margin-bottom:8px;">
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
        <div class="form-row" style="align-items:end;">
          <div class="form-group" style="margin-bottom:0;">
            <label class="form-label" for="acc-icon">Emoji</label>
            <input id="acc-icon" class="input" type="text" value="🏷️" maxlength="4" />
          </div>
          <button class="btn btn-primary btn-sm" style="height:44px; width:100%;" type="submit">+ Crear cuenta</button>
        </div>
      </form>

      <div style="margin-top: 10px; max-height: 180px; overflow-y: auto;">
        ${appState.accounts.map((acc) => {
          const meta = ACCOUNT_TYPES[acc.type] || ACCOUNT_TYPES.activo;
          return `
            <div class="account-manage-item">
              <div style="display:flex; align-items:center; gap:8px; min-width:0;">
                <span>${acc.icon}</span>
                <span style="font-size:13.5px; font-weight:600; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${escapeHTML(acc.name)}</span>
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

    <div class="settings-group" style="margin-bottom:0;">
      <div class="settings-group-title">Pruebas y reinicio</div>
      <div class="btn-row">
        <button id="btn-settings-demo" class="btn btn-secondary btn-sm" style="flex:1" type="button">Cargar ejemplo</button>
        <button id="btn-settings-reset" class="btn btn-danger btn-sm" style="flex:1" type="button">Borrar todo</button>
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
    const icon = document.getElementById('acc-icon').value.trim() || '🏷️';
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

function openModal() {
  els.modalBackdrop.classList.remove('hidden');
  document.body.style.overflow = 'hidden';
}

function closeModal() {
  els.modalBackdrop.classList.add('hidden');
  document.body.style.overflow = '';
}

init();
