/**
 * Vista "Análisis financiero": cargas (o arrastras) el PDF de los estados financieros de una empresa,
 * la app lee las cifras dentro del teléfono y calcula 9 razones con su explicación.
 * El PDF no se guarda ni sale del teléfono; solo el precio de la acción se descarga (con tu proxy SIC).
 * La lógica vive en financial-analysis.js y la lectura del PDF en pdf-text.js.
 */
import { extractFinancialData, FIELD_LABELS, VERDICT_LABEL, intermediateProblem, parseUserNumber } from './financial-analysis.js';
import {
  evaluateForm,
  formToInputs,
  upsertAnalysis,
  removeAnalyses,
  sortAnalyses,
  compareAnalyses,
  analysisTitle,
} from './financial-history.js';
import { fetchEquityQuote, normalizeProxyBaseUrl, normalizeTicker } from './investments.js';

export { formToInputs };

const MAX_BYTES = 80 * 1024 * 1024;
const UNIT_OPTIONS = [
  { value: 1, label: 'Pesos / dólares (unidades)' },
  { value: 1e3, label: 'Miles' },
  { value: 1e6, label: 'Millones' },
];
const MONEY_FIELDS = ['revenue', 'grossProfit', 'operatingIncome', 'pretaxIncome', 'netIncome', 'equity', 'debt'];
const GROUPS = [
  { id: 'valuacion', title: 'Valuación de la acción', ids: ['pe', 'pbv', 'dy'] },
  { id: 'deuda', title: 'Deuda y rentabilidad', ids: ['de', 'roe'] },
  { id: 'margenes', title: 'Márgenes de utilidad', ids: ['gross', 'operating', 'pretax', 'net'] },
];

/** Estado de la sección (en memoria: se conserva al cambiar de pestaña, se pierde al cerrar la app). */
const st = {
  stage: 'empty', // empty | loaded | reading | done
  file: null, // { name, size, bytes }
  error: '',
  progress: null,
  extraction: null,
  form: null,
  quote: null,
  fetching: false,
  runId: 0,
  savedId: null, // id en el historial del análisis abierto (null = sin guardar)
  priceAt: null, // cuándo se puso el precio
  selecting: false, // modo "Seleccionar" del historial
  selected: new Set(),
  compareIds: null, // con 2 o más: se muestra la comparación
};

/** Quita el documento y el análisis abierto (el historial no se toca). */
export function resetAnalysisState() {
  Object.assign(st, {
    stage: 'empty', file: null, error: '', progress: null, extraction: null, form: null, quote: null,
    fetching: false, runId: st.runId + 1, savedId: null, priceAt: null,
  });
}

function fmtIsoDay(iso) {
  const [y, m, d] = String(iso).split('-').map(Number);
  return y && m && d ? `${d} ${MONTHS[m - 1]} ${y}` : '';
}

const MONTHS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
function fmtDay(ms) {
  if (!ms) return '';
  const d = new Date(ms);
  const sameYear = d.getFullYear() === new Date().getFullYear();
  return `${d.getDate()} ${MONTHS[d.getMonth()]}${sameYear ? '' : ` ${d.getFullYear()}`}`;
}

function fmtInput(n, maxDecimals = 2) {
  if (n === null || n === undefined || !Number.isFinite(n)) return '';
  return n.toLocaleString('en-US', { maximumFractionDigits: maxDecimals });
}

