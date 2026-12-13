/**
 * Vistas de módulos avanzados:
 * - Registro (Capturar simple/multi-cuenta + Opciones Predeterminadas + Recurrentes)
 * - Presupuestos mensuales con semáforo
 * - Amortización (Planes + Proyección mensual + Notificaciones/Alertas de Pasivo)
 * - Informes (Balance General, Estado de Resultados, Cierre de Periodo, Ejercicios Anteriores y Reporte Semanal)
 */
import {
  ACCOUNT_TYPES,
  TRANSACTION_KINDS,
  round2,
  formatCurrency,
  getTodayISO,
  getCurrentMonthISO,
  addDaysISO,
  resolveDoubleEntry,
  getTransactionLines,
  getLiabilityCreditsInTx,
  buildTAccounts,
  computeBalanceSheet,
  computeIncomeStatement,
  executePeriodClose,
} from './accounting.js';
import {
  RECURRING_FREQUENCIES,
  processRecurringRules,
  computeBudgetsStatus,
  getExpenseBudgetImpact,
  buildAmortizationSchedule,
  buildInstallmentPaymentTx,
  setInstallmentPaid,
  computeMonthlyAmortizationProjection,
  computeMonthlyCashFlowCalendar,
  generateAlertICS,
  triggerTestNotification,
} from './finance-modules.js';
import { postYieldUntil } from './yield-accounts.js';

/** "+$1.00" / "-$1.00", pero "$0.00" sin signo cuando no hay nada. */
function signedCurrency(amount, sign) {
  return Math.abs(Number(amount) || 0) < 0.005 ? formatCurrency(0) : `${sign}${formatCurrency(amount)}`;
}

function sortAccountsByCode(accounts) {
  return [...accounts].sort((a, b) =>
    String(a.code || '999').localeCompare(String(b.code || '999'), undefined, { numeric: true })
  );
}

function accLabel(acc) {
  if (!acc) return 'Cuenta';
  return `${acc.icon || ''} ${acc.code ? `[${acc.code}] ` : ''}${acc.name}`.trim();
}

/* =========================================================
   MÓDULO 2: REGISTRO (CAPTURAR + RECURRENTES)
   ========================================================= */
export function renderRegistroView(ctx) {
  const { ui, els } = ctx;
  els.main.innerHTML = `
    <div class="segmented">
      <button class="seg-btn ${ui.regSubTab === 'capturar' ? 'active' : ''}" data-regsub="capturar" type="button">✍️ Capturar</button>
      <button class="seg-btn ${ui.regSubTab === 'recurrentes' ? 'active' : ''}" data-regsub="recurrentes" type="button">🔁 Recurrentes (${ctx.appState.recurringRules.length})</button>
    </div>
    <div id="reg-sub-container" class="d-flex flex-col gap-14"></div>
  `;

  els.main.querySelectorAll('[data-regsub]').forEach((btn) => {
    btn.addEventListener('click', () => {
      ui.regSubTab = btn.dataset.regsub;
      renderRegistroView(ctx);
    });
  });

  const container = document.getElementById('reg-sub-container');
  if (ui.regSubTab === 'capturar') {
    renderCapturarSubView(container, ctx);
  } else {
    renderRecurrentesSubView(container, ctx);
  }
}

function renderCapturarSubView(container, ctx) {
  const { appState, ui, escapeHTML } = ctx;
  const accounts = sortAccountsByCode(appState.accounts);
  const activos = accounts.filter((a) => a.type === 'activo');
  const pasivos = accounts.filter((a) => a.type === 'pasivo');
  const ingresos = accounts.filter((a) => a.type === 'ingresos');
  const gastos = accounts.filter((a) => a.type === 'gastos');
  const activosYPasivos = [...activos, ...pasivos];

  const isMulti = Boolean(ui.capMultiMode);
  const kind = ui.capKind || 'gasto';

  let primaryLabel = 'Categoría de gasto';
  let secondaryLabel = 'Pagado con';
  let primaryOptions = gastos;
  let secondaryOptions = activosYPasivos;
  let showSecondary = true;

  if (kind === 'ingreso') {
    primaryLabel = 'Origen del ingreso';
    secondaryLabel = 'Entra a la cuenta';
    primaryOptions = ingresos;
    secondaryOptions = activos;
  } else if (kind === 'transferencia') {
    primaryLabel = 'Cuenta origen (sale)';
    secondaryLabel = 'Cuenta destino (entra)';
    primaryOptions = activos;
    secondaryOptions = activos;
  } else if (kind === 'pago_deuda') {
    primaryLabel = 'Deuda / Pasivo a pagar';
    secondaryLabel = 'Pagado desde';
    primaryOptions = pasivos;
    secondaryOptions = activos;
  } else if (kind === 'saldo_inicial') {
    primaryLabel = 'Cuenta (Activo o Pasivo)';
    primaryOptions = activosYPasivos;
    showSecondary = false;
  } else if (kind === 'poliza') {
    primaryLabel = 'Cargo (Debe)';
    secondaryLabel = 'Abono (Haber)';
    primaryOptions = accounts;
    secondaryOptions = accounts;
  }

  const selPrimary = primaryOptions.some((a) => a.id === ui.capPrimaryId)
    ? ui.capPrimaryId
    : (primaryOptions[0]?.id || '');
  let selSecondary = secondaryOptions.some((a) => a.id === ui.capSecondaryId)
    ? ui.capSecondaryId
    : (secondaryOptions[0]?.id || '');
  if (kind === 'transferencia' && selSecondary === selPrimary && secondaryOptions.length > 1) {
    selSecondary = secondaryOptions[1].id;
  }

  if (!Array.isArray(ui.capMultiLines) || ui.capMultiLines.length < 2) {
    ui.capMultiLines = [
      { accountId: gastos[0]?.id || accounts[0]?.id || '', side: 'debit', amount: '' },
      { accountId: activos[0]?.id || accounts[1]?.id || '', side: 'credit', amount: '' },
    ];
  }

  const recentTxs = [...appState.transactions]
    .sort((a, b) => (b.date || '').localeCompare(a.date || '') || (b.createdAt || 0) - (a.createdAt || 0))
    .slice(0, 5);

  container.innerHTML = `
    <section class="card p-12-14">
      <div class="section-head mb-8">
        <h2 class="section-title fs-14">⚡ Opciones predeterminadas</h2>
        <button id="btn-manage-presets" class="link-btn fs-12_5" type="button">Gestionar</button>
      </div>
      ${appState.presets.length === 0 ? `
        <div class="fs-12_5 c-secondary">Crea accesos rápidos para capturar operaciones frecuentes en 1 toque.</div>
      ` : `
        <div class="preset-chips mb-0">
          ${appState.presets.map((p) => `
            <button class="preset-chip" data-apply-preset="${p.id}" type="button">
              ${(p.lines?.length || 0) > 2 ? '🧩 ' : '⚡ '}${escapeHTML(p.name)}
            </button>
          `).join('')}
        </div>
      `}
    </section>

    <section class="card">
      <div class="d-flex items-center justify-between gap-8 mb-12">
        <h2 class="section-title">${isMulti ? 'Asiento Multi-cuenta' : 'Capturar movimiento'}</h2>
        <button id="btn-toggle-multi" class="pill ${isMulti ? 'active' : ''} p-5-11 fs-12" type="button">
          ${isMulti ? '✓ Multi-cuenta' : '🧩 Multi-cuenta'}
        </button>
      </div>

      ${!isMulti ? `
        <div class="filter-scroll mb-12">
          ${Object.entries(TRANSACTION_KINDS).map(([k, meta]) => `
            <button class="pill ${kind === k ? 'active' : ''}" data-capkind="${k}" type="button">${meta.shortLabel}</button>
          `).join('')}
        </div>
      ` : ''}

      <form id="cap-form">
        <div class="form-group">
          <label class="form-label" for="cap-concept">Concepto</label>
          <input id="cap-concept" class="input" type="text" placeholder="Ej. Comida, Pago TDC, Renta..." required value="${escapeHTML(ui.capConcept || '')}" />
        </div>

        ${!isMulti ? `
          <div class="form-row">
            <div class="form-group">
              <label class="form-label" for="cap-amount">Monto ($ MXN)</label>
              <input id="cap-amount" class="input num" type="number" inputmode="decimal" step="0.01" min="0.01" placeholder="0.00" required value="${escapeHTML(ui.capAmount || '')}" />
            </div>
            <div class="form-group">
              <label class="form-label" for="cap-date">Fecha</label>
              <input id="cap-date" class="input" type="date" required value="${escapeHTML(ui.capDate || getTodayISO())}" />
            </div>
          </div>

          <div class="${showSecondary ? 'form-row' : ''}">
            <div class="form-group">
              <label class="form-label" for="cap-primary">${primaryLabel}</label>
              <select id="cap-primary" class="select">
                ${primaryOptions.map((a) => `<option value="${a.id}" ${a.id === selPrimary ? 'selected' : ''}>${escapeHTML(accLabel(a))}</option>`).join('')}
              </select>
            </div>
            ${showSecondary ? `
              <div class="form-group">
                <label class="form-label" for="cap-secondary">${secondaryLabel}</label>
                <select id="cap-secondary" class="select">
                  ${secondaryOptions.map((a) => `<option value="${a.id}" ${a.id === selSecondary ? 'selected' : ''}>${escapeHTML(accLabel(a))}</option>`).join('')}
                </select>
              </div>
            ` : ''}
          </div>

          ${kind === 'poliza' || kind === 'transferencia' ? `
            <div class="invert-row">
              <button id="btn-invert-accounts" class="link-btn fs-12_5" type="button">⇄ Invertir Cargo y Abono</button>
            </div>
          ` : ''}
        ` : `
          <div class="form-group">
            <label class="form-label" for="cap-date">Fecha</label>
            <input id="cap-date" class="input" type="date" required value="${escapeHTML(ui.capDate || getTodayISO())}" />
          </div>

          <div class="mb-8">
            <div class="d-flex justify-between items-center mb-6">
              <span class="form-label">Líneas del asiento (mínimo 2 cuentas)</span>
              <button id="btn-add-multi-line" class="link-btn fs-12_5" type="button">+ Agregar cuenta</button>
            </div>
            <div id="multi-lines-list">
              ${ui.capMultiLines.map((line, idx) => `
                <div class="multi-line-row" data-mline="${idx}">
                  <select class="select" data-ml-acc="${idx}" aria-label="Cuenta">
                    ${accounts.map((a) => `<option value="${a.id}" ${a.id === line.accountId ? 'selected' : ''}>${escapeHTML(accLabel(a))}</option>`).join('')}
                  </select>
                  <select class="select" data-ml-side="${idx}" aria-label="Cargo o abono">
                    <option value="debit" ${line.side === 'debit' ? 'selected' : ''}>Cargo</option>
                    <option value="credit" ${line.side === 'credit' ? 'selected' : ''}>Abono</option>
                  </select>
                  <input class="input num" data-ml-amt="${idx}" aria-label="Monto" type="number" inputmode="decimal" step="0.01" min="0.01" placeholder="0.00" value="${escapeHTML(line.amount)}" />
                  <button class="mini-icon-btn danger op-35" data-ml-del="${idx}" type="button" title="Quitar" aria-label="Quitar cuenta" ${ui.capMultiLines.length <= 2 ? 'disabled' : ''}>✕</button>
                </div>
              `).join('')}
            </div>
            <div id="multi-balance-bar" class="balance-banner" style="margin-top:8px;"></div>
          </div>
        `}

        <div id="cap-budget-indicator"></div>

        ${!isMulti ? `
          <div class="asiento-preview">
            <div class="asiento-preview-title">Asiento automático (Inicia "Por revisar")</div>
            <div class="asiento-grid">
              <div class="asiento-side">
                <small>Cargo (Debe)</small>
                <strong id="cap-prev-debit">—</strong>
                <span id="cap-prev-debit-amt" class="num text-accent">$0.00</span>
              </div>
              <div class="asiento-side">
                <small>Abono (Haber)</small>
                <strong id="cap-prev-credit">—</strong>
                <span id="cap-prev-credit-amt" class="num text-green">$0.00</span>
              </div>
            </div>
          </div>
        ` : ''}

        <div class="form-group">
          <label class="form-label" for="cap-notes">Notas (opcional)</label>
          <input id="cap-notes" class="input" type="text" placeholder="Detalle adicional..." value="${escapeHTML(ui.capNotes || '')}" />
        </div>

        <button class="btn btn-primary" type="submit">Guardar asiento</button>
      </form>
    </section>

    <section>
      <div class="section-head">
        <h2 class="section-title">Movimientos recientes</h2>
        <button id="btn-jump-diario" class="link-btn" type="button">Ir al Diario →</button>
      </div>
      ${recentTxs.length === 0 ? `
        <div class="card text-center c-secondary fs-13">
          Tus últimos movimientos aparecerán aquí en cuanto captures el primero.
        </div>
      ` : `
        <div class="list-stack">
          ${recentTxs.map((tx) => ctx.renderTxRowHTML(tx)).join('')}
        </div>
      `}
    </section>
  `;

  const saveFormDraft = () => {
    ui.capConcept = document.getElementById('cap-concept')?.value || '';
    ui.capDate = document.getElementById('cap-date')?.value || getTodayISO();
    ui.capNotes = document.getElementById('cap-notes')?.value || '';
    if (!isMulti) {
      ui.capAmount = document.getElementById('cap-amount')?.value || '';
      ui.capPrimaryId = document.getElementById('cap-primary')?.value || '';
      ui.capSecondaryId = document.getElementById('cap-secondary')?.value || '';
    }
  };

  const updateLiveIndicators = () => {
    const dateVal = document.getElementById('cap-date')?.value || getTodayISO();
    const monthISO = dateVal.slice(0, 7);
    const budgetBox = document.getElementById('cap-budget-indicator');

    if (!isMulti) {
      const amount = Number(document.getElementById('cap-amount')?.value) || 0;
      const pId = document.getElementById('cap-primary')?.value || '';
      const sId = document.getElementById('cap-secondary')?.value || '';
      const { debitAccountId, creditAccountId } = resolveDoubleEntry({
        kind,
        primaryAccountId: pId,
        secondaryAccountId: sId,
        accounts: appState.accounts,
      });
      const dAcc = appState.accounts.find((a) => a.id === debitAccountId);
      const cAcc = appState.accounts.find((a) => a.id === creditAccountId);

      const dEl = document.getElementById('cap-prev-debit');
      const cEl = document.getElementById('cap-prev-credit');
      if (dEl) dEl.textContent = dAcc ? accLabel(dAcc) : '—';
      if (cEl) cEl.textContent = cAcc ? accLabel(cAcc) : '—';
      const dAmt = document.getElementById('cap-prev-debit-amt');
      const cAmt = document.getElementById('cap-prev-credit-amt');
      if (dAmt) dAmt.textContent = formatCurrency(amount);
      if (cAmt) cAmt.textContent = formatCurrency(amount);

      // CU-08: Indicador compacto de presupuesto disponible al capturar gasto
      if (budgetBox) {
        const impact = dAcc?.type === 'gastos'
          ? getExpenseBudgetImpact(dAcc.id, amount, appState.transactions, appState.accounts, appState.budgets, monthISO)
          : null;
        if (impact) {
          budgetBox.innerHTML = `
            <div class="budget-indicator level-${impact.projectedLevel}">
              <div class="d-flex justify-between fw-700">
                <span>🎯 Presupuesto ${escapeHTML(impact.account.name)}</span>
                <span class="num">${impact.projectedPct}% del mes</span>
              </div>
              <div class="d-flex justify-between fs-12">
                <span>Disponible ahora: <strong class="num">${formatCurrency(impact.remaining)}</strong></span>
                <span>Tras captura: <strong class="num">${impact.projectedRemaining >= 0 ? formatCurrency(impact.projectedRemaining) : `Excedido ${formatCurrency(Math.abs(impact.projectedRemaining))}`}</strong></span>
              </div>
            </div>
          `;
        } else {
          budgetBox.innerHTML = '';
        }
      }
    } else {
      // Multi-cuenta balance validation
      let sumD = 0;
      let sumC = 0;
      const expenseImpactCards = [];
      ui.capMultiLines.forEach((l) => {
        const amt = round2(Number(l.amount) || 0);
        if (l.side === 'debit') {
          sumD = round2(sumD + amt);
          const acc = appState.accounts.find((a) => a.id === l.accountId);
          if (acc?.type === 'gastos') {
            const imp = getExpenseBudgetImpact(acc.id, amt, appState.transactions, appState.accounts, appState.budgets, monthISO);
            if (imp) expenseImpactCards.push(imp);
          }
        } else {
          sumC = round2(sumC + amt);
        }
      });

      const diff = round2(sumD - sumC);
      const isOk = sumD > 0 && Math.abs(diff) < 0.01;
      const bar = document.getElementById('multi-balance-bar');
      if (bar) {
        bar.className = `balance-banner ${isOk ? 'balanced' : ''}`;
        bar.innerHTML = `
          <div>
            <div class="balance-banner-title">${isOk ? '✅ Partida doble cuadrada' : '⚖️ Diferencia: ' + formatCurrency(Math.abs(diff))}</div>
            <div class="fs-11 c-secondary">Debe y Haber deben coincidir exactamente</div>
          </div>
          <div class="balance-banner-nums num">
            <div>Debe: <strong>${formatCurrency(sumD)}</strong></div>
            <div>Haber: <strong>${formatCurrency(sumC)}</strong></div>
          </div>
        `;
      }

      if (budgetBox) {
        budgetBox.innerHTML = expenseImpactCards
          .map((impact) => `
            <div class="budget-indicator level-${impact.projectedLevel}">
              <div class="d-flex justify-between fw-700">
                <span>🎯 ${escapeHTML(impact.account.name)}</span>
                <span class="num">${impact.projectedPct}% (${impact.projectedRemaining >= 0 ? 'Disp. ' + formatCurrency(impact.projectedRemaining) : 'Excedido ' + formatCurrency(Math.abs(impact.projectedRemaining))})</span>
              </div>
            </div>
          `)
          .join('');
      }
    }
  };

  document.getElementById('btn-toggle-multi')?.addEventListener('click', () => {
    saveFormDraft();
    ui.capMultiMode = !ui.capMultiMode;
    renderCapturarSubView(container, ctx);
  });

  container.querySelectorAll('[data-capkind]').forEach((btn) => {
    btn.addEventListener('click', () => {
      saveFormDraft();
      ui.capKind = btn.dataset.capkind;
      renderCapturarSubView(container, ctx);
    });
  });

  document.getElementById('btn-invert-accounts')?.addEventListener('click', () => {
    saveFormDraft();
    const tmp = ui.capPrimaryId;
    ui.capPrimaryId = ui.capSecondaryId;
    ui.capSecondaryId = tmp;
    renderCapturarSubView(container, ctx);
  });

  document.getElementById('btn-add-multi-line')?.addEventListener('click', () => {
    saveFormDraft();
    ui.capMultiLines.push({ accountId: accounts[0]?.id || '', side: 'credit', amount: '' });
    renderCapturarSubView(container, ctx);
  });

  container.querySelectorAll('[data-ml-acc]').forEach((sel) => {
    sel.addEventListener('change', (e) => {
      ui.capMultiLines[Number(sel.dataset.mlAcc)].accountId = e.target.value;
      updateLiveIndicators();
    });
  });

  container.querySelectorAll('[data-ml-side]').forEach((sel) => {
    sel.addEventListener('change', (e) => {
      ui.capMultiLines[Number(sel.dataset.mlSide)].side = e.target.value;
      updateLiveIndicators();
    });
  });

  container.querySelectorAll('[data-ml-amt]').forEach((inp) => {
    inp.addEventListener('input', (e) => {
      ui.capMultiLines[Number(inp.dataset.mlAmt)].amount = e.target.value;
      updateLiveIndicators();
    });
  });

  container.querySelectorAll('[data-ml-del]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (ui.capMultiLines.length <= 2) return;
      saveFormDraft();
      ui.capMultiLines.splice(Number(btn.dataset.mlDel), 1);
      renderCapturarSubView(container, ctx);
    });
  });

  // CU-10: Aplicar Opción Predeterminada (2 cuentas -> simple/póliza; 3+ -> multi-cuenta)
  container.querySelectorAll('[data-apply-preset]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const preset = appState.presets.find((p) => p.id === btn.dataset.applyPreset);
      if (!preset) return;
      const lines = preset.lines || [];
      ui.capConcept = preset.concept || preset.name;
      if (lines.length >= 3) {
        ui.capMultiMode = true;
        ui.capMultiLines = lines.map((l) => ({
          accountId: l.accountId,
          side: l.side === 'credit' ? 'credit' : 'debit',
          amount: '',
        }));
      } else if (lines.length === 2) {
        ui.capMultiMode = false;
        const dLine = lines.find((l) => l.side === 'debit') || lines[0];
        const cLine = lines.find((l) => l.side === 'credit') || lines[1];
        ui.capKind = 'poliza';
        ui.capPrimaryId = dLine.accountId;
        ui.capSecondaryId = cLine.accountId;
      }
      ctx.showToast(`Plantilla "${preset.name}" aplicada`);
      renderCapturarSubView(container, ctx);
    });
  });

  document.getElementById('btn-manage-presets')?.addEventListener('click', () => openPresetsManagerModal(ctx));
  document.getElementById('btn-jump-diario')?.addEventListener('click', () => {
    ui.contaSubTab = 'diario';
    ctx.navigateToTab('contabilidad');
  });

  document.getElementById('cap-amount')?.addEventListener('input', updateLiveIndicators);
  document.getElementById('cap-primary')?.addEventListener('change', updateLiveIndicators);
  document.getElementById('cap-secondary')?.addEventListener('change', updateLiveIndicators);
  document.getElementById('cap-date')?.addEventListener('change', updateLiveIndicators);

  document.getElementById('cap-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const concept = document.getElementById('cap-concept').value.trim();
    const date = document.getElementById('cap-date').value || getTodayISO();
    const notes = document.getElementById('cap-notes').value.trim();
    if (!concept) return;

    let newTx;

    if (!isMulti) {
      const amount = round2(Number(document.getElementById('cap-amount').value) || 0);
      const primaryAccountId = document.getElementById('cap-primary').value;
      const secondaryAccountId = document.getElementById('cap-secondary')?.value || '';
      if (amount <= 0) {
        ctx.showToast('Ingresa un monto mayor a 0');
        return;
      }
      if ((kind === 'transferencia' || kind === 'poliza') && primaryAccountId === secondaryAccountId) {
        ctx.showToast('Elige cuentas diferentes para Cargo y Abono');
        return;
      }
      const { debitAccountId, creditAccountId } = resolveDoubleEntry({
        kind,
        primaryAccountId,
        secondaryAccountId,
        accounts: appState.accounts,
      });

      newTx = {
        id: `tx_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        kind,
        date,
        amount,
        concept,
        primaryAccountId,
        secondaryAccountId,
        debitAccountId,
        creditAccountId,
        lines: [
          { accountId: debitAccountId, side: 'debit', amount },
          { accountId: creditAccountId, side: 'credit', amount },
        ],
        reviewStatus: 'pending',
        notes,
        createdAt: Date.now(),
      };
    } else {
      const cleanLines = ui.capMultiLines
        .map((l) => ({ accountId: l.accountId, side: l.side, amount: round2(Number(l.amount) || 0) }))
        .filter((l) => l.accountId && l.amount > 0);
      const sumD = round2(cleanLines.filter((l) => l.side === 'debit').reduce((s, l) => s + l.amount, 0));
      const sumC = round2(cleanLines.filter((l) => l.side === 'credit').reduce((s, l) => s + l.amount, 0));
      if (cleanLines.length < 2 || sumD <= 0 || Math.abs(sumD - sumC) >= 0.01) {
        ctx.showToast('En modo multi-cuenta el total de Cargo debe igualar exactamente al de Abono');
        return;
      }

      newTx = {
        id: `tx_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        kind: 'poliza',
        date,
        amount: sumD,
        concept,
        debitAccountId: cleanLines.find((l) => l.side === 'debit')?.accountId || '',
        creditAccountId: cleanLines.find((l) => l.side === 'credit')?.accountId || '',
        lines: cleanLines,
        reviewStatus: 'pending',
        notes,
        createdAt: Date.now(),
      };
    }

    appState.transactions.push(newTx);
    ui.capConcept = '';
    ui.capAmount = '';
    ui.capNotes = '';
    if (isMulti) {
      ui.capMultiLines = ui.capMultiLines.map((l) => ({ ...l, amount: '' }));
    }

    ctx.persistAndRender('Asiento guardado (Por revisar)');

    // CU-09: Si incluye abono a un Pasivo, ofrecer programar alerta inmediata
    const liabCredits = getLiabilityCreditsInTx(newTx, appState.accounts);
    if (liabCredits.length > 0) {
      const first = liabCredits[0];
      openPostLiabilityPromptModal(ctx, newTx, first.account, first.amount);
    }
  });

  ctx.bindTxRowEvents();
  updateLiveIndicators();
}

