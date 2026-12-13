/**
 * Vista "Cuentas que rinden": Mercado Pago, DiDi, Nu, etc.
 * La lógica (cálculo diario, topes, historial de tasas y asientos) vive en yield-accounts.js.
 */
import { round2, formatCurrency, getTodayISO, getNextAccountCode, addDaysISO } from './accounting.js';
import {
  YIELD_PROVIDERS,
  YIELD_PAYOUTS,
  isYieldAccount,
  ensureYieldIncomeAccount,
  getYieldAccountSummary,
  buildYieldConfig,
  addRateChange,
  removeRateChange,
  buildRealBalanceAdjustment,
  applyRealBalanceAdjustment,
  hasPostedYield,
  monthShortLabel,
  processYieldAccounts,
} from './yield-accounts.js';
import { compareYieldOptions, buildOffer } from './yield-compare.js';
import { renderIsrView } from './views-tax.js';

/**
 * Guarda y vuelve a dibujar. Antes registra los meses ya terminados: así una cuenta con fecha de inicio
 * en el pasado, o un ajuste/cambio de tasa, queda al corriente sin esperar a reabrir la app.
 */
function commit(ctx, message) {
  const res = processYieldAccounts(ctx.appState, getTodayISO());
  ctx.persistAndRender(res.count > 0 ? `${message} · 🌱 +${formatCurrency(res.total)} de meses anteriores` : message);
}

const NON_CONVERTIBLE = new Set(['acc_inversiones', 'acc_gbm_cash', 'acc_por_cobrar', 'acc_isr_favor']);

function pct(n) {
  return `${(Math.round((Number(n) || 0) * 100) / 100).toLocaleString('es-MX', { maximumFractionDigits: 2 })}%`;
}

function rateText(rate) {
  if (!rate) return 'Sin tasa';
  if (!rate.capAmount) return `${pct(rate.annualRate)} anual`;
  return `${pct(rate.annualRate)} hasta ${formatCurrency(rate.capAmount)} · ${pct(rate.rateAbove)} arriba`;
}

function otherAssetAccounts(appState, excludeId) {
  return appState.accounts
    .filter((a) => a.type === 'activo' && a.id !== excludeId && a.id !== 'acc_inversiones')
    .sort((a, b) => String(a.code || '').localeCompare(String(b.code || ''), undefined, { numeric: true }));
}

function accOption(a, selectedId) {
  return `<option value="${a.id}" ${a.id === selectedId ? 'selected' : ''}>${a.icon || ''} ${a.code ? `[${a.code}] ` : ''}${a.name}</option>`;
}

function transferTx({ id, date, amount, fromId, toId, concept, notes }) {
  return {
    id,
    kind: 'transferencia',
    date,
    amount,
    concept,
    primaryAccountId: fromId,
    secondaryAccountId: toId,
    debitAccountId: toId,
    creditAccountId: fromId,
    lines: [
      { accountId: toId, side: 'debit', amount },
      { accountId: fromId, side: 'credit', amount },
    ],
    reviewStatus: 'pending',
    notes: notes || '',
    createdAt: Date.now(),
  };
}

/* =========================================================
   VISTA PRINCIPAL
   ========================================================= */
export function renderRendimientosView(ctx) {
  const { appState, ui, els } = ctx;
  const today = getTodayISO();
  const accounts = appState.accounts.filter(isYieldAccount);
  const summaries = accounts.map((a) => getYieldAccountSummary(a, appState.transactions, today));

  const totalToday = round2(summaries.reduce((s, x) => s + x.estimatedToday, 0));
  const totalMonthly = round2(summaries.reduce((s, x) => s + x.monthlyEstimate, 0));
  const totalInProgress = round2(summaries.reduce((s, x) => s + x.inProgress.amount, 0));
  const totalYear = round2(summaries.reduce((s, x) => s + x.earnedThisYear, 0));
  const avgRate = totalToday > 0 ? round2((totalMonthly * 12 * 100) / totalToday) : 0;

  if (ui.yieldSubTab === 'comparar' && accounts.length > 0) {
    renderComparadorView(ctx);
    return;
  }
  if (ui.yieldSubTab === 'isr' && accounts.length > 0) {
    renderIsrView(ctx, { tabsHTML: renderYieldTabsHTML(ui), bindTabs: () => bindYieldTabs(ctx), commit });
    return;
  }

  els.main.innerHTML = `
    ${accounts.length > 0 ? renderYieldTabsHTML(ui) : ''}
    <div class="search-bar">
      <button id="btn-new-yield" class="btn btn-primary btn-sm" style="flex:1;" type="button">+ Cuenta que rinde</button>
    </div>

    ${accounts.length === 0 ? `
      <div class="empty-state">
        <div class="empty-icon">🌱</div>
        <h3 class="empty-title">Tu dinero puede rendir</h3>
        <p class="empty-desc">
          Agrega Mercado Pago, DiDi, Nu u otra app que te pague rendimiento. Captura la tasa anual que te da
          (y su tope, si tiene). La app calcula lo que ganas cada día con tu saldo real y, al terminar cada mes,
          lo registra como ingreso en Cuentas T.
        </p>
        <button id="btn-first-yield" class="btn btn-primary btn-sm" type="button">+ Agregar mi primera cuenta</button>
      </div>
    ` : `
      <section class="card hero-card" style="background: linear-gradient(140deg, #052e16 0%, #15803d 55%, #10b981 100%);">
        <div class="report-hero-top">
          <div class="hero-label">Total en cuentas que rinden (estimado hoy)</div>
          <div class="savings-pill">≈ ${pct(avgRate)} anual</div>
        </div>
        <div class="report-hero-amount num">${formatCurrency(totalToday)}</div>
        <div class="hero-grid" style="margin-top:8px; grid-template-columns:repeat(3, 1fr); gap:8px;">
          <div class="hero-mini"><span>Ganas al mes (aprox.)</span><strong class="num">+${formatCurrency(totalMonthly)}</strong></div>
          <div class="hero-mini"><span>Este mes, en curso</span><strong class="num">+${formatCurrency(totalInProgress)}</strong></div>
          <div class="hero-mini"><span>Registrado en ${today.slice(0, 4)}</span><strong class="num">+${formatCurrency(totalYear)}</strong></div>
        </div>
      </section>

      <div class="list-stack">
        ${summaries.map((s) => renderYieldCardHTML(s, ui, ctx)).join('')}
      </div>

      <p style="font-size:11.5px; color:var(--text-secondary); line-height:1.5; margin:4px 2px 0;">
        ℹ️ Los rendimientos del mes en curso son un <strong>estimado</strong>: se registran en Cuentas T (cuenta
        <strong>406 Rendimientos</strong>) cuando termina el mes. Si tu app real dice otra cifra, usa
        <strong>Ajustar a saldo real</strong>. Las apps cambian su tasa seguido: cuando lo hagan, usa <strong>Tasas</strong>
        para registrar la nueva desde el día en que cambió.
      </p>
    `}
  `;

  bindYieldTabs(ctx);
  document.getElementById('btn-new-yield')?.addEventListener('click', () => openYieldAccountModal(ctx, null));
  document.getElementById('btn-first-yield')?.addEventListener('click', () => openYieldAccountModal(ctx, null));

  const byId = (id) => appState.accounts.find((a) => a.id === id);
  const bind = (attr, fn) => {
    els.main.querySelectorAll(`[${attr}]`).forEach((b) => {
      b.addEventListener('click', () => {
        const acc = byId(b.getAttribute(attr));
        if (acc) fn(acc);
      });
    });
  };
  bind('data-yield-deposit', (acc) => openYieldMoveModal(ctx, acc, 'depositar'));
  bind('data-yield-withdraw', (acc) => openYieldMoveModal(ctx, acc, 'retirar'));
  bind('data-yield-adjust', (acc) => openYieldAdjustModal(ctx, acc));
  bind('data-yield-rates', (acc) => openYieldRatesModal(ctx, acc));
  bind('data-yield-edit', (acc) => openYieldAccountModal(ctx, acc));
  bind('data-yield-toggle', (acc) => {
    ui.yieldOpenId = ui.yieldOpenId === acc.id ? null : acc.id;
    renderRendimientosView(ctx);
  });
}

