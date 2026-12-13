/**
 * Vista de Inversiones (portafolio, reporte mensual y sus ventanas).
 * Se separó de app.js sin cambiar su comportamiento: app.js le pasa lo que comparte con initInvestmentsView().
 */
import {
  round2,
  formatCurrency,
  getTodayISO,
  getCurrentMonthISO,
} from './accounting.js';
import { saveState } from './storage.js';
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
  canUndoInvestmentSale,
  undoInvestmentSale,
  refreshAllMarketData,
  refreshMarketHistory,
  applyMarketRefresh,
  recordPortfolioSnapshot,
  buildPortfolioChartSeries,
  evaluatePriceAlerts,
  describeQuoteAge,
  getMarketSession,
} from './investments.js';

/* ---------- lo que comparte app.js (se asigna en initInvestmentsView) ---------- */
let appState,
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
  showToast;

export function initInvestmentsView(deps) {
  ({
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
  } = deps);
}

/** Distribución del portafolio como dona + leyenda (valor, % y rendimiento por tipo de activo). */
export function renderAllocationDonutHTML(portfolio) {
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
export function formatCompactMXN(value) {
  const v = Number(value) || 0;
  const abs = Math.abs(v);
  if (abs >= 1e6) return `$${(v / 1e6).toFixed(abs >= 1e7 ? 0 : 1)} M`;
  if (abs >= 1e3) return `$${(v / 1e3).toFixed(abs >= 1e5 ? 0 : 1)} k`;
  return `$${Math.round(v)}`;
}

/* =========================================================
   VIEW 5: INVERSIONES (PORTAFOLIO + REPORTE MENSUAL)
   ========================================================= */
export function shiftMonthISO(ym, deltaMonths) {
  const [y, m] = ym.split('-').map(Number);
  const dt = new Date(y, (m || 1) - 1 + deltaMonths, 1);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}`;
}

export function buildMonthlyInvestmentReportText(rep) {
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

/**
 * Si la cuenta es de activo (GBM+, banco, efectivo) y no alcanza para `amountMXN`, devuelve
 * { name, balance }. Tarjetas y otras cuentas de pasivo no se limitan (la compra queda a deber).
 */
function getAssetShortfall(accountId, amountMXN) {
  const acc = (appState.accounts || []).find((a) => a.id === accountId);
  if (!acc || acc.type !== 'activo') return null;
  const balance = round2(getAccountBalanceFromLedger(accountId, appState.transactions, appState.accounts));
  return amountMXN - balance > 0.005 ? { name: acc.name, balance } : null;
}

export async function handleRefreshMarketQuotes() {
  if (ui.invRefreshing) return;
  ui.invRefreshing = true;
  // El temporizador automático cuenta desde aquí: no repetir la misma descarga al minuto
  ui.invLastAutoRefresh = Date.now();
  renderInversiones();

  try {
    const before = { quotes: appState.marketQuotes, history: appState.marketHistory };
    // Cotizaciones e históricos no dependen entre sí: se descargan al mismo tiempo
    const [result, histRes] = await Promise.all([
      // Tocar 🔄 fuerza: reintenta también lo que falló hace poco
      refreshAllMarketData(appState.investments, appState.marketQuotes, appState.marketSettings, { force: true }),
      refreshMarketHistory(appState.investments, appState.marketHistory, appState.marketSettings, { force: true }),
    ]);
    // Solo lo descargado: no pisar claves de API ni cambios hechos mientras se descargaba
    applyMarketRefresh(appState, before, result, histRes);
    recordPortfolioSnapshot(appState);
    saveState(appState);

    const triggeredAlerts = checkAndNotifyPriceAlerts(true);

    const parts = [];
    if (result.fxUpdated) parts.push(`USD/MXN $${result.marketSettings.usdMxn.toFixed(2)}`);
    if (result.updatedCount > 0) parts.push(`${result.updatedCount} precios en vivo`);
    // Antes los tickers que fallaban no se avisaban (o salía "Sin conexión")
    const failed = [...new Set(result.failedTickers || [])];
    if (failed.length > 0) parts.push(`sin precio: ${failed.slice(0, 3).join(', ')}${failed.length > 3 ? '…' : ''}`);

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

export function renderInversiones() {
  return withDerivedCache(renderInversionesUncached);
}

export function renderInversionesUncached() {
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

export function formatDateWithYearShort(iso) {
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

export function buildPortfolioChartLayout(chart) {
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

export function buildPortfolioChartSVG(chart) {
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

export function bindPortfolioChartInteractions(chart, portfolio) {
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
      deltaEl.innerHTML = `<span>${periodArrow} ${periodSign}${formatCurrency(chart.periodDeltaMXN)} (${periodPctSign}${chart.periodDeltaPct}%)</span><span class="op-82">· ${escapeHTML(chart.rangeLabel)}</span>`;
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
      deltaEl.innerHTML = `<span>${arrow} ${dSign}${formatCurrency(deltaVal)} (${dSign}${deltaPct}%)</span><span class="op-82">· ${escapeHTML(dateLabel)}</span>`;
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

export function renderInvPortfolioHTML(portfolio, hasEquityApi) {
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
        <div class="d-flex justify-between items-center gap-8">
          <strong class="fs-13_5">🔔 ${priceHits.length === 1 ? '¡Se cumplió 1 alerta de precio!' : `¡Se cumplieron ${priceHits.length} alertas de precio!`}</strong>
        </div>
        ${priceHits.map((hit) => `
          <div class="price-alert-hit-row">
            <div class="minw-0 fs-12_5 fw-700 lh-1_35">
              ${escapeHTML(hit.message)}
              ${hit.notes ? `<div class="fs-11 c-secondary fw-500">${escapeHTML(hit.notes)}</div>` : ''}
            </div>
            <button class="btn btn-secondary btn-sm p-5-9 fs-11_5 flex-none" data-dismiss-palert="${hit.id}" type="button">✓ Entendido</button>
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
          <span class="op-82">· ${escapeHTML(chart.rangeLabel)}</span>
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

    <section class="card p-13-14 bl-4-accent">
      <div class="d-flex justify-between items-start gap-8">
        <div>
          <div class="fs-12 c-secondary fw-650">💼 Disponible para comprar (GBM+)</div>
          <div class="num fs-22 fw-820 mt-2 c-accent">${formatCurrency(gbmCash)}</div>
        </div>
        <div class="d-flex flex-col gap-5 items-end">
          <button id="btn-gbm-fund" class="btn btn-primary btn-sm p-6-11 fs-12" type="button">
            ${gbmCash === 0 ? '+ Saldo / Fondear GBM+' : '+ Fondear GBM+'}
          </button>
          <button id="btn-gbm-withdraw" class="link-btn fs-11_5 p-1-4" type="button">🏦 Retirar a Débito</button>
        </div>
      </div>
      <div class="mt-10 pt-9 bt-1 d-flex justify-between items-center gap-8">
        <div>
          <div class="fs-12 fw-700 c-text">Total en GBM+ (Portafolio + Disponible)</div>
          <div class="num fs-11 c-muted">${formatCurrency(portfolio.totalCurrentValueMXN)} + ${formatCurrency(gbmCash)}</div>
        </div>
        <strong class="num fs-17 fw-820 c-green">${formatCurrency(totalEnGbm)}</strong>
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
          <button id="btn-inv-first" class="btn btn-primary btn-sm flex-1" type="button">+ Primera inversión</button>
          <button id="btn-inv-first-api" class="btn btn-secondary btn-sm flex-1" type="button">⚡ Conectar bolsa</button>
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
        <button id="btn-enable-price-notifs" class="btn btn-secondary btn-sm w-full mb-10" type="button">
          🔔 Activar notificaciones del dispositivo
        </button>
      ` : ''}
      ${evalPriceAlerts.length === 0 ? `
        <div class="card p-14 fs-13 c-secondary lh-1_45">
          Crea alertas para que te avise si una acción sube por arriba de un precio, baja a un precio objetivo o se mueve fuerte en el día (±%).
          <div class="mt-9">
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
                  : '<span class="tag bg-green-soft c-green bc-transparent">Vigilando</span>';
            return `
              <article class="price-alert-card ${a.isHit && !a.dismissed ? 'triggered' : ''} ${a.enabled === false ? 'inactive' : ''}">
                <div class="d-flex justify-between items-start gap-8">
                  <div>
                    <div class="fs-14_5 fw-780 d-flex items-center gap-6 flex-wrap">
                      <span>${escapeHTML(a.ticker)}</span>
                      ${statusPill}
                    </div>
                    <div class="fs-12_5 c-secondary mt-2">${condLabel}</div>
                    ${a.notes ? `<div class="fs-11_5 c-muted mt-2">${escapeHTML(a.notes)}</div>` : ''}
                  </div>
                  <div class="num text-right">
                    <div class="fs-11 c-muted">Actual</div>
                    <strong class="fs-13_5">${a.currentPrice !== null ? formatMoneyByCurrency(a.currentPrice, a.currency) : '—'}</strong>
                    ${typeof a.dayChangePct === 'number' ? `<div class="${a.dayChangePct >= 0 ? 'text-green' : 'text-red'} fs-11">${a.dayChangePct >= 0 ? '+' : ''}${a.dayChangePct}% hoy</div>` : ''}
                  </div>
                </div>
                <div class="d-flex gap-10 justify-end bt-1 pt-6">
                  ${a.dismissed ? `<button class="link-btn fs-12" data-reset-palert="${a.id}" type="button">↻ Reactivar aviso</button>` : ''}
                  <button class="link-btn fs-12" data-toggle-palert="${a.id}" type="button">${a.enabled === false ? '▶ Reanudar' : '⏸ Pausar'}</button>
                  <button class="link-btn fs-12" data-edit-palert="${a.id}" type="button">Editar</button>
                  <button class="link-btn text-red fs-12" data-del-palert="${a.id}" type="button">Eliminar</button>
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
              <div class="account-manage-item flex-col items-stretch gap-4 p-11-13">
                <div class="d-flex justify-between items-center gap-8">
                  <strong>💸 ${escapeHTML(s.ticker)} · ${escapeHTML(s.name)}</strong>
                  <strong class="num ${isGain ? 'text-green' : 'text-red'}">${isGain ? '+' : ''}${formatCurrency(s.netGainLossMXN)} (${s.returnPct >= 0 ? '+' : ''}${s.returnPct}%)</strong>
                </div>
                <div class="fs-12 c-secondary d-flex justify-between flex-wrap gap-4">
                  <span>Bruto: ${formatCurrency(s.grossProceedsMXN)}${fees > 0 ? ` · Imp/Com: -${formatCurrency(fees)}` : ''}</span>
                  <span>Entró: <strong class="num">${formatCurrency(s.netProceedsMXN)}</strong> → ${escapeHTML(destAcc?.name || 'Cuenta')}</span>
                </div>
                <div class="fs-11 c-muted d-flex justify-between items-center gap-8">
                  <span>${formatDateShort(s.date)} · ${s.quantitySold} tít. vendidos</span>
                  ${canUndoInvestmentSale(appState, s.id).ok ? `<button class="link-btn fs-12 p-1-4" data-undo-sale="${escapeHTML(s.id)}" type="button" aria-label="Deshacer la venta de ${escapeHTML(s.ticker)}">↩︎ Deshacer</button>` : ''}
                </div>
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
export function renderGainBreakdownHTML(g) {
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

export function renderHoldingCardHTML(h) {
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

  // Antigüedad del precio: "En vivo" solo si se descargó hace unos minutos;
  // si no, se muestra cuándo se actualizó para no confundir un precio viejo con uno actual.
  const quoteAge = describeQuoteAge(h.quoteUpdatedAt);
  // Fuera de horario el precio recién descargado es el cierre, no "en vivo"
  const session = getMarketSession(h.assetType, h.currency);
  const ageNote = quoteAge.text ? ` · <span class="quote-age">${quoteAge.text}</span>` : '';
  const sourceLabel = isFixed
    ? `Tasa anual ${h.annualRate}%`
    : h.priceSource === 'live'
      ? (quoteAge.fresh && session.open
        ? `<span class="live-dot"></span>En vivo${convertedNote}${ageNote}`
        : quoteAge.fresh
          ? `Al cierre · ${session.market || 'mercado'} cerrado${convertedNote}${ageNote}`
          : `Último precio${convertedNote}${ageNote}`)
      : h.priceSource === 'manual'
        ? `Precio manual${ageNote}`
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
        <div class="d-flex items-center gap-6 flex-wrap">
          <span>${sourceLabel}</span>
          <span>·</span>
          <span>${h.weightPct}% del total</span>
          ${dayBadge}
        </div>
        <div class="d-flex gap-4 flex-none flex-wrap justify-end">
          ${!isFixed ? `<button class="link-btn fs-12" data-alert-holding="${escapeHTML(h.key)}" type="button">🔔 Alerta</button>` : ''}
          <button class="link-btn fs-12" data-quick-price="${escapeHTML(h.key)}" type="button">✎ ${isFixed ? 'Tasa' : 'Precio'}</button>
          <button class="link-btn fs-12" data-buy-more="${escapeHTML(h.key)}" type="button">+ Comprar</button>
          <button class="link-btn text-green fs-12" data-sell-holding="${escapeHTML(h.key)}" type="button">💸 Vender</button>
        </div>
      </div>
    </article>
  `;
}

