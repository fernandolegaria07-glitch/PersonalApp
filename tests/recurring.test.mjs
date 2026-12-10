/**
 * Reglas recurrentes: ya no se detienen tras 120 repeticiones.  node --test "tests/*.test.mjs"
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getRecurringDueDates, processRecurringRules, getLastRecurringExecutionISO } from '../js/finance-modules.js';
import { DEFAULT_ACCOUNTS } from '../js/accounting.js';

const weekly = { id: 'r1', frequency: 'semanal', startDate: '2023-01-02', amount: 100, debitAccountId: 'acc_comida', creditAccountId: 'acc_banco' };

test('una regla semanal de 2023 sigue generando fechas en 2026', () => {
  const dates = getRecurringDueDates(weekly, '2026-12-09', '2026-12-01');
  assert.deepEqual(dates, ['2026-12-07']); // lunes, igual que el inicio
});

test('sin límite inferior se respeta el comportamiento anterior (desde el inicio)', () => {
  const dates = getRecurringDueDates(weekly, '2023-01-20');
  assert.deepEqual(dates, ['2023-01-02', '2023-01-09', '2023-01-16']);
});

test('quincenal conserva su ritmo de 14 días al saltar años', () => {
  const rule = { ...weekly, frequency: 'quincenal' };
  const dates = getRecurringDueDates(rule, '2026-12-31', '2026-12-01');
  assert.deepEqual(dates, ['2026-12-14', '2026-12-28']);
});

test('mensual el día 31 se recorta a fin de mes y continúa tras 10 años', () => {
  const rule = { id: 'r2', frequency: 'mensual', startDate: '2014-01-31' };
  assert.deepEqual(getRecurringDueDates(rule, '2026-03-31', '2026-02-01'), ['2026-02-28', '2026-03-31']);
});

test('día fijo del mes funciona con límite inferior', () => {
  const rule = { id: 'r3', frequency: 'dia_mes', dayOfMonth: 15, startDate: '2015-06-01' };
  assert.deepEqual(getRecurringDueDates(rule, '2026-12-31', '2026-11-01'), ['2026-11-15', '2026-12-15']);
});

test('processRecurringRules continúa desde la última ejecución en una regla con más de 120 repeticiones', () => {
  // Simula ~3 años ya generados (más de 120 semanas)
  const recurringExecutions = {};
  let d = new Date(Date.UTC(2023, 0, 2));
  let last = null;
  while (d <= new Date(Date.UTC(2026, 10, 30))) {
    last = d.toISOString().slice(0, 10);
    recurringExecutions[`r1__${last}`] = { txId: 'x' };
    d = new Date(d.getTime() + 7 * 86400000);
  }
  assert.ok(Object.keys(recurringExecutions).length > 120);
  assert.equal(getLastRecurringExecutionISO('r1', recurringExecutions), last);

  const state = { accounts: structuredClone(DEFAULT_ACCOUNTS), transactions: [], recurringRules: [weekly], recurringExecutions };
  const generated = processRecurringRules(state, '2026-12-09');
  assert.equal(generated, 1);
  assert.equal(state.transactions[0].date, '2026-12-07');
});

test('no duplica movimientos ya generados', () => {
  const state = { accounts: structuredClone(DEFAULT_ACCOUNTS), transactions: [], recurringRules: [weekly], recurringExecutions: {} };
  processRecurringRules(state, '2023-01-20');
  const again = processRecurringRules(state, '2023-01-20');
  assert.equal(state.transactions.length, 3);
  assert.equal(again, 0);
});