function fmtSize(bytes) {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function unitWord(unit) {
  if (unit === 1e6) return 'millones';
  if (unit === 1e3) return 'miles';
  return 'unidades';
}

/* =========================================================
   VISTA
   ========================================================= */
export function renderAnalisisView(ctx) {
  const { els, escapeHTML } = ctx;
  const saved = sortAnalyses(ctx.appState.financialAnalyses);
  // Si se borró algo del historial, que no quede seleccionado ni abierto
  const ids = new Set(saved.map((a) => a.id));
  st.selected = new Set([...st.selected].filter((id) => ids.has(id)));
  if (st.savedId && !ids.has(st.savedId)) st.savedId = null;
  if (!saved.length) st.selecting = false;

  if (st.compareIds) {
    const list = st.compareIds.map((id) => saved.find((a) => a.id === id)).filter(Boolean);
    if (list.length >= 2) {
      els.main.innerHTML = renderCompare(list, ctx);
      document.getElementById('fa-compare-back')?.addEventListener('click', () => {
        st.compareIds = null;
        renderAnalisisView(ctx);
        window.scrollTo({ top: 0, behavior: 'instant' });
      });
      return;
    }
    st.compareIds = null;
  }

  const historyHTML = saved.length ? renderHistory(saved, escapeHTML, ctx) : '';
  const fromHistory = Boolean(st.file?.fromHistory);

  els.main.innerHTML = `
    <section class="card">
      <div class="section-head">
        <h2 class="section-title">📄 Documento</h2>
        <span class="tag">PDF digital</span>
      </div>
      ${st.file ? renderFileCard(escapeHTML) : renderDropzone()}
      ${st.error ? `<div class="fa-alert is-error" role="alert">${escapeHTML(st.error)}</div>` : ''}
      ${st.file ? `
        <div class="btn-row">
          <button id="fa-clear" class="btn btn-secondary btn-sm flex-1" type="button" ${st.stage === 'reading' ? 'disabled' : ''}>${fromHistory ? 'Cerrar' : 'Limpiar'}</button>
          ${fromHistory ? '' : `
          <button id="fa-start" class="btn btn-primary btn-sm flex-1" type="button" ${st.stage === 'reading' ? 'disabled' : ''}>
            ${st.stage === 'done' ? 'Volver a analizar' : 'Comenzar análisis'}
          </button>`}
        </div>
      ` : ''}
      <input id="fa-file-input" type="file" accept="application/pdf,.pdf" class="hidden" />
    </section>

    ${st.stage === 'reading' ? `
      <section class="card fa-progress" role="status" aria-live="polite">
        <div class="fa-spinner" aria-hidden="true"></div>
        <div id="fa-progress-text">${progressText()}</div>
      </section>
    ` : ''}

    ${st.stage !== 'done' ? historyHTML : ''}

    ${st.stage === 'done' && st.form ? renderAnalysis(escapeHTML) : ''}

    ${st.stage === 'done' ? historyHTML : ''}

    ${st.stage === 'empty' ? `
      <section class="card fa-howto">
        <h3 class="section-title">¿Cómo funciona?</h3>
        <ol>
          <li>Descarga el reporte anual o los estados financieros de la empresa en PDF (de la BMV, de la SEC o de su página de inversionistas).</li>
          <li>Cárgalo aquí y toca <strong>Comenzar análisis</strong>. La app busca las cifras del estado de resultados y del balance.</li>
          <li>Escribe el ticker para traer el precio de la acción y revisa los datos: si algo salió mal, lo corriges y el análisis se actualiza solo.</li>
        </ol>
        <p class="fa-note">🔒 El PDF se lee dentro de tu teléfono: no se sube a ningún lado ni se guarda.</p>
      </section>
    ` : ''}
  `;

  bindEvents(ctx);
  bindHistoryEvents(ctx, saved);
  if (st.stage === 'done') renderResults(ctx);
}

function renderDropzone() {
  return `
    <button id="fa-dropzone" class="fa-dropzone" type="button" aria-describedby="fa-drop-hint">
      <span class="fa-drop-icon" aria-hidden="true">⬆️</span>
      <span class="fa-drop-title">Cargar documento</span>
      <span id="fa-drop-hint" class="fa-drop-hint">o arrastra tu documento aquí · PDF de estados financieros</span>
    </button>
  `;
}

function renderFileCard(escapeHTML) {
  if (st.file.fromHistory) {
    return `
    <div class="fa-file">
      <span class="fa-file-icon" aria-hidden="true">🗂</span>
      <div class="fa-file-info">
        <div class="fa-file-name">${escapeHTML(st.file.title)}</div>
        <div class="fa-file-meta">Del historial · guardado el ${fmtDay(st.file.savedAt)}${st.file.name ? ` · ${escapeHTML(st.file.name)}` : ''}</div>
      </div>
    </div>
  `;
  }
  return `
    <div class="fa-file">
      <span class="fa-file-icon" aria-hidden="true">📕</span>
      <div class="fa-file-info">
        <div class="fa-file-name">${escapeHTML(st.file.name)}</div>
        <div class="fa-file-meta">${fmtSize(st.file.size)}${st.extraction ? ` · ${st.extraction.pageCount} página${st.extraction.pageCount === 1 ? '' : 's'}` : ''}</div>
      </div>
    </div>
  `;
}

function progressText() {
  if (!st.progress || !st.progress.total) return 'Abriendo el PDF…';
  return `Leyendo página ${st.progress.n} de ${st.progress.total}…`;
}

function renderAnalysis(escapeHTML) {
  const f = st.form;
  const ex = st.extraction;
  const found = ex ? Object.keys(FIELD_LABELS).filter((k) => ex.fields[k]).length : 0;
  const warnings = ex ? ex.warnings : [];
  return `
    <section class="card">
      <div class="section-head">
        <h2 class="section-title">🏢 Empresa y precio</h2>
        ${ex?.year ? `<span class="tag">Ejercicio ${ex.year}${ex.periodEnd ? ` · cierre ${fmtIsoDay(ex.periodEnd)}` : ''}</span>` : ''}
      </div>
      <div class="form-group">
        <label class="form-label" for="fa-company">Nombre de la empresa (opcional)</label>
        <input id="fa-company" class="input" type="text" autocomplete="off" value="${escapeHTML(f.company)}" placeholder="Ej. Walmart de México" />
      </div>
      <div class="form-group">
        <label class="form-label" for="fa-ticker">Ticker de la acción</label>
        <div class="fa-inline">
          <input id="fa-ticker" class="input" type="text" autocomplete="off" autocapitalize="characters" spellcheck="false" value="${escapeHTML(f.ticker)}" placeholder="Ej. WALMEX.MX o AAPL" />
          <button id="fa-fetch-price" class="btn btn-secondary btn-sm fa-inline-btn" type="button" ${st.fetching ? 'disabled' : ''}>${st.fetching ? 'Buscando…' : 'Traer precio'}</button>
        </div>
        <div id="fa-quote-note" class="fa-source">${quoteNote(escapeHTML)}</div>
      </div>
      <div class="fa-grid-2">
        <div class="form-group">
          <label class="form-label" for="fa-price">Precio de la acción</label>
          <input id="fa-price" class="input num" type="text" inputmode="decimal" data-fa="price" value="${escapeHTML(f.price)}" placeholder="0.00" />
        </div>
        <div class="form-group">
          <label class="form-label" for="fa-price-currency">Moneda del precio</label>
          <select id="fa-price-currency" class="input" data-fa="priceCurrency">
            <option value="MXN" ${f.priceCurrency === 'MXN' ? 'selected' : ''}>MXN (pesos)</option>
            <option value="USD" ${f.priceCurrency === 'USD' ? 'selected' : ''}>USD (dólares)</option>
          </select>
        </div>
      </div>
      <div class="form-group">
        <label class="form-label" for="fa-dividend">Dividendo anual por acción (en la moneda del precio)</label>
        <input id="fa-dividend" class="input num" type="text" inputmode="decimal" data-fa="dividend" value="${escapeHTML(f.dividend)}" placeholder="Si no paga dividendo, escribe 0" />
        ${ex?.fields.dividendPerShare ? `<div class="fa-source">Del documento: página ${ex.fields.dividendPerShare.page} · “${escapeHTML(ex.fields.dividendPerShare.label)}”</div>` : '<div class="fa-source">Súmale los pagos del año (lo ves en la página de inversionistas de la empresa o en GBM+).</div>'}
      </div>
    </section>

    ${warnings.length ? `
      <section class="fa-alert is-warn" role="status">
        <strong>Revisa:</strong>
        <ul>${warnings.map((w) => `<li>${escapeHTML(w)}</li>`).join('')}</ul>
      </section>
    ` : ''}

    <div id="fa-results"></div>

    <section class="card fa-save">
      <div class="btn-row">
        <button id="fa-save" class="btn btn-primary btn-sm flex-1" type="button">💾 ${st.savedId ? 'Guardar cambios' : 'Guardar en historial'}</button>
        ${st.savedId ? '<button id="fa-delete-one" class="btn btn-danger btn-sm flex-1" type="button">🗑 Borrar del historial</button>' : ''}
      </div>
      <p class="fa-note">${st.savedId
        ? 'Está en tu historial. Si cambias datos o el precio, toca “Guardar cambios”.'
        : 'Se guardan los números y el precio, no el PDF. Luego lo abres, lo actualizas o lo comparas con otras empresas.'}</p>
    </section>

    <details class="card fa-data" id="fa-data" open>
      <summary class="fa-data-summary">
        <span class="section-title">🧾 Datos extraídos del PDF</span>
        <span class="tag">${found} de ${Object.keys(FIELD_LABELS).length} encontrados</span>
      </summary>
      <p class="fa-note">Encontré estas cifras en el PDF. Si alguna está mal o falta, corrígela: el análisis se recalcula al instante.</p>
      <div class="fa-grid-2">
        <div class="form-group">
          <label class="form-label" for="fa-unit">Las cifras están en</label>
          <select id="fa-unit" class="input" data-fa="unit">
            ${UNIT_OPTIONS.map((u) => `<option value="${u.value}" ${Number(f.unit) === u.value ? 'selected' : ''}>${u.label}</option>`).join('')}
          </select>
        </div>
        <div class="form-group">
          <label class="form-label" for="fa-currency">Moneda del reporte</label>
          <select id="fa-currency" class="input" data-fa="currency">
            <option value="MXN" ${f.currency === 'MXN' ? 'selected' : ''}>MXN (pesos)</option>
            <option value="USD" ${f.currency === 'USD' ? 'selected' : ''}>USD (dólares)</option>
          </select>
        </div>
      </div>
      ${MONEY_FIELDS.map((k) => renderFieldInput(k, escapeHTML)).join('')}
      ${renderFieldInput('sharesOutstanding', escapeHTML)}
      ${renderFieldInput('eps', escapeHTML)}
    </details>

    <p class="fa-disclaimer">
      Los rangos de “bueno” y “malo” son generales: cada industria tiene los suyos (un supermercado siempre tiene márgenes bajos,
      un banco siempre tiene mucha deuda). Compara con empresas del mismo sector. Esto no es una recomendación de inversión.
    </p>
  `;
}

const FIELD_HINTS = {
  revenue: 'Ventas netas o ingresos totales del año.',
  grossProfit: 'Ingresos menos costo de ventas.',
  operatingIncome: 'También llamada utilidad operativa.',
  pretaxIncome: 'Utilidad antes de impuestos a la utilidad.',
  netIncome: 'De la participación controladora si el reporte la separa.',
  equity: 'Total del capital contable (o de la participación controladora).',
  debt: 'Préstamos bancarios + deuda bursátil (bonos) + arrendamientos, de corto y largo plazo.',
  sharesOutstanding: 'Número de acciones, en millones.',
  eps: 'Utilidad por acción básica, en pesos o dólares por acción.',
};

const CHECKED_FIELDS = ['grossProfit', 'operatingIncome', 'pretaxIncome'];

/** Marca en "Datos extraídos del PDF" las cifras que no cuadran con ingresos y utilidad neta. */
function updateFieldWarnings() {
  if (!st.form) return [];
  const unit = Number(st.form.unit) || 1;
  const num = (k) => { const v = parseUserNumber(st.form[k]); return v === null ? null : v * unit; };
  const rev = num('revenue');
  const net = num('netIncome');
  const bad = [];
  for (const key of CHECKED_FIELDS) {
    const problem = rev && rev > 0 ? intermediateProblem(key, num(key), rev, net) : null;
    const el = document.querySelector(`[data-warn="${key}"]`);
    if (problem) bad.push(key);
    if (!el) continue;
    el.hidden = !problem;
    el.textContent = problem
      ? `⚠️ No cuadra: ${problem === 'mayor' ? 'es mayor que los ingresos' : 'es demasiado chica frente a los ingresos y la utilidad neta'}. ¿Se leyó un porcentaje? Revisa el estado de resultados.`
      : '';
    el.closest('.form-group')?.querySelector('input')?.classList.toggle('is-invalid', Boolean(problem));
  }
  return bad;
}

function renderFieldInput(key, escapeHTML) {
  const f = st.form;
  const ex = st.extraction?.fields?.[key];
  const label = key === 'sharesOutstanding'
    ? 'Acciones en circulación (millones)'
    : key === 'eps'
      ? 'UPA (utilidad por acción)'
      : `${FIELD_LABELS[key]} (${unitWord(Number(f.unit))})`;
  let source;
  if (!ex) {
    source = `<span class="fa-missing">No lo encontré. ${FIELD_HINTS[key]}</span>`;
  } else if (ex.derived) {
    source = escapeHTML(ex.label);
  } else {
    source = `Página ${ex.page} · “${escapeHTML(ex.label)}”${ex.isParent ? ' (controladora)' : ''}`;
  }
  const debtDetail = key === 'debt' && ex?.items?.length ? `
    <details class="fa-debt-detail">
      <summary>Ver qué sumé</summary>
      <ul>${ex.items.map((it) => `<li><span>${escapeHTML(it.label)}</span><span class="num">${fmtInput(it.raw)}</span></li>`).join('')}</ul>
    </details>
  ` : '';
  const placeholder = key === 'eps' ? 'Se calcula si lo dejas vacío' : (key === 'debt' ? 'Si no tiene deuda, escribe 0' : '');
  return `
    <div class="form-group">
      <label class="form-label" for="fa-f-${key}">${label}</label>
      <input id="fa-f-${key}" class="input num" type="text" inputmode="decimal" data-fa="${key}" value="${escapeHTML(f[key])}" placeholder="${placeholder}" />
      <div class="fa-source">${source}</div>
      ${CHECKED_FIELDS.includes(key) ? `<div class="fa-field-warn" data-warn="${key}" hidden></div>` : ''}
      ${debtDetail}
    </div>
  `;
}

function quoteNote(escapeHTML) {
  if (st.quote?.error) return `<span class="fa-missing">${escapeHTML(st.quote.error)}</span>`;
  if (st.quote?.price) {
    const t = new Date(st.quote.at).toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit' });
    return `Precio de ${escapeHTML(st.quote.symbol)}: ${st.quote.currency} ${fmtInput(st.quote.price)} · ${escapeHTML(st.quote.provider || '')} · ${t}`;
  }
  return 'Con el ticker traigo el precio de hoy (usa tu proxy SIC de Inversiones → ⚡ API). También lo puedes escribir.';
}

/* =========================================================
   RESULTADOS
   ========================================================= */

function renderResults(ctx) {
  const box = document.getElementById('fa-results');
  if (!box || !st.form) return;
  const { escapeHTML, appState } = ctx;
  const { ratios, summary: sum, fxNote } = evaluateForm(st.form, appState.marketSettings?.usdMxn, {
    periodEnd: st.extraction?.periodEnd || '',
    priceAt: st.priceAt,
  });
  const badFields = updateFieldWarnings();
  const byId = Object.fromEntries(ratios.map((r) => [r.id, r]));
  const company = st.form.company.trim() || (st.form.ticker ? normalizeTicker(st.form.ticker) : 'La empresa');

  box.innerHTML = `
    <section class="card fa-summary is-${sum.overall}">
      <div class="fa-summary-top">
        <div>
          <div class="fa-summary-label">Conclusión · ${escapeHTML(company)}</div>
          <div class="fa-summary-verdict">${sum.overall === 'na' ? 'Faltan datos' : VERDICT_LABEL[sum.overall]}</div>
        </div>
        ${sum.score !== null ? `<div class="fa-score" aria-label="Puntaje ${Math.round(sum.score * 100)} de 100">${Math.round(sum.score * 100)}<span>/100</span></div>` : ''}
      </div>
      <p class="fa-summary-text">${sum.text}</p>
      <div class="fa-counts">
        <span class="fa-verdict is-bueno">${sum.counts.bueno} buenas</span>
        <span class="fa-verdict is-regular">${sum.counts.regular} regulares</span>
        <span class="fa-verdict is-malo">${sum.counts.malo} malas</span>
        ${sum.counts.info ? `<span class="fa-verdict is-info">${sum.counts.info} informativa${sum.counts.info === 1 ? '' : 's'}</span>` : ''}
        ${sum.counts.revisar ? `<span class="fa-verdict is-revisar">${sum.counts.revisar} por revisar</span>` : ''}
        ${sum.counts.na ? `<span class="fa-verdict is-na">${sum.counts.na} sin dato</span>` : ''}
      </div>
      ${sum.counts.info || sum.counts.revisar || sum.counts.na ? '<p class="fa-note">El puntaje solo cuenta las razones buenas, regulares y malas.</p>' : ''}
      ${fxNote ? `<p class="fa-note">${escapeHTML(fxNote)}</p>` : ''}
    </section>

    ${badFields.length ? `
      <section class="fa-alert is-error" role="alert" id="fa-inconsistent">
        <strong>⚠️ Hay datos que no cuadran:</strong>
        ${badFields.map((k) => escapeHTML(FIELD_LABELS[k].toLowerCase())).join(', ')}.
        Parece que se leyó un porcentaje o una cifra de otra tabla. Corrígelos en “Datos extraídos del PDF”;
        mientras, esas razones salen como “Revisar dato” y no cuentan para el puntaje.
      </section>
    ` : ''}

    ${GROUPS.map((g) => `
      <section class="fa-group">
        <h2 class="section-title fa-group-title">${g.title}</h2>
        <div class="list-stack">
          ${g.ids.map((id) => renderRatioCard(byId[id], escapeHTML)).join('')}
        </div>
      </section>
    `).join('')}
  `;
}

function renderRatioCard(r, escapeHTML) {
  return `
    <article class="card fa-ratio is-${r.verdict}" data-ratio="${r.id}">
      <div class="fa-ratio-head">
        <h3 class="fa-ratio-name">${escapeHTML(r.name)}</h3>
        <span class="fa-verdict is-${r.verdict}">${VERDICT_LABEL[r.verdict]}</span>
      </div>
      <div class="fa-ratio-value num">${escapeHTML(r.display)}</div>
      <dl class="fa-ratio-body">
        <dt>Qué es</dt><dd>${escapeHTML(r.what)}</dd>
        <dt>Fórmula</dt><dd>${escapeHTML(r.formula)}</dd>
        ${r.substituted ? `<dt>Con sus números</dt><dd class="num">${escapeHTML(r.substituted)}</dd>` : ''}
        ${r.extra ? `<dt>Además</dt><dd>${escapeHTML(r.extra)}</dd>` : ''}
        <dt>${r.verdict === 'na' ? 'Qué falta' : r.verdict === 'revisar' ? 'Qué pasó' : '¿Es bueno para la empresa?'}</dt><dd>${escapeHTML(r.explanation)}</dd>
      </dl>
      ${r.note ? `<p class="fa-ratio-note" data-note="${r.id}">⏱ ${escapeHTML(r.note)}</p>` : ''}
    </article>
  `;
}

/* =========================================================
   EVENTOS
   ========================================================= */
function bindEvents(ctx) {
  const input = document.getElementById('fa-file-input');
  const zone = document.getElementById('fa-dropzone');

  input?.addEventListener('change', () => {
    const file = input.files?.[0];
    input.value = '';
    if (file) acceptFile(file, ctx);
  });
  zone?.addEventListener('click', () => input?.click());

  if (zone) {
    let depth = 0;
    zone.addEventListener('dragenter', (e) => { e.preventDefault(); depth++; zone.classList.add('is-over'); });
    zone.addEventListener('dragover', (e) => { e.preventDefault(); if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'; });
    zone.addEventListener('dragleave', () => { depth = Math.max(0, depth - 1); if (!depth) zone.classList.remove('is-over'); });
    zone.addEventListener('drop', (e) => {
      e.preventDefault();
      depth = 0;
      zone.classList.remove('is-over');
      const file = e.dataTransfer?.files?.[0];
      if (file) acceptFile(file, ctx);
    });
  }

  document.getElementById('fa-clear')?.addEventListener('click', () => {
    resetAnalysisState();
    renderAnalisisView(ctx);
    ctx.showToast('Documento quitado');
  });
  document.getElementById('fa-start')?.addEventListener('click', () => startAnalysis(ctx));

  // Datos editables: recalcula solo los resultados (sin redibujar los campos para no perder el foco)
  document.querySelectorAll('[data-fa]').forEach((el) => {
    const key = el.dataset.fa;
    const evt = el.tagName === 'SELECT' ? 'change' : 'input';
    el.addEventListener(evt, () => {
      st.form[key] = el.value;
      if (key === 'price') st.priceAt = el.value.trim() ? Date.now() : null;
      if (key === 'unit') {
        // Cambia la etiqueta (miles/millones) de los campos de dinero
        renderAnalisisView(ctx);
        return;
      }
      renderResults(ctx);
    });
  });
  document.getElementById('fa-company')?.addEventListener('input', (e) => {
    st.form.company = e.target.value;
    renderResults(ctx);
  });
  const tickerEl = document.getElementById('fa-ticker');
  tickerEl?.addEventListener('input', () => { st.form.ticker = tickerEl.value; });
  tickerEl?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); fetchPrice(ctx); }
  });
  document.getElementById('fa-fetch-price')?.addEventListener('click', () => fetchPrice(ctx));
}

