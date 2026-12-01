import {
  ACCOUNT_TYPES,
  TRANSACTION_KINDS,
  resolveDoubleEntry,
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
  loadState,
  saveState,
  getInitialState,
  exportBackupJSON,
  parseBackupJSON,
} from './storage.js';
import {
  ASSET_TYPES,
  POPULAR_ASSETS,
  normalizeTicker,
  formatMoneyByCurrency,
  computePortfolioSummary,
  computeMonthlyInvestmentReport,
  refreshAllMarketData,
  fetchUsdMxnRate,
} from './investments.js';

const TASK_CATEGORIES = ['Escuela', 'Finanzas', 'Personal', 'Trabajo', 'Otro'];

const appState = loadState();

const ui = {
  tab: 'resumen', // 'resumen' | 'cuentas-t' | 'movimientos' | 'tareas'
  tFilterType: 'all', // 'all' | 'activo' | 'pasivo' | 'capital' | 'ingresos' | 'gastos'
  tMonthFilter: 'all', // 'all' | 'YYYY-MM'
  tViewMode: 'cards', // 'cards' | 'balanza'
  tShowEmpty: false,
  movKindFilter: 'all',
  movMonthFilter: 'all',
  movSearch: '',
  taskFilter: 'pendientes', // 'pendientes' | 'hoy' | 'vencidas' | 'todas' | 'completadas'
  taskCategory: 'all',
  reportWeekStart: getWeekStartISO(),
  invViewMode: 'portafolio', // 'portafolio' | 'reporte_mensual'
  invTypeFilter: 'all',
  invReportMonth: getCurrentMonthISO(),
  invRefreshing: false,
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
  drawerInvBadge: document.getElementById('drawer-inv-badge'),
  drawerTasksBadge: document.getElementById('drawer-tasks-badge'),
  tabItems: document.querySelectorAll('.tab-item'),
  tasksBadge: document.getElementById('tasks-badge'),
  modalBackdrop: document.getElementById('modal-backdrop'),
  modalSheet: document.getElementById('modal-sheet'),
  toast: document.getElementById('toast'),
  backupInput: document.getElementById('backup-file-input'),
};

let toastTimer = null;

/* =========================================================
   INIT & SERVICE WORKER
   ========================================================= */
function init() {
  applyTheme();
  bindGlobalEvents();
  registerServiceWorker();
  render();
}

function registerServiceWorker() {
  if ('serviceWorker' in navigator) {
    let refreshing = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (refreshing) return;
      refreshing = true;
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
  render();
  window.scrollTo({ top: 0, behavior: 'instant' });
  if (tab === 'inversiones') {
    maybeAutoRefreshFx();
  }
}

async function maybeAutoRefreshFx() {
  const last = appState.marketSettings?.usdMxnUpdatedAt || 0;
  const sixHours = 6 * 60 * 60 * 1000;
  if (Date.now() - last < sixHours) return;
  const fx = await fetchUsdMxnRate();
  if (fx && fx.rate > 0) {
    appState.marketSettings.usdMxn = fx.rate;
    appState.marketSettings.usdMxnUpdatedAt = Date.now();
    appState.marketSettings.usdMxnSource = fx.source;
    saveState(appState);
    if (ui.tab === 'inversiones') renderInversiones();
  }
}

function bindGlobalEvents() {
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

  els.fab.addEventListener('click', () => {
    if (ui.tab === 'tareas') {
      openTaskModal();
    } else if (ui.tab === 'inversiones') {
      openInvestmentModal();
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
      const restored = parseBackupJSON(text);
      Object.assign(appState, restored);
      applyTheme();
      closeModal();
      persistAndRender('Respaldo restaurado correctamente');
    } catch (err) {
      alert(err.message || 'No se pudo leer el archivo de respaldo.');
    }
  });
}

/* =========================================================
   MAIN RENDER ROUTER
   ========================================================= */
function render() {
  // Update active tab bar & side drawer
  els.tabItems.forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === ui.tab);
  });
  els.drawerItems.forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.drawerTab === ui.tab);
  });

  // Update pending tasks badge & investments badge
  const pendingCount = appState.tasks.filter((t) => !t.completed).length;
  if (pendingCount > 0) {
    const label = pendingCount > 99 ? '99+' : String(pendingCount);
    els.tasksBadge.textContent = label;
    els.tasksBadge.classList.remove('hidden');
    if (els.drawerTasksBadge) {
      els.drawerTasksBadge.textContent = label;
      els.drawerTasksBadge.classList.remove('hidden');
    }
  } else {
    els.tasksBadge.classList.add('hidden');
    els.drawerTasksBadge?.classList.add('hidden');
  }

  const invCount = appState.investments?.length || 0;
  if (els.drawerInvBadge) {
    if (invCount > 0) {
      els.drawerInvBadge.textContent = String(invCount);
      els.drawerInvBadge.classList.remove('hidden');
    } else {
      els.drawerInvBadge.classList.add('hidden');
    }
  }

  // Update header
  const titles = {
    resumen: ['Resumen', 'Tu balance y tareas de hoy'],
    inversiones: ['Inversiones', 'Portafolio, cotizaciones y reporte mensual'],
    'cuentas-t': ['Cuentas T', 'Esquemas de Mayor automáticos'],
    movimientos: ['Movimientos', 'Libro diario y registro rápido'],
    reporte: ['Reporte Semanal', 'Análisis automático de tus movimientos'],
    tareas: ['Tareas', 'Pendientes y recordatorios'],
  };
  const [title, subtitle] = titles[ui.tab] || titles.resumen;
  els.headerTitle.textContent = title;
  els.headerSubtitle.textContent = subtitle;

  // Render active view
  if (ui.tab === 'resumen') renderResumen();
  else if (ui.tab === 'inversiones') renderInversiones();
  else if (ui.tab === 'cuentas-t') renderCuentasT();
  else if (ui.tab === 'movimientos') renderMovimientos();
  else if (ui.tab === 'reporte') renderReporte();
  else if (ui.tab === 'tareas') renderTareas();
}