function openPostLiabilityPromptModal(ctx, tx, pasivoAcc, amount) {
  const { els, escapeHTML } = ctx;
  ctx.openModal();
  els.modalSheet.innerHTML = `
    <div class="sheet-handle"></div>
    <div class="sheet-header">
      <h2 class="sheet-title">🔔 Abono a Pasivo detectado</h2>
      <button class="sheet-close" id="close-modal" type="button" aria-label="Cerrar">✕</button>
    </div>
    <p class="fs-13_5 c-secondary m-0-0-14 lh-1_45">
      Registraste un abono a <strong>${escapeHTML(pasivoAcc.icon + ' ' + pasivoAcc.name)}</strong> por <strong class="num">${formatCurrency(amount)}</strong> (${escapeHTML(tx.concept)}).<br>
      ¿Quieres programar una notificación / recordatorio de pago ahora mismo?
    </p>
    <div class="btn-row">
      <button id="btn-skip-alert" class="btn btn-secondary flex-1" type="button">Ahora no</button>
      <button id="btn-setup-alert" class="btn btn-primary flex-1" type="button">🔔 Programar alerta</button>
    </div>
  `;
  document.getElementById('close-modal').addEventListener('click', ctx.closeModal);
  document.getElementById('btn-skip-alert').addEventListener('click', ctx.closeModal);
  document.getElementById('btn-setup-alert').addEventListener('click', () => {
    ctx.openAlertModal(null, {
      targetType: 'operacion',
      accountId: pasivoAcc.id,
      txId: tx.id,
      amount,
      title: `Pagar ${pasivoAcc.name}: ${tx.concept}`,
    });
  });
}