/** Revisa que sea un PDF y lo deja listo (todavía no lo lee). */
export async function acceptFile(file, ctx) {
  const isPdfName = /\.pdf$/i.test(file.name || '');
  const isPdfType = file.type === 'application/pdf';
  st.error = '';
  if (!isPdfName && !isPdfType) {
    st.error = 'Ese archivo no es un PDF. Carga los estados financieros en formato PDF.';
    renderAnalisisView(ctx);
    return;
  }
  if (file.size > MAX_BYTES) {
    st.error = `El PDF pesa ${fmtSize(file.size)}; el máximo es ${fmtSize(MAX_BYTES)}. Descarga solo los estados financieros.`;
    renderAnalisisView(ctx);
    return;
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, 1024));
  if (!head.includes('%PDF')) {
    st.error = 'El archivo dice ser PDF pero no lo es (o está dañado). Vuelve a descargarlo.';
    renderAnalisisView(ctx);
    return;
  }
  st.runId++;
  Object.assign(st, { stage: 'loaded', file: { name: file.name || 'documento.pdf', size: file.size, bytes }, extraction: null, form: null, quote: null, progress: null, savedId: null, priceAt: null });
  renderAnalisisView(ctx);
}

async function startAnalysis(ctx) {
  if (!st.file || st.stage === 'reading') return;
  const runId = ++st.runId;
  const prevForm = st.form;
  Object.assign(st, { stage: 'reading', error: '', progress: null });
  renderAnalisisView(ctx);
  try {
    const { extractPdfText } = await import('./pdf-text.js');
    // pdf.js se queda con los bytes que recibe: se le manda una copia para poder volver a analizar
    const res = await extractPdfText(st.file.bytes.slice(), {
      onProgress: (n, total) => {
        if (runId !== st.runId) return;
        st.progress = { n, total };
        const el = document.getElementById('fa-progress-text');
        if (el) el.textContent = progressText();
      },
    });
    if (runId !== st.runId) return;
    if (res.textChars < 80) {
      Object.assign(st, { stage: 'loaded', error: 'Este PDF no tiene texto que se pueda leer (parece una imagen o un escaneo). Descarga la versión digital del reporte.' });
      renderAnalisisView(ctx);
      return;
    }
    const extraction = extractFinancialData(res.pages);
    extraction.pageCount = res.pageCount;
    if (res.readPages < res.pageCount) {
      extraction.warnings.unshift(`El PDF tiene ${res.pageCount} páginas; leí las primeras ${res.readPages}.`);
    }
    const found = Object.keys(FIELD_LABELS).filter((k) => extraction.fields[k]).length;
    if (found === 0) {
      extraction.warnings.unshift('No reconocí estados financieros en este PDF. ¿Es el reporte anual con el estado de resultados y el balance? Puedes escribir los datos a mano.');
    }
    st.extraction = extraction;
    st.form = buildForm(extraction, prevForm);
    st.stage = 'done';
    renderAnalisisView(ctx);
    ctx.showToast(found ? `Análisis listo: encontré ${found} de ${Object.keys(FIELD_LABELS).length} datos` : 'No encontré datos: escríbelos a mano');
    if (st.form.ticker && !st.form.price) fetchPrice(ctx);
  } catch (err) {
    if (runId !== st.runId) return;
    console.warn('Análisis financiero:', err);
    const name = err?.name || '';
    st.stage = 'loaded';
    st.error = name === 'PasswordException'
      ? 'El PDF tiene contraseña. Descarga una versión sin protección.'
      : name === 'InvalidPDFException'
        ? 'El PDF está dañado o incompleto. Vuelve a descargarlo.'
        : 'No pude leer el PDF. Revisa que sea un PDF digital e inténtalo de nuevo.';
    renderAnalisisView(ctx);
  }
}