function renderYieldCardHTML(s, ui, ctx) {
  const { escapeHTML } = ctx;
  const acc = s.account;
  const cfg = acc.yieldConfig;
  const open = ui.yieldOpenId === acc.id;
  const overCap = s.capExceeded ? round2(s.estimatedToday - s.currentRate.capAmount) : 0;

  return `
    <article class="card" style="padding:14px;">
      <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:8px;">
        <div style="min-width:0;">
          <div style="font-weight:780; font-size:15px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">
            ${acc.icon || '🌱'} ${escapeHTML(acc.name)}
            ${cfg.paused ? '<span class="tag" style="margin-left:4px;">En pausa</span>' : ''}
          </div>
          <div style="font-size:12px; color:var(--text-secondary); margin-top:2px;">
            ${escapeHTML(rateText(s.currentRate))} · Pago ${YIELD_PAYOUTS[cfg.payout]?.short.toLowerCase() || 'diario'}
          </div>
        </div>
        <div style="text-align:right;">
          <div class="num" style="font-weight:820; font-size:17px;">${formatCurrency(s.estimatedToday)}</div>
          <div style="font-size:11px; color:var(--text-secondary);">estimado hoy</div>
        </div>
      </div>

      <div class="kpi-grid" style="margin-top:10px;">
        <div class="kpi-card"><div class="kpi-title">En Cuentas T</div><div class="kpi-value num" style="font-size:15px;">${formatCurrency(s.ledgerBalance)}</div></div>
        <div class="kpi-card"><div class="kpi-title">En curso (${s.inProgress.days} días)</div><div class="kpi-value num text-green" style="font-size:15px;">+${formatCurrency(s.inProgress.amount)}</div></div>
        <div class="kpi-card"><div class="kpi-title">Ganas al mes (aprox.)</div><div class="kpi-value num text-green" style="font-size:15px;">+${formatCurrency(s.monthlyEstimate)}</div></div>
        <div class="kpi-card"><div class="kpi-title">Total ganado</div><div class="kpi-value num" style="font-size:15px;">${formatCurrency(s.totalEarned)}</div></div>
      </div>

      ${s.capExceeded ? `
        <div class="card" style="background:rgba(245, 158, 11, 0.12); padding:10px 12px; margin-top:10px; font-size:12.5px; line-height:1.45;">
          ⚠️ Tienes <strong class="num">${formatCurrency(overCap)}</strong> arriba del tope de ${formatCurrency(s.currentRate.capAmount)},
          que solo gana ${pct(s.currentRate.rateAbove)}. Tu tasa real es <strong>${pct(s.effectiveRate)}</strong>.
          Podrías mover ese excedente a otra cuenta que rinda más.
        </div>
      ` : ''}

      <div class="inv-action-row" style="display:flex; flex-wrap:wrap; gap:6px; margin-top:10px;">
        <button class="preset-chip" data-yield-deposit="${acc.id}" type="button">⬇️ Depositar</button>
        <button class="preset-chip" data-yield-withdraw="${acc.id}" type="button">⬆️ Retirar</button>
        <button class="preset-chip" data-yield-adjust="${acc.id}" type="button">🎯 Ajustar a saldo real</button>
        <button class="preset-chip" data-yield-rates="${acc.id}" type="button">📈 Tasas (${s.rates.length})</button>
        <button class="preset-chip" data-yield-edit="${acc.id}" type="button">✏️ Editar</button>
      </div>

      <button class="link-btn" data-yield-toggle="${acc.id}" type="button" style="font-size:12.5px; margin-top:10px;">
        ${open ? '▲ Ocultar rendimientos mes a mes' : `▼ Ver rendimientos mes a mes (${s.history.length})`}
      </button>

      ${open ? `
        <div style="margin-top:8px; font-size:12.5px;">
          <div class="statement-row" style="display:flex; justify-content:space-between; padding:6px 0; border-bottom:1px solid var(--border);">
            <span>${monthShortLabel(getTodayISO().slice(0, 7))} · <em>en curso, estimado</em></span>
            <strong class="num text-green">+${formatCurrency(s.inProgress.amount)}</strong>
          </div>
          ${s.history.length === 0 ? `
            <p style="color:var(--text-secondary); margin:8px 0 0;">Aún no hay meses cerrados. El primer rendimiento se registra al terminar el mes.</p>
          ` : s.history.map((h) => `
            <div class="statement-row" style="display:flex; justify-content:space-between; padding:6px 0; border-bottom:1px solid var(--border);">
              <span>${monthShortLabel(h.date.slice(0, 7))}${h.type === 'ajuste'
                ? ` · ajuste al ${ctx.formatDateShort(h.date)}`
                : h.from.slice(8) !== '01' || addDaysISO(h.to, 1).slice(8) !== '01'
                  ? ` · del ${Number(h.from.slice(8))} al ${Number(h.to.slice(8))}`
                  : ''}</span>
              <strong class="num ${h.amount >= 0 ? 'text-green' : 'text-red'}">${h.amount >= 0 ? '+' : '−'}${formatCurrency(Math.abs(h.amount))}</strong>
            </div>
          `).join('')}
          <p style="color:var(--text-secondary); margin:8px 0 0; font-size:11.5px;">
            Registrado hasta el ${s.accruedThrough ? ctx.formatDateShort(s.accruedThrough) + ' ' + s.accruedThrough.slice(0, 4) : '—'}.
          </p>
        </div>
      ` : ''}
    </article>
  `;
}

