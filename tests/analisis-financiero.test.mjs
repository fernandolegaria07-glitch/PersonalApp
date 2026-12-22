import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  parseAmount, splitLine, extractFinancialData, computeRatios, summarizeVerdicts, resolveShares, parseUserNumber,
} from '../js/financial-analysis.js';
import { formToInputs, buildForm } from '../js/views-analysis.js';
import { extractPdfText, groupItemsIntoLines } from '../js/pdf-text.js';

const byId = (list) => Object.fromEntries(list.map((r) => [r.id, r]));

test('números de estados financieros', () => {
  assert.equal(parseAmount('1,234,567'), 1234567);
  assert.equal(parseAmount('(1,234)'), -1234);
  assert.equal(parseAmount('$(1,234)'), -1234);
  assert.equal(parseAmount('-56'), -56);
  assert.equal(parseAmount('6.11'), 6.11);
  assert.equal(parseAmount('1.234.567'), 1234567);
  assert.equal(parseAmount('1.234,56'), 1234.56);
  assert.equal(parseAmount('—'), 0);
  assert.equal(parseAmount('12%'), null);
  assert.equal(parseAmount('Ventas'), null);
  assert.equal(parseUserNumber(''), null);
  assert.equal(parseUserNumber(' 950,000 '), 950000);
});

test('renglón: concepto, columna de nota y signos de pesos', () => {
  assert.deepEqual(splitLine('Ventas netas 20 950,000 875,000'), { label: 'Ventas netas', values: [950000, 875000], percent: false });
  assert.deepEqual(splitLine('Net income $ 108,700 $ 89,569'), { label: 'Net income', values: [108700, 89569], percent: false });
  assert.deepEqual(splitLine('Costo de ventas ( 722,000 ) (665,000)'), { label: 'Costo de ventas', values: [-722000, -665000], percent: false });
  assert.deepEqual(splitLine('Utilidad por acción básica (pesos) 2.73 2.51'), { label: 'Utilidad por acción básica (pesos)', values: [2.73, 2.51], percent: false });
});

test('columnas de viejo a nuevo: toma la del año más reciente', () => {
  const pages = [{ num: 1, lines: [
    'Estado consolidado de resultados', '(Millones de pesos)', '2023 2024 2025',
    'Ventas netas 800 900 1,000', 'Utilidad neta 80 90 100',
  ] }];
  const d = extractFinancialData(pages);
  assert.equal(d.fields.revenue.value, 1000e6);
  assert.equal(d.fields.netIncome.value, 100e6);
  assert.equal(d.year, 2025);
});

test('el texto del informe de gestión no gana sobre el estado de resultados', () => {
  const pages = [
    { num: 1, lines: ['Informe anual', 'Ventas netas 123 en la región norte'] },
    { num: 2, lines: ['Estados consolidados de resultados', '(Miles de pesos)', '2025 2024', 'Ventas netas 5,000 4,000'] },
  ];
  assert.equal(extractFinancialData(pages).fields.revenue.value, 5000e3);
});

test('acciones en miles: se ajustan con la UPA', () => {
  // 108,700 M / 7.30 = 14,890 M acciones; el reporte dice 14,890,000 (miles)
  assert.equal(resolveShares(14890000, 108700e6, 7.3, 1e6), 14890e6);
  assert.equal(resolveShares(17436, 47600e6, 2.73, 1e6), 17436e6);
});

test('PDF en español (BMV): todas las cifras, controladora y deuda con arrendamientos', async () => {
  const res = await extractPdfText(new Uint8Array(readFileSync(new URL('./fixtures/estado-financiero-es.pdf', import.meta.url))));
  const d = extractFinancialData(res.pages);
  const f = d.fields;
  assert.equal(d.unit, 1e6);
  assert.equal(d.currency, 'MXN');
  assert.equal(f.revenue.value, 950000e6);
  assert.equal(f.grossProfit.value, 228000e6);
  assert.equal(f.operatingIncome.value, 76000e6);
  assert.equal(f.pretaxIncome.value, 70000e6);
  assert.equal(f.netIncome.value, 47600e6);
  assert.equal(f.netIncome.isParent, true);
  assert.equal(f.equity.value, 340000e6);
  // 12,500 + 5,000 + 7,300 + 60,000 + 40,200 (sin proveedores ni impuestos)
  assert.equal(f.debt.value, 125000e6);
  assert.equal(f.debt.items.length, 5);
  assert.equal(f.eps.value, 2.73);
  assert.equal(f.sharesOutstanding.value, 17436e6);
  assert.deepEqual(d.warnings, []);
});