/** Llena el formulario con lo encontrado (si se vuelve a analizar, conserva ticker, precio y dividendo). */
export function buildForm(extraction, prev = null) {
  const unit = extraction.unit || 1;
  const fv = (k) => {
    const f = extraction.fields[k];
    return f && Number.isFinite(f.value) ? fmtInput(f.value / unit) : '';
  };
  const shares = extraction.fields.sharesOutstanding?.value;
  const eps = extraction.fields.eps?.value;
  const dps = extraction.fields.dividendPerShare?.value;
  return {
    company: prev?.company || '',
    ticker: prev?.ticker || '',
    price: prev?.price || '',
    priceCurrency: prev?.priceCurrency || extraction.currency || 'MXN',
    dividend: prev?.dividend || (Number.isFinite(dps) ? fmtInput(dps, 4) : ''),
    unit: String(unit),
    currency: extraction.currency || 'MXN',
    revenue: fv('revenue'),
    grossProfit: fv('grossProfit'),
    operatingIncome: fv('operatingIncome'),
    pretaxIncome: fv('pretaxIncome'),
    netIncome: fv('netIncome'),
    equity: fv('equity'),
    debt: fv('debt'),
    sharesOutstanding: Number.isFinite(shares) ? fmtInput(shares / 1e6, 3) : '',
    eps: Number.isFinite(eps) ? fmtInput(eps, 4) : '',
  };
}

