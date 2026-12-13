/**
 * Vista "Metas de ahorro" (paso 7). La lógica vive en savings-goals.js.
 */
import { round2, formatCurrency, getTodayISO } from './accounting.js';
import { isYieldAccount, getYieldAccountSummary, buildBalanceLookup, normalizeRates, getRateOn } from './yield-accounts.js';
import { GOAL_ICONS, computeGoalsStatus, buildGoal, moveGoal, normalizeGoals } from './savings-goals.js';

const NOT_LINKABLE = new Set(['acc_inversiones', 'acc_gbm_cash', 'acc_por_cobrar', 'acc_isr_favor']);
const MONTHS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];

function fmtDate(iso) {
  if (!iso) return '';
  const [y, m, d] = iso.split('-').map(Number);
  return `${d} ${MONTHS[m - 1]} ${y}`;
}

function fmtMonths(m) {
  if (m === null || m === undefined) return '';
  if (m < 1) return 'menos de un mes';
  const whole = Math.round(m);
  if (whole < 12) return `${whole} ${whole === 1 ? 'mes' : 'meses'}`;
  const years = Math.floor(whole / 12);
  const rest = whole % 12;
  return `${years} ${years === 1 ? 'año' : 'años'}${rest ? ` y ${rest} ${rest === 1 ? 'mes' : 'meses'}` : ''}`;
}

function linkableAccounts(appState) {
  return appState.accounts
    .filter((a) => a.type === 'activo' && !NOT_LINKABLE.has(a.id) && !/gbm/i.test(a.name || ''))
    .sort((a, b) => Number(isYieldAccount(b)) - Number(isYieldAccount(a)) || String(a.code || '').localeCompare(String(b.code || ''), undefined, { numeric: true }));
}

function accountOptionLabel(a, today) {
  if (!isYieldAccount(a)) return `${a.icon || ''} ${a.name}`;
  const rate = getRateOn(normalizeRates(a.yieldConfig.rates), today);
  return `${a.icon || '🌱'} ${a.name} · rinde ${rate ? rate.annualRate : 0}%`;
}

/* =========================================================
   VISTA
   ========================================================= */
export function renderMetasView(ctx) {
  const { appState, els, escapeHTML } = ctx;
  const today = getTodayISO();
  appState.savingsGoals = normalizeGoals(appState.savingsGoals);
  const status = computeGoalsStatus(appState.savingsGoals, appState.accounts, appState.transactions, today);
  const active = status.filter((g) => !g.done);
  const totalTarget = round2(status.reduce((s, g) => s + g.targetAmount, 0));
  const totalSaved = round2(status.reduce((s, g) => s + g.saved, 0));
  const totalMonthly = round2(active.reduce((s, g) => s + (g.monthlyNeeded || 0), 0));
  const totalPct = totalTarget > 0 ? Math.floor((totalSaved / totalTarget) * 1000) / 10 : 0;

  els.main.innerHTML = `
    <div class="search-bar">
      <button id="btn-new-goal" class="btn btn-primary btn-sm" style="flex:1;" type="button">+ Nueva meta</button>
    </div>

    ${status.length === 0 ? `
      <div class="empty-state">
        <div class="empty-icon">🏁</div>
        <h3 class="empty-title">¿Para qué estás ahorrando?</h3>
        <p class="empty-desc">
          Crea una meta (una moto, un viaje, tu fondo de emergencia), ponle monto y fecha y lígala a la cuenta
          donde guardas ese dinero. Te digo cuánto apartar al mes y si vas a tiempo.
        </p>
        <button id="btn-first-goal" class="btn btn-primary btn-sm" type="button">+ Crear mi primera meta</button>
      </div>
    ` : `
      <section class="card hero-card" style="background: linear-gradient(140deg, #3b0764 0%, #7c3aed 55%, #db2777 100%);">
        <div class="report-hero-top">
          <div class="hero-label">Llevas ahorrado para tus metas</div>
          <div class="savings-pill">${totalPct}%</div>
        </div>
        <div class="report-hero-amount num">${formatCurrency(totalSaved)} <span style="font-size:15px; opacity:0.8; font-weight:600;">/ ${formatCurrency(totalTarget)}</span></div>
        <div class="progress-bar-track" style="background:rgba(255,255,255,0.2); margin:4px 0 10px;">
          <div style="height:100%; border-radius:999px; width:${Math.min(100, totalPct)}%; background:#fff;"></div>
        </div>
        <div style="font-size:12.5px; opacity:0.92;">
          ${active.length === 0
            ? '🎉 ¡Cumpliste todas tus metas!'
            : totalMonthly > 0
              ? `Para llegar a tiempo aparta <strong class="num">${formatCurrency(totalMonthly)}</strong> al mes en total.`
              : `${active.length} ${active.length === 1 ? 'meta en curso' : 'metas en curso'}.`}
        </div>
      </section>

      <div class="list-stack">
        ${status.map((g, idx) => renderGoalCardHTML(g, idx, status.length, ctx)).join('')}
      </div>

      <p style="font-size:11.5px; color:var(--text-secondary); line-height:1.5; margin:4px 2px 0;">
        ℹ️ Con una cuenta ligada, tu avance es el saldo de esa cuenta; si varias metas comparten cuenta, el saldo
        se reparte en el orden de la lista (usa ↑ ↓ para cambiar la prioridad). "Tu ritmo" es lo que depositaste en
        esa cuenta los últimos 3 meses, sin contar rendimientos.
      </p>
    `}
  `;

  const byId = (id) => appState.savingsGoals.find((g) => g.id === id);
  document.getElementById('btn-new-goal')?.addEventListener('click', () => openGoalModal(ctx, null));
  document.getElementById('btn-first-goal')?.addEventListener('click', () => openGoalModal(ctx, null));
  const bind = (attr, fn) => els.main.querySelectorAll(`[${attr}]`).forEach((b) => b.addEventListener('click', () => {
    const g = byId(b.getAttribute(attr));
    if (g) fn(g, b);
  }));
  bind('data-goal-edit', (g) => openGoalModal(ctx, g));
  bind('data-goal-add', (g) => openContributionModal(ctx, g));
  bind('data-goal-up', (g) => {
    appState.savingsGoals = moveGoal(appState.savingsGoals, g.id, -1);
    ctx.persistAndRender();
  });
  bind('data-goal-down', (g) => {
    appState.savingsGoals = moveGoal(appState.savingsGoals, g.id, 1);
    ctx.persistAndRender();
  });
  bind('data-goal-del', (g) => {
    if (!confirm(`¿Eliminar la meta "${g.name}"?\n\nTu dinero y tus cuentas no cambian.`)) return;
    appState.savingsGoals = appState.savingsGoals.filter((x) => x.id !== g.id);
    ctx.persistAndRender('Meta eliminada');
  });
  void escapeHTML;
}