/* =========================================================
   VIEW 1: RESUMEN (DASHBOARD)
   ========================================================= */
function renderResumen() {
  const currentMonth = getCurrentMonthISO();
  const summary = computeDashboardSummary(appState.transactions, appState.accounts, currentMonth);
  const thisWeek = computeWeeklyReport(appState.transactions, appState.accounts, getWeekStartISO());
  const portfolio = computePortfolioSummary(appState.investments, appState.marketQuotes, appState.marketSettings);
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
    <section class="card hero-card">
      <div class="hero-label">Patrimonio Neto (Activos − Deudas)</div>
      <div class="hero-amount num">${formatCurrency(summary.netWorth)}</div>
      <div class="hero-grid">
        <div class="hero-mini">
          <span>Disponible (Activos)</span>
          <strong class="num">${formatCurrency(summary.totalAssets)}</strong>
        </div>
        <div class="hero-mini">
          <span>Deudas (Pasivos)</span>
          <strong class="num">${formatCurrency(summary.totalLiabilities)}</strong>
        </div>
      </div>
    </section>

    <section class="quick-actions">
      <button class="quick-btn" data-quick="gasto" type="button">
        <div class="quick-icon" style="background: var(--red-soft); color: var(--red);">↓</div>
        <span>Gasto</span>
      </button>
      <button class="quick-btn" data-quick="ingreso" type="button">
        <div class="quick-icon" style="background: var(--green-soft); color: var(--green);">↑</div>
        <span>Ingreso</span>
      </button>
      <button class="quick-btn" data-quick="transferencia" type="button">
        <div class="quick-icon" style="background: var(--accent-soft); color: var(--accent);">⇄</div>
        <span>Transferir</span>
      </button>
      <button class="quick-btn" data-quick="tarea" type="button">
        <div class="quick-icon" style="background: var(--purple-soft); color: var(--purple);">✓</div>
        <span>Tarea</span>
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
        <div class="report-banner-title">📈 Mis Inversiones</div>
        <div class="report-banner-sub">
          ${portfolio.holdings.length === 0
            ? 'Registra tus acciones, ETFs, CETES o cripto y sigue tus ganancias'
            : `Valor: ${formatCurrency(portfolio.totalCurrentValueMXN)} · ${portfolio.totalGainMXN >= 0 ? '+' : ''}${formatCurrency(portfolio.totalGainMXN)} (${portfolio.totalReturnPct >= 0 ? '+' : ''}${portfolio.totalReturnPct}%)`}
        </div>
      </div>
      <span style="font-size:18px; color:var(--green); font-weight:700;">→</span>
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

    <section>
      <div class="section-head">
        <h2 class="section-title">Últimos movimientos</h2>
        <button class="link-btn" id="go-movimientos" type="button">Ver historial →</button>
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

  // Bind dashboard events
  els.main.querySelectorAll('[data-quick]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const q = btn.dataset.quick;
      if (q === 'tarea') openTaskModal();
      else openTransactionModal(null, q);
    });
  });

  document.getElementById('go-cuentas-t')?.addEventListener('click', () => navigateToTab('cuentas-t'));
  document.getElementById('go-reporte-banner')?.addEventListener('click', () => navigateToTab('reporte'));
  document.getElementById('go-inv-banner')?.addEventListener('click', () => navigateToTab('inversiones'));
  document.getElementById('go-tareas')?.addEventListener('click', () => navigateToTab('tareas'));
  document.getElementById('go-movimientos')?.addEventListener('click', () => navigateToTab('movimientos'));
  document.getElementById('btn-first-tx')?.addEventListener('click', () => openTransactionModal(null, 'saldo_inicial'));
  document.getElementById('btn-load-demo')?.addEventListener('click', loadDemoData);

  bindTxRowEvents();
  bindTaskRowEvents();
}

/* =========================================================
   VIEW 2: CUENTAS T (ESQUEMAS DE MAYOR + BALANZA)
   ========================================================= */
