/**
 * Historial del Análisis financiero: análisis guardados (solo los números, nunca el PDF) y la
 * comparación de varias empresas lado a lado. Cálculo puro, sin pantalla.
 *
 * Un análisis guardado = {
 *   id, savedAt, updatedAt, fileName, year, periodEnd ('AAAA-MM-DD', cierre del ejercicio, o ''),
 *   form: { company, ticker, price, priceCurrency, dividend, unit, currency, revenue, ... } (texto, como en pantalla),
 *   priceAt: cuándo se puso el precio (ms) o null,
 *   sources: { revenue: { label, page, derived, isParent, items: [{ label, raw }] }, ... },
 *   warnings: [texto],
 * }
 */
import { computeRatios, summarizeVerdicts, parseUserNumber, FIELD_LABELS } from './financial-analysis.js';

export const MAX_SAVED_ANALYSES = 200;

const FORM_KEYS = [
  'company', 'ticker', 'price', 'priceCurrency', 'dividend', 'unit', 'currency',
  'revenue', 'grossProfit', 'operatingIncome', 'pretaxIncome', 'netIncome', 'equity', 'debt',
  'sharesOutstanding', 'eps',
];

const str = (v, max = 200) => (v === null || v === undefined ? '' : String(v)).slice(0, max);
const newId = (now = Date.now()) => `fa_${now.toString(36)}_${Math.random().toString(36).slice(2, 8)}`;

function normalizeSources(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const key of Object.keys(FIELD_LABELS)) {
    const s = raw[key];
    if (!s || typeof s !== 'object') continue;
    const page = s.page === null || s.page === undefined ? null : Number(s.page);
    out[key] = {
      label: str(s.label),
      page: Number.isFinite(page) ? page : null,
      derived: s.derived === true,
      isParent: s.isParent === true,
    };
    if (Array.isArray(s.items)) {
      out[key].items = s.items.slice(0, 30).map((it) => ({
        label: str(it?.label),
        raw: Number.isFinite(Number(it?.raw)) ? Number(it.raw) : null,
      }));
    }
  }
  return out;
}

/** Limpia lo que venga de la base o de un respaldo: nunca truena con datos viejos o dañados. */
export function normalizeAnalyses(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const a of raw) {
    if (!a || typeof a !== 'object' || !a.form || typeof a.form !== 'object') continue;
    let id = str(a.id, 80);
    if (!id || seen.has(id)) id = newId();
    seen.add(id);
    const form = {};
    for (const k of FORM_KEYS) form[k] = str(a.form[k]);
    if (!['MXN', 'USD'].includes(form.currency)) form.currency = 'MXN';
    if (!['MXN', 'USD'].includes(form.priceCurrency)) form.priceCurrency = form.currency;
    if (!['1', '1000', '1000000'].includes(form.unit)) form.unit = '1';
    const savedAt = Number(a.savedAt) || Date.now();
    const year = Number(a.year);
    out.push({
      id,
      savedAt,
      updatedAt: Number(a.updatedAt) || savedAt,
      fileName: str(a.fileName),
      year: a.year !== null && a.year !== '' && Number.isInteger(year) ? year : null,
      periodEnd: /^\d{4}-\d{2}-\d{2}$/.test(String(a.periodEnd || '')) ? a.periodEnd : '',
      form,
      priceAt: Number(a.priceAt) || null,
      sources: normalizeSources(a.sources),
      warnings: Array.isArray(a.warnings) ? a.warnings.slice(0, 10).map((w) => str(w, 400)) : [],
    });
    if (out.length >= MAX_SAVED_ANALYSES) break;
  }
  return out;
}

/** Lo que se guarda de la extracción: de dónde salió cada dato (las cifras van en el formulario). */
export function sourcesFromExtraction(extraction) {
  const fields = extraction?.fields || {};
  const raw = {};
  for (const key of Object.keys(FIELD_LABELS)) {
    const f = fields[key];
    if (!f) continue;
    raw[key] = {
      label: f.label,
      page: f.page ?? null,
      derived: f.derived,
      isParent: f.isParent,
      items: f.items?.map((it) => ({ label: it.label, raw: it.raw })),
    };
  }
  return normalizeSources(raw);
}