/* CU-11: CRUD de Opciones Predeterminadas */
export function openPresetsManagerModal(ctx) {
  const { appState, els, escapeHTML } = ctx;
  const accounts = sortAccountsByCode(appState.accounts);

  const renderList = () => {
    els.modalSheet.innerHTML = `
      <div class="sheet-handle"></div>
      <div class="sheet-header">
        <h2 class="sheet-title">⚡ Opciones predeterminadas</h2>
        <button class="sheet-close" id="close-modal" type="button" aria-label="Cerrar">✕</button>
      </div>
      <button id="btn-new-preset" class="btn btn-primary btn-sm w-full mb-12" type="button">+ Nueva opción predeterminada</button>
      ${appState.presets.length === 0 ? `
        <div class="empty-state"><p class="empty-desc m-0">Sin plantillas aún.</p></div>
      ` : `
        <div class="list-stack">
          ${appState.presets.map((p) => {
            const desc = (p.lines || []).map((l) => {
              const a = accounts.find((x) => x.id === l.accountId);
              return `${l.side === 'debit' ? 'Debe' : 'Haber'}: ${a?.name || '?'}`;
            }).join(' · ');
            return `
              <div class="account-manage-item flex-col items-stretch gap-6">
                <div class="d-flex justify-between items-center gap-8">
                  <strong>${escapeHTML(p.name)}</strong>
                  <div class="d-flex gap-6">
                    <button class="link-btn fs-12" data-edit-preset="${p.id}" type="button">Editar</button>
                    <button class="link-btn text-red fs-12" data-del-preset="${p.id}" type="button">Borrar</button>
                  </div>
                </div>
                <div class="fs-11_5 c-secondary">${escapeHTML(desc)}</div>
              </div>
            `;
          }).join('')}
        </div>
      `}
    `;
    document.getElementById('close-modal').addEventListener('click', ctx.closeModal);
    document.getElementById('btn-new-preset').addEventListener('click', () => renderEditor(null));
    els.modalSheet.querySelectorAll('[data-edit-preset]').forEach((b) => {
      b.addEventListener('click', () => {
        const found = appState.presets.find((p) => p.id === b.dataset.editPreset);
        if (found) renderEditor(found);
      });
    });
    els.modalSheet.querySelectorAll('[data-del-preset]').forEach((b) => {
      b.addEventListener('click', () => {
        appState.presets = appState.presets.filter((p) => p.id !== b.dataset.delPreset);
        ctx.persistAndRender('Plantilla eliminada');
        renderList();
      });
    });
  };

  const renderEditor = (existing) => {
    const isEdit = Boolean(existing);
    let lines = existing?.lines?.length >= 2
      ? existing.lines.map((l) => ({ ...l }))
      : [
          { accountId: accounts[0]?.id || '', side: 'debit' },
          { accountId: accounts[1]?.id || accounts[0]?.id || '', side: 'credit' },
        ];
    let nameVal = existing?.name || '';
    let conceptVal = existing?.concept || '';

    const draw = () => {
      els.modalSheet.innerHTML = `
        <div class="sheet-handle"></div>
        <div class="sheet-header">
          <h2 class="sheet-title">${isEdit ? 'Editar plantilla' : 'Nueva plantilla'}</h2>
          <button class="sheet-close" id="btn-back-presets" type="button" aria-label="Volver a la lista">←</button>
        </div>
        <form id="preset-form">
          <div class="form-group">
            <label class="form-label" for="pr-name">Nombre del acceso rápido</label>
            <input id="pr-name" class="input" type="text" required placeholder="Ej. Gasolina con TDC" value="${escapeHTML(nameVal)}" />
          </div>
          <div class="form-group">
            <label class="form-label" for="pr-concept">Concepto sugerido</label>
            <input id="pr-concept" class="input" type="text" placeholder="Ej. Carga de gasolina" value="${escapeHTML(conceptVal)}" />
          </div>
          <div class="d-flex justify-between items-center mb-6">
            <span class="form-label">Cuentas vinculadas (2 o más)</span>
            <button id="btn-pr-addline" class="link-btn fs-12_5" type="button">+ Cuenta</button>
          </div>
          ${lines.map((l, idx) => `
            <div class="d-grid cols-1fr-92-32 gap-6 mb-7">
              <select class="select p-8 fs-13_5" data-pr-acc="${idx}">
                ${accounts.map((a) => `<option value="${a.id}" ${a.id === l.accountId ? 'selected' : ''}>${escapeHTML(accLabel(a))}</option>`).join('')}
              </select>
              <select class="select p-8 fs-13_5" data-pr-side="${idx}">
                <option value="debit" ${l.side === 'debit' ? 'selected' : ''}>Cargo</option>
                <option value="credit" ${l.side === 'credit' ? 'selected' : ''}>Abono</option>
              </select>
              <button class="mini-icon-btn danger op-35" data-pr-del="${idx}" type="button" aria-label="Quitar línea" ${lines.length <= 2 ? 'disabled' : ''}>✕</button>
            </div>
          `).join('')}
          <button class="btn btn-primary mt-8" type="submit">Guardar plantilla</button>
        </form>
      `;

      document.getElementById('btn-back-presets').addEventListener('click', renderList);
      document.getElementById('btn-pr-addline').addEventListener('click', () => {
        nameVal = document.getElementById('pr-name').value;
        conceptVal = document.getElementById('pr-concept').value;
        lines.push({ accountId: accounts[0]?.id || '', side: 'credit' });
        draw();
      });
      els.modalSheet.querySelectorAll('[data-pr-acc]').forEach((s) => {
        s.addEventListener('change', (e) => { lines[Number(s.dataset.prAcc)].accountId = e.target.value; });
      });
      els.modalSheet.querySelectorAll('[data-pr-side]').forEach((s) => {
        s.addEventListener('change', (e) => { lines[Number(s.dataset.prSide)].side = e.target.value; });
      });
      els.modalSheet.querySelectorAll('[data-pr-del]').forEach((b) => {
        b.addEventListener('click', () => {
          if (lines.length <= 2) return;
          nameVal = document.getElementById('pr-name').value;
          conceptVal = document.getElementById('pr-concept').value;
          lines.splice(Number(b.dataset.prDel), 1);
          draw();
        });
      });
      document.getElementById('preset-form').addEventListener('submit', (e) => {
        e.preventDefault();
        const hasD = lines.some((l) => l.side === 'debit');
        const hasC = lines.some((l) => l.side === 'credit');
        if (!hasD || !hasC) {
          ctx.showToast('Incluye al menos un Cargo y un Abono');
          return;
        }
        const payload = {
          id: existing?.id || `preset_${Date.now()}`,
          name: document.getElementById('pr-name').value.trim(),
          concept: document.getElementById('pr-concept').value.trim(),
          lines,
        };
        if (isEdit) {
          const i = appState.presets.findIndex((p) => p.id === existing.id);
          if (i >= 0) appState.presets[i] = payload;
        } else {
          appState.presets.push(payload);
        }
        ctx.persistAndRender('Plantilla guardada');
        renderList();
      });
    };
    draw();
  };

  ctx.openModal();
  renderList();
}

/* CU-13 & CU-14: Submódulo Recurrentes */
function renderRecurrentesSubView(container, ctx) {
  const { appState, escapeHTML } = ctx;
  const rules = appState.recurringRules || [];
  const activeRules = rules.filter((r) => !r.paused);

  const monthlyFactor = (freq) => (freq === 'semanal' ? 4 : freq === 'quincenal' ? 2 : 1);

  let paymentsNominal = 0;
  let paymentsMonthly = 0;
  let paymentsCount = 0;
  let incomeMonthly = 0;
  let allActiveNominal = 0;
  let allActiveMonthly = 0;

  for (const r of activeRules) {
    const amt = round2(Number(r.amount) || 0);
    const mult = monthlyFactor(r.frequency);
    const dAcc = appState.accounts.find((a) => a.id === r.debitAccountId);
    const cAcc = appState.accounts.find((a) => a.id === r.creditAccountId);

    allActiveNominal = round2(allActiveNominal + amt);
    allActiveMonthly = round2(allActiveMonthly + amt * mult);

    if (cAcc?.type === 'ingresos') {
      incomeMonthly = round2(incomeMonthly + amt * mult);
    } else if (dAcc?.type === 'gastos' || dAcc?.type === 'pasivo') {
      paymentsNominal = round2(paymentsNominal + amt);
      paymentsMonthly = round2(paymentsMonthly + amt * mult);
      paymentsCount += 1;
    }
  }

  container.innerHTML = `
    <section class="card hero-card hero-bg-recurrentes">
      <div class="report-hero-top">
        <div class="hero-label">Total pagos recurrentes (al mes)</div>
        <div class="savings-pill">${activeRules.length} ${activeRules.length === 1 ? 'activa' : 'activas'}</div>
      </div>
      <div class="report-hero-amount num">${formatCurrency(paymentsMonthly)}</div>
      <div class="hero-grid">
        <div class="hero-mini">
          <span>Suma pagos (${paymentsCount})</span>
          <strong class="num">${formatCurrency(paymentsNominal)}</strong>
        </div>
        <div class="hero-mini">
          <span>${incomeMonthly > 0 ? 'Ingresos rec. / mes' : 'Suma general (todas)'}</span>
          <strong class="num">${incomeMonthly > 0 ? `${signedCurrency(incomeMonthly, '+')}` : formatCurrency(allActiveMonthly)}</strong>
        </div>
      </div>
    </section>

    <div class="btn-row mt-0">
      <button id="btn-new-rec" class="btn btn-primary btn-sm flex-1" type="button">+ Nueva regla recurrente</button>
      <button id="btn-run-rec" class="btn btn-secondary btn-sm" type="button">▶ Generar vencidas</button>
    </div>

    ${rules.length === 0 ? `
      <div class="empty-state">
        <div class="empty-icon">🔁</div>
        <h3 class="empty-title">Sin reglas recurrentes</h3>
        <p class="empty-desc">Automatiza rentas, suscripciones, becas o sueldos. Al abrir la app se generarán solos en el Diario sin duplicarse.</p>
      </div>
    ` : `
      <div class="list-stack">
        ${rules.map((r) => {
          const dAcc = appState.accounts.find((a) => a.id === r.debitAccountId);
          const cAcc = appState.accounts.find((a) => a.id === r.creditAccountId);
          const freqTxt = r.frequency === 'dia_mes'
            ? `Día ${r.dayOfMonth} de cada mes`
            : (RECURRING_FREQUENCIES[r.frequency]?.label || r.frequency);
          return `
            <article class="rule-card ${r.paused ? 'paused' : ''}">
              <div class="d-flex justify-between items-start gap-8">
                <div>
                  <div class="fs-15 fw-750">${escapeHTML(r.concept)} ${r.paused ? '<span class="tag">Pausada</span>' : '<span class="tag bg-green-soft c-green bc-transparent">Activa</span>'}</div>
                  <div class="fs-12 c-secondary mt-2">${escapeHTML(freqTxt)} · Inicio: ${ctx.formatDateShort(r.startDate)}</div>
                </div>
                <strong class="num fs-15">${formatCurrency(r.amount)}</strong>
              </div>
              <div class="fs-12 c-muted">
                Debe: ${escapeHTML(dAcc?.name || '?')} · Haber: ${escapeHTML(cAcc?.name || '?')}
              </div>
              <div class="d-flex gap-8 justify-end">
                <button class="link-btn fs-12_5" data-toggle-rec="${r.id}" type="button">${r.paused ? '▶ Reanudar' : '⏸ Pausar'}</button>
                <button class="link-btn fs-12_5" data-edit-rec="${r.id}" type="button">Editar</button>
                <button class="link-btn text-red fs-12_5" data-del-rec="${r.id}" type="button">Eliminar</button>
              </div>
            </article>
          `;
        }).join('')}
      </div>
    `}
  `;

  document.getElementById('btn-new-rec')?.addEventListener('click', () => openRecurringModal(ctx, null));
  document.getElementById('btn-run-rec')?.addEventListener('click', () => {
    const count = processRecurringRules(appState, getTodayISO());
    ctx.persistAndRender(count > 0 ? `${count} asientos recurrentes generados` : 'No había asientos recurrentes pendientes por generar');
  });

  container.querySelectorAll('[data-toggle-rec]').forEach((b) => {
    b.addEventListener('click', () => {
      const rule = appState.recurringRules.find((r) => r.id === b.dataset.toggleRec);
      if (!rule) return;
      rule.paused = !rule.paused;
      ctx.persistAndRender(rule.paused ? 'Regla pausada' : 'Regla reanudada');
    });
  });

  container.querySelectorAll('[data-edit-rec]').forEach((b) => {
    b.addEventListener('click', () => {
      const rule = appState.recurringRules.find((r) => r.id === b.dataset.editRec);
      if (rule) openRecurringModal(ctx, rule);
    });
  });

  container.querySelectorAll('[data-del-rec]').forEach((b) => {
    b.addEventListener('click', () => {
      if (!confirm('¿Eliminar esta regla recurrente? (Los asientos ya generados se conservarán.)')) return;
      appState.recurringRules = appState.recurringRules.filter((r) => r.id !== b.dataset.delRec);
      ctx.persistAndRender('Regla eliminada');
    });
  });
}

function openRecurringModal(ctx, existing) {
  const { appState, els, escapeHTML } = ctx;
  const isEdit = Boolean(existing);
  const accounts = sortAccountsByCode(appState.accounts);
  const freq = existing?.frequency || 'mensual';

  ctx.openModal();
  els.modalSheet.innerHTML = `
    <div class="sheet-handle"></div>
    <div class="sheet-header">
      <h2 class="sheet-title">${isEdit ? 'Editar regla recurrente' : 'Nueva regla recurrente'}</h2>
      <button class="sheet-close" id="close-modal" type="button" aria-label="Cerrar">✕</button>
    </div>
    <form id="rec-form">
      <div class="form-group">
        <label class="form-label" for="rec-concept">Concepto</label>
        <input id="rec-concept" class="input" type="text" required placeholder="Ej. Renta, Spotify, Beca..." value="${escapeHTML(existing?.concept || '')}" />
      </div>
      <div class="form-row">
        <div class="form-group">
          <label class="form-label" for="rec-amount">Monto ($ MXN)</label>
          <input id="rec-amount" class="input num" type="number" inputmode="decimal" step="0.01" min="0.01" required value="${existing ? existing.amount : ''}" />
        </div>
        <div class="form-group">
          <label class="form-label" for="rec-start">Fecha de inicio</label>
          <input id="rec-start" class="input" type="date" required value="${existing?.startDate || getTodayISO()}" />
        </div>
      </div>
      <div class="form-row">
        <div class="form-group">
          <label class="form-label" for="rec-debit">Cuenta Cargo (Debe)</label>
          <select id="rec-debit" class="select">
            ${accounts.map((a) => `<option value="${a.id}" ${a.id === (existing?.debitAccountId || 'acc_servicios') ? 'selected' : ''}>${escapeHTML(accLabel(a))}</option>`).join('')}
          </select>
        </div>
        <div class="form-group">
          <label class="form-label" for="rec-credit">Cuenta Abono (Haber)</label>
          <select id="rec-credit" class="select">
            ${accounts.map((a) => `<option value="${a.id}" ${a.id === (existing?.creditAccountId || 'acc_banco') ? 'selected' : ''}>${escapeHTML(accLabel(a))}</option>`).join('')}
          </select>
        </div>
      </div>
      <div class="form-row">
        <div class="form-group">
          <label class="form-label" for="rec-freq">Frecuencia</label>
          <select id="rec-freq" class="select">
            ${Object.entries(RECURRING_FREQUENCIES).map(([k, m]) => `<option value="${k}" ${freq === k ? 'selected' : ''}>${m.label}</option>`).join('')}
          </select>
        </div>
        <div id="rec-day-wrap" class="form-group ${freq === 'dia_mes' ? '' : 'hidden'}">
          <label class="form-label" for="rec-day">Día del mes (1–31)</label>
          <input id="rec-day" class="input num" type="number" min="1" max="31" value="${existing?.dayOfMonth || 1}" />
        </div>
      </div>
      <button class="btn btn-primary" type="submit">${isEdit ? 'Guardar cambios' : 'Crear regla'}</button>
    </form>
  `;

  document.getElementById('close-modal').addEventListener('click', ctx.closeModal);
  document.getElementById('rec-freq').addEventListener('change', (e) => {
    document.getElementById('rec-day-wrap').classList.toggle('hidden', e.target.value !== 'dia_mes');
  });

  document.getElementById('rec-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const debitAccountId = document.getElementById('rec-debit').value;
    const creditAccountId = document.getElementById('rec-credit').value;
    if (debitAccountId === creditAccountId) {
      ctx.showToast('Elige cuentas diferentes para Cargo y Abono');
      return;
    }
    const payload = {
      id: existing?.id || `rec_${Date.now()}`,
      concept: document.getElementById('rec-concept').value.trim(),
      amount: round2(Number(document.getElementById('rec-amount').value) || 0),
      debitAccountId,
      creditAccountId,
      frequency: document.getElementById('rec-freq').value,
      dayOfMonth: Number(document.getElementById('rec-day').value) || 1,
      startDate: document.getElementById('rec-start').value || getTodayISO(),
      paused: existing?.paused || false,
    };

    if (isEdit) {
      const idx = appState.recurringRules.findIndex((r) => r.id === existing.id);
      if (idx >= 0) appState.recurringRules[idx] = payload;
    } else {
      appState.recurringRules.push(payload);
    }
    const generated = processRecurringRules(appState, getTodayISO());
    ctx.closeModal();
    ctx.persistAndRender(generated > 0 ? `Regla guardada y ${generated} asiento(s) generado(s)` : 'Regla recurrente guardada');
  });
}

/* =========================================================
   MÓDULO 4: PRESUPUESTOS (CU-24, CU-25)
   ========================================================= */
