/**
 * Análisis financiero de una empresa a partir del texto de sus estados financieros (PDF digital).
 *
 * Todo es cálculo puro (sin pantalla ni internet) para poder probarlo:
 *  1. extractFinancialData(pages): busca en el texto los renglones de los estados financieros
 *     (ingresos, utilidades, capital contable, deuda, acciones, UPA...) en español o inglés.
 *  2. computeRatios(data, market): calcula las 9 razones y dice si cada una es buena o mala.
 *
 * `pages` = [{ num, lines: ['Ventas netas 1,234 1,100', ...] }], como lo entrega pdf-text.js.
 */

/* =========================================================
   TEXTO Y NÚMEROS
   ========================================================= */

/** Minúsculas, sin acentos, comillas raras unificadas y espacios simples. */
export function normalizeLabel(text) {
  return String(text || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[’`´]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[‐-―]/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Quita referencias a notas y signos que no cambian el concepto: "Ventas netas (Nota 20):" -> "ventas netas". */
function cleanLabel(label) {
  return normalizeLabel(label)
    .replace(/\((notas?|notes?)\s*[\d,\sy.a-z-]*\)/g, ' ')
    .replace(/\b(notas?|notes?)\s+\d+[a-z]?(\s*(,|y|and)\s*\d+[a-z]?)*\s*$/g, ' ')
    .replace(/[:.$€]+/g, ' ')
    .replace(/\s+-\s*$/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    // "Suma capital contable" / "Suma de activos" = "Total ..."
    .replace(/^suma (de )?(los |las |el |la )?/, 'total ');
}

const DASH_ZERO = new Set(['-', '—', '–', '--', '−']);
const CURRENCY_TOKEN = /^(\$|us\$|mx\$|usd|mxn|ps\.?)$/i;

/**
 * Convierte un pedazo de texto en número si es una cifra de estado financiero.
 * "1,234,567" -> 1234567 · "(1,234)" -> -1234 · "6.11" -> 6.11 · "—" -> 0 · "12%" -> null.
 */
export function parseAmount(token) {
  let t = String(token || '').trim();
  if (!t) return null;
  if (DASH_ZERO.has(t)) return 0;
  if (/%$/.test(t)) return null;
  let negative = false;
  if (/^\(.*\)$/.test(t)) { negative = true; t = t.slice(1, -1).trim(); }
  t = t.replace(/^(us\$|mx\$|\$)\s*/i, '');
  if (/^[-−]/.test(t)) { negative = true; t = t.slice(1); }
  t = t.replace(/^\$/, '');
  if (/^\(.*\)$/.test(t)) { negative = true; t = t.slice(1, -1); }
  if (!/^\d[\d,.\s]*$/.test(t)) return null;
  t = t.replace(/\s/g, '');
  const lastComma = t.lastIndexOf(',');
  const lastDot = t.lastIndexOf('.');
  let num;
  if (lastComma >= 0 && lastDot >= 0) {
    // El último separador es el decimal: "1,234.56" o "1.234,56"
    num = lastDot > lastComma
      ? Number(t.replace(/,/g, ''))
      : Number(t.replace(/\./g, '').replace(',', '.'));
  } else if (lastComma >= 0) {
    // Solo comas: miles si todos los grupos son de 3 ("1,234,567"); si no, decimal ("6,11")
    num = /^\d{1,3}(,\d{3})+$/.test(t) ? Number(t.replace(/,/g, '')) : Number(t.replace(',', '.'));
  } else if (lastDot >= 0) {
    // Solo puntos: varios puntos = miles ("1.234.567"); uno solo = decimal ("6.11")
    num = /^\d{1,3}(\.\d{3}){2,}$/.test(t) ? Number(t.replace(/\./g, '')) : Number(t);
  } else {
    num = Number(t);
  }
  if (!Number.isFinite(num)) return null;
  return negative ? -num : num;
}

function isNumericToken(tok) {
  if (DASH_ZERO.has(tok) || CURRENCY_TOKEN.test(tok)) return true;
  return parseAmount(tok) !== null;
}

/**
 * Separa un renglón en concepto y cifras: "Ventas netas 15 1,234 (56)" -> { label: 'Ventas netas', values: [1234, -56] }.
 * Las cifras son las del final del renglón; se quita la columna de "Nota" (número chico antes de cifras grandes).
 */
export function splitLine(line, columns = 0) {
  // "( 1,234 )" o "$ (1,234)" -> fichas juntas
  const text = String(line || '')
    .replace(/\(\s+/g, '(')
    .replace(/\s+\)/g, ')')
    .replace(/\$\s+(?=[(\d-])/g, '$');
  let tokens = text.split(/\s+/).filter(Boolean);
  const allTokens = tokens;
  // Texto pegado después de las cifras (menús o títulos de informes con diseño): se ignora
  let last = tokens.length - 1;
  while (last >= 0 && !(/\d/.test(tokens[last]) && isNumericToken(tokens[last])) && !DASH_ZERO.has(tokens[last])) last--;
  if (last >= 0 && last < tokens.length - 1) tokens = tokens.slice(0, last + 1);
  let i = tokens.length;
  while (i > 0 && isNumericToken(tokens[i - 1])) i--;
  const label = tokens.slice(0, i).join(' ');
  const numTokens = tokens.slice(i).filter((tok) => !CURRENCY_TOKEN.test(tok));
  let values = numTokens.map(parseAmount).filter((n) => n !== null);
  // Columna de nota: entero chico sin separadores antes de las cifras. Si se sabe cuántas columnas
  // de años tiene la página, solo se quita cuando sobra un número; si no, cuando le siguen cifras grandes.
  if (values.length >= 2 && numTokens.length && /^\d{1,2}[a-z]?$/i.test(numTokens[0])) {
    const rest = values.slice(1);
    const isNote = columns > 0 ? values.length === columns + 1 : rest.some((v) => Math.abs(v) >= 100);
    if (isNote) values = rest;
  }
  // ¿Las cifras son porcentajes? ("Revenue 100.0 % 100.0 %", "Margen 71.1%"). El % del concepto
  // ("Senior notes 1.55% due 2028") no cuenta: solo el que aparece junto o después de las cifras.
  const labelCount = label ? label.split(/\s+/).length : 0;
  const percent = allTokens.slice(labelCount).some((tok) => tok.includes('%'))
    || /(^|\s)[-−(]?\d[\d.,]*\)?\s*%\s*$/.test(label);
  return { label, values, percent };
}

/** ¿El renglón es un encabezado de años? "2025 2024" -> [2025, 2024] */
export function parseYearHeader(line) {
  const years = (normalizeLabel(line).match(/\b(19[5-9]\d|20\d\d)\b/g) || []).map(Number);
  return years.length >= 2 ? years : null;
}

/* =========================================================
   CONCEPTOS QUE SE BUSCAN
   ========================================================= */

const STATEMENT_PAGE = /(estados? (consolidados? )?(condensados? )?(intermedios? )?de resultados|estados? (consolidados? )?(condensados? )?de situacion financiera|balances? generale?s?|estados? de posicion financiera|estados? (consolidados? )?de (perdidas y ganancias|resultado integral)|income statements?|statements? of (consolidated )?(operations|income|earnings|financial position|comprehensive income)|balance sheets?|statements? of financial condition)/;
const BALANCE_PAGE = /(situacion financiera|balances? generale?s?|posicion financiera|balance sheets?|financial position|financial condition)/;

/**
 * Cada concepto tiene patrones en orden de preferencia. `ctx` = el patrón solo vale si uno de los
 * 4 renglones anteriores dice eso (p. ej. "Participación controladora" debajo de "Utilidad neta atribuible a:").
 */
const ATTRIB_CTX = /(utilidad|resultado|ganancia).*(atribuible|distribucion)|atribuible a/;
const FIELD_PATTERNS = {
  revenue: [
    { re: /^(total de |total )?ingresos (netos )?(totales|consolidados)$/ },
    { re: /^(total de |total )?ventas netas( totales| consolidadas)?$/ },
    { re: /^(total de |total )?ingresos( netos)?( de operacion| por ventas| por servicios| ordinarios)?$/ },
    { re: /^(ventas|ingresos)( netas| netos)? (de bienes|y servicios|de mercancias|de productos)( y servicios)?$/ },
    { re: /^ventas( totales)?$/ },
    { re: /^(total )?(net )?(revenues?|sales)$/ },
    { re: /^total net (revenues?|sales)$/ },
    { re: /^(net sales|operating revenues?|revenue from contracts with customers|total revenues and other income)$/ },
  ],
  costOfSales: [
    { re: /^(total )?(de )?costos? (de lo vendido|de ventas|de los ingresos|de ventas y servicios)$/ },
    { re: /^(total )?cost of (sales|revenues?|goods sold|products sold)$/ },
  ],
  grossProfit: [
    { re: /^(utilidad|ganancia|resultado|margen) brut[oa]$/ },
    { re: /^(utilidad|ganancia) \(perdida\) bruta$/ },
    { re: /^gross (profit|margin)( \(loss\))?$/ },
  ],
  operatingIncome: [
    { re: /^(utilidad|ganancia|resultado) (\(perdida\) )?(de operacion|operativa|de operaciones|de la operacion)$/ },
    { re: /^(utilidad|resultado) (\(perdida\) )?(de operacion|operativa) consolidada$/ },
    { re: /^(operating (income|profit)|income from operations|operating income \(loss\)|income \(loss\) from operations|total operating income|profit from operations)$/ },
  ],
  pretaxIncome: [
    { re: /^(utilidad|ganancia|resultado) (\(perdida\) )?(neta )?antes de (los )?impuestos?( a la utilidad| a las utilidades| sobre la renta)?( y .*)?$/ },
    { re: /^(utilidad|resultado) (\(perdida\) )?antes de (isr|impuestos y ptu)$/ },
    { re: /^(income|earnings|profit) (\(loss\) )?before (provision for )?(income )?tax(es)?( expense)?$/ },
    { re: /^income (\(loss\) )?from continuing operations before (provision for )?income taxes$/ },
  ],
  netIncomeParent: [
    { re: /^(utilidad|ganancia|resultado) net[oa] (consolidad[oa] )?(del (ano|ejercicio|periodo) )?(atribuible a la |de la )participacion controladora$/ },
    { re: /^(utilidad|ganancia|resultado) net[oa] atribuible a (los )?(accionistas|propietarios|tenedores) de la (controladora|compania|entidad)$/ },
    { re: /^(de la )?participacion controladora$/, ctx: ATTRIB_CTX },
    { re: /^(controladora|propietarios de la controladora|accionistas de la controladora)$/, ctx: ATTRIB_CTX },
    { re: /^net (income|earnings|profit) attributable to (the )?(owners of the parent|(common )?(stockholders|shareholders|equity holders)( of .*)?|[a-z0-9 .,&]+ (inc|corp|corporation|company|plc))$/, not: /non-?controlling|minority/ },
    { re: /^(owners of the parent|equity holders of the parent|shareholders of the company)$/, ctx: /(net income|profit).*attributable/ },
  ],
  netIncome: [
    { re: /^(utilidad|ganancia|resultado) net[oa]( consolidad[oa])?( del (ano|ejercicio|periodo))?( consolidad[oa])?$/ },
    { re: /^(utilidad|ganancia|resultado) \(perdida\) neta( consolidada)?( del (ano|ejercicio|periodo))?$/ },
    { re: /^(net (income|earnings|profit)( \(loss\))?|net (income|earnings) for the (year|period)|profit (\(loss\) )?for the (year|period)|consolidated net income)$/ },
  ],
  equityParent: [
    { re: /^(total )?(del )?capital contable (de la |atribuible a la )participacion controladora$/ },
    { re: /^total (de la )?participacion controladora$/ },
    { re: /^(de la )?participacion controladora$/, ctx: /capital contable|patrimonio|capital social/ },
    { re: /^total (capital|patrimonio) (contable )?atribuible a (los )?(propietarios|accionistas) de la (controladora|compania)$/ },
    { re: /^total (stockholders|shareholders|share ?owners|equity holders)'?s?'? equity attributable to .*$/, not: /non-?controlling/ },
    { re: /^(total )?equity attributable to (owners|equity holders|shareholders) of the (parent|company)$/ },
  ],
  equity: [
    { re: /^(total )?(de )?(del )?capital contable( consolidado| total)?$/ },
    { re: /^(total )?(del )?patrimonio( neto| contable)?( total)?$/ },
    { re: /^total (stockholders|shareholders|share ?owners)'?s?'? equity( \(deficit\))?$/ },
    { re: /^total (equity|stockholders equity|shareholders equity)$/ },
  ],
  sharesOutstanding: [
    { re: /^(numero de |total de )?acciones en circulacion( al cierre)?$/ },
    { re: /^promedio ponderado de acciones( ordinarias)?( en circulacion)?( basicas?)?( \(miles\)| \(millones\))?$/ },
    { re: /^(number of )?(common )?shares (issued and )?outstanding$/ },
    { re: /^(weighted[- ]average )?(number of )?(common )?shares( outstanding)?( used in computing (earnings|net income) per share)?( -)? basic$/ },
    { re: /^weighted[- ]average (number of )?(common )?shares( outstanding)?$/, not: /diluted/ },
    { re: /^basic$/, ctx: /(weighted|shares used|number of shares|acciones)/, not: /per share/ },
  ],
  eps: [
    { re: /^(utilidad|ganancia|resultado) (neta )?(basica )?por accion( basica)?( (de la |atribuible a la )?participacion controladora)?( \(pesos\)| \(en pesos\)| en pesos)?$/, not: /diluida/ },
    { re: /^(upa|utilidad por accion)( basica)?$/ },
    { re: /^(basic )?(net )?(earnings|income|profit) (\(loss\) )?per (common |ordinary )?share( -| ,)?( basic)?$/, not: /diluted/ },
    { re: /^basic( earnings per share)?$/, ctx: /(per share|por accion)/ },
    { re: /^basica$/, ctx: /por accion/ },
  ],
  dividendPerShare: [
    { re: /^dividendos? (decretados |pagados |declarados )?por accion( \(pesos\))?$/ },
    { re: /^(cash )?dividends? (declared |paid )?per (common )?share$/ },
  ],
};

/** Renglones de deuda financiera que se suman (balance general): préstamos, bonos y arrendamientos. */
const DEBT_PATTERNS = [
  /^(porcion|parte) (circulante|a corto plazo) (de la |del )?(deuda|prestamos?|pasivo|deuda financiera)( a largo plazo| bancari[oa]s?)?$/,
  /^(prestamos?|creditos?)( bancari[oa]s?)?( y otros prestamos)?( (a|de) (corto|largo) plazo)?( circulante| no circulante)?$/,
  /^(prestamos?|creditos?) (bancari[oa]s? )?y (bursatiles|deuda bursatil)( (a|de) (corto|largo) plazo)?$/,
  /^deuda( financiera| bursatil| bancaria)?( (a|de) (corto|largo) plazo)?( circulante| no circulante)?( neta)?$/,
  /^(certificados bursatiles|emisiones de deuda|deuda emitida|senior notes|bonos|obligaciones)( (a|de) (corto|largo) plazo)?( por pagar)?$/,
  /^documentos por pagar( a bancos)?( (a|de) (corto|largo) plazo)?$/,
  /^(pasivos?|obligaciones) por arrendamientos?( financier[oa]s?)?( y otros pasivos)?( (a|de) (corto|largo) plazo)?( circulante| no circulante)?$/,
  /^arrendamientos?( financier[oa]s?)?( por pagar)?( (a|de) (corto|largo) plazo)?( circulante| no circulante)?$/,
  /^(short[- ]term (debt|borrowings|loans)|commercial paper|current portion of long[- ]term debt( and finance leases)?|current (maturities|portion) of (long[- ]term )?debt)$/,
  /^(long[- ]term debt|term debt)(,? net)?(,? (less|excluding|net of) current (portion|maturities))?(,? non-?current)?(,? current)?$/,
  /^(notes payable|borrowings|loans payable|bank loans)(,? current|,? non-?current)?$/,
  /^((operating|finance|financing) )?lease liabilit(y|ies)(,? current|,? non-?current|,? long[- ]term)?$/,
  /^(current|non-?current|long[- ]term) (operating |finance )?lease liabilit(y|ies)$/,
];
const DEBT_EXCLUDE = /(total pasivo|total liabilit|intereses por pagar|interest payable|proveedores|accounts payable|impuesto|\btax|derivad|activo|assets?$)/;

const UNIT_PATTERNS = [
  { re: /millones de (pesos|dolares)/, mult: 1e6 },
  { re: /miles de (pesos|dolares)/, mult: 1e3 },
  { re: /\bin millions\b|\(millions\b|\$ ?millions|millions of (u\.?s\.? )?dollars|\bmillones\b/, mult: 1e6 },
  { re: /\bin thousands\b|\(thousands\b|\$ ?thousands|thousands of (u\.?s\.? )?dollars|\bmiles\b/, mult: 1e3 },
];

/* =========================================================
   EXTRACCIÓN
   ========================================================= */

/**
 * Concepto partido en dos renglones: "Pasivos por arrendamiento a largo plazo" / "(Nota 15) 83,988 84,844".
 * Si un renglón trae cifras sin concepto (o solo la nota) y el anterior es texto sin cifras, se juntan.
 */
function mergeContinuationLines(lines) {
  const out = [];
  for (const line of lines) {
    const cur = splitLine(line);
    const curLabel = cleanLabel(cur.label);
    const prev = out.length ? out[out.length - 1] : null;
    if (prev !== null && cur.values.length && !curLabel) {
      const p = splitLine(prev);
      if (!p.values.length && p.label && p.label.length < 120) {
        out[out.length - 1] = `${prev} ${line}`;
        continue;
      }
    }
    out.push(line);
  }
  return out;
}

/**
 * Tablas de porcentajes: "Consolidated Statements of Income expressed as a percentage of revenue",
 * "como porcentaje de las ventas"... Tienen los mismos conceptos que el estado de resultados
 * (Gross profit 71.1 75.0) pero son %: se marcan sus renglones para nunca tomarlos como montos.
 */
const PERCENT_TABLE_HEAD = /(as a percent(age)? of (total |net )?(revenues?|net sales|sales)|expressed as (a )?percent|percent(age)? of (total |net )?(revenues?|net sales|sales)|% of (total |net )?(revenues?|net sales|sales)|(como |en )?porcentaje (de|sobre) (los |las )?(ingresos|ventas)|% (de|sobre) (los |las )?(ingresos|ventas)|porcentajes? de ventas)/;
const MONEY_TABLE_HEAD = /(in millions|in thousands|in billions|\$ in|en millones|en miles|millones de|miles de|\(millones|\(miles|\(millions|\(thousands)/;
const REVENUE_LIKE = /^(total )?(net )?(revenues?|sales|ingresos( netos| totales)?|ventas( netas| totales)?)$/;

function percentLines(lines, norm) {
  const out = new Set();
  let inPct = false;
  for (let i = 0; i < lines.length; i++) {
    const n = norm[i];
    if (PERCENT_TABLE_HEAD.test(n)) inPct = true;
    else if (inPct && MONEY_TABLE_HEAD.test(n)) inPct = false;
    const { label, values, percent } = splitLine(lines[i]);
    // "Revenue 100.0 100.0": un renglón de ingresos que vale exactamente 100 abre una tabla de %
    if (!inPct && values.length && values.every((v) => v === 100) && REVENUE_LIKE.test(cleanLabel(label))) inPct = true;
    if (inPct || percent) out.add(i);
  }
  return out;
}

const MONTHS = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
  ene: 1, abr: 4, ago: 8, dic: 12,
  enero: 1, febrero: 2, marzo: 3, abril: 4, mayo: 5, junio: 6, julio: 7, agosto: 8, septiembre: 9, setiembre: 9, octubre: 10, noviembre: 11, diciembre: 12,
};
const MONTH_RE = '(january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sept?|oct|nov|dec|enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|setiembre|octubre|noviembre|diciembre|ene|abr|ago|dic)\\.?';
const DATE_EN = new RegExp(`\\b${MONTH_RE} (\\d{1,2}),? (20\\d\\d)\\b`, 'g');
const DATE_ES = new RegExp(`\\b(\\d{1,2}) de ${MONTH_RE},? (de |del )?(20\\d\\d)\\b`, 'g');

/** Fechas de cierre que aparecen en un texto: "Jan 25, 2026", "31 de diciembre de 2025" -> ['2026-01-25', ...] */
export function findPeriodDates(text) {
  const out = [];
  const iso = (y, m, d) => (m && d >= 1 && d <= 31 ? `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}` : null);
  const month = (w) => MONTHS[w] || MONTHS[w.slice(0, 3)];
  for (const mt of String(text).matchAll(DATE_EN)) out.push(iso(mt[3], month(mt[1]), Number(mt[2])));
  for (const mt of String(text).matchAll(DATE_ES)) out.push(iso(mt[4], month(mt[2]), Number(mt[1])));
  return out.filter(Boolean);
}

function pageUnit(head) {
  for (const u of UNIT_PATTERNS) if (u.re.test(head)) return u.mult;
  return null;
}

function prepPages(pages) {
  return (pages || []).map((p, idx) => {
    const lines = mergeContinuationLines((p.lines || []).map((l) => (typeof l === 'string' ? l : l.text || '')).filter((l) => l.trim()));
    const norm = lines.map(normalizeLabel);
    const head = norm.slice(0, 25).join(' ');
    // Orden de columnas: si el encabezado de años va de viejo a nuevo, la cifra actual es la última
    let latestIndex = 0;
    let latestYear = null;
    let columns = 0;
    for (const l of norm.slice(0, 40)) {
      const years = parseYearHeader(l);
      if (years) {
        const max = Math.max(...years);
        latestIndex = years.indexOf(max);
        latestYear = max;
        columns = years.length;
        break;
      }
    }
    return {
      num: p.num || idx + 1,
      lines,
      norm,
      head,
      isStatement: STATEMENT_PAGE.test(head),
      isBalance: BALANCE_PAGE.test(head),
      latestIndex,
      latestYear,
      columns,
      unit: pageUnit(head), // la escala que declara el encabezado de esta tabla, si la dice
      pct: percentLines(lines, norm),
      dates: findPeriodDates(head),
    };
  });
}

function pickValue(values, page) {
  if (!values.length) return null;
  const idx = page.latestIndex < values.length ? page.latestIndex : 0;
  return values[idx];
}

/** Todas las coincidencias de un concepto con su puntaje (la mejor se usa; las demás quedan como alternativas). */
function findField(pp, key) {
  const patterns = FIELD_PATTERNS[key];
  const found = [];
  for (const page of pp) {
    for (let i = 0; i < page.lines.length; i++) {
      if (page.pct.has(i)) continue; // nunca un porcentaje como monto
      const { label, values } = splitLine(page.lines[i], page.columns);
      if (!label || !values.length) continue;
      const clean = cleanLabel(label);
      if (!clean || clean.length > 120) continue;
      for (let pi = 0; pi < patterns.length; pi++) {
        const pat = patterns[pi];
        if (!pat.re.test(clean)) continue;
        if (pat.not && pat.not.test(clean)) continue;
        if (pat.ctx) {
          const prev = page.norm.slice(Math.max(0, i - 4), i).join(' ');
          if (!pat.ctx.test(prev)) continue;
        }
        let score = 100 - pi * 6;
        if (page.isStatement) score += 40;
        if (values.length >= 2) score += 12;
        if (values.length > 6) score -= 15; // tablas de 5 años o de trimestres
        const v = pickValue(values, page);
        if (key === 'eps' || key === 'dividendPerShare') {
          if (Math.abs(v) >= 10000) score -= 60;
        } else if (Math.abs(v) < 10 && !Number.isInteger(v)) {
          score -= 40; // decimales chicos no son cifras en millones
        }
        found.push({ value: v, values, label: label.trim(), page: page.num, score, line: i, unit: page.unit });
        break;
      }
    }
  }
  found.sort((a, b) => b.score - a.score || a.page - b.page || a.line - b.line);
  return found;
}

function detectUnits(pp) {
  const counts = new Map();
  const statementPages = pp.filter((p) => p.isStatement);
  const scan = statementPages.length ? statementPages : pp.slice(0, 15);
  for (const p of scan) {
    for (const u of UNIT_PATTERNS) {
      if (u.re.test(p.head)) {
        counts.set(u.mult, (counts.get(u.mult) || 0) + 1);
        break;
      }
    }
  }
  if (!counts.size) return 1;
  return [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0];
}

function detectLanguage(pp) {
  const sample = pp.slice(0, 30).map((p) => p.norm.join(' ')).join(' ').slice(0, 60000);
  const en = (sample.match(/\b(the|and|of|revenues?|income|net|assets|liabilities|equity)\b/g) || []).length;
  const es = (sample.match(/\b(de|la|el|los|las|ingresos|utilidad|activo|pasivo|capital)\b/g) || []).length;
  return en > es * 1.2 ? 'en' : 'es';
}

function detectCurrency(pp, language) {
  const statementHeads = pp.filter((p) => p.isStatement).slice(0, 10).map((p) => p.head).join(' ');
  const sample = statementHeads || pp.slice(0, 10).map((p) => p.head).join(' ');
  if (/(\bdolares\b|u\.?s\.? dollars|\busd\b|us\$|u\.s\. \$)/.test(sample)) return 'USD';
  if (/(\bpesos\b|\bmxn\b|(^|\s)ps\.)/.test(sample)) return 'MXN';
  return language === 'en' ? 'USD' : 'MXN';
}

function detectYear(pp) {
  const years = pp.filter((p) => p.isStatement && p.latestYear).map((p) => p.latestYear);
  if (!years.length) return null;
  const freq = new Map();
  years.forEach((y) => freq.set(y, (freq.get(y) || 0) + 1));
  return [...freq.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0][0];
}

/** Fecha de cierre del ejercicio: la más repetida en los encabezados de los estados con el año más reciente. */
function detectPeriodEnd(pp, year) {
  if (!year) return null;
  const freq = new Map();
  for (const p of pp.filter((x) => x.isStatement)) {
    for (const d of p.dates) if (d.startsWith(String(year))) freq.set(d, (freq.get(d) || 0) + 1);
  }
  if (!freq.size) return null;
  return [...freq.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? 1 : -1))[0][0];
}

function extractDebt(pp, equityPage) {
  // La deuda se toma del balance: la página donde salió el capital contable y la anterior
  // (el balance suele ocupar dos hojas: activos y luego pasivos + capital).
  let pagesToScan = [];
  if (equityPage) pagesToScan = pp.filter((p) => p.num === equityPage || p.num === equityPage - 1);
  if (!pagesToScan.length) pagesToScan = pp.filter((p) => p.isBalance).slice(0, 2);
  const items = [];
  const seen = new Set();
  for (const page of pagesToScan) {
    page.lines.forEach((line, i) => {
      if (page.pct.has(i)) return;
      const { label, values } = splitLine(line, page.columns);
      if (!label || !values.length) return;
      const clean = cleanLabel(label);
      if (DEBT_EXCLUDE.test(clean)) return;
      if (!DEBT_PATTERNS.some((re) => re.test(clean))) return;
      const value = pickValue(values, page);
      if (!Number.isFinite(value) || value === 0) return;
      const key = `${clean}|${value}`;
      if (seen.has(key)) return;
      seen.add(key);
      items.push({ label: label.trim(), value: Math.abs(value), page: page.num, line: i, unit: page.unit });
    });
  }
  return items;
}

/**
 * ¿Una utilidad intermedia (bruta, de operación o antes de impuestos) es imposible frente a los
 * ingresos y la utilidad neta? Devuelve el motivo o null. Detecta porcentajes o cifras en otra
 * escala leídos como montos: "71.1" de utilidad bruta con ingresos de 215,938 millones.
 */
export function intermediateProblem(key, value, revenue, netIncome) {
  if (!Number.isFinite(value) || !Number.isFinite(revenue) || revenue <= 0) return null;
  const v = Math.abs(value);
  const n = Number.isFinite(netIncome) ? netIncome : null;
  // Mil veces más chica que los ingresos mientras la utilidad neta sí es de un tamaño normal
  if (v < revenue * 0.001 && n !== null && Math.abs(n) > revenue * 0.01) return 'escala';
  if (key === 'grossProfit' || key === 'operatingIncome') {
    if (value > revenue * 1.02) return 'mayor';
  }
  // Mucho menor que la utilidad neta, con ganancias: la utilidad no puede crecer tanto hacia abajo
  if (n !== null && n > 0 && value > 0) {
    const limit = key === 'grossProfit' ? 0.5 : 0.2;
    if (value < n * limit) return 'menor';
  }
  return null;
}

export const FIELD_LABELS = {
  revenue: 'Ingresos (ventas netas)',
  grossProfit: 'Utilidad bruta',
  operatingIncome: 'Utilidad de operación',
  pretaxIncome: 'Utilidad antes de impuestos',
  netIncome: 'Utilidad neta',
  equity: 'Capital contable',
  debt: 'Deuda financiera',
  sharesOutstanding: 'Acciones en circulación',
  eps: 'UPA (utilidad por acción)',
};

/**
 * Lee las cifras de los estados financieros. Devuelve para cada concepto el valor encontrado
 * (en unidades de la moneda: ya multiplicado por miles/millones), de qué renglón y página salió,
 * y avisos de lo que conviene revisar.
 */
export function extractFinancialData(pages) {
  const pp = prepPages(pages);
  const language = detectLanguage(pp);
  const unit = detectUnits(pp);
  const currency = detectCurrency(pp, language);
  const year = detectYear(pp);
  const periodEnd = detectPeriodEnd(pp, year);
  const warnings = [];
  const fields = {};
  // Cada cifra se escala con la unidad que declara su propia página ("in millions"); si la página
  // no la dice, con la unidad general del documento.
  const scaleOf = (f) => f.unit || unit;
  const scaledCand = (f) => ({ ...f, raw: f.value, value: f.value * scaleOf(f) });
  const takeAll = (key) => findField(pp, key).map(scaledCand);
  const pack = (list, i = 0) => {
    if (!list.length || !list[i]) return null;
    const best = list[i];
    return { ...best, alternatives: list.filter((_, j) => j !== i).slice(0, 3).map((a) => ({ value: a.value, label: a.label, page: a.page })) };
  };
  const take = (key) => pack(takeAll(key));
  const takeRaw = (key) => pack(findField(pp, key)); // por acción o número de acciones: sin escalar

  fields.revenue = take('revenue');
  const parentNI = take('netIncomeParent');
  const totalNI = take('netIncome');
  fields.netIncome = parentNI || totalNI;
  if (fields.netIncome) fields.netIncome.isParent = Boolean(parentNI);

  // Utilidad bruta, de operación y antes de impuestos: de los renglones encontrados se usa el primero
  // que cuadra en magnitud con los ingresos y la utilidad neta (nunca "71.1" frente a 215,938 millones).
  const rev = fields.revenue?.value;
  const net = fields.netIncome?.value;
  const rejected = [];
  const takeConsistent = (key) => {
    const list = takeAll(key);
    const idx = list.findIndex((c) => !intermediateProblem(key, c.value, rev, net));
    if (list.length && idx !== 0) rejected.push({ key, value: list[0].raw, page: list[0].page });
    return idx >= 0 ? pack(list, idx) : null;
  };
  fields.grossProfit = takeConsistent('grossProfit');
  if (!fields.grossProfit && fields.revenue) {
    // Sin utilidad bruta confiable: ingresos − costo de ventas (si el costo también cuadra)
    const cost = takeAll('costOfSales').find((c) => Math.abs(c.value) < Math.abs(rev) && Math.abs(c.value) > Math.abs(rev) * 0.001);
    if (cost) {
      fields.grossProfit = {
        value: rev - Math.abs(cost.value),
        label: 'Calculada: ingresos − costo de ventas',
        page: cost.page,
        derived: true,
      };
      const i = rejected.findIndex((r) => r.key === 'grossProfit');
      if (i >= 0) rejected.splice(i, 1);
    }
  }
  fields.operatingIncome = takeConsistent('operatingIncome');
  fields.pretaxIncome = takeConsistent('pretaxIncome');
  for (const r of rejected) {
    warnings.push(`Descarté “${FIELD_LABELS[r.key]}” = ${r.value} (página ${r.page}): no cuadra con los ingresos y la utilidad neta, seguramente es un porcentaje u otra tabla. ${fields[r.key] ? 'Usé otro renglón que sí cuadra; revísalo.' : 'Escríbela a mano en “Datos extraídos del PDF”.'}`);
  }
  const parentEq = take('equityParent');
  const totalEq = take('equity');
  // Si la utilidad es la de la controladora, el capital también (para que el ROE compare lo mismo)
  const eq = (parentNI && parentEq) ? parentEq : (totalEq || parentEq);
  fields.equity = eq;
  if (fields.equity) fields.equity.isParent = eq === parentEq;

  const debtItems = extractDebt(pp, eq?.page).map((d) => ({ ...d, raw: d.value, value: d.value * (d.unit || unit) }));
  fields.debt = debtItems.length
    ? { value: debtItems.reduce((s, d) => s + d.value, 0), items: debtItems, label: `Suma de ${debtItems.length} ${debtItems.length === 1 ? 'renglón' : 'renglones'} del balance`, page: debtItems[0].page }
    : null;

  fields.eps = takeRaw('eps'); // la UPA viene en pesos/dólares por acción: no se escala
  const dps = takeRaw('dividendPerShare');
  fields.dividendPerShare = dps && Math.abs(dps.value) < 10000 ? dps : null;
  const sharesRaw = takeRaw('sharesOutstanding');
  if (sharesRaw) {
    fields.sharesOutstanding = {
      ...sharesRaw,
      raw: sharesRaw.value,
      value: resolveShares(sharesRaw.value, fields.netIncome?.value, fields.eps?.value, sharesRaw.unit || unit),
    };
  } else if (fields.netIncome && fields.eps && fields.eps.value) {
    fields.sharesOutstanding = {
      value: Math.round(Math.abs(fields.netIncome.value / fields.eps.value)),
      label: 'Calculadas: utilidad neta ÷ UPA',
      derived: true,
    };
  } else {
    fields.sharesOutstanding = null;
  }

  // UPA que no cuadra con utilidad / acciones: probablemente se leyó otro renglón
  if (fields.eps && fields.netIncome && fields.sharesOutstanding && !fields.sharesOutstanding.derived) {
    const ratio = fields.netIncome.value / fields.sharesOutstanding.value / fields.eps.value;
    if (!(ratio > 0.7 && ratio < 1.4)) {
      warnings.push('La UPA del documento no cuadra con utilidad neta ÷ acciones. Revisa esos dos datos.');
    }
  }

  const missing = Object.entries(FIELD_LABELS).filter(([k]) => !fields[k]).map(([, v]) => v);
  if (missing.length) warnings.push(`No encontré: ${missing.join(', ')}. Escríbelos a mano para completar el análisis.`);
  if (unit === 1 && Object.values(fields).some((f) => f && !f.derived)) {
    warnings.push('No encontré si las cifras están en miles o millones. Revisa la unidad.');
  }
  if (fields.revenue && fields.netIncome && Math.abs(fields.netIncome.value) > Math.abs(fields.revenue.value)) {
    warnings.push('La utilidad neta salió mayor que los ingresos. Revisa esos dos datos.');
  }

  return {
    fields,
    unit,
    currency,
    language,
    year,
    periodEnd,
    warnings,
    pageCount: pp.length,
    statementPages: pp.filter((p) => p.isStatement).map((p) => p.num),
  };
}

/**
 * Las acciones a veces vienen en miles o millones aunque las cifras estén en otra unidad.
 * Se elige la escala que hace cuadrar utilidad neta ÷ acciones con la UPA del documento.
 */
export function resolveShares(rawShares, netIncome, eps, unit) {
  const raw = Math.abs(Number(rawShares) || 0);
  if (!raw) return null;
  if (netIncome && eps) {
    const implied = Math.abs(netIncome / eps);
    let best = null;
    for (const m of [1, 1e3, 1e6, 1e9]) {
      const diff = Math.abs(Math.log((raw * m) / implied));
      if (!best || diff < best.diff) best = { m, diff };
    }
    if (best && best.diff < Math.log(1.4)) return raw * best.m;
  }
  // Sin UPA para comparar: si el número es chico, se supone que viene en la misma unidad que las cifras
  return raw < 1e6 ? raw * unit : raw;
}

/* =========================================================
   RAZONES FINANCIERAS
   ========================================================= */

export const VERDICT_LABEL = {
  bueno: 'Bueno', regular: 'Regular', malo: 'Malo', na: 'Sin dato',
  info: 'Informativo', // se muestra pero no suma ni resta al puntaje (p. ej. no paga dividendo)
  revisar: 'Revisar dato', // el dato no cuadra con los demás: probablemente se leyó mal del PDF
};

const pct = (v) => `${(v * 100).toFixed(1)}%`;
const times = (v) => `${v.toFixed(2)}x`;
const finite = (v) => typeof v === 'number' && Number.isFinite(v);

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
/** Meses completos entre el cierre del ejercicio y la fecha del precio (null si falta alguno). */
export function periodLagMonths(periodEnd, priceDate) {
  if (!ISO_DATE.test(String(periodEnd || '')) || !Number.isFinite(Number(priceDate))) return null;
  const [y, mo, da] = periodEnd.split('-').map(Number);
  const p = new Date(Number(priceDate));
  let months = (p.getFullYear() - y) * 12 + (p.getMonth() + 1 - mo);
  if (p.getDate() < da) months -= 1;
  return Math.max(0, months);
}
function fmtPeriod(iso) {
  const [y, mo, da] = iso.split('-').map(Number);
  return new Date(y, mo - 1, da).toLocaleDateString('es-MX', { day: 'numeric', month: 'short', year: 'numeric' });
}

/** Cantidades grandes en corto: $1.2 M, $3.45 mil M (miles de millones). */
export function formatBigMoney(n, currency = 'MXN') {
  if (!finite(n)) return '—';
  const abs = Math.abs(n);
  const sign = n < 0 ? '−' : '';
  let s;
  if (abs >= 1e9) s = `${sign}$${(abs / 1e9).toLocaleString('es-MX', { maximumFractionDigits: 2 })} mil M`;
  else if (abs >= 1e6) s = `${sign}$${(abs / 1e6).toLocaleString('es-MX', { maximumFractionDigits: 1 })} M`;
  else if (abs >= 1000) s = `${sign}$${Math.round(abs).toLocaleString('es-MX')}`;
  else s = `${sign}$${abs.toFixed(2)}`;
  return currency === 'USD' ? `${s} USD` : s;
}

function na(reason) {
  return { value: null, display: '—', verdict: 'na', explanation: reason };
}
function setVerdict(r, v, text) {
  r.verdict = v;
  r.explanation = text;
}

/**
 * Calcula las 9 razones. `d` = cifras ya confirmadas, en unidades (no millones):
 * { revenue, grossProfit, operatingIncome, pretaxIncome, netIncome, equity, debt, sharesOutstanding, eps }
 * `m` = { price, dividendPerShare, currency } en la misma moneda que los estados financieros,
 *       y opcionales periodEnd ('AAAA-MM-DD', cierre del ejercicio) y priceDate (ms, fecha del precio).
 */
export function computeRatios(d = {}, m = {}) {
  const cur = m.currency || 'MXN';
  const money = (n) => formatBigMoney(n, cur);
  const price = finite(m.price) && m.price > 0 ? m.price : null;
  const dps = finite(m.dividendPerShare) ? m.dividendPerShare : null;
  const shares = finite(d.sharesOutstanding) && d.sharesOutstanding > 0 ? d.sharesOutstanding : null;
  const eps = finite(d.eps) && d.eps !== 0
    ? d.eps
    : (finite(d.netIncome) && shares ? d.netIncome / shares : null);
  const bvps = finite(d.equity) && shares ? d.equity / shares : null;
  const rev = finite(d.revenue) && d.revenue > 0 ? d.revenue : null;

  const out = [];

  // 1. P/U
  {
    const r = {
      id: 'pe', group: 'valuacion', name: 'Precio / Utilidad (P/U)', formula: 'Precio de la acción ÷ UPA',
      what: 'Cuántos pesos pagas en bolsa por cada peso que la empresa gana al año por acción. Es la forma más usada de saber si una acción está cara o barata.',
    };
    if (!price || eps === null) {
      Object.assign(r, na(!price ? 'Falta el precio de la acción.' : 'Falta la UPA (o la utilidad neta y las acciones).'));
    } else {
      r.value = price / eps;
      r.display = eps <= 0 ? 'Negativo' : times(r.value);
      r.substituted = `${money(price)} ÷ ${money(eps)} = ${r.display}`;
      if (eps <= 0) setVerdict(r, 'malo', 'La empresa perdió dinero: no tiene utilidad que respalde el precio, así que el P/U no se puede interpretar.');
      else if (r.value < 10) setVerdict(r, 'bueno', 'Precio bajo comparado con lo que gana: la acción se ve barata. Confirma que no sea porque el mercado espera que sus utilidades caigan.');
      else if (r.value <= 20) setVerdict(r, 'bueno', 'Precio razonable: está en el rango normal del mercado (de 10x a 20x).');
      else if (r.value <= 30) setVerdict(r, 'regular', 'Algo cara: el mercado ya cuenta con que crezca. Solo conviene si sus utilidades siguen subiendo.');
      else setVerdict(r, 'malo', 'Muy cara: pagas más de 30 veces lo que gana al año. Hay poco margen si decepciona.');
      const lag = periodLagMonths(m.periodEnd, m.priceDate);
      if (lag !== null && lag >= 6) {
        const years = Math.floor(lag / 12);
        const months = lag % 12;
        const span = [
          years ? (years === 1 ? 'un año' : `${years} años`) : '',
          months ? `${months} ${months === 1 ? 'mes' : 'meses'}` : '',
        ].filter(Boolean).join(' y ');
        r.note = `Entre el cierre del ejercicio (${fmtPeriod(m.periodEnd)}) y la fecha del precio pasaron ${span}. Este P/U usa la UPA de ese año: puede ser distinto del P/U actual (TTM, últimos 12 meses) que ves en GBM+ u otras páginas.`;
      }
    }
    out.push(r);
  }

  // 2. P/VL
  {
    const r = {
      id: 'pbv', group: 'valuacion', name: 'Precio / Valor en libros (P/VL)', formula: 'Precio de la acción ÷ Valor en libros por acción',
      what: 'Compara el precio en bolsa con lo que vale cada acción según la contabilidad: lo que les quedaría a los accionistas si la empresa vendiera todo y pagara sus deudas.',
    };
    if (!price || bvps === null) {
      Object.assign(r, na(!price ? 'Falta el precio de la acción.' : 'Falta el capital contable o las acciones en circulación.'));
    } else {
      const roe = finite(d.netIncome) && finite(d.equity) && d.equity > 0 ? d.netIncome / d.equity : null;
      const de = finite(d.debt) && finite(d.equity) && d.equity > 0 ? d.debt / d.equity : null;
      r.value = price / bvps;
      r.display = bvps <= 0 ? 'Negativo' : times(r.value);
      r.substituted = `${money(price)} ÷ ${money(bvps)} = ${r.display}`;
      r.extra = `Valor en libros por acción = Capital contable ÷ Acciones = ${money(d.equity)} ÷ ${Math.round(shares).toLocaleString('es-MX')} = ${money(bvps)}`;
      if (bvps <= 0) setVerdict(r, 'malo', 'El capital contable es negativo: la empresa debe más de lo que tiene. Es señal de riesgo (salvo algunas empresas de EE.UU. que recompran muchas acciones).');
      else if (r.value < 1) setVerdict(r, 'bueno', 'Cotiza por debajo de su valor en libros: compras sus activos con descuento. Confirma que sus activos de verdad valgan lo que dice la contabilidad.');
      else if (r.value <= 3) setVerdict(r, 'bueno', 'Precio razonable respecto a su valor contable (de 1x a 3x).');
      else if (r.value <= 5) setVerdict(r, 'regular', 'El mercado paga bastante sobre su valor contable. Se justifica solo si su ROE es alto.');
      else setVerdict(r, 'malo', 'Muy por encima de su valor en libros: el precio depende de que siga siendo muy rentable.');
      // Empresas con pocos activos físicos (software, chips, marcas) y muy rentables siempre cotizan
      // muy arriba de su valor en libros: ahí un P/VL alto no es señal de alarma.
      if (bvps > 0 && r.value > 3 && roe !== null && roe > 0.25 && de !== null && de < 0.5) {
        setVerdict(r, 'regular', `P/VL alto, pero con un ROE de ${pct(roe)} y poca deuda (${times(de)}) es normal: en empresas con pocos activos físicos (tecnología, software, marcas) el valor está en lo que ganan, no en su contabilidad. Depende del sector: compáralo con empresas parecidas.`);
      }
    }
    out.push(r);
  }

  // 3. Deuda / Capital
  {
    const r = {
      id: 'de', group: 'deuda', name: 'Deuda financiera / Capital contable', formula: 'Deuda financiera ÷ Capital contable',
      what: 'Cuánta deuda con intereses (préstamos, bonos y arrendamientos) tiene la empresa por cada peso que pusieron sus dueños. Mide qué tan endeudada está.',
    };
    if (!finite(d.debt) || !finite(d.equity)) {
      Object.assign(r, na(!finite(d.debt) ? 'Falta la deuda financiera (si no tiene, escribe 0).' : 'Falta el capital contable.'));
    } else {
      r.value = d.equity > 0 ? d.debt / d.equity : null;
      r.display = d.equity <= 0 ? 'Negativo' : times(r.value);
      r.substituted = `${money(d.debt)} ÷ ${money(d.equity)} = ${r.display}`;
      if (d.equity <= 0) setVerdict(r, 'malo', 'Capital contable negativo: la empresa se sostiene con deuda, no con dinero propio.');
      else if (r.value === 0) setVerdict(r, 'bueno', 'No tiene deuda financiera: no paga intereses y tiene mucho espacio para pedir prestado si lo necesita.');
      else if (r.value < 0.5) setVerdict(r, 'bueno', 'Poca deuda: se financia sobre todo con dinero propio. Riesgo bajo.');
      else if (r.value <= 1) setVerdict(r, 'regular', 'Deuda moderada: debe menos de lo que pusieron sus dueños. Es manejable, pero vigila que sus utilidades alcancen para los intereses.');
      else if (r.value <= 2) setVerdict(r, 'malo', 'Deuda alta: debe más de lo que vale su capital. Si bajan sus ventas o suben las tasas, se complica.');
      else setVerdict(r, 'malo', 'Muy endeudada: más del doble de su capital. Riesgo alto de problemas para pagar.');
    }
    out.push(r);
  }

  // 4. ROE
  {
    const r = {
      id: 'roe', group: 'rentabilidad', name: 'Rentabilidad sobre capital (ROE)', formula: 'Utilidad neta ÷ Capital contable',
      what: 'Cuánto gana la empresa al año por cada peso de sus dueños. Mide qué tan bien usa el dinero de los accionistas.',
    };
    if (!finite(d.netIncome) || !finite(d.equity)) {
      Object.assign(r, na(!finite(d.netIncome) ? 'Falta la utilidad neta.' : 'Falta el capital contable.'));
    } else {
      r.value = d.equity > 0 ? d.netIncome / d.equity : null;
      r.display = d.equity <= 0 ? 'No aplica' : pct(r.value);
      r.substituted = `${money(d.netIncome)} ÷ ${money(d.equity)} = ${r.display}`;
      if (d.equity <= 0) setVerdict(r, 'malo', 'Con capital contable negativo el ROE no tiene sentido: la empresa no tiene capital propio.');
      else if (r.value < 0) setVerdict(r, 'malo', 'Perdió dinero: el capital de los dueños se está reduciendo.');
      else if (r.value < 0.08) setVerdict(r, 'malo', 'Rentabilidad baja: gana menos de lo que darían inversiones sin riesgo como CETES.');
      else if (r.value < 0.15) setVerdict(r, 'regular', 'Rentabilidad aceptable (de 8% a 15%), aunque no destaca.');
      else if (r.value <= 0.40) setVerdict(r, 'bueno', 'Muy rentable: gana más de 15% al año por cada peso de los dueños. Es señal de un buen negocio.');
      else setVerdict(r, 'bueno', 'Rentabilidad muy alta. Revisa su deuda: un capital chico, por mucha deuda o por recompra de acciones, también infla el ROE.');
    }
    out.push(r);
  }

  // 5. Rendimiento por dividendo
  {
    const r = {
      id: 'dy', group: 'valuacion', name: 'Rendimiento por dividendo', formula: 'Dividendo anual por acción ÷ Precio de la acción',
      what: 'Qué porcentaje del precio te regresa la empresa cada año en efectivo como dividendo.',
    };
    if (!price) {
      Object.assign(r, na('Falta el precio de la acción.'));
    } else if (dps === null || dps <= 0) {
      // No pagar dividendo no es malo (las empresas que crecen reinvierten): no cuenta para el puntaje
      r.value = dps === null ? null : 0;
      r.display = dps === null ? '—' : '0.0%';
      if (dps !== null) r.substituted = `${money(0)} ÷ ${money(price)} = 0.0%`;
      setVerdict(r, 'info', dps === null
        ? 'No escribiste dividendo. Si la empresa no paga, es normal en empresas que crecen: reinvierten sus utilidades. Es un dato informativo y no cuenta para el puntaje.'
        : 'No paga dividendo: reinvierte sus utilidades, algo normal en empresas que crecen (solo ganas si sube el precio). Es un dato informativo y no cuenta para el puntaje.');
    } else {
      r.value = dps / price;
      r.display = pct(r.value);
      r.substituted = `${money(dps)} ÷ ${money(price)} = ${r.display}`;
      if (r.value < 0.02) setVerdict(r, 'regular', 'Dividendo bajo (menos de 2%): la empresa reparte poco de su precio.');
      else if (r.value <= 0.06) setVerdict(r, 'bueno', 'Buen dividendo (de 2% a 6%): te da un ingreso constante además de lo que gane el precio.');
      else if (r.value <= 0.10) setVerdict(r, 'regular', 'Dividendo alto. Revisa que su utilidad alcance para pagarlo; a veces sube solo porque el precio cayó.');
      else setVerdict(r, 'malo', 'Dividendo demasiado alto (más de 10%): suele ser señal de que el precio se desplomó o de un pago que no se va a repetir.');
      if (eps && eps > 0 && dps > 0) {
        const payout = dps / eps;
        r.extra = `Reparte ${pct(payout)} de su utilidad por acción como dividendo${payout > 1 ? ': paga más de lo que gana y no puede sostenerlo mucho tiempo' : ''}.`;
        if (payout > 1 && r.verdict === 'bueno') setVerdict(r, 'regular', `${r.explanation} Pero reparte más de lo que gana.`);
      }
    }
    out.push(r);
  }

  // 6–9. Márgenes
  const margins = [
    {
      id: 'gross', name: 'Margen bruto', key: 'grossProfit', field: 'la utilidad bruta', formula: 'Utilidad bruta ÷ Ingresos',
      what: 'De cada peso que vende, cuánto le queda después de pagar lo que le cuesta producir o comprar lo que vende.',
      cuts: [0.20, 0.40],
      texts: {
        neg: 'Vende por debajo de lo que le cuesta: pierde dinero en cada venta.',
        low: 'Margen bruto bajo (menos de 20%): gana poco por producto, como los supermercados o distribuidoras. Depende de vender mucho volumen.',
        mid: 'Margen bruto aceptable (de 20% a 40%).',
        high: 'Margen bruto alto (más de 40%): puede poner buenos precios o tiene costos bajos. Es una ventaja frente a la competencia.',
      },
    },
    {
      id: 'operating', name: 'Margen operativo', key: 'operatingIncome', field: 'la utilidad de operación', formula: 'Utilidad de operación ÷ Ingresos',
      what: 'De cada peso que vende, cuánto le queda después de pagar también sueldos, renta, publicidad y los demás gastos de operar el negocio.',
      cuts: [0.05, 0.15],
      texts: {
        neg: 'Su operación pierde dinero: los gastos son mayores que lo que le deja vender.',
        low: 'Margen operativo bajo (menos de 5%): queda muy poco después de los gastos. Cualquier alza de costos la afecta.',
        mid: 'Margen operativo aceptable (de 5% a 15%).',
        high: 'Margen operativo alto (más de 15%): su negocio principal es muy rentable y eficiente.',
      },
    },
    {
      id: 'pretax', name: 'Margen antes de impuestos', key: 'pretaxIncome', field: 'la utilidad antes de impuestos', formula: 'Utilidad antes de impuestos ÷ Ingresos',
      what: 'Lo que le queda de cada peso vendido después de la operación y del costo de su deuda (intereses y tipo de cambio), antes de pagar impuestos.',
      cuts: [0.05, 0.12],
      texts: {
        neg: 'Antes de impuestos ya pierde dinero: los intereses o el tipo de cambio se comen la utilidad de la operación.',
        low: 'Margen antes de impuestos bajo (menos de 5%).',
        mid: 'Margen antes de impuestos aceptable (de 5% a 12%).',
        high: 'Margen antes de impuestos alto (más de 12%): los intereses de su deuda no le pesan.',
      },
    },
    {
      id: 'net', name: 'Margen neto', key: 'netIncome', field: 'la utilidad neta', formula: 'Utilidad neta ÷ Ingresos',
      what: 'De cada peso que vende, cuánto es ganancia final para los dueños después de pagar todo: costos, gastos, intereses e impuestos.',
      cuts: [0.05, 0.10],
      texts: {
        neg: 'Perdió dinero en el año.',
        low: 'Margen neto bajo (menos de 5%): gana poco por cada peso que vende.',
        mid: 'Margen neto aceptable (de 5% a 10%).',
        high: 'Margen neto alto (más de 10%): de cada $100 que vende, le quedan más de $10 de ganancia.',
      },
    },
  ];
  for (const mg of margins) {
    const r = { id: mg.id, group: 'margenes', name: mg.name, formula: mg.formula, what: mg.what };
    const v = d[mg.key];
    const problem = mg.key === 'netIncome' || !rev ? null : intermediateProblem(mg.key, v, rev, d.netIncome);
    if (!rev || !finite(v)) {
      Object.assign(r, na(!rev ? 'Faltan los ingresos.' : `Falta ${mg.field}.`));
    } else if (problem) {
      // Dato imposible (p. ej. un % leído como monto): no se califica ni cuenta para el puntaje
      r.value = null;
      r.display = 'Revisar';
      r.substituted = `${money(v)} ÷ ${money(rev)}`;
      const why = problem === 'mayor'
        ? `es mayor que los ingresos (${money(rev)})`
        : `no cuadra con los ingresos (${money(rev)}) y la utilidad neta (${money(d.netIncome)})`;
      setVerdict(r, 'revisar', `${mg.field[0].toUpperCase()}${mg.field.slice(1)} (${money(v)}) ${why}: seguramente se leyó mal del PDF, por ejemplo un porcentaje en lugar de un monto. Corrígela en “Datos extraídos del PDF”. Mientras, esta razón no cuenta para el puntaje.`);
    } else {
      r.value = v / rev;
      r.display = pct(r.value);
      r.substituted = `${money(v)} ÷ ${money(rev)} = ${r.display}`;
      if (r.value < 0) setVerdict(r, 'malo', mg.texts.neg);
      else if (r.value < mg.cuts[0]) setVerdict(r, 'malo', mg.texts.low);
      else if (r.value < mg.cuts[1]) setVerdict(r, 'regular', mg.texts.mid);
      else setVerdict(r, 'bueno', mg.texts.high);
    }
    out.push(r);
  }

  return out;
}

/** Conclusión general a partir de los veredictos. */
export function summarizeVerdicts(ratios) {
  // Solo bueno/regular/malo cuentan para el puntaje; sin dato, informativo y "revisar" no.
  const counts = { bueno: 0, regular: 0, malo: 0, na: 0, info: 0, revisar: 0 };
  ratios.forEach((r) => { counts[r.verdict] = (counts[r.verdict] || 0) + 1; });
  const rated = counts.bueno + counts.regular + counts.malo;
  const score = rated ? (counts.bueno * 2 + counts.regular) / (rated * 2) : null;
  let overall;
  let text;
  if (score === null) {
    overall = 'na';
    text = 'Completa los datos para obtener una conclusión.';
  } else if (score >= 0.7) {
    overall = 'bueno';
    text = 'En general la empresa sale bien: la mayoría de sus razones están en rangos sanos.';
  } else if (score >= 0.45) {
    overall = 'regular';
    text = 'Resultado mixto: tiene puntos fuertes, pero también focos de atención. Revisa las razones en rojo antes de invertir.';
  } else {
    overall = 'malo';
    text = 'La mayoría de sus razones salen mal: es una empresa de riesgo o se ve cara para lo que gana.';
  }
  return { counts, rated, score, overall, text };
}

/** Lo que escribe el usuario a número: acepta "1,234.5", "(12)", "-3" y vacío (= null). */
export function parseUserNumber(raw) {
  const s = String(raw ?? '').trim().replace(/\s/g, '');
  if (!s) return null;
  return parseAmount(s);
}