async function fetchPrice(ctx) {
  const { appState } = ctx;
  const ticker = normalizeTicker(st.form?.ticker);
  if (!ticker) {
    st.quote = { error: 'Escribe el ticker primero (ej. WALMEX.MX o AAPL).' };
    refreshQuoteBits(ctx);
    return;
  }
  const settings = appState.marketSettings || {};
  if (!normalizeProxyBaseUrl(settings.sicProxyUrl) && !settings.twelveDataKey && !settings.finnhubKey) {
    st.quote = { error: 'No tienes configurado el proxy SIC ni una API de precios (Inversiones → ⚡ API). Escribe el precio a mano.' };
    refreshQuoteBits(ctx);
    return;
  }
  // .MX o un reporte en pesos = Bolsa Mexicana; si no, EE. UU.
  const currency = /\.MX$/.test(ticker) || (!ticker.includes('.') && st.form.currency === 'MXN') ? 'MXN' : 'USD';
  st.fetching = true;
  refreshQuoteBits(ctx);
  try {
    const q = await fetchEquityQuote(ticker, currency, settings);
    if (q && q.price > 0) {
      st.quote = { price: q.price, currency: q.currency, provider: q.provider, symbol: q.resolvedSymbol || ticker, at: Date.now() };
      st.form.price = fmtInput(q.price);
      st.priceAt = Date.now();
      st.form.priceCurrency = q.currency;
    } else {
      st.quote = { error: `No encontré el precio de ${ticker}. Revisa el ticker (en la BMV termina en .MX) o escríbelo a mano.` };
    }
  } catch {
    st.quote = { error: 'No pude descargar el precio (¿sin internet?). Escríbelo a mano.' };
  } finally {
    st.fetching = false;
  }
  if (ctx.ui.tab !== 'analisis' || st.stage !== 'done') return;
  renderAnalisisView(ctx);
}