function renderGoalCardHTML(g, idx, total, ctx) {
  const { escapeHTML } = ctx;
  const barColor = g.done ? 'var(--green, #16a34a)' : g.onTrack === false || g.overdue ? '#f59e0b' : 'var(--accent)';
  const lines = [];

  if (g.done) {
    lines.push('<span class="text-green" style="font-weight:750;">🎉 ¡Meta cumplida!</span>');
  } else {
    if (g.overdue) lines.push(`<span class="text-amber" style="font-weight:700;">⏰ Se pasó la fecha (${fmtDate(g.targetDate)}). Te faltan ${formatCurrency(g.missing)}.</span>`);
    else if (g.monthlyNeeded !== null) {
      lines.push(`Aparta <strong class="num">${formatCurrency(g.monthlyNeeded)}</strong> al mes para llegar el ${fmtDate(g.targetDate)} (${fmtMonths(g.monthsLeft)}).`);
      if (g.yieldUntilDate >= 1) lines.push(`🌱 Lo que ya ahorraste gana ≈ ${formatCurrency(g.yieldUntilDate)} solo, a ${g.annualRate}% anual.`);
    }
    if (g.account) {
      const paceTxt = `≈ ${formatCurrency(g.pace)}/mes`;
      if (g.paceDate && !(g.pace > 0)) {
        lines.push(`🌱 Sin depósitos en los últimos 3 meses: solo con el rendimiento llegarías el ${fmtDate(g.paceDate)}.`);
      } else if (g.paceDate) {
        const icon = g.onTrack === true ? '✅' : g.onTrack === false ? '⚠️' : '📈';
        const lead = g.onTrack === true ? 'Vas a tiempo: a' : 'A';
        lines.push(`${icon} ${lead} tu ritmo (${paceTxt}) llegas el <strong>${fmtDate(g.paceDate)}</strong>.`);
      } else {
        lines.push(g.pace > 0
          ? `⚠️ A tu ritmo (${paceTxt}) no llegas. Deposita más en ${escapeHTML(g.account.name)}.`
          : `⚠️ Sin depósitos en los últimos 3 meses. Deposita en ${escapeHTML(g.account.name)} para avanzar.`);
      }
    } else if (g.monthlyNeeded === null) {
      lines.push('Sin fecha límite: avanza a tu paso.');
    }
  }

  return `
    <article class="card" style="padding:14px;">
      <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:8px;">
        <div style="min-width:0;">
          <div style="font-weight:780; font-size:15px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${escapeHTML(g.icon)} ${escapeHTML(g.name)}</div>
          <div style="font-size:12px; color:var(--text-secondary); margin-top:2px;">
            ${g.account ? `En ${escapeHTML(g.account.icon || '')} ${escapeHTML(g.account.name)}` : g.accountId ? '⚠️ La cuenta ligada ya no existe' : 'A mano (sin cuenta)'}
            ${g.targetDate ? ` · para el ${fmtDate(g.targetDate)}` : ''}
            ${g.sharedAccount ? ` · prioridad #${idx + 1}` : ''}
          </div>
        </div>
        <span class="num" style="font-weight:820; font-size:14px; color:${barColor};">${g.pct}%</span>
      </div>

      <div class="progress-bar-track" style="height:10px; margin:10px 0 6px;" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${g.pct}" aria-label="Avance de ${escapeHTML(g.name)}">
        <div style="height:100%; border-radius:999px; width:${g.pct}%; background:${barColor};"></div>
      </div>
      <div style="display:flex; justify-content:space-between; font-size:12.5px; color:var(--text-secondary);">
        <span><strong class="num" style="color:var(--text);">${formatCurrency(g.saved)}</strong> de ${formatCurrency(g.targetAmount)}</span>
        ${g.done ? '' : `<span>Faltan <strong class="num" style="color:var(--text);">${formatCurrency(g.missing)}</strong></span>`}
      </div>

      ${lines.length ? `<div style="font-size:12.5px; line-height:1.5; margin-top:8px; display:flex; flex-direction:column; gap:3px;">${lines.map((l) => `<div>${l}</div>`).join('')}</div>` : ''}

      <div style="display:flex; flex-wrap:wrap; gap:6px; margin-top:10px; align-items:center;">
        ${g.done ? '' : `<button class="preset-chip" data-goal-add="${g.id}" type="button">➕ ${g.account ? 'Depositar' : 'Aportar'}</button>`}
        <button class="preset-chip" data-goal-edit="${g.id}" type="button">✏️ Editar</button>
        ${total > 1 ? `
          <button class="preset-chip" data-goal-up="${g.id}" type="button" ${idx === 0 ? 'disabled' : ''} aria-label="Subir prioridad">↑</button>
          <button class="preset-chip" data-goal-down="${g.id}" type="button" ${idx === total - 1 ? 'disabled' : ''} aria-label="Bajar prioridad">↓</button>
        ` : ''}
        <button class="link-btn text-red" data-goal-del="${g.id}" type="button" style="font-size:12px; margin-left:auto;">Eliminar</button>
      </div>
    </article>
  `;
}

/* =========================================================
   RESUMEN: tarjeta compacta
   ========================================================= */
export function renderGoalsSummaryHTML(appState, escapeHTML) {
  const goals = normalizeGoals(appState.savingsGoals);
  if (goals.length === 0) return '';
  const status = computeGoalsStatus(goals, appState.accounts, appState.transactions, getTodayISO()).filter((g) => !g.done).slice(0, 3);
  if (status.length === 0) return '';
  return `
    <section class="card" style="padding:14px;">
      <div class="section-head" style="margin-bottom:8px;">
        <h3 class="section-title">🏁 Metas de ahorro</h3>
        <button id="go-metas" class="link-btn" type="button" style="font-size:13px;">Ver todas →</button>
      </div>
      <div style="display:flex; flex-direction:column; gap:10px;">
        ${status.map((g) => `
          <div>
            <div style="display:flex; justify-content:space-between; font-size:13px; gap:8px;">
              <span style="font-weight:700; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${escapeHTML(g.icon)} ${escapeHTML(g.name)}</span>
              <span class="num" style="color:var(--text-secondary);">${formatCurrency(g.saved)} / ${formatCurrency(g.targetAmount)}</span>
            </div>
            <div class="progress-bar-track" style="height:7px; margin-top:5px;">
              <div style="height:100%; border-radius:999px; width:${g.pct}%; background:${g.onTrack === false || g.overdue ? '#f59e0b' : 'var(--accent)'};"></div>
            </div>
          </div>
        `).join('')}
      </div>
    </section>
  `;
}

/* =========================================================
   VENTANAS
   ========================================================= */
function openGoalModal(ctx, existing) {
  const { appState, els, escapeHTML } = ctx;
  const today = getTodayISO();
  const isEdit = Boolean(existing);
  const accounts = linkableAccounts(appState);
  let icon = existing?.icon || '🎯';
  const defaultAccount = existing ? existing.accountId || '' : accounts.find(isYieldAccount)?.id || '';

  ctx.openModal();
  els.modalSheet.innerHTML = `
    <div class="sheet-handle"></div>
    <div class="sheet-header">
      <h2 class="sheet-title">${isEdit ? 'Editar meta' : '🏁 Nueva meta'}</h2>
      <button class="sheet-close" id="close-modal" type="button" aria-label="Cerrar">✕</button>
    </div>
    <form id="goal-form">
      <div class="form-group">
        <label class="form-label" for="gl-name">¿Para qué ahorras?</label>
        <input id="gl-name" class="input" type="text" maxlength="40" required placeholder="Ej. Moto, Viaje a Oaxaca" value="${escapeHTML(existing?.name || '')}" />
      </div>
      <div class="form-group">
        <span class="form-label">Ícono</span>
        <div class="preset-chips" role="radiogroup" aria-label="Ícono de la meta">
          ${GOAL_ICONS.map((ic) => `<button class="preset-chip ${ic === icon ? 'active' : ''}" data-goal-icon="${ic}" type="button" role="radio" aria-checked="${ic === icon}" style="font-size:18px; padding:4px 10px;">${ic}</button>`).join('')}
        </div>
      </div>
      <div class="form-row">
        <div class="form-group">
          <label class="form-label" for="gl-target">Monto ($)</label>
          <input id="gl-target" class="input num" type="number" inputmode="decimal" step="0.01" min="1" required placeholder="30000" value="${existing?.targetAmount ?? ''}" />
        </div>
        <div class="form-group">
          <label class="form-label" for="gl-date">Fecha límite (opcional)</label>
          <input id="gl-date" class="input" type="date" min="${today}" value="${existing?.targetDate || ''}" />
        </div>
      </div>
      <div class="form-group">
        <label class="form-label" for="gl-account">¿Dónde guardas este dinero?</label>
        <select id="gl-account" class="select">
          ${accounts.map((a) => `<option value="${a.id}" ${a.id === defaultAccount ? 'selected' : ''}>${escapeHTML(accountOptionLabel(a, today))}</option>`).join('')}
          <option value="" ${defaultAccount === '' ? 'selected' : ''}>✍️ A mano (sin cuenta)</option>
        </select>
        <small style="color:var(--text-secondary);">Recomendado: una cuenta que rinda (Mercado Pago, DiDi…). El avance se calcula solo con su saldo.</small>
      </div>
      <div id="gl-manual-wrap" class="form-group" style="${defaultAccount ? 'display:none;' : ''}">
        <label class="form-label" for="gl-manual">Lo que ya llevas ($)</label>
        <input id="gl-manual" class="input num" type="number" inputmode="decimal" step="0.01" min="0" placeholder="0.00" value="${existing?.manualSaved || ''}" />
      </div>
      <p id="gl-error" class="text-red" style="font-size:12.5px; margin:0 0 8px;"></p>
      <button class="btn btn-primary" type="submit">${isEdit ? 'Guardar cambios' : 'Crear meta'}</button>
    </form>
  `;
  document.getElementById('close-modal').addEventListener('click', ctx.closeModal);
  els.modalSheet.querySelectorAll('[data-goal-icon]').forEach((b) => {
    b.addEventListener('click', () => {
      icon = b.dataset.goalIcon;
      els.modalSheet.querySelectorAll('[data-goal-icon]').forEach((x) => {
        x.classList.toggle('active', x === b);
        x.setAttribute('aria-checked', String(x === b));
      });
    });
  });
  const accSel = document.getElementById('gl-account');
  accSel.addEventListener('change', () => {
    document.getElementById('gl-manual-wrap').style.display = accSel.value ? 'none' : '';
  });
  document.getElementById('goal-form').addEventListener('submit', (e) => {
    e.preventDefault();
    try {
      const goal = buildGoal(
        {
          id: existing?.id,
          createdAt: existing?.createdAt,
          name: document.getElementById('gl-name').value,
          icon,
          targetAmount: document.getElementById('gl-target').value,
          targetDate: document.getElementById('gl-date').value,
          accountId: accSel.value,
          manualSaved: document.getElementById('gl-manual').value,
        },
        today
      );
      appState.savingsGoals = isEdit
        ? normalizeGoals(appState.savingsGoals).map((g) => (g.id === goal.id ? goal : g))
        : [...normalizeGoals(appState.savingsGoals), goal];
      ctx.closeModal();
      ctx.persistAndRender(isEdit ? 'Meta actualizada' : `${goal.icon} Meta "${goal.name}" creada`);
    } catch (err) {
      document.getElementById('gl-error').textContent = err.message || 'Revisa los datos.';
    }
  });
}

function openContributionModal(ctx, goal) {
  const { appState, els, escapeHTML } = ctx;
  const today = getTodayISO();
  const account = goal.accountId ? appState.accounts.find((a) => a.id === goal.accountId) : null;
  const sources = account
    ? linkableAccounts(appState).filter((a) => a.id !== account.id)
    : [];
  const defaultSource = sources.find((a) => a.id === 'acc_banco')?.id || sources[0]?.id;

  ctx.openModal();
  els.modalSheet.innerHTML = `
    <div class="sheet-handle"></div>
    <div class="sheet-header">
      <h2 class="sheet-title">${escapeHTML(goal.icon)} ${account ? 'Depositar para' : 'Aportar a'} ${escapeHTML(goal.name)}</h2>
      <button class="sheet-close" id="close-modal" type="button" aria-label="Cerrar">✕</button>
    </div>
    <form id="contrib-form">
      <div class="form-group">
        <label class="form-label" for="ct-amount">Monto ($)</label>
        <input id="ct-amount" class="input amount-input num" type="number" inputmode="decimal" step="0.01" ${account ? 'min="0.01"' : ''} required placeholder="0.00" />
        ${account ? '' : '<small style="color:var(--text-secondary);">Usa un número negativo si sacaste dinero de esta meta.</small>'}
      </div>
      ${account ? `
        <div class="form-group">
          <label class="form-label" for="ct-from">Sale de</label>
          <select id="ct-from" class="select">
            ${sources.map((a) => `<option value="${a.id}" ${a.id === defaultSource ? 'selected' : ''}>${escapeHTML(`${a.icon || ''} ${a.name}`)}</option>`).join('')}
          </select>
        </div>
        <p style="font-size:11.5px; color:var(--text-secondary); margin:0 0 10px;">
          Se registra en Cuentas T como transferencia a ${escapeHTML(account.name)}. Haz también el depósito en tu app.
        </p>
      ` : ''}
      <p id="ct-error" class="text-red" style="font-size:12.5px; margin:0 0 8px;"></p>
      <button class="btn btn-primary" type="submit">${account ? 'Depositar' : 'Guardar'}</button>
    </form>
  `;
  document.getElementById('close-modal').addEventListener('click', ctx.closeModal);
  document.getElementById('contrib-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const amount = round2(Number(document.getElementById('ct-amount').value) || 0);
    const err = document.getElementById('ct-error');
    if (!account) {
      if (amount === 0) return;
      const g = appState.savingsGoals.find((x) => x.id === goal.id);
      const next = round2((Number(g.manualSaved) || 0) + amount);
      if (next < 0) {
        err.textContent = `Solo llevas ${formatCurrency(g.manualSaved)} en esta meta.`;
        return;
      }
      g.manualSaved = next;
      ctx.closeModal();
      ctx.persistAndRender(amount > 0 ? `+${formatCurrency(amount)} a ${goal.name}` : `${formatCurrency(Math.abs(amount))} sacados de ${goal.name}`);
      return;
    }
    if (amount <= 0) return;
    const fromId = document.getElementById('ct-from').value;
    const fromAcc = appState.accounts.find((a) => a.id === fromId);
    const fromBalance = isYieldAccount(fromAcc)
      ? getYieldAccountSummary(fromAcc, appState.transactions, today).ledgerBalance
      : buildBalanceLookup(fromId, appState.transactions)(today);
    if (amount > round2(fromBalance + 0.001)) {
      err.textContent = `En ${fromAcc.name} solo hay ${formatCurrency(fromBalance)} según Cuentas T.`;
      return;
    }
    appState.transactions.push({
      id: `tx_goal_${Date.now()}`,
      kind: 'transferencia',
      date: today,
      amount,
      concept: `Ahorro para ${goal.name}`,
      primaryAccountId: fromId,
      secondaryAccountId: account.id,
      debitAccountId: account.id,
      creditAccountId: fromId,
      lines: [
        { accountId: account.id, side: 'debit', amount },
        { accountId: fromId, side: 'credit', amount },
      ],
      reviewStatus: 'pending',
      notes: `Meta: ${goal.name}`,
      createdAt: Date.now(),
    });
    ctx.closeModal();
    ctx.persistAndRender(`+${formatCurrency(amount)} para ${goal.name}`);
  });
}
