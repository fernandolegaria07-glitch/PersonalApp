/**
 * Historial del Análisis financiero: guardar, actualizar, borrar, comparar
 * y que sobreviva a SQLite y a los respaldos (sin el PDF).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';
import {
  normalizeAnalyses, upsertAnalysis, removeAnalyses, sortAnalyses, compareAnalyses, analysisTitle, evaluateForm,
} from '../js/financial-history.js';
import { sanitizeState, getInitialState, buildBackupPayload, parseBackupJSON } from '../js/storage.js';
import { ensureSQLiteSchema, writeStateToDatabase, readStateFromDatabase } from '../js/sqlite-db.js';

const vendorFile = fileURLToPath(new URL('../vendor/sql-wasm.js', import.meta.url));
const sqlModule = { exports: {} };
// eslint-disable-next-line no-new-func
new Function('module', 'exports', 'require', '__dirname', '__filename', readFileSync(vendorFile, 'utf8'))(
  sqlModule, sqlModule.exports, createRequire(import.meta.url), dirname(vendorFile), vendorFile
);
const SQL = await sqlModule.exports({ locateFile: (f) => `${dirname(vendorFile)}/${f}` });

function form(over = {}) {
  return {
    company: 'Empresa A', ticker: 'AAA.MX', price: '18', priceCurrency: 'MXN', dividend: '0.54', unit: '1000000', currency: 'MXN',
    revenue: '1,000', grossProfit: '450', operatingIncome: '200', pretaxIncome: '150', netIncome: '120',
    equity: '600', debt: '240', sharesOutstanding: '100', eps: '',
    ...over,
  };
}

test('guardar, actualizar y borrar', () => {
  let { list, item } = upsertAnalysis([], { fileName: 'a.pdf', year: 2025, form: form(), priceAt: 1000 }, 5000);
  assert.equal(list.length, 1);
  assert.equal(item.savedAt, 5000);
  assert.equal(analysisTitle(item), 'Empresa A');
  // Actualizar el mismo: no se duplica y conserva la fecha en que se guardó
  ({ list } = upsertAnalysis(list, { id: item.id, form: form({ price: '20' }), priceAt: 9000 }, 9000));
  assert.equal(list.length, 1);
  assert.equal(list[0].form.price, '20');
  assert.equal(list[0].savedAt, 5000);
  assert.equal(list[0].updatedAt, 9000);
  assert.equal(list[0].fileName, 'a.pdf');
  // Otro más y borrar varios
  const b = upsertAnalysis(list, { fileName: 'b.pdf', form: form({ company: '' , ticker: 'bbb' }) }, 7000);
  assert.equal(analysisTitle(b.item), 'BBB');
  assert.deepEqual(sortAnalyses(b.list).map((a) => a.form.ticker), ['AAA.MX', 'bbb']); // el más reciente primero
  assert.equal(removeAnalyses(b.list, [item.id, b.item.id]).length, 0);
});

test('datos dañados o de otra versión no truenan', () => {
  const out = normalizeAnalyses([null, 3, { id: 'x' }, { id: 'ok', form: { unit: '7', currency: 'EUR', revenue: 5 } }, { id: 'ok', form: {} }]);
  assert.equal(out.length, 2);
  assert.equal(out[0].form.unit, '1');
  assert.equal(out[0].form.currency, 'MXN');
  assert.equal(out[0].form.revenue, '5');
  assert.notEqual(out[1].id, 'ok'); // id repetido: se le da uno nuevo
  assert.deepEqual(normalizeAnalyses('basura'), []);
});

test('lo guardado da las mismas razones que en pantalla', () => {
  const { ratios, summary } = evaluateForm(form(), 18);
  const r = Object.fromEntries(ratios.map((x) => [x.id, x.display]));
  assert.equal(r.pe, '15.00x');
  assert.equal(r.roe, '20.0%');
  assert.equal(summary.overall, 'bueno');
});

test('comparar: marca la mejor de cada razón y arma el resumen', () => {
  const a = normalizeAnalyses([
    { id: 'a', year: 2025, form: form() }, // P/U 15, D/C 0.4, ROE 20%, neto 12%
    { id: 'b', year: 2025, form: form({ company: 'Empresa B', price: '40', debt: '60', netIncome: '60', eps: '' }) }, // P/U 66.7, D/C 0.1, ROE 10%
    { id: 'c', year: 2024, form: form({ company: 'Empresa C', netIncome: '-30', price: '10', dividend: '0' }) }, // pérdidas
  ]);
  const cmp = compareAnalyses(a, 18);
  assert.deepEqual(cmp.columns.map((c) => c.title), ['Empresa A', 'Empresa B', 'Empresa C']);
  const row = (id) => cmp.rows.find((r) => r.id === id);
  assert.deepEqual(row('pe').bestIndexes, [0]); // P/U más bajo y positivo; C (pérdidas) no compite
  assert.deepEqual(row('de').bestIndexes, [1]);
  assert.deepEqual(row('roe').bestIndexes, [0]);
  assert.deepEqual(row('net').bestIndexes, [0]);
  assert.equal(row('pe').cells[2].display, 'Negativo');
  assert.equal(row('pe').cells[0].best, true);
  assert.ok(cmp.insights.some((t) => /Empresa B es la menos endeudada/.test(t)));
  assert.ok(cmp.insights.some((t) => /Empresa B es la más cara/.test(t)));
  assert.ok(cmp.insights.some((t) => /Empresa C tuvo pérdidas/.test(t)));
  assert.ok(cmp.insights[0].startsWith('Mejor resultado general: Empresa A'));
});

test('empates y razones sin dato: nadie gana con uno solo', () => {
  const a = normalizeAnalyses([
    { id: 'a', form: form({ price: '' }) },
    { id: 'b', form: form({ company: 'B', price: '' }) },
  ]);
  const cmp = compareAnalyses(a, 18);
  assert.deepEqual(cmp.rows.find((r) => r.id === 'pe').bestIndexes, []); // sin precio en ninguna
  assert.deepEqual(cmp.rows.find((r) => r.id === 'net').bestIndexes, [0, 1]); // empate
});

test('el historial sobrevive a SQLite (cerrar y abrir la app)', () => {
  assert.deepEqual(getInitialState().financialAnalyses, []);
  const { list } = upsertAnalysis([], {
    fileName: 'walmex.pdf', year: 2025, form: form(), priceAt: 123,
    extraction: { fields: { revenue: { value: 1, label: 'Ventas netas', page: 11 }, debt: { label: 'Suma de 2 renglones', page: 12, items: [{ label: 'Pasivos por arrendamiento', raw: 5186942 }] } }, warnings: ['Revisa la UPA'] },
  }, 1000);
  const state = { ...getInitialState(), financialAnalyses: list };
  const db = new SQL.Database();
  ensureSQLiteSchema(db);
  writeStateToDatabase(db, state);
  const out = sanitizeState(readStateFromDatabase(db));
  db.close();
  assert.equal(out.financialAnalyses.length, 1);
  const a = out.financialAnalyses[0];
  assert.deepEqual(a.form, list[0].form);
  assert.equal(a.sources.revenue.page, 11);
  assert.equal(a.sources.debt.items[0].raw, 5186942);
  assert.deepEqual(a.warnings, ['Revisa la UPA']);
  assert.equal(a.priceAt, 123);
});

test('el historial viaja en el respaldo JSON', () => {
  const { list } = upsertAnalysis([], { fileName: 'x.pdf', form: form() }, 1000);
  const json = JSON.stringify(buildBackupPayload({ ...getInitialState(), financialAnalyses: list }));
  const restored = parseBackupJSON(json);
  const st = restored.state || restored.data || restored;
  assert.equal(sanitizeState(st).financialAnalyses[0].form.company, 'Empresa A');
});