/** Nombre para mostrar: empresa, si no el ticker, si no el archivo. */
export function analysisTitle(a) {
  return (a.form.company || '').trim()
    || (a.form.ticker || '').trim().toUpperCase()
    || (a.fileName || '').replace(/\.pdf$/i, '')
    || 'Empresa sin nombre';
}

/** Guarda (o actualiza si ya existe `id`) un análisis. Devuelve { list, item }. */
export function upsertAnalysis(list, { id = null, fileName, year, periodEnd, form, priceAt, extraction, sources, warnings }, now = Date.now()) {
  const current = normalizeAnalyses(list);
  const existing = id ? current.find((a) => a.id === id) : null;
  const [item] = normalizeAnalyses([{
    id: existing ? existing.id : newId(now),
    savedAt: existing ? existing.savedAt : now,
    updatedAt: now,
    fileName: fileName ?? existing?.fileName ?? '',
    year: year ?? existing?.year ?? null,
    periodEnd: periodEnd || extraction?.periodEnd || existing?.periodEnd || '',
    form,
    priceAt: priceAt ?? null,
    sources: sources || (extraction ? sourcesFromExtraction(extraction) : existing?.sources),
    warnings: warnings || extraction?.warnings || existing?.warnings || [],
  }]);
  const next = existing
    ? current.map((a) => (a.id === existing.id ? item : a))
    : [item, ...current].slice(0, MAX_SAVED_ANALYSES);
  return { list: next, item };
}

export function removeAnalyses(list, ids) {
  const drop = new Set(ids);
  return normalizeAnalyses(list).filter((a) => !drop.has(a.id));
}

/** Los más recientes primero. */
export function sortAnalyses(list) {
  return [...normalizeAnalyses(list)].sort((a, b) => b.updatedAt - a.updatedAt);
}

/* =========================================================
   DEL FORMULARIO A LAS RAZONES
   ========================================================= */

/** Las cifras del formulario en unidades, listas para calcular (precio convertido a la moneda del reporte). */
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

/** Razones y conclusión de un formulario (de un análisis nuevo o guardado). */
export function evaluateForm(form, usdMxn, { periodEnd = '', priceAt = null } = {}) {
  const { d, m, fxNote } = formToInputs(form, usdMxn);
  // Fecha del precio: cuando se puso o se trajo; si no se sabe, hoy
  if (m.price !== null) Object.assign(m, { periodEnd, priceDate: priceAt || Date.now() });
  const ratios = computeRatios(d, m);
  return { ratios, summary: summarizeVerdicts(ratios), fxNote };
}

/* =========================================================
   COMPARAR
   ========================================================= */

/**
 * Cuál es "la mejor" en cada razón. Solo compiten las que tienen dato y tienen sentido
 * (P/U con pérdidas o ROE con capital negativo nunca ganan).
 */
const BEST_RULES = {
  pe: { better: 'low', valid: (r) => r.value > 0 },
  pbv: { better: 'low', valid: (r) => r.value > 0 },
  de: { better: 'low', valid: (r) => r.value !== null && r.value >= 0 },
  roe: { better: 'high', valid: (r) => r.value !== null && r.display !== 'No aplica' },
  // Más dividendo es mejor, pero uno de más de 10% suele ser señal de problema: no gana
  dy: { better: 'high', valid: (r) => r.value > 0 && r.value <= 0.10 },
  gross: { better: 'high' },
  operating: { better: 'high' },
  pretax: { better: 'high' },
  net: { better: 'high' },
};

export const COMPARE_ROWS = [
  { id: 'pe', label: 'P/U' },
  { id: 'pbv', label: 'P/VL' },
  { id: 'de', label: 'Deuda / Capital' },
  { id: 'roe', label: 'ROE' },
  { id: 'dy', label: 'Dividendo' },
  { id: 'gross', label: 'Margen bruto' },
  { id: 'operating', label: 'Margen operativo' },
  { id: 'pretax', label: 'Margen antes de imp.' },
  { id: 'net', label: 'Margen neto' },
];

/**
 * Compara análisis guardados. Devuelve columnas (empresas), renglones con la celda de cada una
 * (valor, veredicto y si es la mejor) y frases de resumen.
 */
