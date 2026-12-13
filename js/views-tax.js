/**
 * Pestaña "🧾 ISR" dentro de Cuentas que rinden (paso 9). La lógica vive en yield-tax.js.
 */
import { round2, formatCurrency, getTodayISO } from './accounting.js';
import {
  computeYieldTax,
  getTaxYears,
  normalizeYieldTax,
  getRecordedRetentions,
  buildRetentionTransaction,
  TAX_MODES,
  MARGINAL_RATES,
  DECLARE_LIMIT,
  EXEMPT_UMAS,
} from './yield-tax.js';

function pctTxt(n) {
  return `${(Number(n) || 0).toLocaleString('es-MX', { maximumFractionDigits: 2 })}%`;
}

function row(label, value, { strong = false, muted = false, sign = '' } = {}) {
  return `
    <div style="display:flex; justify-content:space-between; gap:10px; padding:6px 0; ${strong ? 'border-top:1px solid var(--border); margin-top:2px; font-weight:780;' : ''} ${muted ? 'color:var(--text-secondary);' : ''}">
      <span>${label}</span>
      <span class="num" style="white-space:nowrap;">${sign}${formatCurrency(value)}</span>
    </div>`;
}

export function renderIsrView(ctx, { tabsHTML, bindTabs, commit }) {
  const { appState, ui, els, escapeHTML } = ctx;
  const today = getTodayISO();
  appState.yieldTax = normalizeYieldTax(appState.yieldTax);
  const years = getTaxYears(appState.accounts, today);
  if (!years.includes(ui.isrYear)) ui.isrYear = years[0];
  const year = ui.isrYear;
  const r = computeYieldTax(appState, year, today);
  const recorded = getRecordedRetentions(appState.transactions, year);
  const recordedTotal = round2([...recorded.values()].reduce((s, v) => s + v, 0));

  const notes = [];
  if (r.retentionRate.estimated) notes.push(`la tasa de retención de ${year} aún no se publica (uso la de ${r.retentionRate.fromYear})`);
  if (r.uma.estimated) notes.push(`la UMA ${year} aún no se publica (uso la de ${r.uma.fromYear})`);
  if (r.inflation.estimated) notes.push(`uso la inflación de ${r.inflation.fromYear}; cámbiala abajo`);

  let verdict;
  if (r.mustDeclare) {
    verdict = { icon: '📋', tone: 'var(--amber, #f59e0b)', title: 'Debes declarar estos intereses', text: `Tus intereses reales pasan de ${formatCurrency(DECLARE_LIMIT)} en el año. Inclúyelos en tu declaración anual (abril de ${year + 1}); lo que te retuvieron se resta de lo que pagues.` };
  } else if (r.refundLikely) {
    verdict = { icon: '💸', tone: 'var(--green, #16a34a)', title: 'No es obligatorio, pero podrías recuperar dinero', text: `Te retuvieron ≈ ${formatCurrency(r.retained)} y casi no te toca pagar. Si presentas la declaración anual, puedes pedir ese saldo a favor.` };
  } else {
    verdict = { icon: '✅', tone: 'var(--green, #16a34a)', title: 'No estás obligado a declarar por estos intereses', text: `Tus intereses reales no pasan de ${formatCurrency(DECLARE_LIMIT)} al año. Si tienes otros ingresos (honorarios, rentas, sueldo de dos patrones o más de $400,000), revisa si debes declarar por ellos.` };
  }

  els.main.innerHTML = `
    ${tabsHTML}

    ${years.length > 1 ? `
      <div class="segmented" role="group" aria-label="Año">
        ${years.map((y) => `<button class="seg-btn ${y === year ? 'active' : ''}" data-isr-year="${y}" type="button">${y}</button>`).join('')}
      </div>` : ''}

    <section class="card hero-card" style="background: linear-gradient(140deg, #1e293b 0%, #334155 55%, #0f766e 100%);">
      <div class="hero-label">ISR que te retienen en ${year}${r.isCurrent ? ' (hasta hoy)' : ''}</div>
      <div class="report-hero-amount num">≈ ${formatCurrency(r.retained)}</div>
      <div style="font-size:12.5px; opacity:0.92; line-height:1.5;">
        La retención es <strong>${pctTxt(r.retentionRate.value)} anual de tu saldo</strong>, no de lo que ganas.
        ${recordedTotal > 0 ? `<br>Ya registraste ${formatCurrency(recordedTotal)} en Cuentas T.` : ''}
      </div>
    </section>

    <section class="card" style="padding:14px; border-left:4px solid ${verdict.tone};">
      <div style="font-weight:780; font-size:14.5px;">${verdict.icon} ${verdict.title}</div>
      <p style="font-size:12.5px; line-height:1.55; margin:6px 0 0; color:var(--text-secondary);">${verdict.text}</p>
    </section>

    <section class="card" style="padding:14px; font-size:13.5px;">
      <h3 class="section-title" style="margin:0 0 6px;">¿De dónde sale?</h3>
      ${row('Interés que ganaste', r.nominal)}
      ${row(`Inflación (${pctTxt(r.inflation.value)} sobre tu saldo)`, r.inflationAdj, { muted: true, sign: '− ' })}
      ${row('Interés real', r.real, { strong: true })}
      ${row(`Exento (hasta ${EXEMPT_UMAS} UMA: ${formatCurrency(r.exemptLimit)})`, r.exempt, { muted: true, sign: '− ' })}
      ${row('Interés que paga ISR', r.taxable, { strong: true })}
      <p style="font-size:11.5px; color:var(--text-secondary); margin:6px 0 0; line-height:1.5;">
        Tu saldo promedio en cuentas con exención: <span class="num">${formatCurrency(r.poolAvg)}</span>
        ${r.poolAvg > r.exemptLimit ? `· pasa del límite, así que solo ${Math.round(r.exemptFraction * 100)}% del interés es exento.` : '· está dentro del límite.'}
      </p>
    </section>

    <section class="card" style="padding:14px;">
      <h3 class="section-title" style="margin:0 0 8px;">¿Cuánto pagarías en la anual?</h3>
      <label class="form-label" for="isr-marginal">Tu tasa de ISR más alta (opcional)</label>
      <select id="isr-marginal" class="select">
        <option value="" ${r.marginalRate === null ? 'selected' : ''}>No sé / no calcular</option>
        ${MARGINAL_RATES.map((m) => `<option value="${m}" ${r.marginalRate === m ? 'selected' : ''}>${pctTxt(m)}</option>`).join('')}
      </select>
      <small style="color:var(--text-secondary); display:block; margin-top:4px; line-height:1.45;">Viene en tu recibo de nómina o tu declaración: es el % del renglón de la tarifa donde cae tu ingreso anual.</small>
      ${r.isrOnInterest !== null ? `
        <div style="font-size:13.5px; margin-top:10px;">
          ${row(`ISR de tus intereses (${pctTxt(r.marginalRate)})`, r.isrOnInterest)}
          ${row('Ya te retuvieron', r.retained, { muted: true, sign: '− ' })}
          ${row(r.balanceDue >= 0 ? 'Pagarías en la anual' : 'Saldo a favor', Math.abs(r.balanceDue), { strong: true })}
        </div>` : ''}
    </section>

    <h3 class="section-title" style="margin:6px 2px 0;">Por cuenta</h3>
    <div class="list-stack">
      ${r.rows.map((x) => {
        const rec = recorded.get(x.account.id) || 0;
        const pending = round2(Math.max(0, x.retained - rec));
        return `
        <article class="card" style="padding:12px 14px;">
          <div style="display:flex; justify-content:space-between; gap:8px; align-items:baseline;">
            <strong>${escapeHTML(x.account.icon || '🌱')} ${escapeHTML(x.account.name)}</strong>
            <span class="num" style="font-weight:780;">≈ ${formatCurrency(x.retained)}</span>
          </div>
          <div style="font-size:12px; color:var(--text-secondary); margin:3px 0 8px; line-height:1.5;">
            Saldo promedio <span class="num">${formatCurrency(x.avgBalance)}</span> · ganaste <span class="num">${formatCurrency(x.nominal)}</span> · real <span class="num">${formatCurrency(x.real)}</span>
            ${rec > 0 ? `<br>Registrado como retenido: <span class="num">${formatCurrency(rec)}</span>` : ''}
          </div>
          <label class="form-label" for="taxmode-${x.account.id}" style="font-size:12px;">¿Cómo te retiene?</label>
          <select id="taxmode-${x.account.id}" class="select" data-taxmode="${x.account.id}">
            ${Object.entries(TAX_MODES).map(([k, m]) => `<option value="${k}" ${x.mode === k ? 'selected' : ''}>${m.label}</option>`).join('')}
          </select>
          <small style="color:var(--text-secondary); display:block; margin-top:3px;">${TAX_MODES[x.mode].hint}</small>
          <button class="preset-chip" data-isr-record="${x.account.id}" data-isr-suggest="${pending}" type="button" style="margin-top:8px;">🧾 Registrar ISR retenido</button>
        </article>`;
      }).join('')}
    </div>

    <section class="card" style="padding:14px;">
      <form id="isr-infl-form" style="display:flex; gap:8px; align-items:flex-end;">
        <div class="form-group" style="flex:1; margin:0;">
          <label class="form-label" for="isr-infl">Inflación de ${year} (%)</label>
          <input id="isr-infl" class="input num" type="number" inputmode="decimal" step="0.01" min="-20" max="50" value="${r.inflation.value}" />
        </div>
        <button class="btn btn-secondary btn-sm" type="submit">Guardar</button>
        ${r.inflation.custom ? '<button id="isr-infl-reset" class="btn btn-secondary btn-sm" type="button">Usar la oficial</button>' : ''}
      </form>
      <small style="color:var(--text-secondary); display:block; margin-top:6px; line-height:1.45;">
        ${r.inflation.custom ? 'Usas tu propia cifra.' : year === 2026 ? 'Uso 3.88%, la anual a noviembre (INEGI). La de diciembre sale el 7 de enero.' : 'Inflación anual del INPC (INEGI).'}
      </small>
    </section>

    <p style="font-size:11.5px; color:var(--text-secondary); line-height:1.55; margin:4px 2px 0;">
      ℹ️ Es una <strong>estimación</strong>. Las cifras oficiales vienen en la <strong>constancia de retenciones</strong> que cada app te da a inicio de año; úsala para tu declaración.
      ${notes.length ? `Ojo: ${notes.join('; ')}.` : ''}
      La exención de ${EXEMPT_UMAS} UMA se cuenta sumando todas tus cuentas que la tienen. Si tienes dudas, consulta a un contador.
    </p>
  `;

  bindTabs();
  els.main.querySelectorAll('[data-isr-year]').forEach((b) => b.addEventListener('click', () => {
    ui.isrYear = Number(b.dataset.isrYear);
    renderIsrView(ctx, { tabsHTML, bindTabs, commit });
  }));
  document.getElementById('isr-marginal').addEventListener('change', (e) => {
    appState.yieldTax.marginalRate = e.target.value === '' ? null : Number(e.target.value);
    appState.yieldTax = normalizeYieldTax(appState.yieldTax);
    ctx.persistAndRender(e.target.value === '' ? 'Sin tasa marginal' : `Tasa marginal ${pctTxt(e.target.value)}`);
  });
  els.main.querySelectorAll('[data-taxmode]').forEach((sel) => sel.addEventListener('change', () => {
    const acc = appState.accounts.find((a) => a.id === sel.dataset.taxmode);
    if (!acc?.yieldConfig) return;
    acc.yieldConfig.taxMode = sel.value;
    ctx.persistAndRender(`${acc.name}: ${TAX_MODES[sel.value].label.toLowerCase()}`);
  }));
  document.getElementById('isr-infl-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const v = Number(document.getElementById('isr-infl').value);
    if (!Number.isFinite(v) || v < -20 || v > 50) return;
    appState.yieldTax.inflation = { ...appState.yieldTax.inflation, [String(year)]: v };
    appState.yieldTax = normalizeYieldTax(appState.yieldTax);
    ctx.persistAndRender(`Inflación ${year}: ${pctTxt(v)}`);
  });
  document.getElementById('isr-infl-reset')?.addEventListener('click', () => {
    const next = { ...appState.yieldTax.inflation };
    delete next[String(year)];
    appState.yieldTax.inflation = next;
    ctx.persistAndRender('Usando la inflación oficial');
  });
  els.main.querySelectorAll('[data-isr-record]').forEach((b) => b.addEventListener('click', () => {
    openRetentionModal(ctx, b.dataset.isrRecord, Number(b.dataset.isrSuggest) || 0, year, commit);
  }));
}