/* =========================================================
   ALTA / EDICIÓN
   ========================================================= */
function openYieldAccountModal(ctx, existing) {
  const { appState, els, escapeHTML } = ctx;
  const isEdit = Boolean(existing);
  const cfg = existing?.yieldConfig;
  const firstRate = cfg ? (cfg.rates || [])[0] || {} : {};
  const posted = isEdit && hasPostedYield(existing, appState.transactions);
  const convertible = appState.accounts.filter(
    (a) => a.type === 'activo' && !isYieldAccount(a) && !NON_CONVERTIBLE.has(a.id)
  );
  let mode = 'nueva'; // 'nueva' | 'convertir'
  const today = getTodayISO();

  const draw = () => {
    const providerVal = cfg?.provider || 'Mercado Pago';
    ctx.openModal();
    els.modalSheet.innerHTML = `
      <div class="sheet-handle"></div>
      <div class="sheet-header">
        <h2 class="sheet-title">${isEdit ? `Editar ${escapeHTML(existing.name)}` : '🌱 Nueva cuenta que rinde'}</h2>
        <button class="sheet-close" id="close-modal" type="button">✕</button>
      </div>

      ${!isEdit ? `
        <div class="segmented" style="margin-bottom:12px;">
          <button class="seg-btn ${mode === 'nueva' ? 'active' : ''}" data-ymode="nueva" type="button">Cuenta nueva</button>
          <button class="seg-btn ${mode === 'convertir' ? 'active' : ''}" data-ymode="convertir" type="button" ${convertible.length === 0 ? 'disabled' : ''}>Usar una que ya tengo</button>
        </div>
      ` : ''}

      <form id="yield-form">
        ${!isEdit && mode === 'convertir' ? `
          <div class="form-group">
            <label class="form-label" for="y-existing">Cuenta de Activo</label>
            <select id="y-existing" class="select">${convertible.map((a) => accOption(a)).join('')}</select>
            <small style="color:var(--text-secondary);">Se queda con su saldo y sus movimientos. Desde la fecha de inicio empieza a rendir.</small>
          </div>
        ` : ''}

        <div class="form-row">
          <div class="form-group">
            <label class="form-label" for="y-provider">App</label>
            <select id="y-provider" class="select">
              ${YIELD_PROVIDERS.map((p) => `<option value="${p.name}" ${p.name === providerVal ? 'selected' : ''}>${p.icon} ${p.name}</option>`).join('')}
            </select>
          </div>
          ${!isEdit && mode === 'convertir' ? '<div></div>' : `
          <div class="form-group">
            <label class="form-label" for="y-name">Nombre de la cuenta</label>
            <input id="y-name" class="input" type="text" maxlength="40" required value="${escapeHTML(existing?.name || providerVal)}" />
          </div>`}
        </div>

        <div class="form-row">
          <div class="form-group">
            <label class="form-label" for="y-rate">Tasa anual (%)</label>
            <input id="y-rate" class="input num" type="number" inputmode="decimal" step="0.01" min="0" max="100" required placeholder="15.00" value="${firstRate.annualRate ?? ''}" />
          </div>
          <div class="form-group">
            <label class="form-label" for="y-start">Rinde desde</label>
            <input id="y-start" class="input" type="date" required value="${cfg?.startDate || today}" ${posted ? 'disabled' : ''} />
          </div>
        </div>

        <div class="form-row">
          <div class="form-group">
            <label class="form-label" for="y-cap">Tope (opcional, $)</label>
            <input id="y-cap" class="input num" type="number" inputmode="decimal" step="0.01" min="0" placeholder="Sin tope" value="${firstRate.capAmount ?? ''}" />
          </div>
          <div class="form-group">
            <label class="form-label" for="y-above">Tasa arriba del tope (%)</label>
            <input id="y-above" class="input num" type="number" inputmode="decimal" step="0.01" min="0" max="100" placeholder="0" value="${firstRate.capAmount ? firstRate.rateAbove ?? 0 : ''}" />
          </div>
        </div>

        <div class="form-group">
          <label class="form-label" for="y-payout">¿Cuándo te paga?</label>
          <select id="y-payout" class="select">
            ${Object.entries(YIELD_PAYOUTS).map(([k, v]) => `<option value="${k}" ${k === (cfg?.payout || 'diario') ? 'selected' : ''}>${v.label}</option>`).join('')}
          </select>
          <small style="color:var(--text-secondary);">Si no sabes, deja "Diario": la mayoría de las apps pagan así.</small>
        </div>

        ${!isEdit && mode === 'nueva' ? `
          <div class="form-row">
            <div class="form-group">
              <label class="form-label" for="y-initial">Saldo que ya tienes ($)</label>
              <input id="y-initial" class="input num" type="number" inputmode="decimal" step="0.01" min="0" placeholder="0.00" />
            </div>
            <div class="form-group">
              <label class="form-label" for="y-from">¿De dónde salió?</label>
              <select id="y-from" class="select">
                <option value="__inicial">Ya lo tenía ahí (saldo inicial)</option>
                ${otherAssetAccounts(appState, null).map((a) => accOption(a)).join('')}
              </select>
            </div>
          </div>
        ` : ''}

        ${isEdit ? `
          <label class="checkbox-row" style="display:flex; gap:8px; align-items:center; margin:4px 0 12px; font-size:13px;">
            <input id="y-paused" type="checkbox" ${cfg.paused ? 'checked' : ''} /> Pausar (deja de calcular rendimiento)
          </label>
          ${posted ? '<p style="font-size:11.5px; color:var(--text-secondary); margin:0 0 10px;">La fecha de inicio ya no se puede cambiar porque hay rendimientos registrados. Para un cambio de tasa usa <strong>Tasas</strong>.</p>' : ''}
        ` : ''}

        <p id="y-error" class="text-red" style="font-size:12.5px; margin:0 0 8px;"></p>
        <button class="btn btn-primary" type="submit">${isEdit ? 'Guardar cambios' : 'Agregar cuenta'}</button>
        ${isEdit ? '<button id="y-remove" class="btn btn-secondary" type="button" style="margin-top:8px; width:100%;">Quitar rendimiento (la cuenta se queda)</button>' : ''}
      </form>
    `;

    document.getElementById('close-modal').addEventListener('click', ctx.closeModal);
    els.modalSheet.querySelectorAll('[data-ymode]').forEach((b) => {
      b.addEventListener('click', () => {
        mode = b.dataset.ymode;
        draw();
      });
    });
    const providerSel = document.getElementById('y-provider');
    providerSel.addEventListener('change', () => {
      const nameInput = document.getElementById('y-name');
      if (nameInput && (!isEdit || !nameInput.value.trim())) nameInput.value = providerSel.value === 'Otra' ? '' : providerSel.value;
    });

    document.getElementById('y-remove')?.addEventListener('click', () => {
      if (!confirm(`¿Quitar el rendimiento de "${existing.name}"?\n\nLa cuenta y sus movimientos se quedan; solo deja de calcular rendimientos.`)) return;
      delete existing.yieldConfig;
      ctx.closeModal();
      commit(ctx, 'Rendimiento quitado; la cuenta sigue en Cuentas T');
    });

    document.getElementById('yield-form').addEventListener('submit', (e) => {
      e.preventDefault();
      const errEl = document.getElementById('y-error');
      try {
        const provider = providerSel.value;
        const formCfg = {
          provider,
          payout: document.getElementById('y-payout').value,
          startDate: document.getElementById('y-start').value || cfg?.startDate,
          annualRate: document.getElementById('y-rate').value,
          capAmount: document.getElementById('y-cap').value,
          rateAbove: document.getElementById('y-above').value,
        };
        const providerIcon = YIELD_PROVIDERS.find((p) => p.name === provider)?.icon || '🌱';

        if (isEdit) {
          const next = buildYieldConfig({ ...formCfg, existing: cfg, hasPosted: posted });
          next.paused = document.getElementById('y-paused').checked;
          existing.yieldConfig = next;
          const name = document.getElementById('y-name').value.trim();
          if (name) existing.name = name;
          ctx.closeModal();
          commit(ctx, 'Cuenta actualizada');
          return;
        }

        const yieldConfig = buildYieldConfig(formCfg);
        ensureYieldIncomeAccount(appState.accounts);

        if (mode === 'convertir') {
          const acc = appState.accounts.find((a) => a.id === document.getElementById('y-existing').value);
          if (!acc) throw new Error('Elige una cuenta.');
          acc.yieldConfig = yieldConfig;
          ctx.closeModal();
          commit(ctx, `${acc.name} ahora rinde ${pct(yieldConfig.rates[0].annualRate)} anual`);
          return;
        }

        const name = document.getElementById('y-name').value.trim() || provider;
        const acc = {
          id: `acc_custom_${Date.now()}`,
          code: getNextAccountCode(appState.accounts, 'activo'),
          name,
          type: 'activo',
          icon: providerIcon,
          yieldConfig,
        };
        appState.accounts.push(acc);

        const initial = round2(Number(document.getElementById('y-initial').value) || 0);
        if (initial > 0) {
          const fromId = document.getElementById('y-from').value;
          // El saldo inicial queda el día anterior al inicio para que rinda desde el primer día
          const date = yieldConfig.startDate <= today ? addDaysISO(yieldConfig.startDate, -1) : today;
          if (fromId === '__inicial') {
            appState.transactions.push({
              id: `tx_yinit_${Date.now()}`,
              kind: 'saldo_inicial',
              date,
              amount: initial,
              concept: `Saldo inicial ${name}`,
              primaryAccountId: acc.id,
              secondaryAccountId: 'acc_capital',
              debitAccountId: acc.id,
              creditAccountId: 'acc_capital',
              lines: [
                { accountId: acc.id, side: 'debit', amount: initial },
                { accountId: 'acc_capital', side: 'credit', amount: initial },
              ],
              reviewStatus: 'pending',
              notes: 'Dinero que ya tenía en la app',
              createdAt: Date.now(),
            });
          } else {
            appState.transactions.push(
              transferTx({ id: `tx_ydep_${Date.now()}`, date, amount: initial, fromId, toId: acc.id, concept: `Depósito a ${name}` })
            );
          }
        }
        ctx.closeModal();
        commit(ctx, `🌱 ${name} agregada (${pct(yieldConfig.rates[0].annualRate)} anual)`);
      } catch (err) {
        errEl.textContent = err.message || 'Revisa los datos.';
      }
    });
  };

  draw();
}