test('PDF en inglés (10-K): dólares, gross margin, term debt y acciones en miles', async () => {
  const res = await extractPdfText(new Uint8Array(readFileSync(new URL('./fixtures/financial-statements-en.pdf', import.meta.url))));
  const d = extractFinancialData(res.pages);
  const f = d.fields;
  assert.equal(d.currency, 'USD');
  assert.equal(d.language, 'en');
  assert.equal(f.revenue.value, 410000e6);
  assert.equal(f.grossProfit.value, 190000e6);
  assert.equal(f.operatingIncome.value, 128000e6);
  assert.equal(f.pretaxIncome.value, 127700e6);
  assert.equal(f.netIncome.value, 108700e6);
  assert.equal(f.equity.value, 70000e6);
  assert.equal(f.debt.value, 101000e6); // commercial paper + term debt corto + largo
  assert.equal(f.eps.value, 7.3);
  assert.equal(f.sharesOutstanding.value, 14890e6);
});

test('las 9 razones con sus fórmulas y veredictos', () => {
  const r = byId(computeRatios({
    revenue: 1000, grossProfit: 450, operatingIncome: 200, pretaxIncome: 150, netIncome: 120,
    equity: 600, debt: 240, sharesOutstanding: 100,
  }, { price: 18, dividendPerShare: 0.54 }));
  assert.equal(Object.keys(r).length, 9);
  assert.equal(r.pe.display, '15.00x'); // 18 / (120/100)
  assert.equal(r.pe.verdict, 'bueno');
  assert.equal(r.pbv.display, '3.00x'); // 18 / (600/100)
  assert.equal(r.de.display, '0.40x');
  assert.equal(r.de.verdict, 'bueno');
  assert.equal(r.roe.display, '20.0%');
  assert.equal(r.roe.verdict, 'bueno');
  assert.equal(r.dy.display, '3.0%');
  assert.equal(r.dy.verdict, 'bueno');
  assert.equal(r.gross.display, '45.0%');
  assert.equal(r.operating.display, '20.0%');
  assert.equal(r.pretax.display, '15.0%');
  assert.equal(r.net.display, '12.0%');
  for (const x of Object.values(r)) {
    assert.ok(x.what && x.formula && x.explanation, x.id);
  }
  assert.equal(summarizeVerdicts(Object.values(r)).overall, 'bueno');
});

test('casos malos: pérdidas, capital negativo, mucha deuda, dividendo mayor a la utilidad', () => {
  const loss = byId(computeRatios({ revenue: 1000, netIncome: -50, equity: 500, debt: 1500, sharesOutstanding: 100 }, { price: 10 }));
  assert.equal(loss.pe.display, 'Negativo');
  assert.equal(loss.pe.verdict, 'malo');
  assert.equal(loss.net.verdict, 'malo');
  assert.equal(loss.de.verdict, 'malo'); // 3x
  assert.equal(loss.dy.verdict, 'info'); // sin dividendo capturado: informativo, no resta
  const neg = byId(computeRatios({ revenue: 1000, netIncome: 100, equity: -200, debt: 300, sharesOutstanding: 100 }, { price: 10 }));
  assert.equal(neg.roe.display, 'No aplica');
  assert.equal(neg.pbv.display, 'Negativo');
  assert.equal(neg.de.verdict, 'malo');
  const payout = byId(computeRatios({ netIncome: 100, sharesOutstanding: 100 }, { price: 25, dividendPerShare: 1.25 }));
  assert.match(payout.dy.extra, /más de lo que gana/);
  assert.equal(payout.dy.verdict, 'regular');
});

test('sin datos: cada razón dice qué falta y la conclusión pide completarlos', () => {
  const r = computeRatios({}, {});
  assert.ok(r.every((x) => x.verdict === 'na' && /Falta/.test(x.explanation)));
  assert.equal(summarizeVerdicts(r).overall, 'na');
});