export function renderPresupuestosView(ctx) {
  const { appState, ui, els, escapeHTML } = ctx;
  const monthISO = ui.budgetMonth || getCurrentMonthISO();
  const status = computeBudgetsStatus(appState.transactions, appState.accounts, appState.budgets, monthISO);
  const expenseAccounts = sortAccountsByCode(appState.accounts.filter((a) => a.type === 'gastos'));

  els.main.innerHTML = `
    <div class="search-bar">
      <input id="budget-month-picker" aria-label="Mes del presupuesto" class="input maxw-55p" type="month" value="${monthISO}" />
      <button id="btn-new-budget" class="btn btn-primary btn-sm flex-1" type="button">+ Límite mensual</button>
    </div>

    <section class="card hero-card hero-bg-presupuestos">
      <div class="report-hero-top">
        <div class="hero-label">Presupuesto global · ${escapeHTML(ctx.formatMonthLabel(monthISO))}</div>
        <div class="savings-pill">${status.totalPct}% usado</div>
      </div>
      <div class="report-hero-amount num">${formatCurrency(status.totalSpent)} <span class="fs-15 op-75 fw-600">/ ${formatCurrency(status.totalLimit)}</span></div>
      <div class="progress-bar-track bg-white-20 mb-10">
        <div class="budget-bar-fill level-${status.totalLevel}" style="height:100%; border-radius:999px; width:${Math.min(100, status.totalPct)}%;"></div>
      </div>
      <div class="fs-12_5 op-90">
        ${status.totalRemaining >= 0
          ? `Disponible en el mes: <strong class="num">${formatCurrency(status.totalRemaining)}</strong>`
          : `Excedido por: <strong class="num">${formatCurrency(Math.abs(status.totalRemaining))}</strong>`}
      </div>
    </section>

    ${status.items.length === 0 ? `
      <div class="empty-state">
        <div class="empty-icon">🎯</div>
        <h3 class="empty-title">Sin presupuestos configurados</h3>
        <p class="empty-desc">Asigna topes mensuales a tus cuentas de gasto (5xx) para ver semáforos en vivo y alertas al capturar gastos.</p>
        <button id="btn-first-budget" class="btn btn-primary btn-sm" type="button">+ Configurar primer presupuesto</button>
      </div>
    ` : `
      <div class="list-stack">
        ${status.items.map((item) => {
          const levelText = item.level === 'over' ? 'Excedido' : item.level === 'warn' ? 'Cerca del límite' : 'En control';
          const levelColor = item.level === 'over' ? 'text-red' : item.level === 'warn' ? 'text-amber' : 'text-green';
          return `
            <article class="card p-14">
              <div class="d-flex justify-between items-center gap-8">
                <div class="d-flex items-center gap-7 minw-0">
                  <span class="code-pill">${escapeHTML(item.account.code || '5xx')}</span>
                  <span class="fw-750 fs-14_5 ov-hidden ellipsis nowrap">${item.account.icon} ${escapeHTML(item.account.name)}</span>
                </div>
                <span class="num ${levelColor} fw-800 fs-13_5">${item.pct}%</span>
              </div>

              <div class="progress-bar-track h-9 m-9-0-8">
                <div class="budget-bar-fill level-${item.level}" style="height:100%; border-radius:999px; width:${Math.min(100, item.pct)}%;"></div>
              </div>

              <div class="d-flex justify-between fs-12_5 c-secondary">
                <span>Gastado: <strong class="num c-text">${formatCurrency(item.spent)}</strong> / ${formatCurrency(item.limit)}</span>
                <span class="${levelColor} num fw-700">
                  ${item.remaining >= 0 ? `Disp. ${formatCurrency(item.remaining)}` : `-${formatCurrency(Math.abs(item.remaining))}`}
                </span>
              </div>

              <div class="d-flex justify-between items-center mt-8">
                <span class="tag ${item.level === 'over' ? 'prio-alta' : item.level === 'warn' ? 'prio-media' : ''}">${levelText}</span>
                <div class="d-flex gap-8">
                  <button class="link-btn fs-12" data-edit-budget="${item.id}" type="button">Editar</button>
                  <button class="link-btn text-red fs-12" data-del-budget="${item.id}" type="button">Eliminar</button>
                </div>
              </div>
            </article>
          `;
        }).join('')}
      </div>
    `}
  `;

  document.getElementById('budget-month-picker')?.addEventListener('change', (e) => {
    ui.budgetMonth = e.target.value || getCurrentMonthISO();
    renderPresupuestosView(ctx);
  });

  const openModalBudget = (existing = null) => openBudgetModal(ctx, existing, expenseAccounts);
  document.getElementById('btn-new-budget')?.addEventListener('click', () => openModalBudget(null));
  document.getElementById('btn-first-budget')?.addEventListener('click', () => openModalBudget(null));

  els.main.querySelectorAll('[data-edit-budget]').forEach((b) => {
    b.addEventListener('click', () => {
      const found = appState.budgets.find((x) => x.id === b.dataset.editBudget);
      if (found) openModalBudget(found);
    });
  });

  els.main.querySelectorAll('[data-del-budget]').forEach((b) => {
    b.addEventListener('click', () => {
      appState.budgets = appState.budgets.filter((x) => x.id !== b.dataset.delBudget);
      ctx.persistAndRender('Presupuesto eliminado');
    });
  });
}

function openBudgetModal(ctx, existing, expenseAccounts) {
  const { appState, els, escapeHTML } = ctx;
  const isEdit = Boolean(existing);
  ctx.openModal();
  els.modalSheet.innerHTML = `
    <div class="sheet-handle"></div>
    <div class="sheet-header">
      <h2 class="sheet-title">${isEdit ? 'Editar presupuesto' : 'Nuevo límite mensual'}</h2>
      <button class="sheet-close" id="close-modal" type="button" aria-label="Cerrar">✕</button>
    </div>
    <form id="budget-form">
      <div class="form-group">
        <label class="form-label" for="bg-acc">Cuenta de gasto (5xx)</label>
        <select id="bg-acc" class="select" ${isEdit ? 'disabled' : ''}>
          ${expenseAccounts.map((a) => `<option value="${a.id}" ${a.id === existing?.accountId ? 'selected' : ''}>${escapeHTML(accLabel(a))}</option>`).join('')}
        </select>
      </div>
      <div class="form-group">
        <label class="form-label" for="bg-limit">Tope mensual ($ MXN)</label>
        <input id="bg-limit" class="input amount-input num" type="number" inputmode="decimal" step="0.01" min="1" required placeholder="2000.00" value="${existing ? existing.limit : ''}" />
      </div>
      <button class="btn btn-primary" type="submit">Guardar presupuesto</button>
    </form>
  `;
  document.getElementById('close-modal').addEventListener('click', ctx.closeModal);
  document.getElementById('budget-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const accountId = existing?.accountId || document.getElementById('bg-acc').value;
    const limit = round2(Number(document.getElementById('bg-limit').value) || 0);
    if (limit <= 0) return;
    const dupIdx = appState.budgets.findIndex((b) => b.accountId === accountId);
    if (dupIdx >= 0) {
      appState.budgets[dupIdx].limit = limit;
    } else {
      appState.budgets.push({ id: `bg_${Date.now()}`, accountId, limit });
    }
    ctx.closeModal();
    ctx.persistAndRender('Presupuesto guardado');
  });
}

/* =========================================================
   MÓDULO 5: AMORTIZACIÓN (PLANES + NOTIFICACIONES)
   ========================================================= */
export function renderAmortizacionView(ctx) {
  const { ui, els, appState } = ctx;
  els.main.innerHTML = `
    <div class="segmented">
      <button class="seg-btn ${ui.amortSubTab === 'planes' ? 'active' : ''}" data-amtab="planes" type="button">📆 Planes (${appState.amortizationPlans.length})</button>
      <button class="seg-btn ${ui.amortSubTab === 'notificaciones' ? 'active' : ''}" data-amtab="notificaciones" type="button">🔔 Notificaciones (${appState.alerts.filter((a) => !a.dismissed).length})</button>
    </div>
    <div id="amort-sub-container" class="d-flex flex-col gap-14"></div>
  `;

  els.main.querySelectorAll('[data-amtab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      ui.amortSubTab = btn.dataset.amtab;
      renderAmortizacionView(ctx);
    });
  });

  const container = document.getElementById('amort-sub-container');
  if (ui.amortSubTab === 'planes') {
    renderPlanesSubView(container, ctx);
  } else {
    renderNotificacionesSubView(container, ctx);
  }
}

function renderPlanesSubView(container, ctx) {
  const { appState, ui, escapeHTML } = ctx;
  const plans = appState.amortizationPlans || [];
  const projection = computeMonthlyAmortizationProjection(plans, appState.accounts, Boolean(ui.amortOnlyPending));

  container.innerHTML = `
    <div class="btn-row mt-0">
      <button id="btn-new-plan" class="btn btn-primary btn-sm flex-1" type="button">+ Nuevo plan de amortización</button>
      <button id="btn-amort-filter" class="pill ${ui.amortOnlyPending ? 'active' : ''} fs-12" type="button">
        ${ui.amortOnlyPending ? '✓ Solo Pendientes' : 'Solo Pendientes'}
      </button>
    </div>

    ${plans.length === 0 ? `
      <div class="empty-state">
        <div class="empty-icon">📆</div>
        <h3 class="empty-title">Sin planes de amortización</h3>
        <p class="empty-desc">Convierte el saldo de una tarjeta o compras específicas en pagos diferidos a meses (con o sin intereses) y visualiza tu proyección mes a mes.</p>
      </div>
    ` : `
      <section>
        <div class="section-head">
          <h2 class="section-title">Proyección mensual de pagos</h2>
          <span class="breakdown-meta">${projection.length} ${projection.length === 1 ? 'mes' : 'meses'}</span>
        </div>
        ${projection.length === 0 ? `
          <div class="card text-center c-green fw-650 fs-13_5">
            ✅ ¡Todas las cuotas están pagadas!
          </div>
        ` : `
          <div class="list-stack">
            ${projection.map((m) => `
              <article class="card p-13">
                <div class="d-flex justify-between items-center mb-8">
                  <strong class="fs-15">${escapeHTML(ctx.formatMonthLabel(m.monthISO))}</strong>
                  <strong class="num text-amber fs-15">${formatCurrency(m.pendingDue)} <span class="fs-11 c-muted fw-600">pend.</span></strong>
                </div>
                <div class="list-stack gap-6">
                  ${m.items.map((it) => `
                    <div class="quota-row ${it.paid ? 'paid' : ''}">
                      <button class="task-check ${it.paid ? 'checked' : ''}" data-toggle-quota="${it.planId}::${it.number}" type="button" aria-label="${it.paid ? 'Desmarcar' : 'Pagar'} cuota ${it.number} de ${escapeHTML(it.planName)}">
                        ${it.paid ? '✓' : ''}
                      </button>
                      <div class="flex-1 minw-0">
                        <div style="font-size:13px; font-weight:700; ${it.paid ? 'text-decoration:line-through;' : ''}">${it.accountIcon} ${escapeHTML(it.planName)}</div>
                        <div class="fs-11_5 c-secondary">Cuota ${it.number}/${it.totalInstallments} · Vence ${ctx.formatDateShort(it.dueDate)}${it.interest > 0 ? ` (Int. ${formatCurrency(it.interest)})` : ''}</div>
                      </div>
                      <strong class="num fs-13_5">${formatCurrency(it.payment)}</strong>
                    </div>
                  `).join('')}
                </div>
              </article>
            `).join('')}
          </div>
        `}
      </section>

      <section>
        <div class="section-head">
          <h2 class="section-title">Tus planes (${plans.length})</h2>
        </div>
        <div class="list-stack">
          ${plans.map((plan) => {
            const sched = buildAmortizationSchedule(plan);
            const paidCount = sched.installments.filter((i) => i.paid).length;
            const acc = appState.accounts.find((a) => a.id === plan.accountId);
            return `
              <article class="card p-13">
                <div class="d-flex justify-between items-start gap-8">
                  <div>
                    <div class="fw-760 fs-14_5">${acc?.icon || '💳'} ${escapeHTML(plan.name)}</div>
                    <div class="fs-12 c-secondary mt-2">
                      ${plan.mode === 'unico' ? 'Pago único' : `${plan.months} meses`} · ${plan.annualRate > 0 ? `${plan.annualRate}% anual` : 'Sin intereses'} · ${paidCount}/${sched.installments.length} pagadas
                    </div>
                  </div>
                  <strong class="num fs-14_5">${formatCurrency(sched.totalPayable)}</strong>
                </div>
                <div class="d-flex gap-8 justify-end mt-8">
                  <button class="link-btn fs-12" data-view-plan="${plan.id}" type="button">Tabla de cuotas</button>
                  <button class="link-btn fs-12" data-edit-plan="${plan.id}" type="button">Editar</button>
                  <button class="link-btn text-red fs-12" data-del-plan="${plan.id}" type="button">Eliminar</button>
                </div>
              </article>
            `;
          }).join('')}
        </div>
      </section>
    `}
  `;

  document.getElementById('btn-new-plan')?.addEventListener('click', () => openAmortizationPlanModal(ctx, null));
  document.getElementById('btn-amort-filter')?.addEventListener('click', () => {
    ui.amortOnlyPending = !ui.amortOnlyPending;
    renderPlanesSubView(container, ctx);
  });

  container.querySelectorAll('[data-toggle-quota]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const [planId, numStr] = btn.dataset.toggleQuota.split('::');
      const num = Number(numStr);
      const plan = appState.amortizationPlans.find((p) => p.id === planId);
      if (!plan) return;
      if (!(plan.paidInstallments || []).includes(num)) {
        openInstallmentPaymentModal(ctx, plan, num);
        return;
      }
      // Desmarcar: el asiento del pago (si la app lo creó y sigue vivo) se va con ella
      const txId = plan.paidTxIds?.[num];
      const tx = txId ? appState.transactions.find((t) => t.id === txId) : null;
      if (tx && !confirm(`Se quitará también el asiento del pago (${formatCurrency(tx.amount)}) de tus Cuentas T. ¿Marcar la cuota #${num} como pendiente?`)) return;
      if (tx) appState.transactions = appState.transactions.filter((t) => t.id !== txId);
      setInstallmentPaid(plan, num, false);
      ctx.persistAndRender(`Cuota #${num} marcada pendiente`);
    });
  });

  container.querySelectorAll('[data-view-plan]').forEach((b) => {
    b.addEventListener('click', () => {
      const plan = appState.amortizationPlans.find((p) => p.id === b.dataset.viewPlan);
      if (plan) openPlanScheduleModal(ctx, plan);
    });
  });

  container.querySelectorAll('[data-edit-plan]').forEach((b) => {
    b.addEventListener('click', () => {
      const plan = appState.amortizationPlans.find((p) => p.id === b.dataset.editPlan);
      if (plan) openAmortizationPlanModal(ctx, plan);
    });
  });

  container.querySelectorAll('[data-del-plan]').forEach((b) => {
    b.addEventListener('click', () => {
      if (!confirm('¿Eliminar este plan de amortización?')) return;
      appState.amortizationPlans = appState.amortizationPlans.filter((p) => p.id !== b.dataset.delPlan);
      appState.alerts = appState.alerts.filter((a) => a.planId !== b.dataset.delPlan);
      ctx.persistAndRender('Plan eliminado');
    });
  });
}