function renderCuentasT() {
  const months = getAvailableMonths();
  const { tAccounts, totals } = buildTAccounts(appState.transactions, appState.accounts, ui.tMonthFilter);

  const filtered = tAccounts.filter((item) => {
    const hasActivity = item.debits.length > 0 || item.credits.length > 0;
    if (!ui.tShowEmpty && !hasActivity) return false;
    if (ui.tFilterType !== 'all' && item.account.type !== ui.tFilterType) return false;
    return true;
  });

  els.main.innerHTML = `
    <div class="balance-banner ${totals.isBalanced ? 'balanced' : ''}">
      <div>
        <div class="balance-banner-title">
          ${totals.isBalanced ? '✅ Partida doble cuadrada' : '⚠️ Revisar cuadre'}
        </div>
        <div style="color: var(--text-secondary); margin-top: 2px;">
          ${tAccounts.filter((t) => t.debits.length > 0 || t.credits.length > 0).length} cuentas activas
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
        <option value="all" ${ui.tMonthFilter === 'all' ? 'selected' : ''}>Todo el historial</option>
        ${months.map((m) => `<option value="${m}" ${ui.tMonthFilter === m ? 'selected' : ''}>${formatMonthLabel(m)}</option>`).join('')}
      </select>
      ${ui.tViewMode === 'cards' ? `
        <button id="t-toggle-empty" class="btn btn-secondary btn-sm" type="button" style="white-space:nowrap;">
          ${ui.tShowEmpty ? 'Ocultar vacías' : 'Ver vacías'}
        </button>
      ` : ''}
    </div>

    ${ui.tViewMode === 'cards' ? `
      <div class="filter-scroll">
        ${[
          ['all', 'Todas'],
          ['activo', 'Activo'],
          ['pasivo', 'Pasivo'],
          ['capital', 'Capital'],
          ['ingresos', 'Ingresos'],
          ['gastos', 'Gastos'],
        ].map(([key, label]) => `
          <button class="pill ${ui.tFilterType === key ? 'active' : ''}" data-ttype="${key}" type="button">${label}</button>
        `).join('')}
      </div>

      ${filtered.length === 0 ? `
        <div class="empty-state">
          <div class="empty-icon">⚖️</div>
          <h3 class="empty-title">Aún no hay Cuentas T con movimientos</h3>
          <p class="empty-desc">Cada gasto, ingreso o transferencia que captures llenará aquí su Cargo (Debe) y su Abono (Haber) automáticamente.</p>
          <div class="btn-row">
            <button id="t-add-first" class="btn btn-primary btn-sm" style="flex:1" type="button">+ Registrar movimiento</button>
            <button id="t-load-demo" class="btn btn-secondary btn-sm" style="flex:1" type="button">Probar con ejemplo</button>
          </div>
        </div>
      ` : `
        <div class="t-grid">
          ${filtered.map((item) => renderSingleTAccountHTML(item)).join('')}
        </div>
      `}
    ` : renderBalanzaHTML(tAccounts, totals)}
  `;

  els.main.querySelectorAll('[data-tview]').forEach((btn) => {
    btn.addEventListener('click', () => {
      ui.tViewMode = btn.dataset.tview;
      renderCuentasT();
    });
  });

  document.getElementById('t-month-select')?.addEventListener('change', (e) => {
    ui.tMonthFilter = e.target.value;
    renderCuentasT();
  });

  document.getElementById('t-toggle-empty')?.addEventListener('click', () => {
    ui.tShowEmpty = !ui.tShowEmpty;
    renderCuentasT();
  });

  els.main.querySelectorAll('[data-ttype]').forEach((btn) => {
    btn.addEventListener('click', () => {
      ui.tFilterType = btn.dataset.ttype;
      renderCuentasT();
    });
  });

  document.getElementById('t-add-first')?.addEventListener('click', () => openTransactionModal());
  document.getElementById('t-load-demo')?.addEventListener('click', loadDemoData);

  // Clicking an entry inside any T-account opens that transaction
  els.main.querySelectorAll('[data-t-tx]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const tx = appState.transactions.find((t) => t.id === btn.dataset.tTx);
      if (tx) openTransactionModal(tx);
    });
  });
}