function openRetentionModal(ctx, accountId, suggested, year, commit) {
  const { appState, els, escapeHTML } = ctx;
  const account = appState.accounts.find((a) => a.id === accountId);
  const today = getTodayISO();
  const defaultDate = today.startsWith(String(year)) ? today : `${year}-12-31`;
  ctx.openModal();
  els.modalSheet.innerHTML = `
    <div class="sheet-handle"></div>
    <div class="sheet-header">
      <h2 class="sheet-title">🧾 ISR retenido · ${escapeHTML(account.name)}</h2>
      <button class="sheet-close" id="close-modal" type="button" aria-label="Cerrar">✕</button>
    </div>
    <form id="isr-ret-form">
      <p style="font-size:12.5px; color:var(--text-secondary); line-height:1.5; margin:0 0 10px;">
        Usa el monto que aparece en tu estado de cuenta o constancia. Sale de ${escapeHTML(account.name)} y queda como
        <strong>ISR a tu favor</strong> (no es un gasto: lo restas en tu declaración anual).
      </p>
      <div class="form-row">
        <div class="form-group">
          <label class="form-label" for="ret-amount">Monto retenido ($)</label>
          <input id="ret-amount" class="input num" type="number" inputmode="decimal" step="0.01" min="0.01" required value="${suggested > 0 ? suggested : ''}" placeholder="0.00" />
        </div>
        <div class="form-group">
          <label class="form-label" for="ret-date">Fecha</label>
          <input id="ret-date" class="input" type="date" required value="${defaultDate}" max="${today}" />
        </div>
      </div>
      ${suggested > 0 ? `<small style="color:var(--text-secondary); display:block; margin:-4px 0 10px;">Sugerido: lo estimado para ${year} que aún no registras.</small>` : ''}
      <p id="ret-error" class="text-red" style="font-size:12.5px; margin:0 0 8px;"></p>
      <button class="btn btn-primary" type="submit">Registrar</button>
    </form>
  `;
  document.getElementById('close-modal').addEventListener('click', ctx.closeModal);
  document.getElementById('isr-ret-form').addEventListener('submit', (e) => {
    e.preventDefault();
    try {
      const tx = buildRetentionTransaction(
        appState,
        accountId,
        document.getElementById('ret-amount').value,
        document.getElementById('ret-date').value
      );
      appState.transactions.push(tx);
      ctx.closeModal();
      commit(ctx, `🧾 ISR retenido registrado: ${formatCurrency(tx.amount)}`);
    } catch (err) {
      document.getElementById('ret-error').textContent = err.message || 'Revisa los datos.';
    }
  });
}