function openPlanScheduleModal(ctx, plan) {
  const { els, escapeHTML } = ctx;
  const sched = buildAmortizationSchedule(plan);
  ctx.openModal();
  els.modalSheet.innerHTML = `
    <div class="sheet-handle"></div>
    <div class="sheet-header">
      <h2 class="sheet-title">Tabla · ${escapeHTML(plan.name)}</h2>
      <button class="sheet-close" id="close-modal" type="button" aria-label="Cerrar">✕</button>
    </div>
    <div class="kpi-grid mb-12">
      <div class="kpi-card"><div class="kpi-title">Capital</div><div class="kpi-value num fs-16">${formatCurrency(sched.totalPrincipal)}</div></div>
      <div class="kpi-card"><div class="kpi-title">Intereses</div><div class="kpi-value num text-amber fs-16">${formatCurrency(sched.totalInterest)}</div></div>
    </div>
    <div class="table-wrap">
      <table class="balanza-table num minw-420">
        <thead><tr><th>#</th><th>Fecha</th><th>Capital</th><th>Interés</th><th>Cuota</th><th>Saldo</th></tr></thead>
        <tbody>
          ${sched.installments.map((i) => `
            <tr style="${i.paid ? 'opacity:0.55;' : ''}">
              <td>${i.paid ? '✓ ' : ''}${i.number}</td>
              <td>${ctx.formatDateShort(i.dueDate)}</td>
              <td>${formatCurrency(i.principal)}</td>
              <td>${formatCurrency(i.interest)}</td>
              <td><strong>${formatCurrency(i.payment)}</strong></td>
              <td>${formatCurrency(i.remainingBalance)}</td>
            </tr>
          `).join('')}
        </tbody>
      </table>
    </div>
  `;
  document.getElementById('close-modal').addEventListener('click', ctx.closeModal);
}

/* CU-26, CU-27, CU-28, CU-29: Modal crear/editar plan de amortización */
/** Pagar una cuota: registra el asiento (capital al pasivo, intereses a gasto) y la marca pagada. */
function openInstallmentPaymentModal(ctx, plan, number) {
  const { appState, els, escapeHTML } = ctx;
  const sched = buildAmortizationSchedule(plan);
  const inst = sched.installments.find((i) => i.number === number);
  if (!inst) return;
  const { tAccounts } = buildTAccounts(appState.transactions, appState.accounts, 'all');
  const balanceOf = new Map(tAccounts.map((t) => [t.account.id, t.balanceSigned]));
  const payFrom = sortAccountsByCode(appState.accounts).filter((a) => a.type === 'activo' && a.id !== 'acc_inversiones');
  const preferred = ['acc_banco', 'acc_efectivo'].find((id) => payFrom.some((a) => a.id === id));
  const richest = [...payFrom].sort((a, b) => (balanceOf.get(b.id) || 0) - (balanceOf.get(a.id) || 0))[0];
  const defaultFrom = (balanceOf.get(preferred) || 0) >= inst.payment ? preferred : richest?.id || preferred;
  const today = getTodayISO();

  ctx.openModal();
  els.modalSheet.innerHTML = `
    <div class="sheet-handle"></div>
    <div class="sheet-header">
      <h2 class="sheet-title">💳 Pagar cuota ${inst.number}/${sched.installments.length}</h2>
      <button class="sheet-close" id="close-modal" type="button" aria-label="Cerrar">✕</button>
    </div>
    <div class="fs-13 c-secondary mb-12">${escapeHTML(plan.name || 'Plan de pago')} · vence ${ctx.formatDateShort(inst.dueDate)}</div>
    <div class="bg-surface-2 border-1 rounded-12 p-10 mb-12 fs-13">
      <div class="d-flex justify-between"><span>Capital (baja tu deuda)</span><strong class="num">${formatCurrency(inst.principal)}</strong></div>
      ${inst.interest > 0 ? `<div class="d-flex justify-between"><span>Intereses (gasto)</span><strong class="num">${formatCurrency(inst.interest)}</strong></div>` : ''}
      <div class="d-flex justify-between mt-4"><span class="fw-750">Total</span><strong class="num">${formatCurrency(inst.payment)}</strong></div>
    </div>
    <form id="quota-pay-form" autocomplete="off">
      <div class="form-group">
        <label class="form-label" for="qp-from">Pagado desde</label>
        <select id="qp-from" class="select">
          ${payFrom.map((a) => `<option value="${escapeHTML(a.id)}" ${a.id === defaultFrom ? 'selected' : ''}>${escapeHTML(accLabel(a))} (${formatCurrency(balanceOf.get(a.id) || 0)})</option>`).join('')}
        </select>
      </div>
      <div class="form-group">
        <label class="form-label" for="qp-date">Fecha del pago</label>
        <input id="qp-date" class="input" type="date" required value="${today}" />
      </div>
      <p id="qp-error" class="text-red fs-12_5 m-0-0-8" role="alert"></p>
      <button class="btn btn-primary" type="submit">Registrar pago</button>
      <button id="qp-only-mark" class="btn btn-secondary mt-8" type="button">Solo marcarla (ya registré el pago)</button>
    </form>
  `;
  document.getElementById('close-modal').addEventListener('click', ctx.closeModal);
  document.getElementById('qp-only-mark').addEventListener('click', () => {
    setInstallmentPaid(plan, number, true);
    ctx.closeModal();
    ctx.persistAndRender(`Cuota #${number} marcada como pagada (sin asiento)`);
  });
  document.getElementById('quota-pay-form').addEventListener('submit', (e) => {
    e.preventDefault();
    try {
      const tx = buildInstallmentPaymentTx(appState, plan, { ...inst, total: sched.installments.length }, {
        fromAccountId: document.getElementById('qp-from').value,
        dateISO: document.getElementById('qp-date').value,
      });
      appState.transactions.push(tx);
      setInstallmentPaid(plan, number, true, tx.id);
      appState.alerts = (appState.alerts || []).filter((a) => !(a.planId === plan.id && a.id === `al_${plan.id}_${number}`));
      ctx.closeModal();
      ctx.persistAndRender(`Cuota #${number} pagada · ${formatCurrency(tx.amount)}`);
    } catch (err) {
      document.getElementById('qp-error').textContent = err.message;
    }
  });
}

function openAmortizationPlanModal(ctx, existing) {
  const { appState, els, escapeHTML } = ctx;
  const isEdit = Boolean(existing);
  const { tAccounts } = buildTAccounts(appState.transactions, appState.accounts, 'all');
  const pasivoLedgers = tAccounts.filter((t) => t.account.type === 'pasivo');

  if (pasivoLedgers.length === 0) {
    ctx.showToast('Necesitas al menos una cuenta de Pasivo para crear un plan');
    return;
  }

  let sourceType = existing?.sourceType || 'saldo'; // 'saldo' | 'transacciones'
  let selectedAccId = existing?.accountId || pasivoLedgers[0].account.id;
  let excludedTxIds = new Set(existing?.excludedTxIds || []);
  let selectedTxIds = new Set(existing?.selectedTxIds || []);
  let mode = existing?.mode || 'meses';
  let nameVal = existing?.name || '';
  let monthsVal = existing?.months || 6;
  let rateVal = existing?.annualRate ?? 0;
  let startDateVal = existing?.startDate || getTodayISO();
  let reminderDaysVal = existing?.reminderDays ?? 1;
  let manualPrincipalVal = existing ? String(existing.principal) : '';

  const draw = () => {
    const ledger = pasivoLedgers.find((p) => p.account.id === selectedAccId) || pasivoLedgers[0];
    const credits = ledger?.credits || [];

    let calculatedPrincipal = 0;
    if (sourceType === 'saldo') {
      const excludedSum = credits
        .filter((c) => excludedTxIds.has(c.txId))
        .reduce((s, c) => s + c.amount, 0);
      calculatedPrincipal = round2(Math.max(0, (ledger?.saldoAcreedor || 0) - excludedSum));
    } else {
      calculatedPrincipal = round2(
        credits.filter((c) => selectedTxIds.has(c.txId)).reduce((s, c) => s + c.amount, 0)
      );
    }

    const effectivePrincipal = Number(manualPrincipalVal) > 0 && isEdit && calculatedPrincipal === 0
      ? Number(manualPrincipalVal)
      : calculatedPrincipal;

    els.modalSheet.innerHTML = `
      <div class="sheet-handle"></div>
      <div class="sheet-header">
        <h2 class="sheet-title">${isEdit ? 'Editar plan' : 'Nuevo plan de amortización'}</h2>
        <button class="sheet-close" id="close-modal" type="button" aria-label="Cerrar">✕</button>
      </div>

      <form id="plan-form">
        <div class="form-group">
          <label class="form-label" for="pl-name">Nombre del plan</label>
          <input id="pl-name" class="input" type="text" required placeholder="Ej. MSI Laptop, Liquidación TDC..." value="${escapeHTML(nameVal)}" />
        </div>

        <div class="form-row">
          <div class="form-group">
            <label class="form-label" for="pl-acc">Cuenta de Pasivo</label>
            <select id="pl-acc" class="select">
              ${pasivoLedgers.map((p) => `<option value="${p.account.id}" ${p.account.id === selectedAccId ? 'selected' : ''}>${escapeHTML(accLabel(p.account))} (${formatCurrency(p.saldoAcreedor)})</option>`).join('')}
            </select>
          </div>
          <div class="form-group">
            <label class="form-label" for="pl-src">Origen del monto</label>
            <select id="pl-src" class="select">
              <option value="saldo" ${sourceType === 'saldo' ? 'selected' : ''}>Saldo completo del pasivo</option>
              <option value="transacciones" ${sourceType === 'transacciones' ? 'selected' : ''}>Transacciones específicas</option>
            </select>
          </div>
        </div>

        ${credits.length > 0 ? `
          <div class="bg-surface-2 border-1 rounded-12 p-10 mb-12 maxh-150 ovy-auto">
            <div class="form-label mb-6">
              ${sourceType === 'saldo' ? 'Opcional: marca abonos para EXCLUIRLOS del saldo' : 'Selecciona los abonos a amortizar en conjunto'}
            </div>
            ${credits.map((c) => {
              const checked = sourceType === 'saldo' ? excludedTxIds.has(c.txId) : selectedTxIds.has(c.txId);
              return `
                <label class="d-flex items-center justify-between gap-8 fs-12_5 p-4-0 cursor-pointer">
                  <span class="d-flex items-center gap-7 minw-0">
                    <input type="checkbox" data-pl-tx="${c.txId}" ${checked ? 'checked' : ''} />
                    <span class="ov-hidden ellipsis nowrap">${escapeHTML(c.concept)} (${ctx.formatDateShort(c.date)})</span>
                  </span>
                  <strong class="num">${formatCurrency(c.amount)}</strong>
                </label>
              `;
            }).join('')}
          </div>
        ` : ''}

        <div class="form-group">
          <label class="form-label" for="pl-principal">Monto a amortizar ($ MXN)</label>
          <input id="pl-principal" class="input num" type="number" inputmode="decimal" step="0.01" min="0.01" required value="${effectivePrincipal > 0 ? effectivePrincipal : manualPrincipalVal}" />
        </div>

        <div class="form-row">
          <div class="form-group">
            <label class="form-label" for="pl-mode">Modalidad</label>
            <select id="pl-mode" class="select">
              <option value="meses" ${mode === 'meses' ? 'selected' : ''}>Pagos diferidos (N meses)</option>
              <option value="unico" ${mode === 'unico' ? 'selected' : ''}>Pago único (Liquidación)</option>
            </select>
          </div>
          <div class="form-group ${mode === 'unico' ? 'hidden' : ''}">
            <label class="form-label" for="pl-months">Plazo (meses)</label>
            <input id="pl-months" class="input num" type="number" min="2" max="120" value="${monthsVal}" />
          </div>
        </div>

        <div class="form-row">
          <div class="form-group">
            <label class="form-label" for="pl-rate">Interés anual (% · 0 = MSI)</label>
            <input id="pl-rate" class="input num" type="number" inputmode="decimal" step="0.01" min="0" value="${rateVal}" />
          </div>
          <div class="form-group">
            <label class="form-label" for="pl-start">Fecha primer pago</label>
            <input id="pl-start" class="input" type="date" required value="${startDateVal}" />
          </div>
        </div>

        ${mode === 'meses' ? `
          <div class="form-group">
            <label class="form-label" for="pl-rem">Recordatorios anticipados antes de cada cuota</label>
            <select id="pl-rem" class="select">
              <option value="0" ${reminderDaysVal === 0 ? 'selected' : ''}>Sin recordatorio automático</option>
              <option value="1" ${reminderDaysVal === 1 ? 'selected' : ''}>1 día antes de cada cuota</option>
              <option value="2" ${reminderDaysVal === 2 ? 'selected' : ''}>2 días antes de cada cuota</option>
              <option value="3" ${reminderDaysVal === 3 ? 'selected' : ''}>3 días antes de cada cuota</option>
            </select>
          </div>
        ` : ''}

        <button class="btn btn-primary" type="submit">${isEdit ? 'Guardar cambios' : 'Crear plan'}</button>
      </form>
    `;

    const captureDraft = () => {
      nameVal = document.getElementById('pl-name')?.value || '';
      monthsVal = Number(document.getElementById('pl-months')?.value) || 6;
      rateVal = Number(document.getElementById('pl-rate')?.value) || 0;
      startDateVal = document.getElementById('pl-start')?.value || getTodayISO();
      reminderDaysVal = Number(document.getElementById('pl-rem')?.value) || 0;
      manualPrincipalVal = document.getElementById('pl-principal')?.value || '';
    };

    document.getElementById('close-modal').addEventListener('click', ctx.closeModal);
    document.getElementById('pl-acc').addEventListener('change', (e) => {
      captureDraft();
      selectedAccId = e.target.value;
      excludedTxIds = new Set();
      selectedTxIds = new Set();
      draw();
    });
    document.getElementById('pl-src').addEventListener('change', (e) => {
      captureDraft();
      sourceType = e.target.value;
      draw();
    });
    document.getElementById('pl-mode').addEventListener('change', (e) => {
      captureDraft();
      mode = e.target.value;
      draw();
    });
    els.modalSheet.querySelectorAll('[data-pl-tx]').forEach((cb) => {
      cb.addEventListener('change', () => {
        captureDraft();
        const id = cb.dataset.plTx;
        const targetSet = sourceType === 'saldo' ? excludedTxIds : selectedTxIds;
        if (cb.checked) targetSet.add(id);
        else targetSet.delete(id);
        draw();
      });
    });

    document.getElementById('plan-form').addEventListener('submit', (e) => {
      e.preventDefault();
      captureDraft();
      const principal = round2(Number(document.getElementById('pl-principal').value) || 0);
      if (principal <= 0) {
        ctx.showToast('El monto a amortizar debe ser mayor a $0.00');
        return;
      }

      const planId = existing?.id || `plan_${Date.now()}`;
      const payload = {
        id: planId,
        name: nameVal.trim() || 'Plan de pago',
        accountId: selectedAccId,
        sourceType,
        excludedTxIds: [...excludedTxIds],
        selectedTxIds: [...selectedTxIds],
        principal,
        mode,
        months: mode === 'unico' ? 1 : Math.max(2, monthsVal),
        annualRate: Math.max(0, rateVal),
        startDate: startDateVal,
        reminderDays: mode === 'meses' ? reminderDaysVal : 0,
        paidInstallments: existing?.paidInstallments || [],
        paidTxIds: existing?.paidTxIds || {},
      };

      if (isEdit) {
        const idx = appState.amortizationPlans.findIndex((p) => p.id === planId);
        if (idx >= 0) appState.amortizationPlans[idx] = payload;
        appState.alerts = appState.alerts.filter((a) => a.planId !== planId);
      } else {
        appState.amortizationPlans.push(payload);
      }

      // CU-29: Generar alertas anticipadas 1, 2 o 3 días antes de cada cuota
      if (payload.reminderDays > 0) {
        const sched = buildAmortizationSchedule(payload);
        const acc = appState.accounts.find((a) => a.id === selectedAccId);
        for (const inst of sched.installments) {
          if (inst.paid) continue;
          const notifyDate = addDaysISO(inst.dueDate, -payload.reminderDays);
          appState.alerts.push({
            id: `al_${planId}_${inst.number}`,
            planId,
            targetType: 'amortizacion',
            accountId: selectedAccId,
            accountName: acc?.name || 'Pasivo',
            title: `${payload.name} · Cuota ${inst.number}/${sched.installments.length}`,
            amount: inst.payment,
            datetime: `${notifyDate}T09:00`,
            leadDays: payload.reminderDays,
            notes: `Vence el ${inst.dueDate}`,
            dismissed: false,
          });
        }
      }

      ctx.closeModal();
      ctx.persistAndRender(isEdit ? 'Plan actualizado' : 'Plan de amortización creado');
    });
  };

  ctx.openModal();
  draw();
}