function renderSingleTAccountHTML(item) {
  const { account, typeMeta, debits, credits, totalDebit, totalCredit, saldoDeudor, saldoAcreedor, isSettled } = item;

  return `
    <article class="t-card">
      <div class="t-header">
        <div class="t-name-wrap">
          <span>${account.icon}</span>
          <span class="t-name">${escapeHTML(account.name)}</span>
        </div>
        <span class="type-badge" style="color:${typeMeta.color}; background:${typeMeta.badgeBg};">
          ${typeMeta.label}
        </span>
      </div>

      <div class="t-columns-head">
        <div class="t-col-label">Debe (Cargos)</div>
        <div class="t-col-label">Haber (Abonos)</div>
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
          <span class="t-total-tag">MD</span>
          <span>${formatCurrency(totalDebit)}</span>
        </div>
        <div class="t-total-cell">
          <span class="t-total-tag">MA</span>
          <span>${formatCurrency(totalCredit)}</span>
        </div>
      </div>

      ${isSettled ? `
        <div class="t-settled">Cuenta saldada ($0.00)</div>
      ` : (saldoDeudor > 0 || saldoAcreedor > 0) ? `
        <div class="t-saldo num">
          <div class="t-saldo-cell">
            ${saldoDeudor > 0 ? `<span class="t-total-tag text-accent">SD</span><span class="text-accent">${formatCurrency(saldoDeudor)}</span>` : '<span></span>'}
          </div>
          <div class="t-saldo-cell">
            ${saldoAcreedor > 0 ? `<span class="t-total-tag text-green">SA</span><span class="text-green">${formatCurrency(saldoAcreedor)}</span>` : '<span></span>'}
          </div>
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
              <td>${t.account.icon} ${escapeHTML(t.account.name)}</td>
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
   VIEW 3: MOVIMIENTOS (LIBRO DIARIO)
   ========================================================= */
function renderMovimientos() {
  const months = getAvailableMonths();
  const q = ui.movSearch.trim().toLowerCase();

  const filtered = [...appState.transactions]
    .filter((tx) => {
      if (ui.movKindFilter !== 'all' && tx.kind !== ui.movKindFilter) return false;
      if (ui.movMonthFilter !== 'all' && !(tx.date || '').startsWith(ui.movMonthFilter)) return false;
      if (q) {
        const dName = getAccount(tx.debitAccountId)?.name?.toLowerCase() || '';
        const cName = getAccount(tx.creditAccountId)?.name?.toLowerCase() || '';
        const match =
          (tx.concept || '').toLowerCase().includes(q) ||
          (tx.notes || '').toLowerCase().includes(q) ||
          dName.includes(q) ||
          cName.includes(q);
        if (!match) return false;
      }
      return true;
    })
    .sort((a, b) => (b.date || '').localeCompare(a.date || '') || (b.createdAt || 0) - (a.createdAt || 0));

  els.main.innerHTML = `
    <div class="search-bar">
      <input id="mov-search" class="input" type="search" placeholder="Buscar concepto o cuenta..." value="${escapeHTML(ui.movSearch)}" />
      <select id="mov-month" class="select" style="width:auto; max-width: 45%;" aria-label="Mes">
        <option value="all" ${ui.movMonthFilter === 'all' ? 'selected' : ''}>Todos</option>
        ${months.map((m) => `<option value="${m}" ${ui.movMonthFilter === m ? 'selected' : ''}>${formatMonthLabel(m)}</option>`).join('')}
      </select>
    </div>

    <div class="filter-scroll">
      ${[
        ['all', 'Todos'],
        ['gasto', 'Gastos'],
        ['ingreso', 'Ingresos'],
        ['transferencia', 'Transferencias'],
        ['pago_deuda', 'Pagos deuda'],
        ['saldo_inicial', 'Iniciales'],
      ].map(([key, label]) => `
        <button class="pill ${ui.movKindFilter === key ? 'active' : ''}" data-mkind="${key}" type="button">${label}</button>
      `).join('')}
    </div>

    ${filtered.length === 0 ? `
      <div class="empty-state">
        <div class="empty-icon">🧾</div>
        <h3 class="empty-title">Sin movimientos encontrados</h3>
        <p class="empty-desc">Toca el botón azul + para registrar un gasto, ingreso, transferencia o pago de tarjeta.</p>
      </div>
    ` : `
      <div class="list-stack">
        ${filtered.map((tx) => renderTxRowHTML(tx)).join('')}
      </div>
    `}
  `;

  document.getElementById('mov-search')?.addEventListener('input', (e) => {
    ui.movSearch = e.target.value;
    renderMovimientos();
    // Restore focus nicely
    const inp = document.getElementById('mov-search');
    if (inp) {
      inp.focus();
      inp.setSelectionRange(inp.value.length, inp.value.length);
    }
  });

  document.getElementById('mov-month')?.addEventListener('change', (e) => {
    ui.movMonthFilter = e.target.value;
    renderMovimientos();
  });

  els.main.querySelectorAll('[data-mkind]').forEach((btn) => {
    btn.addEventListener('click', () => {
      ui.movKindFilter = btn.dataset.mkind;
      renderMovimientos();
    });
  });

  bindTxRowEvents();
}

function renderTxRowHTML(tx) {
  const kindMeta = TRANSACTION_KINDS[tx.kind] || TRANSACTION_KINDS.gasto;
  const debitAcc = getAccount(tx.debitAccountId);
  const creditAcc = getAccount(tx.creditAccountId);

  const amountPrefix = tx.kind === 'gasto' ? '-' : tx.kind === 'ingreso' ? '+' : '';
  const amountColorClass =
    tx.kind === 'gasto' ? 'text-red' : tx.kind === 'ingreso' ? 'text-green' : 'text-accent';

  return `
    <div class="tx-row" data-tx-id="${tx.id}" role="button" tabindex="0">
      <div class="tx-icon" style="background: ${kindMeta.color}20; color: ${kindMeta.color};">
        ${debitAcc?.icon || kindMeta.icon}
      </div>
      <div class="tx-main">
        <div class="tx-title">${escapeHTML(tx.concept || kindMeta.label)}</div>
        <div class="tx-meta">
          <span>${kindMeta.shortLabel}</span>
          <span>·</span>
          <span>${escapeHTML(creditAcc?.name || 'Cuenta')}</span>
        </div>
        <div class="tx-asiento">
          Debe: ${escapeHTML(debitAcc?.name || '?')} · Haber: ${escapeHTML(creditAcc?.name || '?')}
        </div>
      </div>
      <div class="tx-right">
        <div class="tx-amount num ${amountColorClass}">${amountPrefix}${formatCurrency(tx.amount)}</div>
        <div class="tx-date">${formatDateShort(tx.date)}</div>
      </div>
    </div>
  `;
}

function bindTxRowEvents() {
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

function renderReporte() {
  const report = computeWeeklyReport(appState.transactions, appState.accounts, ui.reportWeekStart);
  const rangeLabel = formatWeekRangeLabel(report.weekStartISO, report.weekEndISO);
  const statusBadge = getWeekStatusBadge(report.weekStartISO);
  const isCurrentWeek = report.isCurrentWeek;

  els.main.innerHTML = `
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
    renderReporte();
  });

  document.getElementById('week-next')?.addEventListener('click', () => {
    ui.reportWeekStart = addDaysISO(ui.reportWeekStart, 7);
    renderReporte();
  });

  document.getElementById('week-today')?.addEventListener('click', () => {
    ui.reportWeekStart = getWeekStartISO();
    renderReporte();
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
    const result = await refreshAllMarketData(
      appState.investments,
      appState.marketQuotes,
      appState.marketSettings
    );
    appState.marketQuotes = result.marketQuotes;
    appState.marketSettings = result.marketSettings;
    saveState(appState);

    const parts = [];
    if (result.fxUpdated) parts.push(`USD/MXN $${result.marketSettings.usdMxn.toFixed(2)}`);
    if (result.updatedCount > 0) parts.push(`${result.updatedCount} precios en vivo`);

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
  } catch {
    showToast('No se pudieron consultar precios ahora');
  } finally {
    ui.invRefreshing = false;
    if (ui.tab === 'inversiones') renderInversiones();
  }
}

function renderInversiones() {
  const portfolio = computePortfolioSummary(appState.investments, appState.marketQuotes, appState.marketSettings);
  const hasEquityApi = Boolean(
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

function renderInvPortfolioHTML(portfolio, hasEquityApi) {
  const filteredHoldings = portfolio.holdings.filter((h) => {
    if (ui.invTypeFilter !== 'all' && h.assetType !== ui.invTypeFilter) return false;
    return true;
  });

  const gainSign = portfolio.totalGainMXN >= 0 ? '+' : '';
  const pctSign = portfolio.totalReturnPct >= 0 ? '+' : '';

  return `
    <section class="card inv-hero">
      <div class="report-hero-top">
        <div class="hero-label">Valor actual del portafolio</div>
        <div class="savings-pill">
          ${pctSign}${portfolio.totalReturnPct}% total
        </div>
      </div>
      <div class="report-hero-amount num">${formatCurrency(portfolio.totalCurrentValueMXN)}</div>
      <div class="hero-grid">
        <div class="hero-mini">
          <span>Total invertido</span>
          <strong class="num">${formatCurrency(portfolio.totalInvestedMXN)}</strong>
        </div>
        <div class="hero-mini">
          <span>${portfolio.totalGainMXN >= 0 ? 'Ganancia total' : 'Pérdida total'}</span>
          <strong class="num">${gainSign}${formatCurrency(portfolio.totalGainMXN)}</strong>
        </div>
      </div>
      <div class="inv-fx-bar">
        <span>💱 USD/MXN: <strong class="num">$${portfolio.usdMxn.toFixed(2)}</strong></span>
        <span>${hasEquityApi ? '🟢 API Bolsa conectada' : '⚡ Cripto y FX en vivo · Bolsa opcional'}</span>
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
          <div class="breakdown-list">
            ${portfolio.allocationByType.map((item) => `
              <div class="breakdown-item">
                <div class="breakdown-head">
                  <div class="breakdown-name">
                    <span>${item.meta.icon}</span>
                    <span>${item.meta.plural}</span>
                  </div>
                  <div class="num" style="font-weight:750;">
                    ${formatCurrency(item.currentValueMXN)} <span class="breakdown-meta">(${item.pct}%)</span>
                  </div>
                </div>
                <div class="breakdown-track">
                  <div class="breakdown-fill" style="width:${Math.max(4, item.pct)}%; background:${item.meta.color};"></div>
                </div>
              </div>
            `).join('')}
          </div>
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

  const sourceLabel = isFixed
    ? `Tasa anual ${h.annualRate}%`
    : h.priceSource === 'live'
      ? `<span class="live-dot"></span>En vivo`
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

      <div class="holding-foot">
        <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
          <span>${sourceLabel}</span>
          <span>·</span>
          <span>${h.weightPct}% del total</span>
          ${dayBadge}
        </div>
        <div style="display:flex; gap:4px; flex:0 0 auto;">
          <button class="link-btn" data-quick-price="${escapeHTML(h.key)}" type="button" style="font-size:12px;">✎ ${isFixed ? 'Tasa' : 'Precio'}</button>
          <button class="link-btn" data-buy-more="${escapeHTML(h.key)}" type="button" style="font-size:12px;">+ Comprar</button>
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
          <span>${lot.currency}</span>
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
    ui.invReportMonth
  );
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
    ui.invReportMonth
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

  const renderForm = (vals = null) => {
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

        ${!isEdit && activosPago.length > 0 ? `
          <label class="checkbox-row">
            <input id="inv-sync-ledger" type="checkbox" />
            <span>
              <strong>Registrar también en mis Cuentas T</strong><br>
              <small style="color:var(--text-secondary);">Crea una transferencia de tu cuenta hacia 📈 Inversiones (en MXN).</small>
            </span>
          </label>
          <div id="inv-source-wrap" class="form-group hidden">
            <label class="form-label" for="inv-source-acc">Cuenta de donde salió el dinero</label>
            <select id="inv-source-acc" class="select">
              ${activosPago.map((a) => `<option value="${a.id}">${a.icon} ${escapeHTML(a.name)}</option>`).join('')}
            </select>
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
      });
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

      const payload = {
        id: existingLot?.id || `inv_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        ticker,
        name,
        assetType,
        currency,
        quantity,
        buyPrice,
        totalInvested,
        annualRate,
        currentPrice: existingLot?.currentPrice ?? null,
        date,
        notes,
        createdAt: existingLot?.createdAt || Date.now(),
      };

      if (isEdit) {
        const idx = appState.investments.findIndex((l) => l.id === existingLot.id);
        if (idx >= 0) appState.investments[idx] = payload;
      } else {
        appState.investments.push(payload);

        // Opcional: registrar transferencia en Cuentas T
        if (syncCheck?.checked) {
          const sourceAccId = document.getElementById('inv-source-acc')?.value || 'acc_banco';
          const usdMxn = Number(appState.marketSettings?.usdMxn) || 20;
          const amountMXN = currency === 'USD' ? round2(totalInvested * usdMxn) : totalInvested;
          appState.transactions.push({
            id: `tx_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            kind: 'transferencia',
            date,
            amount: amountMXN,
            concept: `Inversión ${ticker} (${name})`,
            primaryAccountId: sourceAccId,
            secondaryAccountId: 'acc_inversiones',
            debitAccountId: 'acc_inversiones',
            creditAccountId: sourceAccId,
            notes: currency === 'USD' ? `${formatMoneyByCurrency(totalInvested, 'USD')} @ $${usdMxn.toFixed(2)}` : notes,
            createdAt: Date.now(),
          });
        }
      }

      closeModal();
      persistAndRender(isEdit ? 'Inversión actualizada' : `${ticker} agregado al portafolio`);
    });

    document.getElementById('inv-delete')?.addEventListener('click', () => {
      if (!confirm('¿Eliminar esta compra de tu portafolio?')) return;
      appState.investments = appState.investments.filter((l) => l.id !== existingLot.id);
      closeModal();
      persistAndRender('Compra eliminada');
    });
  };

  openModal();
  renderForm();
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
    persistAndRender(`${holding.ticker} actualizado`);
  });

  setTimeout(() => document.getElementById('qp-value')?.focus(), 120);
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
      <strong>¿Qué funciona automático sin clave?</strong><br>
      • 💱 Tipo de cambio <strong>USD/MXN</strong> en vivo.<br>
      • ₿ <strong>Criptomonedas</strong> (BTC, ETH, SOL, etc.) en vivo.<br>
      • 🏛️ <strong>CETES / SOFIPOs</strong> (cálculo diario con tu tasa anual).<br><br>
      <strong>Para acciones y ETFs reales en vivo (AAPL, VOO, NVDA, WALMEX...):</strong><br>
      Pega abajo una clave gratuita (se guarda solo en tu celular):<br>
      • <strong>Finnhub</strong> (<a href="https://finnhub.io/register" target="_blank" rel="noopener" style="color:var(--accent);">finnhub.io</a>): gratis, 60 consultas/min (EE. UU.).<br>
      • <strong>Twelve Data</strong> (<a href="https://twelvedata.com/register" target="_blank" rel="noopener" style="color:var(--accent);">twelvedata.com</a>): gratis, EE. UU. y Bolsa Mexicana (BMV).
    </div>

    <form id="market-api-form">
      <div class="form-group">
        <label class="form-label" for="api-usdmxn">Tipo de cambio USD/MXN (respaldo offline)</label>
        <input id="api-usdmxn" class="input num" type="number" inputmode="decimal" step="0.01" min="1" required value="${Number(s.usdMxn || 20).toFixed(2)}" />
      </div>
      <div class="form-group">
        <label class="form-label" for="api-finnhub">API Key de Finnhub (opcional · EE. UU.)</label>
        <input id="api-finnhub" class="input" type="text" placeholder="Pega tu API key de finnhub.io" autocomplete="off" value="${escapeHTML(s.finnhubKey || '')}" />
      </div>
      <div class="form-group">
        <label class="form-label" for="api-twelvedata">API Key de Twelve Data (opcional · EE. UU. + BMV)</label>
        <input id="api-twelvedata" class="input" type="text" placeholder="Pega tu API key de twelvedata.com" autocomplete="off" value="${escapeHTML(s.twelveDataKey || '')}" />
      </div>
      <button class="btn btn-primary" type="submit">Guardar y actualizar precios</button>
    </form>
  `;

  document.getElementById('close-modal').addEventListener('click', closeModal);
  document.getElementById('market-api-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const usdMxn = Number(document.getElementById('api-usdmxn').value) || 20;
    appState.marketSettings = {
      ...appState.marketSettings,
      usdMxn,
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
   MODAL: NUEVO / EDITAR MOVIMIENTO (CON PREVIEW CUENTAS T)
   ========================================================= */
function openTransactionModal(existingTx = null, defaultKind = 'gasto') {
  const isEdit = Boolean(existingTx);
  let selectedKind = existingTx?.kind || defaultKind;

  const renderModalContent = (preserveValues = null) => {
    const accounts = appState.accounts;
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
    }

    const currentAmount = preserveValues?.amount ?? (existingTx ? String(existingTx.amount) : '');
    const currentConcept = preserveValues?.concept ?? (existingTx?.concept || '');
    const currentDate = preserveValues?.date ?? (existingTx?.date || getTodayISO());
    const currentNotes = preserveValues?.notes ?? (existingTx?.notes || '');

    const defaultPrimary = existingTx && existingTx.kind === selectedKind
      ? existingTx.primaryAccountId
      : primaryOptions[0]?.id || '';

    let defaultSecondary = existingTx && existingTx.kind === selectedKind
      ? existingTx.secondaryAccountId
      : secondaryOptions[0]?.id || '';

    if (selectedKind === 'transferencia' && defaultSecondary === defaultPrimary && secondaryOptions.length > 1) {
      defaultSecondary = secondaryOptions[1].id;
    }

    els.modalSheet.innerHTML = `
      <div class="sheet-handle"></div>
      <div class="sheet-header">
        <h2 class="sheet-title">${isEdit ? 'Editar movimiento' : 'Nuevo movimiento'}</h2>
        <button class="sheet-close" id="close-modal" type="button" aria-label="Cerrar">✕</button>
      </div>

      <div class="segmented" style="margin-bottom: 14px;">
        ${Object.entries(TRANSACTION_KINDS).map(([k, meta]) => `
          <button class="seg-btn ${selectedKind === k ? 'active' : ''}" data-txkind="${k}" type="button">${meta.shortLabel}</button>
        `).join('')}
      </div>

      <form id="tx-form">
        <div class="form-group">
          <label class="form-label" for="tx-amount">Monto ($ MXN)</label>
          <input id="tx-amount" class="input amount-input num" type="number" inputmode="decimal" step="0.01" min="0.01" placeholder="0.00" required value="${escapeHTML(currentAmount)}" />
        </div>

        <div class="form-group">
          <label class="form-label" for="tx-concept">Concepto</label>
          <input id="tx-concept" class="input" type="text" placeholder="Ej. Comida, Beca, Pago tarjeta..." required value="${escapeHTML(currentConcept)}" />
        </div>

        <div class="${showSecondary ? 'form-row' : ''}">
          <div class="form-group">
            <label class="form-label" for="tx-primary">${primaryLabel}</label>
            <select id="tx-primary" class="select">
              ${primaryOptions.map((a) => `<option value="${a.id}" ${a.id === defaultPrimary ? 'selected' : ''}>${a.icon} ${escapeHTML(a.name)}</option>`).join('')}
            </select>
          </div>
          ${showSecondary ? `
            <div class="form-group">
              <label class="form-label" for="tx-secondary">${secondaryLabel}</label>
              <select id="tx-secondary" class="select">
                ${secondaryOptions.map((a) => `<option value="${a.id}" ${a.id === defaultSecondary ? 'selected' : ''}>${a.icon} ${escapeHTML(a.name)}</option>`).join('')}
              </select>
            </div>
          ` : ''}
        </div>

        <div class="form-group">
          <label class="form-label" for="tx-date">Fecha</label>
          <input id="tx-date" class="input" type="date" required value="${escapeHTML(currentDate)}" />
        </div>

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

        <div class="form-group">
          <label class="form-label" for="tx-notes">Notas (opcional)</label>
          <input id="tx-notes" class="input" type="text" placeholder="Detalle adicional..." value="${escapeHTML(currentNotes)}" />
        </div>

        <button class="btn btn-primary" type="submit">${isEdit ? 'Guardar cambios' : 'Guardar movimiento'}</button>
        ${isEdit ? `
          <div class="btn-row">
            <button id="tx-delete" class="btn btn-danger" type="button">Eliminar movimiento</button>
          </div>
        ` : ''}
      </form>
    `;

    const updatePreview = () => {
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
    };

    document.getElementById('close-modal').addEventListener('click', closeModal);
    document.getElementById('tx-amount').addEventListener('input', updatePreview);
    document.getElementById('tx-primary')?.addEventListener('change', updatePreview);
    document.getElementById('tx-secondary')?.addEventListener('change', updatePreview);

    els.modalSheet.querySelectorAll('[data-txkind]').forEach((btn) => {
      btn.addEventListener('click', () => {
        selectedKind = btn.dataset.txkind;
        renderModalContent({
          amount: document.getElementById('tx-amount')?.value || '',
          concept: document.getElementById('tx-concept')?.value || '',
          date: document.getElementById('tx-date')?.value || getTodayISO(),
          notes: document.getElementById('tx-notes')?.value || '',
        });
      });
    });

    document.getElementById('tx-form').addEventListener('submit', (e) => {
      e.preventDefault();
      const amount = Number(document.getElementById('tx-amount').value);
      const concept = document.getElementById('tx-concept').value.trim();
      const date = document.getElementById('tx-date').value || getTodayISO();
      const notes = document.getElementById('tx-notes').value.trim();
      const primaryAccountId = document.getElementById('tx-primary').value;
      const secondaryAccountId = document.getElementById('tx-secondary')?.value || '';

      if (!amount || amount <= 0) {
        showToast('Ingresa un monto mayor a 0');
        return;
      }

      if (selectedKind === 'transferencia' && primaryAccountId === secondaryAccountId) {
        showToast('Elige cuentas diferentes para transferir');
        return;
      }

      const { debitAccountId, creditAccountId } = resolveDoubleEntry({
        kind: selectedKind,
        primaryAccountId,
        secondaryAccountId,
        accounts: appState.accounts,
      });

      const payload = {
        id: existingTx?.id || `tx_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        kind: selectedKind,
        date,
        amount,
        concept,
        primaryAccountId,
        secondaryAccountId: showSecondary ? secondaryAccountId : creditAccountId,
        debitAccountId,
        creditAccountId,
        notes,
        createdAt: existingTx?.createdAt || Date.now(),
      };

      if (isEdit) {
        const idx = appState.transactions.findIndex((t) => t.id === existingTx.id);
        if (idx >= 0) appState.transactions[idx] = payload;
      } else {
        appState.transactions.push(payload);
      }

      closeModal();
      persistAndRender(isEdit ? 'Movimiento actualizado' : 'Movimiento guardado y Cuentas T actualizadas');
    });

    document.getElementById('tx-delete')?.addEventListener('click', () => {
      if (!confirm('¿Eliminar este movimiento? Se quitará también de tus Cuentas T.')) return;
      appState.transactions = appState.transactions.filter((t) => t.id !== existingTx.id);
      closeModal();
      persistAndRender('Movimiento eliminado');
    });

    updatePreview();
  };

  openModal();
  renderModalContent();
  if (!isEdit) {
    setTimeout(() => document.getElementById('tx-amount')?.focus(), 120);
  }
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

function renderSettingsContent() {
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
    </div>

    <div class="settings-group">
      <div class="settings-group-title">Respaldo y actualizaciones</div>
      <div class="btn-row">
        <button id="btn-export-json" class="btn btn-primary btn-sm" style="flex:1" type="button">⬇ Exportar JSON</button>
        <button id="btn-import-json" class="btn btn-secondary btn-sm" style="flex:1" type="button">⬆ Restaurar JSON</button>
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

  els.modalSheet.querySelectorAll('[data-set-theme]').forEach((btn) => {
    btn.addEventListener('click', () => {
      appState.theme = btn.dataset.setTheme;
      applyTheme();
      saveState(appState);
      renderSettingsContent();
    });
  });

  document.getElementById('btn-export-json').addEventListener('click', () => {
    exportBackupJSON(appState);
    showToast('Respaldo JSON descargado');
  });

  document.getElementById('btn-import-json').addEventListener('click', () => {
    els.backupInput.click();
  });

  document.getElementById('btn-check-update')?.addEventListener('click', async () => {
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
      const inUse = appState.transactions.some((t) => t.debitAccountId === id || t.creditAccountId === id);
      if (inUse) {
        alert('Esta cuenta ya tiene movimientos registrados. Elimina esos movimientos primero si deseas quitarla.');
        return;
      }
      appState.accounts = appState.accounts.filter((a) => a.id !== id);
      saveState(appState);
      render();
      renderSettingsContent();
      showToast('Cuenta eliminada');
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
