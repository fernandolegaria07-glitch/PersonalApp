/**
 * Predicción del gasto del mes.  node --test "tests/*.test.mjs"
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  daysInMonth,
  shiftMonth,
  exponentialSmoothing,
  getExpenseEntriesByMonth,
  getMonthlyHistory,
  forecastFromParts,
  backtestForecast,
  forecastMonthSpending,
} from '../js/spending-forecast.js';
import { DEFAULT_ACCOUNTS } from '../js/accounting.js';

let seq = 0;
const gasto = (date, amount, accountId = 'acc_comida', extra = {}) => ({
  id: `tx_${seq += 1}`,
  kind: 'gasto',
  date,
  concept: 'x',
  amount,
  primaryAccountId: accountId,
  debitAccountId: accountId,
  creditAccountId: 'acc_banco',
  ...extra,
});

/** Un mes "típico": `perDay` diario de comida del día 1 al último día (o hasta `upTo`). */
const month = (monthISO, perDay, upTo = daysInMonth(monthISO), accountId = 'acc_comida') =>
  Array.from({ length: upTo }, (_, i) => gasto(`${monthISO}-${String(i + 1).padStart(2, '0')}`, perDay, accountId));

const forecast = (txs, today, extra = {}) => forecastMonthSpending(txs, DEFAULT_ACCOUNTS, { today, ...extra });

test('fechas: días del mes y meses vecinos', () => {
  assert.equal(daysInMonth('2026-02'), 28);
  assert.equal(daysInMonth('2028-02'), 29);
  assert.equal(daysInMonth('2026-12'), 31);
  assert.equal(shiftMonth('2026-12', 1), '2027-01');
  assert.equal(shiftMonth('2026-01', -1), '2025-12');
});

test('suavizado exponencial: los meses recientes pesan más', () => {
  const { level, errors } = exponentialSmoothing([1000, 1000, 2000], 0.5);
  assert.equal(level, 1500);
  assert.deepEqual(errors, [0, 1000]);
  assert.equal(exponentialSmoothing([]).level, 0);
});

test('el gasto se mide por líneas 5xx: devoluciones restan, cierre e inversiones no cuentan', () => {
  const byMonth = getExpenseEntriesByMonth([
    gasto('2026-11-03', 500),
    { id: 'dev', kind: 'poliza', date: '2026-11-04', amount: 100, lines: [{ accountId: 'acc_banco', side: 'debit', amount: 100 }, { accountId: 'acc_comida', side: 'credit', amount: 100 }] },
    { id: 'tx_close_1', kind: 'poliza', date: '2026-11-30', amount: 400, lines: [{ accountId: 'acc_resultados_ant', side: 'debit', amount: 400 }, { accountId: 'acc_comida', side: 'credit', amount: 400 }] },
    gasto('2026-11-05', 9999, 'acc_perdida_inv'),
    { ...gasto('2026-11-06', 50, 'acc_beca'), kind: 'ingreso' },
  ], DEFAULT_ACCOUNTS);
  const total = byMonth.get('2026-11').reduce((s, e) => s + e.amount, 0);
  assert.equal(total, 400);
});

test('historial: salta el primer mes si empezaste a registrar después del día 7 y rellena meses vacíos con $0', () => {
  const byMonth = getExpenseEntriesByMonth([
    gasto('2026-08-20', 300),
    gasto('2026-09-02', 1000),
    gasto('2026-11-02', 1200),
    gasto('2026-12-01', 50),
  ], DEFAULT_ACCOUNTS);
  assert.deepEqual(getMonthlyHistory(byMonth, '2026-12'), [
    { month: '2026-09', total: 1000 },
    { month: '2026-10', total: 0 },
    { month: '2026-11', total: 1200 },
  ]);
});