/* CU-31: Submódulo Notificaciones de Pasivo */
function renderNotificacionesSubView(container, ctx) {
  const { appState, escapeHTML } = ctx;
  const alerts = [...(appState.alerts || [])].sort((a, b) => (a.datetime || '').localeCompare(b.datetime || ''));

  container.innerHTML = `
    <div class="btn-row mt-0">
      <button id="btn-new-alert" class="btn btn-primary btn-sm flex-1" type="button">+ Nueva alerta de Pasivo</button>
      <button id="btn-test-alert-global" class="btn btn-secondary btn-sm" type="button">🔔 Probar</button>
    </div>

    ${alerts.length === 0 ? `
      <div class="empty-state">
        <div class="empty-icon">🔔</div>
        <h3 class="empty-title">Sin alertas programadas</h3>
        <p class="empty-desc">Agenda recordatorios para abonos individuales o el Saldo Acreedor completo de tu TDC/préstamos y expórtalos al Calendario del iPhone (.ics).</p>
      </div>
    ` : `
      <div class="list-stack">
        ${alerts.map((a) => {
          const acc = appState.accounts.find((x) => x.id === a.accountId);
          const dtPretty = a.datetime ? a.datetime.replace('T', ' · ') : 'Sin fecha';
          return `
            <article class="rule-card ${a.dismissed ? 'paused' : ''}">
              <div class="d-flex justify-between items-start gap-8">
                <div>
                  <div class="fs-14_5 fw-750">🔔 ${escapeHTML(a.title)}</div>
                  <div class="fs-12 c-secondary mt-2">
                    ${acc ? `${acc.icon} ${escapeHTML(acc.name)} · ` : ''}${escapeHTML(dtPretty)}
                  </div>
                </div>
                ${a.amount ? `<strong class="num text-amber">${formatCurrency(a.amount)}</strong>` : ''}
              </div>
              ${a.notes ? `<div class="fs-12 c-muted">${escapeHTML(a.notes)}</div>` : ''}
              <div class="d-flex gap-8 justify-end flex-wrap">
                <button class="link-btn fs-12" data-ics-alert="${a.id}" type="button">📅 Calendario iPhone</button>
                <button class="link-btn fs-12" data-test-alert="${a.id}" type="button">🔔 Probar</button>
                <button class="link-btn fs-12" data-edit-alert="${a.id}" type="button">Editar</button>
                <button class="link-btn text-red fs-12" data-del-alert="${a.id}" type="button">Eliminar</button>
              </div>
            </article>
          `;
        }).join('')}
      </div>
    `}
  `;

  document.getElementById('btn-new-alert')?.addEventListener('click', () => ctx.openAlertModal(null));
  document.getElementById('btn-test-alert-global')?.addEventListener('click', async () => {
    const res = await triggerTestNotification(null);
    ctx.showToast(res.message);
  });

  container.querySelectorAll('[data-ics-alert]').forEach((b) => {
    b.addEventListener('click', () => {
      const a = appState.alerts.find((x) => x.id === b.dataset.icsAlert);
      if (a) {
        generateAlertICS(a);
        ctx.showToast('Archivo .ics descargado (ábrelo para agregar al Calendario)');
      }
    });
  });

  container.querySelectorAll('[data-test-alert]').forEach((b) => {
    b.addEventListener('click', async () => {
      const a = appState.alerts.find((x) => x.id === b.dataset.testAlert);
      const res = await triggerTestNotification(a);
      ctx.showToast(res.message);
    });
  });

  container.querySelectorAll('[data-edit-alert]').forEach((b) => {
    b.addEventListener('click', () => {
      const a = appState.alerts.find((x) => x.id === b.dataset.editAlert);
      if (a) ctx.openAlertModal(a);
    });
  });

  container.querySelectorAll('[data-del-alert]').forEach((b) => {
    b.addEventListener('click', () => {
      appState.alerts = appState.alerts.filter((x) => x.id !== b.dataset.delAlert);
      ctx.persistAndRender('Alerta eliminada');
    });
  });
}

/* =========================================================
   MÓDULO 6: INFORMES (BALANCE, RESULTADOS, CIERRE, HISTORIAL, SEMANAL)
   ========================================================= */
export function renderInformesView(ctx) {
  const { ui, els } = ctx;
  els.main.innerHTML = `
    <div class="filter-scroll">
      ${[
        ['balance', '🏛️ Balance General'],
        ['resultados', '📊 Estado de Resultados'],
        ['semanal', '🗓️ Reporte Semanal'],
        ['cierre', '🔒 Cierre y Ejercicios'],
      ].map(([k, label]) => `
        <button class="pill ${ui.infSubTab === k ? 'active' : ''}" data-infsub="${k}" type="button">${label}</button>
      `).join('')}
    </div>
    <div id="inf-sub-container" class="d-flex flex-col gap-14"></div>
  `;

  els.main.querySelectorAll('[data-infsub]').forEach((b) => {
    b.addEventListener('click', () => {
      ui.infSubTab = b.dataset.infsub;
      renderInformesView(ctx);
    });
  });

  const container = document.getElementById('inf-sub-container');
  if (ui.infSubTab === 'balance') renderBalanceGeneralHTML(container, ctx);
  else if (ui.infSubTab === 'resultados') renderEstadoResultadosHTML(container, ctx);
  else if (ui.infSubTab === 'semanal') ctx.renderReporteSemanal(container);
  else renderCierreYHistoricoHTML(container, ctx);
}

function renderBalanceGeneralHTML(container, ctx) {
  const { appState, escapeHTML } = ctx;
  const bs = computeBalanceSheet(appState.transactions, appState.accounts);

  container.innerHTML = `
    <section class="card hero-card">
      <div class="report-hero-top">
        <div class="hero-label">Patrimonio Neto (sin GBM+)</div>
        <div class="savings-pill">${bs.isBalanced ? '✅ Cuadrado' : '⚠️ Revisar'}</div>
      </div>
      <div class="hero-amount num">${formatCurrency(bs.netWorthWithoutGbm)}</div>
      <div class="hero-grid">
        <div class="hero-mini">
          <span>Activos (sin GBM+)</span>
          <strong class="num">${formatCurrency(bs.totalAssetsWithoutGbm)}</strong>
        </div>
        <div class="hero-mini">
          <span>Total Pasivos (2xx)</span>
          <strong class="num">${formatCurrency(bs.totalLiabilities)}</strong>
        </div>
      </div>
    </section>

    <div class="balance-banner ${bs.isBalanced ? 'balanced' : ''}">
      <div>
        <div class="balance-banner-title">Ecuación Contable: Activo = Pasivo + Capital</div>
        <div class="fs-11_5 c-secondary">Incluye resultado del periodo actual (${formatCurrency(bs.currentPeriodResult)})</div>
      </div>
      <div class="balance-banner-nums num">
        <div>Activo: <strong>${formatCurrency(bs.totalAssets)}</strong></div>
        <div>P + C: <strong>${formatCurrency(bs.pasivoMasCapital)}</strong></div>
      </div>
    </div>

    <section class="statement-section">
      <h3 class="section-title mb-8 c-accent">1xx · Activos</h3>
      ${bs.assets.length === 0 ? '<div class="fs-13 c-secondary">Sin activos con saldo.</div>' : bs.assets.map((a) => `
        <div class="statement-row">
          <span><span class="code-pill">${escapeHTML(a.account.code || '1xx')}</span> ${a.account.icon} ${escapeHTML(a.account.name)}</span>
          <strong class="num">${formatCurrency(a.balance)}</strong>
        </div>
      `).join('')}
      <div class="statement-total"><span>Total Activos</span><span class="num text-accent">${formatCurrency(bs.totalAssets)}</span></div>
    </section>

    <section class="statement-section">
      <h3 class="section-title mb-8 c-amber">2xx · Pasivos</h3>
      ${bs.liabilities.length === 0 ? '<div class="fs-13 c-secondary">Sin deudas / pasivos con saldo.</div>' : bs.liabilities.map((l) => `
        <div class="statement-row flex-col items-stretch">
          <div class="d-flex justify-between">
            <span><span class="code-pill">${escapeHTML(l.account.code || '2xx')}</span> ${l.account.icon} ${escapeHTML(l.account.name)}</span>
            <strong class="num text-amber">${formatCurrency(l.balance)}</strong>
          </div>
          ${l.pendingItems.length > 0 ? `
            <div class="pl-14 mt-4">
              ${l.pendingItems.map((pi) => `
                <div class="pending-liab-item"><span>• ${escapeHTML(pi.concept)} (${ctx.formatDateShort(pi.date)})</span><span class="num">${formatCurrency(pi.pendingAmount)}</span></div>
              `).join('')}
            </div>
          ` : ''}
        </div>
      `).join('')}
      <div class="statement-total"><span>Total Pasivos</span><span class="num text-amber">${formatCurrency(bs.totalLiabilities)}</span></div>
    </section>

    <section class="statement-section">
      <h3 class="section-title mb-8 c-purple">3xx · Capital Contable</h3>
      ${bs.equity.map((c) => `
        <div class="statement-row">
          <span><span class="code-pill">${escapeHTML(c.account.code || '3xx')}</span> ${c.account.icon} ${escapeHTML(c.account.name)}</span>
          <strong class="num">${formatCurrency(c.balance)}</strong>
        </div>
      `).join('')}
      <div class="statement-row">
        <span>✨ Resultado del periodo actual (Ingresos − Gastos)</span>
        <strong class="num ${bs.currentPeriodResult >= 0 ? 'text-green' : 'text-red'}">${bs.currentPeriodResult >= 0 ? '+' : ''}${formatCurrency(bs.currentPeriodResult)}</strong>
      </div>
      <div class="statement-total"><span>Total Capital Contable</span><span class="num">${formatCurrency(bs.totalEquity)}</span></div>
    </section>
  `;
}

function renderEstadoResultadosHTML(container, ctx) {
  const { appState, ui, escapeHTML } = ctx;
  const monthFilter = ui.erMonthFilter || 'all';
  const er = computeIncomeStatement(appState.transactions, appState.accounts, monthFilter);
  const months = [...new Set([getCurrentMonthISO(), ...appState.transactions.map((t) => (t.date || '').slice(0, 7)).filter((m) => m.length === 7)])].sort().reverse();

  container.innerHTML = `
    <select id="er-month-select" aria-label="Mes del estado de resultados" class="select">
      <option value="all" ${monthFilter === 'all' ? 'selected' : ''}>Todo el periodo activo</option>
      ${months.map((m) => `<option value="${m}" ${monthFilter === m ? 'selected' : ''}>${escapeHTML(ctx.formatMonthLabel(m))}</option>`).join('')}
    </select>

    <section class="card report-hero">
      <div class="report-hero-top">
        <div class="hero-label">Utilidad / Ahorro Neto</div>
        <div class="savings-pill">Ahorro: ${er.savingsPct}%</div>
      </div>
      <div class="report-hero-amount num">${er.netResult >= 0 ? '+' : ''}${formatCurrency(er.netResult)}</div>
      <div class="hero-grid">
        <div class="hero-mini"><span>Ingresos (4xx)</span><strong class="num">${signedCurrency(er.totalIncome, '+')}</strong></div>
        <div class="hero-mini"><span>Gastos (5xx)</span><strong class="num">${signedCurrency(er.totalExpenses, '-')}</strong></div>
      </div>
    </section>

    <section class="statement-section">
      <h3 class="section-title mb-8 c-green">4xx · Ingresos</h3>
      ${er.incomes.length === 0 ? '<div class="fs-13 c-secondary">Sin ingresos en este periodo.</div>' : er.incomes.map((i) => `
        <div class="statement-row">
          <span><span class="code-pill">${escapeHTML(i.account.code || '4xx')}</span> ${i.account.icon} ${escapeHTML(i.account.name)}</span>
          <strong class="num text-green">${signedCurrency(i.balance, '+')}</strong>
        </div>
      `).join('')}
      <div class="statement-total"><span>Total Ingresos</span><span class="num text-green">${signedCurrency(er.totalIncome, '+')}</span></div>
    </section>

    <section class="statement-section">
      <h3 class="section-title mb-8 c-red">5xx · Gastos</h3>
      ${er.expenses.length === 0 ? '<div class="fs-13 c-secondary">Sin gastos en este periodo.</div>' : er.expenses.map((e) => `
        <div class="statement-row">
          <span><span class="code-pill">${escapeHTML(e.account.code || '5xx')}</span> ${e.account.icon} ${escapeHTML(e.account.name)}</span>
          <strong class="num text-red">${signedCurrency(e.balance, '-')}</strong>
        </div>
      `).join('')}
      <div class="statement-total"><span>Total Gastos</span><span class="num text-red">${signedCurrency(er.totalExpenses, '-')}</span></div>
    </section>
  `;

  document.getElementById('er-month-select')?.addEventListener('change', (e) => {
    ui.erMonthFilter = e.target.value;
    renderEstadoResultadosHTML(container, ctx);
  });
}