/** Actualiza el botón y la nota del precio sin redibujar todo (para no perder lo que se escribe). */
function refreshQuoteBits(ctx) {
  const btn = document.getElementById('fa-fetch-price');
  if (btn) {
    btn.disabled = st.fetching;
    btn.textContent = st.fetching ? 'Buscando…' : 'Traer precio';
  }
  const note = document.getElementById('fa-quote-note');
  if (note) note.innerHTML = quoteNote(ctx.escapeHTML);
}

/* =========================================================
   HISTORIAL
   ========================================================= */
function renderHistory(saved, escapeHTML, ctx) {
  const usdMxn = ctx.appState.marketSettings?.usdMxn;
  const k = st.selected.size;
  return `
    <section class="card" id="fa-history">
      <div class="section-head">
        <h2 class="section-title">🗂 Historial (${saved.length})</h2>
        <button id="fa-select-toggle" class="link-btn" type="button">${st.selecting ? 'Cancelar' : 'Seleccionar'}</button>
      </div>
      ${st.selecting ? '<p class="fa-note fa-select-hint">Palomea los análisis que quieras borrar o comparar.</p>' : ''}
      <ul class="fa-hist-list">
        ${saved.map((a) => {
          const { summary } = evaluateForm(a.form, usdMxn, { periodEnd: a.periodEnd, priceAt: a.priceAt });
          const checked = st.selected.has(a.id);
          const open = st.savedId === a.id;
          const body = `
            <span class="fa-hist-main">
              <span class="fa-hist-title">${escapeHTML(analysisTitle(a))}${a.year ? ` · ${a.year}` : ''}</span>
              <span class="fa-hist-meta">${fmtDay(a.updatedAt)}${a.form.ticker ? ` · ${escapeHTML(a.form.ticker.toUpperCase())}` : ''}${open ? ' · abierto' : ''}</span>
            </span>
            <span class="fa-verdict is-${summary.overall}">${summary.overall === 'na' ? 'Sin dato' : `${VERDICT_LABEL[summary.overall]} ${Math.round(summary.score * 100)}/100`}</span>
          `;
          return st.selecting
            ? `<li><label class="fa-hist-row ${checked ? 'is-checked' : ''}"><input type="checkbox" class="fa-hist-check" data-hist-check="${a.id}" ${checked ? 'checked' : ''} />${body}</label></li>`
            : `<li><button class="fa-hist-row ${open ? 'is-open' : ''}" type="button" data-hist-open="${a.id}">${body}</button></li>`;
        }).join('')}
      </ul>
      ${st.selecting ? `
        <div class="btn-row">
          <button id="fa-delete-selected" class="btn btn-danger btn-sm flex-1" type="button" ${k ? '' : 'disabled'}>🗑 Borrar seleccionados${k ? ` (${k})` : ''}</button>
          <button id="fa-compare" class="btn btn-primary btn-sm flex-1" type="button" ${k >= 2 ? '' : 'disabled'}>⚖️ Comparar${k ? ` (${k})` : ''}</button>
        </div>
        ${k < 2 ? '<p class="fa-note">Para comparar, elige 2 o más.</p>' : ''}
      ` : ''}
    </section>
  `;
}