/* =========================================================
   DEPOSITAR / RETIRAR
   ========================================================= */
function openYieldMoveModal(ctx, account, mode) {
  const { appState, els, escapeHTML } = ctx;
  const others = otherAssetAccounts(appState, account.id);
  const defaultOther = others.find((a) => a.id === 'acc_banco')?.id || others[0]?.id;
  const isDeposit = mode === 'depositar';
  ctx.openModal();
  els.modalSheet.innerHTML = `
    <div class="sheet-handle"></div>
    <div class="sheet-header">
      <h2 class="sheet-title">${isDeposit ? '⬇️ Depositar a' : '⬆️ Retirar de'} ${escapeHTML(account.name)}</h2>
      <button class="sheet-close" id="close-modal" type="button">✕</button>
    </div>
    <form id="ymove-form">
      <div class="form-row">
        <div class="form-group">
          <label class="form-label" for="ym-amt">Monto ($)</label>
          <input id="ym-amt" class="input amount-input num" type="number" inputmode="decimal" step="0.01" min="0.01" required placeholder="0.00" />
        </div>
        <div class="form-group">
          <label class="form-label" for="ym-date">Fecha</label>
          <input id="ym-date" class="input" type="date" required value="${getTodayISO()}" />
        </div>
      </div>
      <div class="form-group">
        <label class="form-label" for="ym-other">${isDeposit ? 'Sale de' : 'Llega a'}</label>
        <select id="ym-other" class="select">${others.map((a) => accOption(a, defaultOther)).join('')}</select>
      </div>
      <p style="font-size:11.5px; color:var(--text-secondary); margin:0 0 10px;">
        Se registra como transferencia en Cuentas T. ${isDeposit ? 'El dinero empieza a rendir al día siguiente.' : ''}
      </p>
      <p id="ym-error" class="text-red" style="font-size:12.5px; margin:0 0 8px;"></p>
      <button class="btn btn-primary" type="submit">${isDeposit ? 'Depositar' : 'Retirar'}</button>
    </form>
  `;
  document.getElementById('close-modal').addEventListener('click', ctx.closeModal);
  document.getElementById('ymove-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const amount = round2(Number(document.getElementById('ym-amt').value) || 0);
    const date = document.getElementById('ym-date').value || getTodayISO();
    const otherId = document.getElementById('ym-other').value;
    if (amount <= 0 || !otherId) return;
    if (!isDeposit) {
      const s = getYieldAccountSummary(account, appState.transactions, date);
      if (amount > round2(s.ledgerBalance + 0.001)) {
        document.getElementById('ym-error').textContent =
          `En Cuentas T solo hay ${formatCurrency(s.ledgerBalance)} al ${ctx.formatDateShort(date)}. Si tu app tiene más, primero usa "Ajustar a saldo real".`;
        return;
      }
    }
    appState.transactions.push(
      transferTx({
        id: `tx_ymove_${Date.now()}`,
        date,
        amount,
        fromId: isDeposit ? otherId : account.id,
        toId: isDeposit ? account.id : otherId,
        concept: isDeposit ? `Depósito a ${account.name}` : `Retiro de ${account.name}`,
      })
    );
    ctx.closeModal();
    commit(ctx, isDeposit ? `+${formatCurrency(amount)} a ${account.name}` : `${formatCurrency(amount)} retirados de ${account.name}`);
  });
}