function renderCierreYHistoricoHTML(container, ctx) {
  const { appState, ui, escapeHTML } = ctx;
  const closed = appState.closedPeriods || [];
  const selectedId = ui.selectedClosedPeriodId || closed[0]?.id || '';
  const selectedPeriod = closed.find((p) => p.id === selectedId) || null;

  container.innerHTML = `
    <section class="card">
      <h2 class="section-title mb-6">🔒 Cierre / Corte de Periodo</h2>
      <p class="fs-13 c-secondary m-0-0-12 lh-1_45">
        Salda en <strong>$0.00</strong> todas tus cuentas de Ingresos (4xx) y Gastos (5xx) transfiriendo la utilidad o pérdida a <strong>[302] Utilidad o Pérdida Ej. Anteriores</strong>, archiva el periodo y abre el nuevo con tus saldos iniciales y partidas pendientes de Pasivo sin duplicar.
      </p>
      <div class="form-group mb-10">
        <label class="form-label" for="close-label">Nombre del ejercicio a cerrar</label>
        <input id="close-label" class="input" type="text" placeholder="Ej. Noviembre 2026 o Ejercicio 2026" value="${escapeHTML(ctx.formatMonthLabel(getCurrentMonthISO()))}" />
      </div>
      <button id="btn-exec-close" class="btn btn-primary op-50" type="button" ${appState.transactions.length === 0 ? 'disabled' : ''}>
        🔒 Ejecutar cierre de periodo (${appState.transactions.length} asientos)
      </button>
    </section>

    <section>
      <div class="section-head">
        <h2 class="section-title">📚 Balances de ejercicios anteriores (${closed.length})</h2>
      </div>
      ${closed.length === 0 ? `
        <div class="empty-state">
          <div class="empty-icon">🗄️</div>
          <h3 class="empty-title">Sin ejercicios cerrados todavía</h3>
          <p class="empty-desc">Cuando ejecutes un cierre de periodo, aquí podrás consultar el Balance General oficial y las pólizas archivadas de cada ejercicio.</p>
        </div>
      ` : `
        <select id="closed-period-select" class="select mb-12">
          ${closed.map((p) => `<option value="${p.id}" ${p.id === selectedPeriod?.id ? 'selected' : ''}>${escapeHTML(p.label)} (${p.closedAt}) · ${p.archivedCount} pólizas</option>`).join('')}
        </select>

        ${selectedPeriod ? renderClosedPeriodOfficialDocHTML(selectedPeriod, ctx) : ''}
      `}
    </section>
  `;

  document.getElementById('btn-exec-close')?.addEventListener('click', () => {
    const label = document.getElementById('close-label').value.trim();
    if (!confirm(`¿Confirmas ejecutar el Cierre de Periodo "${label || 'Actual'}"?\n\nSe saldarán Ingresos y Gastos en $0.00, se archivarán los asientos actuales y se abrirá el nuevo periodo con saldos iniciales.`)) {
      return;
    }
    try {
      // Antes de archivar, registrar el rendimiento de las cuentas que rinden hasta hoy
      // (después del cierre los saldos anteriores quedan archivados y esos días se perderían).
      postYieldUntil(appState, getTodayISO());
      const res = executePeriodClose(appState, label);
      appState.accounts = res.accounts;
      appState.closedPeriods.unshift(res.closedPeriodRecord);
      appState.transactions = res.newPeriodTransactions;
      ui.selectedClosedPeriodId = res.closedPeriodRecord.id;
      ctx.persistAndRender('Cierre de periodo completado y nuevo periodo abierto');
    } catch (err) {
      ctx.showToast(err.message || 'No se pudo ejecutar el cierre');
    }
  });

  document.getElementById('closed-period-select')?.addEventListener('change', (e) => {
    ui.selectedClosedPeriodId = e.target.value;
    renderCierreYHistoricoHTML(container, ctx);
  });
}

function renderClosedPeriodOfficialDocHTML(period, ctx) {
  const { escapeHTML } = ctx;
  const bs = period.balanceSheet;
  const er = period.incomeStatement;
  return `
    <div class="d-flex flex-col gap-12">
      <div class="balance-banner ${bs.isBalanced ? 'balanced' : ''}">
        <div>
          <div class="balance-banner-title">🏛️ Balance Oficial · ${escapeHTML(period.label)}</div>
          <div class="fs-11_5 c-secondary">Cerrado el ${period.closedAt} · Activo = Pasivo + Capital</div>
        </div>
        <div class="balance-banner-nums num">
          <div>Activo: <strong>${formatCurrency(bs.totalAssets)}</strong></div>
          <div>P + C: <strong>${formatCurrency(bs.pasivoMasCapital)}</strong></div>
        </div>
      </div>

      <section class="statement-section">
        <h3 class="section-title mb-6">Activo (${formatCurrency(bs.totalAssets)})</h3>
        ${bs.assets.map((a) => `<div class="statement-row"><span>${escapeHTML(a.account.code || '')} ${escapeHTML(a.account.name)}</span><strong class="num">${formatCurrency(a.balance)}</strong></div>`).join('') || '<div class="fs-12_5 c-secondary">$0.00</div>'}
        <h3 class="section-title m-12-0-6">Pasivo (${formatCurrency(bs.totalLiabilities)})</h3>
        ${bs.liabilities.map((l) => `
          <div class="statement-row flex-col items-stretch">
            <div class="d-flex justify-between"><span>${escapeHTML(l.account.code || '')} ${escapeHTML(l.account.name)}</span><strong class="num text-amber">${formatCurrency(l.balance)}</strong></div>
            ${(l.pendingItems || []).map((pi) => `<div class="pending-liab-item pl-10"><span>• ${escapeHTML(pi.concept)}</span><span class="num">${formatCurrency(pi.pendingAmount)}</span></div>`).join('')}
          </div>
        `).join('') || '<div class="fs-12_5 c-secondary">$0.00</div>'}
        <h3 class="section-title m-12-0-6">Capital Contable (${formatCurrency(bs.totalEquity)})</h3>
        ${bs.equity.map((c) => `<div class="statement-row"><span>${escapeHTML(c.account.code || '')} ${escapeHTML(c.account.name)}</span><strong class="num">${formatCurrency(c.balance)}</strong></div>`).join('')}
      </section>

      <section class="statement-section">
        <h3 class="section-title mb-6">Anexo: Cuentas de resultados canceladas en $0.00</h3>
        <div class="fs-12 c-secondary mb-6">Resultado transferido a Capital: <strong class="num">${er.netResult >= 0 ? '+' : ''}${formatCurrency(er.netResult)}</strong></div>
        ${(period.zeroedResultAccounts || []).map((z) => `
          <div class="statement-row">
            <span>${escapeHTML(z.code || '')} ${escapeHTML(z.name)}</span>
            <span class="num fs-12 c-secondary">Antes: ${formatCurrency(z.finalBeforeClose)} → <strong class="text-green">$0.00</strong></span>
          </div>
        `).join('') || '<div class="fs-12_5 c-secondary">Sin cuentas de resultados.</div>'}
      </section>

      <details class="card p-12-14">
        <summary class="fw-750 fs-13_5 cursor-pointer">📄 Ver pólizas archivadas (${period.archivedTransactions?.length || 0})</summary>
        <div class="list-stack mt-10">
          ${(period.archivedTransactions || []).map((tx) => `
            <div class="account-manage-item flex-col items-stretch">
              <div class="d-flex justify-between fs-13">
                <strong>${escapeHTML(tx.concept)}</strong>
                <strong class="num">${formatCurrency(tx.amount)}</strong>
              </div>
              <div class="fs-11_5 c-muted">${tx.date} · ${tx.kind}</div>
            </div>
          `).join('')}
        </div>
      </details>
    </div>
  `;
}

/* =========================================================
   MÓDULO 7: PROYECCIÓN DE FLUJO DE DINERO (CALENDARIO MENSUAL)
   ========================================================= */
function shiftProjMonthISO(ym, delta) {
  const [y, m] = (ym || getCurrentMonthISO()).split('-').map(Number);
  const d = new Date(y, (m - 1) + delta, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function formatCalCompact(val) {
  const n = Number(val) || 0;
  const sign = n < 0 ? '-' : '';
  const abs = Math.abs(n);
  if (abs >= 1000000) return `${sign}$${(abs / 1000000).toFixed(1)}M`;
  if (abs >= 10000) return `${sign}$${Math.round(abs / 1000)}k`;
  if (abs >= 1000) return `${sign}$${(abs / 1000).toFixed(1).replace(/\.0$/, '')}k`;
  return `${sign}$${Math.round(abs)}`;
}

export function renderProyeccionView(ctx) {
  const { appState, ui, els, escapeHTML } = ctx;
  const monthISO = ui.projMonth || getCurrentMonthISO();
  const todayISO = getTodayISO();

  const includeRecurring = ui.projIncludeRec !== false;
  const includeAmortization = ui.projIncludeAmort !== false;
  const customStart = typeof ui.projCustomStart === 'number' && Number.isFinite(ui.projCustomStart)
    ? ui.projCustomStart
    : null;

  const cal = computeMonthlyCashFlowCalendar(appState, monthISO, {
    includeRecurring,
    includeAmortization,
    customStartBalance: customStart,
    todayISO,
  });

  // Asegurar que la fecha seleccionada pertenezca al mes mostrado
  if (!ui.projSelectedDate || !ui.projSelectedDate.startsWith(monthISO)) {
    ui.projSelectedDate = todayISO.startsWith(monthISO) ? todayISO : `${monthISO}-01`;
  }
  const selectedDay = cal.days.find((d) => d.date === ui.projSelectedDate) || cal.days[0];
  const isCurrMonth = monthISO === getCurrentMonthISO();
  const hasDeficit = cal.maxShortfall > 0;
  const manualMonthItems = (appState.cashflowItems || [])
    .filter((it) => (it.date || '').startsWith(monthISO))
    .sort((a, b) => (a.date || '').localeCompare(b.date || ''));

  const sourceLabels = {
    real: 'Real',
    recurrente: 'Recurrente',
    amortizacion: 'Amortización',
    proyeccion: 'Proyectado',
  };

  els.main.innerHTML = `
    <div class="week-nav">
      <button id="proj-month-prev" class="week-nav-btn" type="button" aria-label="Mes anterior">‹</button>
      <div class="week-nav-center">
        <div class="week-nav-range">${escapeHTML(ctx.formatMonthLabel(monthISO))}</div>
        <div class="week-nav-sub">
          <span class="week-badge">${isCurrMonth ? 'Mes actual' : 'Proyección mensual'}</span>
          ${!isCurrMonth ? `<button id="proj-month-now" class="link-btn fs-11_5 p-0" type="button">Ir a hoy</button>` : ''}
        </div>
      </div>
      <button id="proj-month-next" class="week-nav-btn" type="button" aria-label="Mes siguiente">›</button>
    </div>

    <section class="card proj-hero ${hasDeficit ? 'has-deficit' : ''}">
      <div class="report-hero-top">
        <div class="hero-label">${customStart !== null ? 'Saldo simulado al cierre del mes' : 'Saldo proyectado al fin de mes'}</div>
        <div class="savings-pill">${cal.netMonthFlow >= 0 ? '+' : ''}${formatCurrency(cal.netMonthFlow)} flujo</div>
      </div>
      <div class="report-hero-amount num">${formatCurrency(cal.endingBalance)}</div>
      <div class="hero-grid">
        <div class="hero-mini">
          <span>Entradas del mes</span>
          <strong class="num">${signedCurrency(cal.totalInflows, '+')}</strong>
        </div>
        <div class="hero-mini">
          <span>Salidas del mes</span>
          <strong class="num">${signedCurrency(cal.totalOutflows, '-')}</strong>
        </div>
      </div>
      <div class="proj-status-pill">
        ${hasDeficit
          ? `<span>⚠️ Te faltarán <strong class="num">${formatCurrency(cal.maxShortfall)}</strong> el ${ctx.formatDateShort(cal.minBalanceDay?.date)}</span><span class="num">${cal.deficitDaysCount}d rojo</span>`
          : `<span>✅ Flujo positivo todo el mes · Mín. <strong class="num">${formatCurrency(cal.minBalance)}</strong> (${ctx.formatDateShort(cal.minBalanceDay?.date)})</span>`}
      </div>
    </section>

    <div class="proj-controls-row">
      <button id="btn-proj-toggle-rec" class="proj-toggle-chip ${includeRecurring ? 'active' : ''}" type="button">
        ${includeRecurring ? '✓' : '+'} 🔁 Recurrentes
      </button>
      <button id="btn-proj-toggle-amort" class="proj-toggle-chip ${includeAmortization ? 'active' : ''}" type="button">
        ${includeAmortization ? '✓' : '+'} 📆 Amortización
      </button>
      <button id="btn-proj-custom-start" class="proj-toggle-chip ${customStart !== null ? 'sim-active' : ''}" type="button">
        ⚙️ Inicio: <strong class="num">${formatCurrency(cal.openingBalance)}</strong>${customStart !== null ? ' (Sim.)' : ''}
      </button>
    </div>

    <section class="card cal-card">
      <div class="cal-weekdays">
        <div class="cal-weekday">L</div>
        <div class="cal-weekday">M</div>
        <div class="cal-weekday">X</div>
        <div class="cal-weekday">J</div>
        <div class="cal-weekday">V</div>
        <div class="cal-weekday">S</div>
        <div class="cal-weekday">D</div>
      </div>
      <div class="cal-grid">
        ${Array.from({ length: cal.startWeekdayOffset }).map(() => `<div class="cal-cell is-empty" aria-hidden="true"></div>`).join('')}
        ${cal.days.map((d) => {
          const isSelected = d.date === selectedDay.date;
          const isNeg = d.endBalance < 0;
          const hasIn = d.inflows > 0;
          const hasOut = d.outflows > 0;
          const hasProj = d.entries.some((e) => e.source === 'proyeccion');
          return `
            <button
              class="cal-cell ${d.isToday ? 'is-today' : ''} ${isSelected ? 'is-selected' : ''} ${isNeg ? 'is-negative' : ''}"
              data-cal-date="${d.date}"
              type="button"
              aria-label="Día ${d.day}, saldo ${formatCurrency(d.endBalance)}"
            >
              <span class="cal-day-num">${d.day}</span>
              <span class="cal-dots">
                ${hasIn ? '<span class="cal-dot inflow"></span>' : ''}
                ${hasOut ? '<span class="cal-dot outflow"></span>' : ''}
                ${hasProj ? '<span class="cal-dot proj"></span>' : ''}
              </span>
              <span class="cal-bal ${isNeg ? 'neg' : (hasIn || hasOut) ? 'pos' : ''}">${formatCalCompact(d.endBalance)}</span>
            </button>
          `;
        }).join('')}
      </div>
      <div class="cal-legend">
        <span><span class="legend-dot bg-green"></span>Entra</span>
        <span><span class="legend-dot bg-red"></span>Sale</span>
        <span><span class="legend-dot bg-purple"></span>Proyectado</span>
        <span><span class="legend-dot bg-red-45"></span>Saldo negativo</span>
      </div>
    </section>

    <section class="card p-14">
      <div class="d-flex justify-between items-start gap-8 mb-10">
        <div>
          <div class="fs-15_5 fw-800">
            📅 ${ctx.formatDateShort(selectedDay.date)}${selectedDay.isToday ? ' · Hoy' : selectedDay.isPast ? ' · Pasado' : ' · Futuro'}
          </div>
          <div class="fs-12 c-secondary mt-2">
            Inicio del día: <strong class="num">${formatCurrency(selectedDay.startBalance)}</strong> → Cierre:
            <strong class="num ${selectedDay.endBalance < 0 ? 'text-red' : 'text-green'}">${formatCurrency(selectedDay.endBalance)}</strong>
          </div>
        </div>
        ${selectedDay.endBalance < 0
          ? `<span class="tag prio-alta num">Faltan ${formatCurrency(Math.abs(selectedDay.endBalance))}</span>`
          : ''}
      </div>

      <div class="btn-row m-0-0-12">
        <button id="btn-day-add-in" class="btn btn-secondary btn-sm flex-1 c-green bc-green-30" type="button">+ Ingreso este día</button>
        <button id="btn-day-add-out" class="btn btn-secondary btn-sm flex-1 c-red bc-red-30" type="button">+ Gasto este día</button>
      </div>

      ${selectedDay.entries.length === 0 ? `
        <div class="text-center p-12-6 c-secondary fs-13">
          Sin movimientos reales ni proyectados este día.<br>
          <span class="fs-12 c-muted">Agrega un ingreso futuro o un gasto planeado/pasado con los botones de arriba.</span>
        </div>
      ` : `
        <div class="list-stack gap-8">
          ${selectedDay.entries.map((e) => {
            const isIn = e.kind === 'ingreso';
            const isManual = e.source === 'proyeccion';
            return `
              <div class="account-manage-item flex-col items-stretch gap-6 p-10-12">
                <div class="d-flex justify-between items-start gap-8">
                  <div class="minw-0">
                    <div class="fs-13_5 fw-740 d-flex items-center gap-6 flex-wrap">
                      <span>${isIn ? '↑' : '↓'} ${escapeHTML(e.concept)}</span>
                      <span class="cal-source-pill ${e.source}">${sourceLabels[e.source] || e.source}</span>
                    </div>
                    ${e.notes ? `<div class="fs-11_5 c-muted mt-2">${escapeHTML(e.notes)}</div>` : ''}
                  </div>
                  <strong class="num ${isIn ? 'text-green' : 'text-red'} fs-14 nowrap">
                    ${isIn ? '+' : '-'}${formatCurrency(e.amount)}
                  </strong>
                </div>
                ${isManual ? `
                  <div class="d-flex gap-10 justify-end bt-1 pt-6">
                    <button class="link-btn text-green fs-12 p-1-4" data-cf-real="${e.cashflowItemId}" type="button">✓ Hacer real</button>
                    <button class="link-btn fs-12 p-1-4" data-cf-edit="${e.cashflowItemId}" type="button">Editar</button>
                    <button class="link-btn text-red fs-12 p-1-4" data-cf-del="${e.cashflowItemId}" type="button">Eliminar</button>
                  </div>
                ` : ''}
              </div>
            `;
          }).join('')}
        </div>
      `}
    </section>

    <section>
      <div class="section-head">
        <h2 class="section-title">Proyecciones manuales del mes (${manualMonthItems.length})</h2>
        <button id="btn-proj-add-any" class="link-btn" type="button">+ Agregar</button>
      </div>
      ${manualMonthItems.length === 0 ? `
        <div class="card text-center p-16 c-secondary fs-13">
          Aún no agregas proyecciones manuales en ${escapeHTML(ctx.formatMonthLabel(monthISO))}.<br>
          <span class="fs-12 c-muted">Usa el calendario para simular quincenas, becas, ventas o gastos que vienen (o gastos pasados que quieras incluir en tu simulación).</span>
        </div>
      ` : `
        <div class="list-stack">
          ${manualMonthItems.map((it) => {
            const isIn = it.kind === 'ingreso';
            return `
              <div class="tx-row" data-cf-jump="${it.date}" role="button" tabindex="0">
                <div class="tx-icon" style="background:${isIn ? 'var(--green-soft)' : 'var(--red-soft)'}; color:${isIn ? 'var(--green)' : 'var(--red)'};">
                  ${isIn ? '↑' : '↓'}
                </div>
                <div class="tx-main">
                  <div class="tx-title">${escapeHTML(it.concept)}</div>
                  <div class="tx-meta">
                    <span class="cal-source-pill proyeccion">Proyectado</span>
                    <span>·</span>
                    <span>${ctx.formatDateShort(it.date)}</span>
                    ${it.notes ? `<span>· ${escapeHTML(it.notes)}</span>` : ''}
                  </div>
                </div>
                <div class="tx-right num">
                  <div class="tx-amount ${isIn ? 'text-green' : 'text-red'}">${isIn ? '+' : '-'}${formatCurrency(it.amount)}</div>
                </div>
              </div>
            `;
          }).join('')}
        </div>
      `}
    </section>
  `;

  document.getElementById('proj-month-prev')?.addEventListener('click', () => {
    ui.projMonth = shiftProjMonthISO(monthISO, -1);
    ui.projSelectedDate = `${ui.projMonth}-01`;
    renderProyeccionView(ctx);
  });

  document.getElementById('proj-month-next')?.addEventListener('click', () => {
    ui.projMonth = shiftProjMonthISO(monthISO, 1);
    ui.projSelectedDate = `${ui.projMonth}-01`;
    renderProyeccionView(ctx);
  });

  document.getElementById('proj-month-now')?.addEventListener('click', () => {
    ui.projMonth = getCurrentMonthISO();
    ui.projSelectedDate = getTodayISO();
    renderProyeccionView(ctx);
  });

  document.getElementById('btn-proj-toggle-rec')?.addEventListener('click', () => {
    ui.projIncludeRec = !includeRecurring;
    renderProyeccionView(ctx);
  });

  document.getElementById('btn-proj-toggle-amort')?.addEventListener('click', () => {
    ui.projIncludeAmort = !includeAmortization;
    renderProyeccionView(ctx);
  });

  document.getElementById('btn-proj-custom-start')?.addEventListener('click', () => {
    openCustomStartBalanceModal(ctx, cal.openingBalance, cal.currentRealLiquidBalance);
  });

  els.main.querySelectorAll('[data-cal-date]').forEach((btn) => {
    btn.addEventListener('click', () => {
      ui.projSelectedDate = btn.dataset.calDate;
      renderProyeccionView(ctx);
    });
  });

  document.getElementById('btn-day-add-in')?.addEventListener('click', () => {
    openCashflowItemModal(ctx, null, selectedDay.date, 'ingreso');
  });

  document.getElementById('btn-day-add-out')?.addEventListener('click', () => {
    openCashflowItemModal(ctx, null, selectedDay.date, 'gasto');
  });

  document.getElementById('btn-proj-add-any')?.addEventListener('click', () => {
    openCashflowItemModal(ctx, null, selectedDay.date, 'ingreso');
  });

  els.main.querySelectorAll('[data-cf-edit]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const item = (appState.cashflowItems || []).find((x) => x.id === btn.dataset.cfEdit);
      if (item) openCashflowItemModal(ctx, item);
    });
  });

  els.main.querySelectorAll('[data-cf-del]').forEach((btn) => {
    btn.addEventListener('click', () => {
      appState.cashflowItems = (appState.cashflowItems || []).filter((x) => x.id !== btn.dataset.cfDel);
      ctx.persistAndRender('Movimiento proyectado eliminado');
    });
  });

  els.main.querySelectorAll('[data-cf-real]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const item = (appState.cashflowItems || []).find((x) => x.id === btn.dataset.cfReal);
      if (!item) return;
      ctx.openTransactionModal(null, item.kind === 'ingreso' ? 'ingreso' : 'gasto', {
        amount: String(item.amount),
        concept: item.concept,
        date: item.date,
        notes: item.notes || 'Convertido desde Proyección de flujo',
        onSaved: () => {
          appState.cashflowItems = (appState.cashflowItems || []).filter((x) => x.id !== item.id);
        },
      });
    });
  });

  els.main.querySelectorAll('[data-cf-jump]').forEach((row) => {
    row.addEventListener('click', () => {
      ui.projSelectedDate = row.dataset.cfJump;
      renderProyeccionView(ctx);
    });
  });
}