function openSaved(a, ctx) {
  st.runId++;
  Object.assign(st, {
    stage: 'done',
    file: { fromHistory: true, title: analysisTitle(a), name: a.fileName, savedAt: a.savedAt },
    error: '',
    progress: null,
    extraction: { fields: a.sources || {}, warnings: a.warnings || [], year: a.year, periodEnd: a.periodEnd || '', pageCount: null },
    form: { ...a.form },
    quote: null,
    fetching: false,
    savedId: a.id,
    priceAt: a.priceAt,
  });
  renderAnalisisView(ctx);
  window.scrollTo({ top: 0, behavior: 'instant' });
  if (a.priceAt && Date.now() - a.priceAt > 24 * 60 * 60 * 1000) {
    ctx.showToast(`El precio es del ${fmtDay(a.priceAt)}: toca “Traer precio” para actualizarlo`);
  }
}

function saveCurrent(ctx) {
  const { appState } = ctx;
  if (!st.form) return;
  const { list, item } = upsertAnalysis(appState.financialAnalyses, {
    id: st.savedId,
    fileName: st.file?.fromHistory ? undefined : st.file?.name,
    year: st.extraction?.year ?? null,
    periodEnd: st.extraction?.periodEnd || '',
    form: st.form,
    priceAt: st.priceAt,
    extraction: st.extraction,
  });
  const isUpdate = Boolean(st.savedId);
  appState.financialAnalyses = list;
  st.savedId = item.id;
  if (st.file?.fromHistory) st.file.title = analysisTitle(item);
  ctx.persistAndRender(isUpdate ? 'Cambios guardados' : `“${analysisTitle(item)}” guardado en el historial`);
}