test('al principio del mes manda el historial; al final, tu ritmo', () => {
  const history = [{ month: 'a', total: 3000 }, { month: 'b', total: 3000 }, { month: 'c', total: 3000 }];
  // Día 3 con un gasto grande de $1,500: el ritmo diría $15,500, pero apenas pesa 10%
  const early = forecastFromParts({ spentSoFar: 1500, dayOfMonth: 3, totalDays: 31, history });
  assert.equal(early.method, 'mezcla');
  assert.ok(early.forecast < 5000, `pronóstico ${early.forecast}`);
  // Día 28: casi todo el peso es el ritmo
  const late = forecastFromParts({ spentSoFar: 4000, dayOfMonth: 28, totalDays: 31, history });
  assert.ok(late.forecast > 4000 && late.forecast < 4500, `pronóstico ${late.forecast}`);
  assert.ok(late.high - late.low < early.high - early.low, 'el rango se angosta con el mes');
});

test('nunca pronostica menos de lo que ya gastaste', () => {
  const history = [{ month: 'a', total: 1000 }, { month: 'b', total: 1000 }];
  const f = forecastFromParts({ spentSoFar: 5000, dayOfMonth: 2, totalDays: 30, history });
  assert.ok(f.forecast >= 5000);
  assert.ok(f.low >= 5000);
});

test('sin historial: espera 5 días y luego usa solo el ritmo', () => {
  assert.equal(forecast(month('2026-12', 100, 4), '2026-12-04'), null);
  assert.equal(forecast([], '2026-12-20'), null, 'sin ningún gasto no hay nada que pronosticar');
  const f = forecast(month('2026-12', 100, 10), '2026-12-10');
  assert.equal(f.method, 'ritmo');
  assert.equal(f.forecast, 3100); // $100 diarios × 31 días
});

test('pronóstico completo con historial estable: cerca de lo de siempre y compara con el mes pasado', () => {
  const txs = [...month('2026-09', 100), ...month('2026-10', 100), ...month('2026-11', 100), ...month('2026-12', 100, 15)];
  const f = forecast(txs, '2026-12-15');
  assert.equal(f.spentSoFar, 1500);
  assert.equal(f.method, 'mezcla');
  assert.ok(Math.abs(f.forecast - 3050) < 80, `pronóstico ${f.forecast}`);
  assert.ok(f.low <= f.forecast && f.forecast <= f.high);
  assert.equal(f.lastMonth.month, '2026-11');
  assert.ok(Math.abs(f.vsLastMonthPct) <= 3);
});

test('backtest: con meses parecidos el error típico es chico', () => {
  const txs = [...month('2026-07', 100), ...month('2026-08', 100), ...month('2026-09', 110), ...month('2026-10', 95), ...month('2026-11', 105)];
  const byMonth = getExpenseEntriesByMonth(txs, DEFAULT_ACCOUNTS);
  const bt = backtestForecast(byMonth, getMonthlyHistory(byMonth, '2026-12'));
  assert.equal(bt.months.length, 3); // sep, oct y nov tienen 2+ meses previos
  assert.ok(bt.medianErrorPct < 10, `error ${bt.medianErrorPct}%`);
});

test('por categoría: incluye la que aún no gastas este mes y avisa si vas a pasarte del presupuesto', () => {
  const rent = (m) => gasto(`${m}-28`, 2000, 'acc_servicios');
  const txs = [
    ...month('2026-09', 100), rent('2026-09'),
    ...month('2026-10', 100), rent('2026-10'),
    ...month('2026-11', 100), rent('2026-11'),
    ...month('2026-12', 150, 10),
  ];
  const f = forecast(txs, '2026-12-10', { budgets: [{ accountId: 'acc_comida', limit: 3500 }] });
  const food = f.categories.find((c) => c.account.id === 'acc_comida');
  const services = f.categories.find((c) => c.account.id === 'acc_servicios');
  assert.ok(services, 'la renta del 28 se espera aunque hoy sea 10');
  assert.equal(services.spentSoFar, 0);
  assert.ok(services.forecast > 1000);
  assert.equal(food.budget, 3500);
  assert.equal(food.overBudget, true, `comida va para ${food.forecast}`);
  assert.equal(f.categories[0].account.id, 'acc_comida', 'las que se pasan van primero');
});