/* =========================================================
   AJUSTAR A SALDO REAL
   ========================================================= */
function openYieldAdjustModal(ctx, account) {
  const { appState, els, escapeHTML } = ctx;
  ctx.openModal();
  els.modalSheet.innerHTML = `
    <div class="sheet-handle"></div>
    <div class="sheet-header">
      <h2 class="sheet-title">🎯 Ajustar ${escapeHTML(account.name)}</h2>
      <button class="sheet-close" id="close-modal" type="button">✕</button>
    </div>
    <p style="font-size:13px; color:var(--text-secondary); margin:0 0 12px; line-height:1.45;">
      Abre tu app de ${escapeHTML(account.yieldConfig.provider || account.name)} y copia el saldo que te muestra.
      La diferencia se registra como rendimiento (o como ajuste, si es menor).
    </p>
    <form id="yadj-form">
      <div class="form-row">
        <div class="form-group">
          <label class="form-label" for="ya-real">Saldo en tu app ($)</label>
          <input id="ya-real" class="input amount-input num" type="number" inputmode="decimal" step="0.01" min="0" required placeholder="0.00" />
        </div>
        <div class="form-group">
          <label class="form-label" for="ya-date">Al día</label>
          <input id="ya-date" class="input" type="date" required value="${getTodayISO()}" />
        </div>
      </div>
      <div id="ya-preview" class="card" style="background:var(--surface-2); padding:12px; font-size:12.5px; line-height:1.6; margin-bottom:12px;">
        Captura el saldo para ver la diferencia.
      </div>
      <button id="ya-submit" class="btn btn-primary" type="submit" disabled>Registrar ajuste</button>
    </form>
  `;
  document.getElementById('close-modal').addEventListener('click', ctx.closeModal);

  let current = null;
  const preview = () => {
    const box = document.getElementById('ya-preview');
    const btn = document.getElementById('ya-submit');
    const raw = document.getElementById('ya-real').value;
    current = null;
    btn.disabled = true;
    if (raw === '') {
      box.innerHTML = 'Captura el saldo para ver la diferencia.';
      return;
    }
    try {
      current = buildRealBalanceAdjustment(appState, account.id, Number(raw), document.getElementById('ya-date').value);
      const est = round2(current.ledgerBalance + current.estimated);
      box.innerHTML = `
        <div>En Cuentas T: <strong class="num">${formatCurrency(current.ledgerBalance)}</strong></div>
        <div>La app estimaba: <strong class="num">${formatCurrency(est)}</strong> (+${formatCurrency(current.estimated)} de rendimiento sin registrar)</div>
        <div>Tu saldo real: <strong class="num">${formatCurrency(current.real)}</strong></div>
        <div style="margin-top:6px;">Se registra:
          <strong class="num ${current.diff >= 0 ? 'text-green' : 'text-red'}">${current.diff >= 0 ? '+' : '−'}${formatCurrency(Math.abs(current.diff))}</strong>
          ${Math.abs(current.differenceVsEstimate) >= 0.01 ? `<span style="color:var(--text-secondary);">(${current.differenceVsEstimate > 0 ? '+' : '−'}${formatCurrency(Math.abs(current.differenceVsEstimate))} vs. lo estimado)</span>` : '<span class="text-green">· coincide con lo estimado ✓</span>'}
        </div>
        ${current.diff < 0 ? '<div style="margin-top:6px; color:var(--text-secondary);">Si es menor, puede ser ISR retenido o un retiro que no registraste. Si fue un retiro, mejor usa "Retirar".</div>' : ''}
      `;
      btn.disabled = false;
    } catch (err) {
      box.innerHTML = `<span class="text-red">${escapeHTML(err.message)}</span>`;
    }
  };
  document.getElementById('ya-real').addEventListener('input', preview);
  document.getElementById('ya-date').addEventListener('change', preview);
  document.getElementById('yadj-form').addEventListener('submit', (e) => {
    e.preventDefault();
    if (!current) return;
    applyRealBalanceAdjustment(appState, current);
    ctx.closeModal();
    commit(ctx, 
      current.tx
        ? `Ajuste de ${current.diff >= 0 ? '+' : '−'}${formatCurrency(Math.abs(current.diff))} registrado`
        : 'El saldo ya coincidía; registrado hasta hoy'
    );
  });
}

/* =========================================================
   HISTORIAL DE TASAS
   ========================================================= */
