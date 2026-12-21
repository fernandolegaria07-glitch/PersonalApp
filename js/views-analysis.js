/**
 * Vista "Análisis financiero": cargas (o arrastras) el PDF de los estados financieros de una empresa,
 * la app lee las cifras dentro del teléfono y calcula 9 razones con su explicación.
 * El PDF no se guarda ni sale del teléfono; solo el precio de la acción se descarga (con tu proxy SIC).
 * La lógica vive en financial-analysis.js y la lectura del PDF en pdf-text.js.
 */
import {
  extractFinancialData,
  computeRatios,
  summarizeVerdicts,
  parseUserNumber,
  FIELD_LABELS,
  VERDICT_LABEL,
} from './financial-analysis.js';
import { fetchEquityQuote, normalizeProxyBaseUrl, normalizeTicker } from './investments.js';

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
};

/** Para pruebas: vuelve a empezar. */
export function resetAnalysisState() {
  Object.assign(st, { stage: 'empty', file: null, error: '', progress: null, extraction: null, form: null, quote: null, fetching: false, runId: st.runId + 1 });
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
          <button id="fa-clear" class="btn btn-secondary btn-sm flex-1" type="button" ${st.stage === 'reading' ? 'disabled' : ''}>Limpiar</button>
          <button id="fa-start" class="btn btn-primary btn-sm flex-1" type="button" ${st.stage === 'reading' ? 'disabled' : ''}>
            ${st.stage === 'done' ? 'Volver a analizar' : 'Comenzar análisis'}
          </button>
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

    ${st.stage === 'done' && st.form ? renderAnalysis(escapeHTML) : ''}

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
        ${ex?.year ? `<span class="tag">Ejercicio ${ex.year}</span>` : ''}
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

    <section class="card">
      <div class="section-head">
        <h2 class="section-title">🧾 Datos del documento</h2>
        <span class="tag">${found} de ${Object.keys(FIELD_LABELS).length} encontrados</span>
      </div>
      <p class="fa-note">Encontré estas cifras en el PDF. Si alguna está mal o falta, corrígela: el análisis se recalcula solo.</p>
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
    </section>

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

/** Las cifras del formulario en unidades, listas para calcular. */
export function formToInputs(form, usdMxn) {
  const unit = Number(form.unit) || 1;
  const n = (k) => parseUserNumber(form[k]);
  const scaled = (k) => (n(k) === null ? null : n(k) * unit);
  const d = {
    revenue: scaled('revenue'),
    grossProfit: scaled('grossProfit'),
    operatingIncome: scaled('operatingIncome'),
    pretaxIncome: scaled('pretaxIncome'),
    netIncome: scaled('netIncome'),
    equity: scaled('equity'),
    debt: scaled('debt'),
    sharesOutstanding: n('sharesOutstanding') === null ? null : n('sharesOutstanding') * 1e6,
    eps: n('eps'),
  };
  // Precio y dividendo a la moneda del reporte
  let price = n('price');
  let dividend = n('dividend');
  let fxNote = '';
  if (form.priceCurrency !== form.currency && (price !== null || dividend !== null)) {
    const fx = Number(usdMxn) > 0 ? Number(usdMxn) : null;
    if (!fx) {
      fxNote = 'El precio y el reporte están en monedas distintas y no tengo el tipo de cambio: actualiza precios en Inversiones.';
      price = null;
      dividend = null;
    } else {
      const conv = form.priceCurrency === 'USD' ? (v) => v * fx : (v) => v / fx;
      if (price !== null) price = conv(price);
      if (dividend !== null) dividend = conv(dividend);
      fxNote = `El precio está en ${form.priceCurrency} y el reporte en ${form.currency}: lo convertí con un dólar de $${fx.toFixed(2)}.`;
    }
  }
  return { d, m: { price, dividendPerShare: dividend, currency: form.currency }, fxNote };
}

function renderResults(ctx) {
  const box = document.getElementById('fa-results');
  if (!box || !st.form) return;
  const { escapeHTML, appState } = ctx;
  const { d, m, fxNote } = formToInputs(st.form, appState.marketSettings?.usdMxn);
  const ratios = computeRatios(d, m);
  const sum = summarizeVerdicts(ratios);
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
        ${sum.counts.na ? `<span class="fa-verdict is-na">${sum.counts.na} sin dato</span>` : ''}
      </div>
      ${fxNote ? `<p class="fa-note">${escapeHTML(fxNote)}</p>` : ''}
    </section>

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
    <article class="card fa-ratio" data-ratio="${r.id}">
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
        <dt>${r.verdict === 'na' ? 'Qué falta' : '¿Es bueno para la empresa?'}</dt><dd>${escapeHTML(r.explanation)}</dd>
      </dl>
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
  Object.assign(st, { stage: 'loaded', file: { name: file.name || 'documento.pdf', size: file.size, bytes }, extraction: null, form: null, quote: null, progress: null });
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