export function compareAnalyses(analyses, usdMxn) {
  const columns = analyses.map((a) => {
    const { ratios, summary } = evaluateForm(a.form, usdMxn, { periodEnd: a.periodEnd, priceAt: a.priceAt });
    return { id: a.id, title: analysisTitle(a), year: a.year, ratios: Object.fromEntries(ratios.map((r) => [r.id, r])), summary };
  });

  const rows = COMPARE_ROWS.map((row) => {
    const rule = BEST_RULES[row.id];
    const cells = columns.map((c) => c.ratios[row.id]);
    const candidates = cells
      .map((r, i) => ({ r, i }))
      .filter(({ r }) => r && !['na', 'info', 'revisar'].includes(r.verdict) && Number.isFinite(r.value) && (!rule.valid || rule.valid(r)));
    let best = [];
    if (candidates.length >= 2) {
      const pick = rule.better === 'low' ? Math.min : Math.max;
      const target = pick(...candidates.map(({ r }) => r.value));
      best = candidates.filter(({ r }) => Math.abs(r.value - target) < 1e-9).map(({ i }) => i);
    }
    return {
      id: row.id,
      label: row.label,
      cells: cells.map((r, i) => ({ display: r?.display ?? '—', verdict: r?.verdict ?? 'na', best: best.includes(i) })),
      bestIndexes: best,
    };
  });

  return { columns, rows, insights: buildInsights(columns, rows) };
}

function buildInsights(columns, rows) {
  if (columns.length < 2) return [];
  const byId = Object.fromEntries(rows.map((r) => [r.id, r]));
  const names = (row) => (row?.bestIndexes || []).map((i) => columns[i].title);
  const join = (arr) => (arr.length <= 1 ? arr[0] : `${arr.slice(0, -1).join(', ')} y ${arr[arr.length - 1]}`);
  const out = [];

  const scored = columns.filter((c) => c.summary.score !== null);
  if (scored.length >= 2) {
    const top = Math.max(...scored.map((c) => c.summary.score));
    const winners = scored.filter((c) => c.summary.score === top).map((c) => c.title);
    out.push(winners.length === 1
      ? `Mejor resultado general: ${winners[0]} (${Math.round(top * 100)}/100).`
      : `Empatan en el mejor resultado general: ${join(winners)} (${Math.round(top * 100)}/100).`);
  }
  const phrases = [
    ['roe', (n) => `${n} es la más rentable para sus dueños (ROE más alto).`],
    ['net', (n) => `${n} se queda con más ganancia de cada peso que vende (margen neto más alto).`],
    ['de', (n) => `${n} es la menos endeudada.`],
    ['pe', (n) => `${n} se ve más barata por lo que gana (P/U más bajo).`],
    ['dy', (n) => `${n} paga el mejor dividendo.`],
  ];
  for (const [id, fn] of phrases) {
    const n = names(byId[id]);
    if (n.length === 1) out.push(fn(n[0]));
  }
  // Para equilibrar: la más cara y las que perdieron dinero
  const peVals = columns.map((c, i) => ({ v: c.ratios.pe.value, i })).filter((x) => x.v > 0);
  if (peVals.length >= 2) {
    const max = peVals.reduce((a, b) => (b.v > a.v ? b : a));
    if (max.v > 20) out.push(`${columns[max.i].title} es la más cara: el mercado paga ${max.v.toFixed(1)} veces lo que gana.`);
  }
  const losses = columns.filter((c) => c.ratios.net.verdict !== 'na' && c.ratios.net.value < 0).map((c) => c.title);
  if (losses.length) out.push(`${join(losses)} ${losses.length === 1 ? 'tuvo' : 'tuvieron'} pérdidas en el año.`);
  const doubtful = columns.filter((c) => Object.values(c.ratios).some((r) => r.verdict === 'revisar')).map((c) => c.title);
  if (doubtful.length) out.push(`Ojo: ${join(doubtful)} ${doubtful.length === 1 ? 'tiene' : 'tienen'} datos por revisar; sus márgenes no cuentan hasta que los corrijas.`);
  return out;
}