function openYieldRatesModal(ctx, account) {
  const { appState, els, escapeHTML } = ctx;
  const draw = (errorMsg = '') => {
    const s = getYieldAccountSummary(account, appState.transactions, getTodayISO());
    ctx.openModal();
    els.modalSheet.innerHTML = `
      <div class="sheet-handle"></div>
      <div class="sheet-header">
        <h2 class="sheet-title">📈 Tasas de ${escapeHTML(account.name)}</h2>
        <button class="sheet-close" id="close-modal" type="button">✕</button>
      </div>
      <div class="list-stack" style="margin-bottom:14px;">
        ${[...s.rates].reverse().map((r, i, arr) => {
          const isFirst = i === arr.length - 1;
          const isCurrent = s.currentRate && r.from === s.currentRate.from;
          const locked = s.accruedThrough && r.from <= s.accruedThrough;
          return `
            <div class="card" style="padding:10px 12px; display:flex; justify-content:space-between; align-items:center; gap:8px;">
              <div>
                <div style="font-weight:720; font-size:13.5px;">${escapeHTML(rateText(r))}</div>
                <div style="font-size:11.5px; color:var(--text-secondary);">Desde el ${ctx.formatDateShort(r.from)} ${r.from.slice(0, 4)}${isCurrent ? ' · <strong>vigente</strong>' : r.from > getTodayISO() ? ' · programada' : ''}</div>
              </div>
              ${!isFirst && !locked ? `<button class="link-btn text-red" data-del-rate="${r.from}" type="button" style="font-size:12px;">Quitar</button>` : ''}
            </div>
          `;
        }).join('')}
      </div>

      <h3 class="section-title" style="margin:0 0 8px;">Registrar cambio de tasa</h3>
      <form id="yrate-form">
        <div class="form-row">
          <div class="form-group">
            <label class="form-label" for="yr-from">Desde</label>
            <input id="yr-from" class="input" type="date" required value="${getTodayISO()}" />
          </div>
          <div class="form-group">
            <label class="form-label" for="yr-rate">Nueva tasa anual (%)</label>
            <input id="yr-rate" class="input num" type="number" inputmode="decimal" step="0.01" min="0" max="100" required value="${s.currentRate?.annualRate ?? ''}" />
          </div>
        </div>
        <div class="form-row">
          <div class="form-group">
            <label class="form-label" for="yr-cap">Tope (opcional, $)</label>
            <input id="yr-cap" class="input num" type="number" inputmode="decimal" step="0.01" min="0" placeholder="Sin tope" value="${s.currentRate?.capAmount ?? ''}" />
          </div>
          <div class="form-group">
            <label class="form-label" for="yr-above">Arriba del tope (%)</label>
            <input id="yr-above" class="input num" type="number" inputmode="decimal" step="0.01" min="0" max="100" placeholder="0" value="${s.currentRate?.capAmount ? s.currentRate.rateAbove : ''}" />
          </div>
        </div>
        <p class="text-red" style="font-size:12.5px; margin:0 0 8px;">${escapeHTML(errorMsg)}</p>
        <button class="btn btn-primary" type="submit">Guardar nueva tasa</button>
      </form>
    `;
    document.getElementById('close-modal').addEventListener('click', ctx.closeModal);
    els.modalSheet.querySelectorAll('[data-del-rate]').forEach((b) => {
      b.addEventListener('click', () => {
        try {
          removeRateChange(account, appState.transactions, b.dataset.delRate);
          commit(ctx, 'Cambio de tasa quitado');
          draw();
        } catch (err) {
          draw(err.message);
        }
      });
    });
    document.getElementById('yrate-form').addEventListener('submit', (e) => {
      e.preventDefault();
      try {
        const entry = addRateChange(account, appState.transactions, {
          from: document.getElementById('yr-from').value,
          annualRate: document.getElementById('yr-rate').value,
          capAmount: document.getElementById('yr-cap').value,
          rateAbove: document.getElementById('yr-above').value,
        });
        ctx.closeModal();
        commit(ctx, `Nueva tasa de ${pct(entry.annualRate)} desde el ${ctx.formatDateShort(entry.from)}`);
      } catch (err) {
        draw(err.message);
      }
    });
  };
  draw();
}

/* =========================================================
   COMPARADOR (PASO 6)
   ========================================================= */
function renderYieldTabsHTML(ui) {
  const tab = ['comparar', 'isr'].includes(ui.yieldSubTab) ? ui.yieldSubTab : 'cuentas';
  return `
    <div class="segmented">
      <button class="seg-btn ${tab === 'cuentas' ? 'active' : ''}" data-ytab="cuentas" type="button">🌱 Mis cuentas</button>
      <button class="seg-btn ${tab === 'comparar' ? 'active' : ''}" data-ytab="comparar" type="button">⚖️ Comparar</button>
      <button class="seg-btn ${tab === 'isr' ? 'active' : ''}" data-ytab="isr" type="button">🧾 ISR</button>
    </div>
  `;
}

function bindYieldTabs(ctx) {
  ctx.els.main.querySelectorAll('[data-ytab]').forEach((b) => {
    b.addEventListener('click', () => {
      ctx.ui.yieldSubTab = b.dataset.ytab;
      renderRendimientosView(ctx);
    });
  });
}

function perMonth(annual) {
  return formatCurrency(round2((Number(annual) || 0) / 12));
}

function optionLabel(o, escapeHTML) {
  return `${o.icon || '🌱'} ${escapeHTML(o.name)}`;
}