export function renderInvestmentLotRowHTML(lot) {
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
          ${lot.missingBuyFx ? '<span class="text-red fw-700">· ⚠️ Falta TC de compra</span>' : ''}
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

export function renderInvMonthlyReportHTML(hasEquityApi) {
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
          ${!isCurrMonth ? `<button id="inv-month-now" class="link-btn fs-11_5 p-0" type="button">Ir a hoy</button>` : ''}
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

    <div class="btn-row mt-0">
      <button id="btn-inv-rep-refresh" class="btn btn-secondary btn-sm flex-1" type="button" ${ui.invRefreshing ? 'disabled' : ''}>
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
        <div class="kpi-value num text-green fs-17">${p.bestHolding ? escapeHTML(p.bestHolding.ticker) : '—'}</div>
        <span class="delta-badge delta-good">${p.bestHolding ? `${p.bestHolding.returnPct >= 0 ? '+' : ''}${p.bestHolding.returnPct}%` : 'Sin datos'}</span>
      </div>
      <div class="kpi-card">
        <div class="kpi-title">Menor desempeño</div>
        <div class="kpi-value num ${p.worstHolding && p.worstHolding.gainMXN < 0 ? 'text-red' : ''} fs-17">${p.worstHolding ? escapeHTML(p.worstHolding.ticker) : '—'}</div>
        <span class="delta-badge ${p.worstHolding && p.worstHolding.gainMXN < 0 ? 'delta-bad' : 'delta-neutral'}">${p.worstHolding ? `${p.worstHolding.returnPct >= 0 ? '+' : ''}${p.worstHolding.returnPct}%` : 'Sin datos'}</span>
      </div>
      <div class="kpi-card">
        <div class="kpi-title">Ganancia realizada (mes)</div>
        <div class="kpi-value num ${rep.monthRealizedGainMXN >= 0 ? 'text-green' : 'text-red'} fs-17">${rep.monthRealizedGainMXN >= 0 ? '+' : ''}${formatCurrency(rep.monthRealizedGainMXN)}</div>
        <span class="delta-badge delta-neutral">Imp/Com: ${formatCurrency(rep.monthTaxesAndFeesMXN)}</span>
      </div>
      <div class="kpi-card">
        <div class="kpi-title">Disponible GBM+</div>
        <div class="kpi-value num text-accent fs-17">${formatCurrency(gbmCash)}</div>
        <span class="delta-badge delta-neutral">Poder de compra</span>
      </div>
    </section>

    <section class="card">
      <div class="section-head mb-4">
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
                  <div class="num ${isGain ? 'text-green' : 'text-red'} fw-780 nowrap">
                    ${isGain ? '+' : ''}${formatCurrency(h.gainMXN)} (${h.returnPct >= 0 ? '+' : ''}${h.returnPct}%)
                  </div>
                </div>
                <div class="d-flex justify-between fs-11_5 c-secondary">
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

    <div class="btn-row mt-0">
      <button id="btn-copy-inv-report" class="btn btn-secondary btn-sm flex-1" type="button">📋 Copiar reporte</button>
      <button id="btn-share-inv-report" class="btn btn-primary btn-sm flex-1" type="button">📤 Compartir</button>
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

export function bindInvPortfolioEvents(portfolio) {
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

  els.main.querySelectorAll('[data-undo-sale]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const sale = (appState.investmentSales || []).find((x) => x.id === btn.dataset.undoSale);
      if (!sale) return;
      const check = canUndoInvestmentSale(appState, sale.id);
      if (!check.ok) {
        alert(check.reason);
        return;
      }
      const msg = `¿Deshacer la venta de ${sale.quantitySold} ${sale.ticker} del ${formatDateShort(sale.date)}?\n\n`
        + `Los títulos regresan a tu portafolio con su costo original y se quita el asiento de la venta `
        + `(${formatCurrency(sale.netProceedsMXN)} salen de ${getAccount(sale.destinationAccountId)?.name || 'la cuenta destino'}).`;
      if (!confirm(msg)) return;
      try {
        const res = undoInvestmentSale(appState, sale.id);
        persistAndRender(res.ledger === 'reversed'
          ? `Venta de ${sale.ticker} deshecha · asiento inverso con fecha de hoy (el original está en un periodo cerrado)`
          : `Venta de ${sale.ticker} deshecha`);
      } catch (err) {
        alert(err.message || 'No se pudo deshacer la venta');
      }
    });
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

export function bindInvMonthlyReportEvents() {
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
export function openInvestmentModal(existingLot = null, prefill = null) {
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
        <div class="form-label mb-6">Accesos rápidos (toca para llenar)</div>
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
          <p class="fs-11_5 c-secondary m-n4-0-10 lh-1_45">
            💡 ¿Es Mercado Pago, DiDi, Nu u otra app donde depositas y retiras cuando quieres?
            Usa <button id="inv-go-yield" class="link-btn fs-11_5 p-0" type="button">🌱 Cuentas que rinden</button>:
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
              <small class="c-secondary">Resta el monto de tu <strong>GBM+ (Disponible)</strong> o Banco y lo pasa a 📈 Inversiones.</small>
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

      // Comprar con dinero de una cuenta de activo (GBM+, banco...) requiere tener ese saldo
      if (syncLedger) {
        const srcId = document.getElementById('inv-source-acc')?.value || 'acc_gbm_cash';
        const needMXN = round2((currency === 'USD' ? round2(totalInvested * fxRate) : totalInvested) + buyCommMXN);
        const shortfall = getAssetShortfall(srcId, needMXN);
        if (shortfall) {
          showToast(`Saldo insuficiente en ${shortfall.name}: tienes ${formatCurrency(shortfall.balance)} y la compra es de ${formatCurrency(needMXN)}`);
          return;
        }
      }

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

export function openGbmCashModal(initialMode = 'fondear') {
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
        <button class="sheet-close" id="close-modal" type="button" aria-label="Cerrar">✕</button>
      </div>

      <div class="segmented mb-14">
        <button class="seg-btn ${mode === 'fondear' ? 'active' : ''}" data-gbmmode="fondear" type="button">Fondear</button>
        <button class="seg-btn ${mode === 'inicial' ? 'active' : ''}" data-gbmmode="inicial" type="button">Saldo inicial</button>
        <button class="seg-btn ${mode === 'retirar' ? 'active' : ''}" data-gbmmode="retirar" type="button">Retirar</button>
      </div>

      <div class="fs-12_5 c-secondary mb-12">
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
          <p class="fs-12 c-secondary m-0-0-12">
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

      // Retirar de GBM+ o fondear desde un banco: no puede salir más dinero del que hay
      const fromAccId = mode === 'retirar' ? 'acc_gbm_cash' : mode === 'fondear' ? document.getElementById('gbm-other-acc').value : null;
      const shortfall = fromAccId ? getAssetShortfall(fromAccId, amount) : null;
      if (shortfall) {
        showToast(`Saldo insuficiente en ${shortfall.name}: tienes ${formatCurrency(shortfall.balance)}`);
        return;
      }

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

export function openSellInvestmentModal(holding) {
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
      <button class="sheet-close" id="close-modal" type="button" aria-label="Cerrar">✕</button>
    </div>

    <div class="fs-12_5 c-secondary m-0-0-12">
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

      <div class="d-flex gap-8 m-n4-0-12 flex-wrap">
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
          <small class="c-secondary">Registra la ganancia/pérdida real, los impuestos pagados y deposita el dinero neto en la cuenta elegida.</small>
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

export function openQuickPriceModal(holding) {
  const isFixed = holding.assetType === 'renta_fija';
  openModal();
  els.modalSheet.innerHTML = `
    <div class="sheet-handle"></div>
    <div class="sheet-header">
      <h2 class="sheet-title">${isFixed ? `Tasa anual · ${escapeHTML(holding.ticker)}` : `Precio actual · ${escapeHTML(holding.ticker)}`}</h2>
      <button class="sheet-close" id="close-modal" type="button" aria-label="Cerrar">✕</button>
    </div>
    <p class="fs-13 c-secondary m-0-0-12">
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

export function openPriceAlertModal(existingAlert = null, prefillHolding = null) {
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
        <button class="sheet-close" id="close-modal" type="button" aria-label="Cerrar">✕</button>
      </div>

      ${!isEdit && holdings.length > 0 ? `
        <div class="form-label mb-6">Tus acciones / ETFs</div>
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
          ${currentHint ? `<div class="fs-11_5 c-secondary mt-4">${escapeHTML(currentHint)}</div>` : ''}
        </div>

        <div class="form-group">
          <label class="form-label" for="pa-notes">Nota (opcional)</label>
          <input id="pa-notes" class="input" type="text" placeholder="Ej. Punto para vender o comprar más..." value="${escapeHTML(notesVal)}" />
        </div>

        <p class="fs-11_5 c-secondary m-0-0-12 lh-1_4">
          💡 Como BalanceT es 100% local (sin servidor externo), tus alertas se revisan automáticamente al abrir la app, entrar a Inversiones o tocar <strong>🔄 Precios</strong>.
        </p>

        <div class="btn-row">
          ${isEdit ? `<button id="btn-pa-del" class="btn btn-danger" type="button">Eliminar</button>` : ''}
          <button class="btn btn-primary flex-1" type="submit">${isEdit ? 'Guardar alerta' : 'Crear alerta'}</button>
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

export function openMarketApiModal() {
  const s = appState.marketSettings || {};
  openModal();
  els.modalSheet.innerHTML = `
    <div class="sheet-handle"></div>
    <div class="sheet-header">
      <h2 class="sheet-title">Cotizaciones en tiempo real</h2>
      <button class="sheet-close" id="close-modal" type="button" aria-label="Cerrar">✕</button>
    </div>

    <div class="ios-guide mb-14">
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
        <input id="api-sic-proxy" class="input" type="url" placeholder="https://tu-proxy.tu-usuario.workers.dev" autocomplete="off" value="${escapeHTML(s.sicProxyUrl || '')}" aria-describedby="api-sic-proxy-help" />
        <div id="api-sic-proxy-help" class="fs-12 c-muted mt-4">Déjalo vacío para no usar ningún proxy.</div>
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
      // Dejarlo vacío a propósito apaga el proxy (antes volvía el de fábrica al recargar)
      sicProxyDisabled: !sicProxyUrl,
      finnhubKey: document.getElementById('api-finnhub').value.trim(),
      twelveDataKey: document.getElementById('api-twelvedata').value.trim(),
    };
    saveState(appState);
    closeModal();
    await handleRefreshMarketQuotes();
  });
}