function deleteIds(ids, ctx) {
  const { appState } = ctx;
  appState.financialAnalyses = removeAnalyses(appState.financialAnalyses, ids);
  ids.forEach((id) => st.selected.delete(id));
  if (st.savedId && ids.includes(st.savedId)) {
    // El análisis abierto ya no existe: si venía del historial se cierra; si venía de un PDF queda sin guardar
    if (st.file?.fromHistory) resetAnalysisState();
    else st.savedId = null;
  }
}

function bindHistoryEvents(ctx, saved) {
  document.getElementById('fa-save')?.addEventListener('click', () => saveCurrent(ctx));
  document.getElementById('fa-delete-one')?.addEventListener('click', () => {
    const a = saved.find((x) => x.id === st.savedId);
    if (!a || !confirm(`¿Borrar “${analysisTitle(a)}” del historial? No se puede deshacer.`)) return;
    deleteIds([a.id], ctx);
    ctx.persistAndRender('Análisis borrado del historial');
  });

  document.getElementById('fa-select-toggle')?.addEventListener('click', () => {
    st.selecting = !st.selecting;
    st.selected = new Set();
    renderAnalisisView(ctx);
  });
  document.querySelectorAll('[data-hist-open]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const a = saved.find((x) => x.id === btn.dataset.histOpen);
      if (!a) return;
      const unsaved = st.stage === 'done' && !st.savedId;
      if (unsaved && !confirm('Tienes un análisis sin guardar. ¿Abrir el del historial de todos modos?')) return;
      openSaved(a, ctx);
    });
  });
  document.querySelectorAll('[data-hist-check]').forEach((box) => {
    box.addEventListener('change', () => {
      if (box.checked) st.selected.add(box.dataset.histCheck);
      else st.selected.delete(box.dataset.histCheck);
      renderAnalisisView(ctx);
      document.querySelector(`[data-hist-check="${box.dataset.histCheck}"]`)?.focus();
    });
  });
  document.getElementById('fa-delete-selected')?.addEventListener('click', () => {
    const ids = [...st.selected];
    if (!ids.length) return;
    if (!confirm(`¿Borrar ${ids.length === 1 ? '1 análisis' : `${ids.length} análisis`} del historial? No se puede deshacer.`)) return;
    deleteIds(ids, ctx);
    st.selecting = false;
    ctx.persistAndRender(ids.length === 1 ? 'Análisis borrado' : `${ids.length} análisis borrados`);
  });
  document.getElementById('fa-compare')?.addEventListener('click', () => {
    // En el orden de la lista (más recientes primero)
    const ids = saved.filter((a) => st.selected.has(a.id)).map((a) => a.id);
    if (ids.length < 2) return;
    st.compareIds = ids;
    renderAnalisisView(ctx);
    window.scrollTo({ top: 0, behavior: 'instant' });
  });
}

/* =========================================================
   COMPARAR
   ========================================================= */
function renderCompare(list, ctx) {
  const { escapeHTML, appState } = ctx;
  const cmp = compareAnalyses(list, appState.marketSettings?.usdMxn);
  return `
    <section class="card">
      <div class="section-head">
        <h2 class="section-title">⚖️ Comparación (${cmp.columns.length} empresas)</h2>
        <button id="fa-compare-back" class="link-btn" type="button">← Volver</button>
      </div>
      <div class="fa-compare-scroll" tabindex="0" role="region" aria-label="Tabla de comparación (se desliza de lado)">
        <table class="fa-compare">
          <thead>
            <tr>
              <th scope="col">Razón</th>
              ${cmp.columns.map((c) => `<th scope="col">${escapeHTML(c.title)}${c.year ? `<span>${c.year}</span>` : ''}</th>`).join('')}
            </tr>
          </thead>
          <tbody>
            ${cmp.rows.map((r) => `
              <tr data-row="${r.id}">
                <th scope="row">${escapeHTML(r.label)}</th>
                ${r.cells.map((c) => `<td class="fa-cell is-${c.verdict} ${c.best ? 'is-best' : ''}">${escapeHTML(c.display)}${c.best ? ' <span class="fa-star" aria-label="la mejor">★</span>' : ''}</td>`).join('')}
              </tr>
            `).join('')}
            <tr class="fa-compare-total" data-row="total">
              <th scope="row">Conclusión</th>
              ${cmp.columns.map((c) => `<td class="fa-cell is-${c.summary.overall}">${c.summary.overall === 'na' ? 'Faltan datos' : `${VERDICT_LABEL[c.summary.overall]}<span>${Math.round(c.summary.score * 100)}/100</span>`}</td>`).join('')}
            </tr>
          </tbody>
        </table>
      </div>
      <p class="fa-note">★ = la mejor de la comparación en esa razón. Verde: bueno · amarillo: regular · rojo: malo.</p>
    </section>

    ${cmp.insights.length ? `
      <section class="card">
        <h2 class="section-title">Resumen</h2>
        <ul class="fa-insights">${cmp.insights.map((t) => `<li>${escapeHTML(t)}</li>`).join('')}</ul>
      </section>
    ` : ''}

    <p class="fa-disclaimer">
      Compara empresas del mismo sector: un banco y un supermercado siempre van a salir distintos.
      Cada empresa usa el precio con el que la guardaste. Esto no es una recomendación de inversión.
    </p>
  `;
}