function renderComparadorView(ctx) {
  const { appState, ui, els, escapeHTML } = ctx;
  const today = getTodayISO();
  const amountRaw = ui.cmpAmount;
  const amount = amountRaw !== undefined && amountRaw !== null && String(amountRaw).trim() !== '' ? Number(amountRaw) : null;
  const r = compareYieldOptions({
    accounts: appState.accounts,
    transactions: appState.transactions,
    offers: appState.yieldOffers || [],
    amount: Number.isFinite(amount) && amount >= 0 ? amount : null,
    todayISO: today,
  });
  const worthIt = !r.isSimulation && r.gainPerYear >= 1;

  els.main.innerHTML = `
    ${renderYieldTabsHTML(ui)}

    <div class="search-bar" style="align-items:center;">
      <input id="cmp-amount" class="input num" type="number" inputmode="decimal" step="0.01" min="0"
        placeholder="Tu saldo: ${formatCurrency(r.currentTotal)}" value="${r.isSimulation ? escapeHTML(String(ui.cmpAmount)) : ''}"
        aria-label="Monto a repartir" style="flex:1;" />
      ${r.isSimulation ? '<button id="cmp-reset" class="btn btn-secondary btn-sm" type="button">Mi saldo</button>' : ''}
    </div>

    <section class="card hero-card" style="background: linear-gradient(140deg, #1e1b4b 0%, #4338ca 55%, #0ea5e9 100%);">
      ${r.isSimulation ? `
        <div class="report-hero-top">
          <div class="hero-label">Si tuvieras ${formatCurrency(r.total)} repartido así</div>
          <div class="savings-pill">≈ ${pct(r.bestRate)} anual</div>
        </div>
        <div class="report-hero-amount num">+${formatCurrency(r.bestAnnual)} <span style="font-size:15px; opacity:0.8; font-weight:600;">al año</span></div>
        <div style="font-size:12.5px; opacity:0.9;">≈ ${perMonth(r.bestAnnual)} al mes. Es una simulación: no cambia nada.</div>
      ` : `
        <div class="report-hero-top">
          <div class="hero-label">Con tus ${formatCurrency(r.currentTotal)} en cuentas que rinden</div>
          <div class="savings-pill">${worthIt ? `+${formatCurrency(r.gainPerYear)} al año` : '✓ Ya es el mejor reparto'}</div>
        </div>
        <div class="hero-grid" style="margin-top:6px;">
          <div class="hero-mini"><span>Hoy ganas al año</span><strong class="num">${formatCurrency(r.currentAnnual)}</strong><span>${pct(r.currentRate)} · ${perMonth(r.currentAnnual)}/mes</span></div>
          <div class="hero-mini"><span>Repartido mejor</span><strong class="num">${formatCurrency(r.bestAnnual)}</strong><span>${pct(r.bestRate)} · ${perMonth(r.bestAnnual)}/mes</span></div>
        </div>
      `}
    </section>

    ${worthIt ? `
      <div class="section-head"><h3 class="section-title">Qué mover</h3></div>
      <div class="list-stack">
        ${r.moves.map((m, i) => `
          <article class="card" style="padding:12px 14px;">
            <div style="font-size:14px; line-height:1.45;">
              Mueve <strong class="num">${formatCurrency(m.amount)}</strong> de ${optionLabel(m.from, escapeHTML)} a ${optionLabel(m.to, escapeHTML)}
              ${m.to.kind === 'oferta' ? '<span class="tag" style="margin-left:2px;">Oferta</span>' : ''}
            </div>
            <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; margin-top:6px;">
              <span class="num text-green" style="font-weight:760; font-size:13px;">+${formatCurrency(m.gainPerYear)} al año · +${perMonth(m.gainPerYear)}/mes</span>
              ${m.from.kind === 'cuenta' && m.to.kind === 'cuenta'
                ? `<button class="preset-chip" data-cmp-move="${i}" type="button">Registrar</button>`
                : ''}
            </div>
            ${m.to.kind === 'oferta' ? '<div style="font-size:11.5px; color:var(--text-secondary); margin-top:4px;">Todavía no tienes esta cuenta. Si la abres, agrégala en <strong>Mis cuentas</strong>.</div>' : ''}
          </article>
        `).join('')}
      </div>
    ` : ''}

    ${r.idleTotal >= 1 && r.idleExtraAnnual >= 1 && r.idleSplit.length > 0 ? `
      <div class="card" style="padding:12px 14px; background:rgba(16, 185, 129, 0.1);">
        <div style="font-size:13.5px; line-height:1.5;">
          💤 Tienes <strong class="num">${formatCurrency(r.idleTotal)}</strong> que no rinde en
          ${r.idle.map((x) => `${x.account.icon || ''} ${escapeHTML(x.account.name)}`).join(', ')}.
          Si lo pasas a ${r.idleSplit
            .map((x) => `${optionLabel(x.option, escapeHTML)}${r.idleSplit.length > 1 ? ` (<span class="num">${formatCurrency(x.amount)}</span>)` : ''}`)
            .join(' y ')} ganarías aprox.
          <strong class="num text-green">+${formatCurrency(r.idleExtraAnnual)} al año</strong> (${perMonth(r.idleExtraAnnual)}/mes).
        </div>
      </div>
    ` : ''}

    <div class="section-head">
      <h3 class="section-title">Opciones</h3>
      <button id="btn-new-offer" class="link-btn" type="button" style="font-size:13px;">+ Agregar oferta</button>
    </div>
    <div class="list-stack">
      ${r.rows.map((row) => `
        <article class="card" style="padding:12px 14px;">
          <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:8px;">
            <div style="min-width:0;">
              <div style="font-weight:760; font-size:14.5px;">
                ${optionLabel(row, escapeHTML)} ${row.kind === 'oferta' ? '<span class="tag">Oferta</span>' : ''}
              </div>
              <div style="font-size:12px; color:var(--text-secondary); margin-top:2px;">${escapeHTML(rateText(row))}</div>
            </div>
            ${row.kind === 'oferta' ? `
              <div style="display:flex; gap:8px;">
                <button class="link-btn" data-edit-offer="${row.id}" type="button" style="font-size:12px;">Editar</button>
                <button class="link-btn text-red" data-del-offer="${row.id}" type="button" style="font-size:12px;">Quitar</button>
              </div>
            ` : ''}
          </div>
          <div class="kpi-grid" style="margin-top:8px;">
            ${r.isSimulation ? '' : `
              <div class="kpi-card"><div class="kpi-title">Hoy tienes</div><div class="kpi-value num" style="font-size:14.5px;">${formatCurrency(row.current)}</div>
                <div style="font-size:11px; color:var(--text-secondary);">${formatCurrency(row.currentAnnual)}/año${row.current > 0 ? ` · ${pct(row.effectiveRate)}` : ''}</div></div>`}
            <div class="kpi-card"><div class="kpi-title">${r.isSimulation ? 'Pondrías' : 'Sugerido'}</div><div class="kpi-value num ${!r.isSimulation && Math.abs(row.suggested - row.current) >= 1 ? 'text-accent' : ''}" style="font-size:14.5px;">${formatCurrency(row.suggested)}</div>
              <div style="font-size:11px; color:var(--text-secondary);">${formatCurrency(row.suggestedAnnual)}/año</div></div>
          </div>
        </article>
      `).join('')}
    </div>

    <p style="font-size:11.5px; color:var(--text-secondary); line-height:1.5; margin:4px 2px 0;">
      ℹ️ Cálculo aproximado con la tasa vigente hoy y el saldo estimado de cada cuenta, sin ISR.
      No toma en cuenta si necesitas el dinero disponible ni la protección de cada institución
      (por ejemplo, el seguro de depósitos de las SOFIPOs). Revisa las condiciones de cada app antes de mover tu dinero.
    </p>
  `;

  bindYieldTabs(ctx);
  const amountInput = document.getElementById('cmp-amount');
  amountInput?.addEventListener('change', () => {
    ui.cmpAmount = amountInput.value;
    renderComparadorView(ctx);
  });
  document.getElementById('cmp-reset')?.addEventListener('click', () => {
    ui.cmpAmount = '';
    renderComparadorView(ctx);
  });
  document.getElementById('btn-new-offer')?.addEventListener('click', () => openOfferModal(ctx, null));
  els.main.querySelectorAll('[data-edit-offer]').forEach((b) => {
    b.addEventListener('click', () => {
      const found = (appState.yieldOffers || []).find((o) => o.id === b.dataset.editOffer);
      if (found) openOfferModal(ctx, found);
    });
  });
  els.main.querySelectorAll('[data-del-offer]').forEach((b) => {
    b.addEventListener('click', () => {
      appState.yieldOffers = (appState.yieldOffers || []).filter((o) => o.id !== b.dataset.delOffer);
      commit(ctx, 'Oferta quitada');
    });
  });
  els.main.querySelectorAll('[data-cmp-move]').forEach((b) => {
    b.addEventListener('click', () => {
      const m = r.moves[Number(b.dataset.cmpMove)];
      if (!m) return;
      // No mover más de lo que hay registrado en Cuentas T (el estimado incluye días aún no registrados)
      const fromAcc = appState.accounts.find((a) => a.id === m.fromId);
      const ledger = getYieldAccountSummary(fromAcc, appState.transactions, today).ledgerBalance;
      const amountToMove = round2(Math.min(m.amount, ledger));
      if (amountToMove < 0.01) return;
      if (!confirm(`¿Registrar una transferencia de ${formatCurrency(amountToMove)} de ${m.from.name} a ${m.to.name} con fecha de hoy?\n\nHazla también en tus apps.`)) return;
      appState.transactions.push(
        transferTx({
          id: `tx_ycmp_${Date.now()}`,
          date: today,
          amount: amountToMove,
          fromId: m.fromId,
          toId: m.toId,
          concept: `Movimiento a ${m.to.name} (mejor rendimiento)`,
          notes: `Sugerido por el comparador: +${formatCurrency(m.gainPerYear)} al año`,
        })
      );
      commit(ctx, `${formatCurrency(amountToMove)} movidos a ${m.to.name}`);
    });
  });
}