test('formulario: unidades, acciones en millones y precio en otra moneda', () => {
  const form = buildForm({
    unit: 1e6, currency: 'MXN',
    fields: { revenue: { value: 950000e6 }, netIncome: { value: 47600e6 }, sharesOutstanding: { value: 17436e6 }, eps: { value: 2.73 } },
  });
  assert.equal(form.revenue, '950,000');
  assert.equal(form.sharesOutstanding, '17,436');
  form.price = '3'; form.priceCurrency = 'USD'; form.dividend = '0.1';
  const { d, m, fxNote } = formToInputs(form, 18);
  assert.equal(d.revenue, 950000e6);
  assert.equal(d.sharesOutstanding, 17436e6);
  assert.equal(m.price, 54); // 3 USD × 18
  assert.ok(Math.abs(m.dividendPerShare - 1.8) < 1e-9);
  assert.match(fxNote, /convertí/);
  const noFx = formToInputs(form, 0);
  assert.equal(noFx.m.price, null);
});

test('pdf.js: pedazos del mismo renglón se juntan en orden', () => {
  const items = [
    { str: '875,000', transform: [1, 0, 0, 10, 400, 500], width: 40, height: 10 },
    { str: 'Ventas netas', transform: [1, 0, 0, 10, 50, 500.6], width: 60, height: 10 },
    { str: '950,000', transform: [1, 0, 0, 10, 300, 500], width: 40, height: 10 },
    { str: 'Costo de ventas', transform: [1, 0, 0, 10, 50, 485], width: 70, height: 10 },
  ];
  assert.deepEqual(groupItemsIntoLines(items), ['Ventas netas 950,000 875,000', 'Costo de ventas']);
});

test('reportes reales: "Suma capital contable", concepto en dos renglones y menú pegado a las cifras', () => {
  const pages = [
    { num: 1, lines: [
      'Estados consolidados de resultados integrales', '(Miles de pesos)', '2025 2024',
      'Utilidad de operación 78,493,750 77,358,988 Estados Financieros',
      'Utilidad neta consolidada $ 49,890,741 $ 53,827,384 Informe de Verificación',
    ] },
    { num: 2, lines: [
      'Estados consolidados de situación financiera', '(Miles de pesos)', '2025 2024',
      'Pasivos por arrendamiento a corto plazo 5,186,942 4,735,116',
      'Pasivos por arrendamiento y otros pasivos a largo plazo',
      '(Nota 15) 83,988,302 84,844,691',
      'Suma capital contable 235,580,061 232,875,469',
      'Suma pasivos y capital contable $ 495,273,263 $ 493,893,065',
    ] },
  ];
  const f = extractFinancialData(pages).fields;
  assert.equal(f.operatingIncome.value, 78493750e3);
  assert.equal(f.netIncome.value, 49890741e3);
  assert.equal(f.equity.value, 235580061e3);
  assert.equal(f.debt.value, (5186942 + 83988302) * 1e3);
});

test('pdf.js: dos tablas lado a lado se separan en renglones distintos', () => {
  const items = [
    { str: 'Inventarios', transform: [1, 0, 0, 9, 40, 600], width: 50, height: 9 },
    { str: '107,450,921', transform: [1, 0, 0, 9, 200, 600], width: 45, height: 9 },
    { str: 'Suma pasivos', transform: [1, 0, 0, 9, 300, 600], width: 55, height: 9 },
    { str: '259,693,202', transform: [1, 0, 0, 9, 480, 600], width: 45, height: 9 },
  ];
  assert.deepEqual(groupItemsIntoLines(items), ['Inventarios 107,450,921', 'Suma pasivos 259,693,202']);
});

test('la moneda de un 10-K en inglés es USD aunque diga "relationships."', () => {
  const d = extractFinancialData([{ num: 1, lines: ['CONSOLIDATED BALANCE SHEETS', '(In millions) relationships.', 'September 27, 2025 September 28, 2024', 'Total shareholders’ equity 73,733 56,950'] }]);
  assert.equal(d.currency, 'USD');
  assert.equal(d.fields.equity.value, 73733e6);
});