function openCustomStartBalanceModal(ctx, currentOpening, realLiquidBalance) {
  const { ui, els } = ctx;
  const isCustom = typeof ui.projCustomStart === 'number' && Number.isFinite(ui.projCustomStart);
  ctx.openModal();
  els.modalSheet.innerHTML = `
    <div class="sheet-handle"></div>
    <div class="sheet-header">
      <h2 class="sheet-title">⚙️ Saldo inicial del mes</h2>
      <button class="sheet-close" id="close-modal" type="button" aria-label="Cerrar">✕</button>
    </div>
    <p class="fs-13 c-secondary m-0-0-12 lh-1_45">
      Por defecto, BalanceT calcula tu saldo inicial con tu dinero líquido real (Efectivo y Bancos, sin contar GBM+). Tu saldo líquido real hoy es <strong class="num">${formatCurrency(realLiquidBalance)}</strong>.<br><br>
      Si quieres hacer una simulación ("¿qué pasa si empiezo el mes con $X?"), escribe un monto abajo:
    </p>
    <form id="sim-start-form">
      <div class="form-group">
        <label class="form-label" for="sim-start-val">Saldo inicial simulado ($ MXN)</label>
        <input id="sim-start-val" class="input amount-input num" type="number" inputmode="decimal" step="0.01" required value="${isCustom ? ui.projCustomStart : currentOpening}" />
      </div>
      <div class="btn-row">
        ${isCustom ? `<button id="btn-sim-reset" class="btn btn-secondary flex-1" type="button">Usar real automático</button>` : ''}
        <button class="btn btn-primary flex-1" type="submit">Aplicar simulación</button>
      </div>
    </form>
  `;
  document.getElementById('close-modal').addEventListener('click', ctx.closeModal);
  document.getElementById('btn-sim-reset')?.addEventListener('click', () => {
    ui.projCustomStart = null;
    ctx.closeModal();
    renderProyeccionView(ctx);
    ctx.showToast('Usando saldo inicial real automático');
  });
  document.getElementById('sim-start-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const val = Number(document.getElementById('sim-start-val').value);
    if (!Number.isFinite(val)) return;
    ui.projCustomStart = round2(val);
    ctx.closeModal();
    renderProyeccionView(ctx);
    ctx.showToast('Simulación de saldo inicial aplicada');
  });
}

export function openCashflowItemModal(ctx, existing = null, defaultDate = null, defaultKind = 'ingreso') {
  const { appState, ui, els, escapeHTML } = ctx;
  const isEdit = Boolean(existing);
  let kind = existing?.kind || defaultKind || 'ingreso';
  const initDate = existing?.date || defaultDate || ui.projSelectedDate || getTodayISO();

  const draw = (draft = null) => {
    const conceptVal = draft?.concept ?? existing?.concept ?? '';
    const amountVal = draft?.amount ?? (existing ? String(existing.amount) : '');
    const dateVal = draft?.date ?? initDate;
    const notesVal = draft?.notes ?? existing?.notes ?? '';

    els.modalSheet.innerHTML = `
      <div class="sheet-handle"></div>
      <div class="sheet-header">
        <h2 class="sheet-title">${isEdit ? 'Editar proyección' : 'Proyectar movimiento'}</h2>
        <button class="sheet-close" id="close-modal" type="button" aria-label="Cerrar">✕</button>
      </div>

      <div class="segmented mb-14">
        <button class="seg-btn ${kind === 'ingreso' ? 'active' : ''}" data-cfkind="ingreso" type="button">↑ Ingreso (Entra)</button>
        <button class="seg-btn ${kind === 'gasto' ? 'active' : ''}" data-cfkind="gasto" type="button">↓ Gasto (Sale)</button>
      </div>

      <form id="cf-item-form">
        <div class="form-group">
          <label class="form-label" for="cf-amount">Monto ($ MXN)</label>
          <input id="cf-amount" class="input amount-input num" type="number" inputmode="decimal" step="0.01" min="0.01" required placeholder="0.00" value="${escapeHTML(amountVal)}" />
        </div>
        <div class="form-group">
          <label class="form-label" for="cf-concept">Concepto</label>
          <input id="cf-concept" class="input" type="text" required placeholder="${kind === 'ingreso' ? 'Ej. Quincena, Beca, Pago de cliente...' : 'Ej. Renta, Colegiatura, Salida, Gasto pasado...'}" value="${escapeHTML(conceptVal)}" />
        </div>
        <div class="form-group">
          <label class="form-label" for="cf-date">Fecha (pasada, hoy o futura)</label>
          <input id="cf-date" class="input" type="date" required value="${escapeHTML(dateVal)}" />
        </div>
        <div class="form-group">
          <label class="form-label" for="cf-notes">Notas (opcional)</label>
          <input id="cf-notes" class="input" type="text" placeholder="Ej. Estimado, pendiente confirmar..." value="${escapeHTML(notesVal)}" />
        </div>
        <p class="fs-12 c-secondary m-0-0-12 lh-1_4">
          Esto solo afecta tu calendario de <strong>Proyección</strong> y no modifica tus Cuentas T reales hasta que toques <strong>✓ Hacer real</strong>.
        </p>
        <div class="btn-row">
          ${isEdit ? `<button id="btn-cf-modal-del" class="btn btn-danger" type="button">Eliminar</button>` : ''}
          <button class="btn btn-primary flex-1" type="submit">${isEdit ? 'Guardar cambios' : 'Agregar a proyección'}</button>
        </div>
      </form>
    `;

    document.getElementById('close-modal').addEventListener('click', ctx.closeModal);
    els.modalSheet.querySelectorAll('[data-cfkind]').forEach((b) => {
      b.addEventListener('click', () => {
        const d = {
          concept: document.getElementById('cf-concept')?.value || '',
          amount: document.getElementById('cf-amount')?.value || '',
          date: document.getElementById('cf-date')?.value || dateVal,
          notes: document.getElementById('cf-notes')?.value || '',
        };
        kind = b.dataset.cfkind;
        draw(d);
      });
    });

    document.getElementById('btn-cf-modal-del')?.addEventListener('click', () => {
      appState.cashflowItems = (appState.cashflowItems || []).filter((x) => x.id !== existing.id);
      ctx.closeModal();
      ctx.persistAndRender('Proyección eliminada');
    });

    document.getElementById('cf-item-form').addEventListener('submit', (e) => {
      e.preventDefault();
      const amount = round2(Number(document.getElementById('cf-amount').value) || 0);
      const concept = document.getElementById('cf-concept').value.trim();
      const date = document.getElementById('cf-date').value || getTodayISO();
      const notes = document.getElementById('cf-notes').value.trim();
      if (amount <= 0 || !concept) return;

      if (!Array.isArray(appState.cashflowItems)) appState.cashflowItems = [];
      const payload = {
        id: existing?.id || `cf_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        kind,
        date,
        amount,
        concept,
        notes,
        createdAt: existing?.createdAt || Date.now(),
      };

      if (isEdit) {
        const idx = appState.cashflowItems.findIndex((x) => x.id === existing.id);
        if (idx >= 0) appState.cashflowItems[idx] = payload;
      } else {
        appState.cashflowItems.push(payload);
      }

      ui.projMonth = date.slice(0, 7);
      ui.projSelectedDate = date;
      ctx.closeModal();
      ctx.persistAndRender(isEdit ? 'Proyección actualizada' : 'Agregado a tu proyección');
    });
  };

  ctx.openModal();
  draw();
}