function openOfferModal(ctx, existing) {
  const { appState, els, escapeHTML } = ctx;
  const isEdit = Boolean(existing);
  const providerGuess = YIELD_PROVIDERS.find((p) => p.name === existing?.name)?.name || (isEdit ? 'Otra' : 'Nu');
  ctx.openModal();
  els.modalSheet.innerHTML = `
    <div class="sheet-handle"></div>
    <div class="sheet-header">
      <h2 class="sheet-title">${isEdit ? 'Editar oferta' : '⚖️ Oferta para comparar'}</h2>
      <button class="sheet-close" id="close-modal" type="button">✕</button>
    </div>
    <p style="font-size:12.5px; color:var(--text-secondary); margin:0 0 12px; line-height:1.45;">
      Una app que todavía no usas. No crea cuentas ni movimientos: solo entra al comparador.
    </p>
    <form id="offer-form">
      <div class="form-row">
        <div class="form-group">
          <label class="form-label" for="of-provider">App</label>
          <select id="of-provider" class="select">
            ${YIELD_PROVIDERS.map((p) => `<option value="${p.name}" ${p.name === providerGuess ? 'selected' : ''}>${p.icon} ${p.name}</option>`).join('')}
          </select>
        </div>
        <div class="form-group">
          <label class="form-label" for="of-name">Nombre</label>
          <input id="of-name" class="input" type="text" maxlength="40" required value="${escapeHTML(existing?.name || providerGuess)}" />
        </div>
      </div>
      <div class="form-row">
        <div class="form-group">
          <label class="form-label" for="of-rate">Tasa anual (%)</label>
          <input id="of-rate" class="input num" type="number" inputmode="decimal" step="0.01" min="0" max="100" required placeholder="14.00" value="${existing?.annualRate ?? ''}" />
        </div>
        <div class="form-group">
          <label class="form-label" for="of-cap">Tope (opcional, $)</label>
          <input id="of-cap" class="input num" type="number" inputmode="decimal" step="0.01" min="0" placeholder="Sin tope" value="${existing?.capAmount ?? ''}" />
        </div>
      </div>
      <div class="form-group">
        <label class="form-label" for="of-above">Tasa arriba del tope (%)</label>
        <input id="of-above" class="input num" type="number" inputmode="decimal" step="0.01" min="0" max="100" placeholder="0" value="${existing?.capAmount ? existing.rateAbove : ''}" />
      </div>
      <p id="of-error" class="text-red" style="font-size:12.5px; margin:0 0 8px;"></p>
      <button class="btn btn-primary" type="submit">${isEdit ? 'Guardar' : 'Agregar al comparador'}</button>
    </form>
  `;
  document.getElementById('close-modal').addEventListener('click', ctx.closeModal);
  const providerSel = document.getElementById('of-provider');
  providerSel.addEventListener('change', () => {
    document.getElementById('of-name').value = providerSel.value === 'Otra' ? '' : providerSel.value;
  });
  document.getElementById('offer-form').addEventListener('submit', (e) => {
    e.preventDefault();
    try {
      const offer = buildOffer({
        id: existing?.id,
        name: document.getElementById('of-name').value,
        provider: providerSel.value,
        annualRate: document.getElementById('of-rate').value,
        capAmount: document.getElementById('of-cap').value,
        rateAbove: document.getElementById('of-above').value,
      });
      const list = Array.isArray(appState.yieldOffers) ? appState.yieldOffers : [];
      appState.yieldOffers = isEdit ? list.map((o) => (o.id === offer.id ? offer : o)) : [...list, offer];
      ctx.closeModal();
      commit(ctx, isEdit ? 'Oferta actualizada' : `${offer.name} agregada al comparador`);
    } catch (err) {
      document.getElementById('of-error').textContent = err.message || 'Revisa los datos.';
    }
  });
}
