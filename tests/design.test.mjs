/**
 * Paso 4 (diseño): porcentajes que suman 100, puntos estimados en la gráfica y preferencia de modo simple.
 * node --test "tests/*.test.mjs"
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { percentagesSumming100, computePortfolioSummary, buildPortfolioChartSeries } from '../js/investments.js';
import { sanitizeState, getInitialState } from '../js/storage.js';
import { addDaysISO, getTodayISO } from '../js/accounting.js';

const sum = (a) => a.reduce((s, v) => s + v, 0);

test('tres partes iguales suman 100% (antes daban 99%)', () => {
  const p = percentagesSumming100([1, 1, 1]);
  assert.equal(sum(p), 100);
  assert.deepEqual([...p].sort(), [33, 33, 34]);
});

test('porcentajes: casos borde', () => {
  assert.deepEqual(percentagesSumming100([]), []);
  assert.deepEqual(percentagesSumming100([0, 0]), [0, 0]);
  assert.deepEqual(percentagesSumming100([5]), [100]);
  assert.equal(sum(percentagesSumming100([0.1, 0.2, 99.7, 3.3333, 7])), 100);
});

test('el peso de cada activo y la distribución por tipo suman 100', () => {
  const lots = ['A', 'B', 'C'].map((t, i) => ({ id: t, ticker: t, assetType: ['accion', 'etf', 'fibra'][i], currency: 'MXN', quantity: 1, buyPrice: 100, totalInvested: 100, date: '2026-01-01' }));
  const p = computePortfolioSummary(lots, {}, { usdMxn: 18 });
  assert.equal(sum(p.holdings.map((h) => h.weightPct)), 100);
  assert.equal(sum(p.allocationByType.map((a) => a.pct)), 100);
});

test('la gráfica marca como estimados los días sin precio de mercado', () => {
  const today = getTodayISO();
  const lots = [{ id: 'v', ticker: 'VOO', assetType: 'etf', currency: 'MXN', quantity: 1, buyPrice: 100, totalInvested: 100, date: addDaysISO(today, -20) }];
  const sinHistorial = buildPortfolioChartSeries(lots, { VOO: { price: 120, currency: 'MXN', source: 'live' } }, { usdMxn: 18 }, '1M', [], {});
  assert.equal(sinHistorial.hasEstimatedPoints, true);
  assert.ok(sinHistorial.points.some((pt) => pt.isEstimated));
  assert.equal(sinHistorial.points.find((pt) => pt.isToday).isEstimated, undefined); // hoy es precio real

  // Con cierres reales para cada día, nada es estimado
  const closes = {};
  for (let d = -40; d <= 0; d += 1) closes[addDaysISO(today, d)] = 100 + d;
  const conHistorial = buildPortfolioChartSeries(lots, {}, { usdMxn: 18 }, '1M', [], { VOO: { currency: 'MXN', closes } });
  assert.equal(conHistorial.hasEstimatedPoints, false);
});

test('la preferencia de modo simple se guarda y por defecto está apagada', () => {
  assert.equal(getInitialState().simpleMode, false);
  assert.equal(sanitizeState({ simpleMode: true }).simpleMode, true);
  assert.equal(sanitizeState({ simpleMode: 'si' }).simpleMode, false);
  assert.equal(sanitizeState({}).simpleMode, false);
});
