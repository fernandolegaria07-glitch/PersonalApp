/**
 * Correcciones del Análisis financiero:
 * - nunca tomar un porcentaje como monto (tabla "as a percentage of revenue" del 10-K de NVIDIA),
 * - validar que las utilidades cuadren con los ingresos ("Revisar dato" que no cuenta al puntaje),
 * - P/VL con contexto de ROE, dividendo 0 como informativo y nota de desfase en el P/U.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  splitLine, extractFinancialData, computeRatios, summarizeVerdicts, intermediateProblem,
  findPeriodDates, periodLagMonths,
} from '../js/financial-analysis.js';
import { evaluateForm, normalizeAnalyses, upsertAnalysis, compareAnalyses } from '../js/financial-history.js';

const byId = (list) => Object.fromEntries(list.map((r) => [r.id, r]));

// Renglones reales del 10-K de NVIDIA (año fiscal 2026), tal como los lee pdf.js
const NVDA_PERCENT_PAGE = { num: 40, lines: [
  'Table of Contents',
  'The following table sets forth, for the periods indicated, certain items in our Consolidated Statements of Income expressed as a percentage',
  'of revenue.',
  'Year Ended',
  'Jan 25, 2026 Jan 26, 2025',
  'Revenue 100.0 % 100.0 %',
  'Cost of revenue 28.9 25.0',
  'Gross profit 71.1 75.0',
  'Operating expenses',
  'Research and development 8.6 9.9',
  'Total operating expenses 10.7 12.6',
  'Operating income 60.4 62.4',
  'Interest expense (0.1) (0.2)',
  'Income before income tax 65.5 64.4',
  'Income tax expense 9.9 8.6',
  'Net income 55.6 % 55.8 %',
  'Reportable Segments',
  'Revenue by Reportable Segments',
  '($ in millions)',
  'Compute & Networking $ 193,479 $ 116,193 $ 77,286 67 %',
  'Total $ 215,938 $ 130,497 $ 85,441 65 %',
] };
const NVDA_INCOME_PAGE = { num: 51, lines: [
  'NVIDIA Corporation and Subsidiaries',
  'Consolidated Statements of Income',
  '(In millions, except per share data)',
  'Year Ended',
  'Jan 25, 2026 Jan 26, 2025 Jan 28, 2024',
  'Revenue $ 215,938 $ 130,497 $ 60,922',
  'Cost of revenue 62,475 32,639 16,621',
  'Gross profit 153,463 97,858 44,301',
  'Operating income 130,387 81,453 32,972',
  'Income before income tax 141,450 84,026 33,818',
  'Income tax expense 21,383 11,146 4,058',
  'Net income $ 120,067 $ 72,880 $ 29,760',
  'Net income per share:',
  'Basic $ 4.93 $ 2.97 $ 1.21',
  'Diluted $ 4.90 $ 2.94 $ 1.19',
] };

test('el % de las cifras se detecta; el % del concepto no', () => {
  assert.equal(splitLine('Revenue 100.0 % 100.0 %').percent, true);
  assert.equal(splitLine('Net income 55.6 % 55.8 %').percent, true);
  assert.equal(splitLine('Margen bruto 71.1% 75.0%').percent, true);
  assert.equal(splitLine('Compute & Networking $ 193,479 $ 116,193 $ 77,286 67 %').percent, true);
  assert.equal(splitLine('Gross profit 153,463 97,858 44,301').percent, false);
  assert.equal(splitLine('1.55% Senior notes due 2028 999 998').percent, false);
});

test('NVIDIA: la tabla de porcentajes no se confunde con el estado de resultados', () => {
  // La tabla de % va ANTES en el PDF y antes ganaba: 71.1, 60.4 y 65.5 "millones"
  const d = extractFinancialData([NVDA_PERCENT_PAGE, NVDA_INCOME_PAGE]);
  assert.equal(d.unit, 1e6);
  assert.equal(d.fields.revenue.value, 215938e6);
  assert.equal(d.fields.grossProfit.value, 153463e6);
  assert.equal(d.fields.grossProfit.page, 51);
  assert.equal(d.fields.operatingIncome.value, 130387e6);
  assert.equal(d.fields.pretaxIncome.value, 141450e6);
  assert.equal(d.fields.netIncome.value, 120067e6);
  assert.equal(d.fields.eps.value, 4.93); // básica, no diluida
  assert.equal(d.periodEnd, '2026-01-25');
  const r = byId(computeRatios(Object.fromEntries(Object.entries(d.fields).map(([k, f]) => [k, f?.value])), {}));
  assert.equal(r.gross.display, '71.1%');
  assert.equal(r.operating.display, '60.4%');
  assert.equal(r.pretax.display, '65.5%');
  assert.equal(r.net.display, '55.6%');
});

test('tabla de % sin título: la abre un renglón de ingresos igual a 100', () => {
  const pctPage = { num: 3, lines: [
    'Estado de resultados', 'Porcentajes', '2025 2024',
    'Ventas netas 100.0 100.0', 'Utilidad bruta 24.4 24.3', 'Utilidad de operación 7.8 8.1', 'Utilidad neta 5.0 5.7',
  ] };
  const real = { num: 5, lines: [
    'Estado consolidado de resultados', '(Miles de pesos)', '2025 2024',
    'Ventas netas 1,004,494,234 951,642,597', 'Utilidad bruta 245,197,895 231,473,218',
    'Utilidad de operación 78,493,750 77,358,988', 'Utilidad neta 49,890,741 53,827,384',
  ] };
  const d = extractFinancialData([pctPage, real]);
  assert.equal(d.fields.grossProfit.value, 245197895e3);
  assert.equal(d.fields.operatingIncome.value, 78493750e3);
});

test('si solo hay un dato imposible se descarta y la utilidad bruta sale de ingresos − costo', () => {
  const d = extractFinancialData([{ num: 1, lines: [
    'Consolidated Statements of Income', '(In millions)', '2025 2024',
    'Total net sales 400,000 390,000', 'Cost of sales 220,000 215,000',
    'Gross profit 45.0 44.9', // un % que se coló como si fuera monto
    'Operating income 1.2 1.1',
    'Net income 100,000 93,000',
  ] }]);
  assert.equal(d.fields.grossProfit.value, 180000e6);
  assert.equal(d.fields.grossProfit.derived, true);
  assert.equal(d.fields.operatingIncome, null);
  assert.ok(d.warnings.some((w) => /Descarté “Utilidad de operación” = 1.2/.test(w)));
  assert.ok(!d.warnings.some((w) => /Descarté “Utilidad bruta”/.test(w)), 'la bruta sí se pudo calcular');
});

test('cada tabla con su escala: resultados en millones y balance en miles', () => {
  const d = extractFinancialData([
    { num: 1, lines: ['Consolidated Statements of Income', '(In millions)', '2025 2024', 'Revenue 1,000 900', 'Net income 100 90'] },
    { num: 2, lines: ['Consolidated Balance Sheets', '(In thousands)', '2025 2024', "Total shareholders' equity 500,000 450,000"] },
  ]);
  assert.equal(d.fields.revenue.value, 1000e6);
  assert.equal(d.fields.equity.value, 500e6);
});

test('validación de magnitudes', () => {
  const rev = 215938e6;
  const net = 120067e6;
  assert.equal(intermediateProblem('grossProfit', 71.1e6, rev, net), 'escala');
  assert.equal(intermediateProblem('grossProfit', 153463e6, rev, net), null);
  assert.equal(intermediateProblem('grossProfit', rev * 1.5, rev, net), 'mayor');
  assert.equal(intermediateProblem('operatingIncome', 10e9, rev, net), 'menor');
  assert.equal(intermediateProblem('pretaxIncome', 141450e6, rev, net), null);
  // Empresa con pérdidas o margen operativo chico pero real: no se marca
  assert.equal(intermediateProblem('operatingIncome', 2e6, 1000e6, -50e6), null);
  assert.equal(intermediateProblem('operatingIncome', 3e6, 1000e6, 2e6), null);
});

test('dato imposible: "Revisar dato", sin 0.0% y sin bajar el puntaje', () => {
  const d = {
    revenue: 215938e6, grossProfit: 71.1e6, operatingIncome: 60.4e6, pretaxIncome: 65.5e6,
    netIncome: 120067e6, equity: 157293e6, debt: 11040e6, sharesOutstanding: 24359e6,
  };
  const m = { price: 180, dividendPerShare: 0.04 };
  const r = byId(computeRatios(d, m));
  for (const id of ['gross', 'operating', 'pretax']) {
    assert.equal(r[id].verdict, 'revisar', id);
    assert.equal(r[id].display, 'Revisar');
    assert.equal(r[id].value, null);
    assert.match(r[id].explanation, /porcentaje/);
  }
  assert.equal(r.net.display, '55.6%');
  const sum = summarizeVerdicts(Object.values(r));
  assert.equal(sum.counts.revisar, 3);
  assert.equal(sum.rated, 6, 'solo cuentan P/U, P/VL, deuda, ROE, dividendo y margen neto');
  // Antes salía "Malo 44/100" por los tres 0.0%; ahora los márgenes dudosos no restan
  assert.ok(sum.score > 0.44);
  const fixed = summarizeVerdicts(computeRatios({ ...d, grossProfit: 153463e6, operatingIncome: 130387e6, pretaxIncome: 141450e6 }, m));
  assert.ok(fixed.score >= 0.7, `NVIDIA bien leída sale bien: ${fixed.score}`);
});

test('P/VL alto con ROE sobresaliente y poca deuda: regular, no malo', () => {
  const nvda = byId(computeRatios(
    { revenue: 215938e6, netIncome: 120067e6, equity: 157293e6, debt: 11040e6, sharesOutstanding: 24359e6 },
    { price: 180 },
  ));
  assert.ok(nvda.pbv.value > 20);
  assert.equal(nvda.pbv.verdict, 'regular');
  assert.match(nvda.pbv.explanation, /pocos activos físicos/);
  assert.match(nvda.pbv.explanation, /sector/);
  // Mismo P/VL pero con mucha deuda o ROE normal: sigue siendo malo
  const debt = byId(computeRatios({ netIncome: 120067e6, equity: 157293e6, debt: 200000e6, sharesOutstanding: 24359e6 }, { price: 180 }));
  assert.equal(debt.pbv.verdict, 'malo');
  const lowRoe = byId(computeRatios({ netIncome: 20000e6, equity: 157293e6, debt: 0, sharesOutstanding: 24359e6 }, { price: 180 }));
  assert.equal(lowRoe.pbv.verdict, 'malo');
});

test('dividendo 0 o vacío: informativo y fuera del puntaje', () => {
  const base = { revenue: 1000, grossProfit: 450, operatingIncome: 200, pretaxIncome: 150, netIncome: 120, equity: 600, debt: 240, sharesOutstanding: 100 };
  const zero = computeRatios(base, { price: 18, dividendPerShare: 0 });
  const empty = computeRatios(base, { price: 18 });
  assert.equal(byId(zero).dy.verdict, 'info');
  assert.equal(byId(zero).dy.display, '0.0%');
  assert.equal(byId(empty).dy.verdict, 'info');
  assert.match(byId(empty).dy.explanation, /no cuenta para el puntaje/);
  const s0 = summarizeVerdicts(zero);
  assert.equal(s0.counts.info, 1);
  assert.equal(s0.rated, 8);
  assert.equal(s0.score, 1, 'las otras 8 son buenas: el dividendo 0 no baja el puntaje');
});

test('fechas de cierre y desfase del P/U', () => {
  assert.deepEqual(findPeriodDates('jan 25, 2026 jan 26, 2025'), ['2026-01-25', '2025-01-26']);
  assert.deepEqual(findPeriodDates('al 31 de diciembre de 2025 y 2024'), ['2025-12-31']);
  assert.deepEqual(findPeriodDates('september 27, 2025'), ['2025-09-27']);
  assert.equal(periodLagMonths('2026-01-25', new Date(2026, 11, 21).getTime()), 10);
  assert.equal(periodLagMonths('2025-12-31', new Date(2026, 2, 1).getTime()), 2);
  assert.equal(periodLagMonths('', Date.now()), null);

  const d = { netIncome: 120067e6, sharesOutstanding: 24359e6 };
  const late = byId(computeRatios(d, { price: 180, periodEnd: '2026-01-25', priceDate: new Date(2026, 11, 21).getTime() }));
  assert.match(late.pe.note, /pasaron 10 meses/);
  assert.match(late.pe.note, /TTM/);
  const soon = byId(computeRatios(d, { price: 180, periodEnd: '2026-01-25', priceDate: new Date(2026, 2, 10).getTime() }));
  assert.equal(soon.pe.note, undefined);
  const years = byId(computeRatios(d, { price: 180, periodEnd: '2024-12-31', priceDate: new Date(2026, 1, 15).getTime() }));
  assert.match(years.pe.note, /pasaron un año y 1 mes\./);
});

test('el historial guarda el cierre del ejercicio y la comparación lo usa', () => {
  const form = {
    company: 'NVIDIA', ticker: 'NVDA', price: '180', priceCurrency: 'USD', dividend: '0.04', unit: '1000000', currency: 'USD',
    revenue: '215,938', grossProfit: '71.1', operatingIncome: '130,387', pretaxIncome: '141,450', netIncome: '120,067',
    equity: '157,293', debt: '11,040', sharesOutstanding: '24,359', eps: '4.93',
  };
  const priceAt = new Date(2026, 11, 21).getTime();
  const { list, item } = upsertAnalysis([], { fileName: 'nvda.pdf', year: 2026, periodEnd: '2026-01-25', form, priceAt });
  assert.equal(item.periodEnd, '2026-01-25');
  assert.equal(normalizeAnalyses(JSON.parse(JSON.stringify(list)))[0].periodEnd, '2026-01-25');
  assert.equal(normalizeAnalyses([{ ...item, periodEnd: '25/01/2026' }])[0].periodEnd, '');

  const ev = byId(evaluateForm(form, 17, { periodEnd: item.periodEnd, priceAt }).ratios);
  assert.match(ev.pe.note, /TTM/);
  assert.equal(ev.gross.verdict, 'revisar');

  const other = upsertAnalysis(list, { fileName: 'b.pdf', year: 2025, form: { ...form, company: 'Otra', grossProfit: '100,000' }, priceAt }).list;
  const cmp = compareAnalyses(other, 17);
  const gross = cmp.rows.find((r) => r.id === 'gross');
  const nvdaIdx = cmp.columns.findIndex((c) => c.title === 'NVIDIA');
  assert.equal(gross.cells[nvdaIdx].verdict, 'revisar');
  assert.equal(gross.cells[nvdaIdx].best, false, 'un dato por revisar nunca gana la ★');
  assert.ok(cmp.insights.some((t) => /NVIDIA tiene datos por revisar/.test(t)));
});
