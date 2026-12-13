/**
 * ISR de rendimientos (paso 9).  node --test "tests/*.test.mjs"
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeYieldTax,
  getRetentionRate,
  getUmaAnnual,
  getInflation,
  getTaxMode,
  getTaxYears,
  normalizeYieldTax,
  buildRetentionTransaction,
  getRecordedRetentions,
  ISR_ASSET_ACCOUNT,
} from '../js/yield-tax.js';
import { DEFAULT_ACCOUNTS, round2 } from '../js/accounting.js';

const LIMIT_2026 = 213973.2; // 5 UMA 2026
const AFTER_2026 = '2027-01-15'; // calculamos 2026 completo

function yieldAcc(id, provider, taxMode) {
  return {
    id,
    code: id === 'a1' ? '107' : '108',
    name: provider,
    type: 'activo',
    icon: '🌱',
    // pausada para que no se sume rendimiento "en curso": el interés lo ponemos a mano
    yieldConfig: { provider, payout: 'mensual', startDate: '2026-01-01', paused: true, rates: [{ from: '2026-01-01', annualRate: 10 }], ...(taxMode ? { taxMode } : {}) },
  };
}
function opening(id, accId, amount) {
  return { id, kind: 'saldo_inicial', date: '2025-12-31', amount, lines: [
    { accountId: accId, side: 'debit', amount },
    { accountId: 'acc_capital', side: 'credit', amount },
  ] };
}
function interest(id, accId, amount) {
  return { id, date: '2026-12-31', amount, yieldAccrual: { accountId: accId, from: '2026-01-01', to: '2026-12-31', type: 'mensual' }, lines: [
    { accountId: accId, side: 'debit', amount },
    { accountId: 'acc_rendimientos', side: 'credit', amount },
  ] };
}
function makeState(accs, txs, yieldTax) {
  return { accounts: [...structuredClone(DEFAULT_ACCOUNTS), ...accs], transactions: txs, yieldTax };
}

test('tasas y UMA por año (2027 usa la UMA 2026 hasta que salga la nueva)', () => {
  assert.equal(getRetentionRate(2026).value, 0.9);
  assert.equal(getRetentionRate(2027).value, 0.68);
  assert.equal(getRetentionRate(2025).value, 0.5);
  assert.equal(getUmaAnnual(2026).value, 42794.64);
  assert.deepEqual([getUmaAnnual(2027).value, getUmaAnnual(2027).estimated], [42794.64, true]);
  assert.equal(getInflation(undefined, 2026).value, 3.88);
  assert.equal(getInflation({ inflation: { 2026: 4.1 } }, 2026).value, 4.1);
});

test('retención sobre TODO el saldo (CETES): 0.90% del capital en 2026', () => {
  const s = makeState([yieldAcc('a1', 'CETES Directo')], [opening('o', 'a1', 100000)]);
  const r = computeYieldTax(s, 2026, AFTER_2026);
  assert.equal(r.rows[0].mode, 'total');
  assert.equal(r.retained, 900);
  assert.equal(r.exempt, 0, 'sin exención');
});

test('retención solo sobre lo que pasa de 5 UMA (SOFIPO / ahorro)', () => {
  const small = computeYieldTax(makeState([yieldAcc('a1', 'DiDi')], [opening('o', 'a1', 100000)]), 2026, AFTER_2026);
  assert.equal(small.rows[0].mode, 'excedente');
  assert.equal(small.retained, 0);
  const big = computeYieldTax(makeState([yieldAcc('a1', 'DiDi')], [opening('o', 'a1', LIMIT_2026 + 100000)]), 2026, AFTER_2026);
  assert.equal(big.retained, 900);
});

test('interés real = ganado − inflación; con saldo bajo 5 UMA todo es exento', () => {
  const s = makeState([yieldAcc('a1', 'DiDi')], [opening('o', 'a1', 100000), interest('i', 'a1', 10000)]);
  const r = computeYieldTax(s, 2026, AFTER_2026);
  assert.equal(r.nominal, 10000);
  // 100,000 × 3.88% (más el último día con 110,000)
  assert.ok(Math.abs(r.inflationAdj - 3881.06) < 0.02, String(r.inflationAdj));
  assert.equal(r.real, round2(10000 - r.inflationAdj));
  assert.equal(r.exempt, r.real);
  assert.equal(r.taxable, 0);
  assert.equal(r.mustDeclare, false);
});

test('si el saldo promedio es el doble de 5 UMA, solo la mitad del interés es exento', () => {
  const s = makeState([yieldAcc('a1', 'DiDi')], [opening('o', 'a1', LIMIT_2026 * 2)]);
  const r = computeYieldTax(s, 2026, AFTER_2026);
  assert.ok(Math.abs(r.exemptFraction - 0.5) < 1e-9);
  assert.equal(r.poolAvg, round2(LIMIT_2026 * 2));
});

test('la exención es por todas las cuentas juntas, no por cada una', () => {
  // Dos SOFIPOs con 150k cada una: ninguna pasa sola de 5 UMA (no retienen) pero juntas sí
  const s = makeState(
    [yieldAcc('a1', 'DiDi'), yieldAcc('a2', 'Stori')],
    [opening('o1', 'a1', 150000), opening('o2', 'a2', 150000), interest('i1', 'a1', 15000), interest('i2', 'a2', 15000)]
  );
  const r = computeYieldTax(s, 2026, AFTER_2026);
  assert.equal(r.retained, 0);
  assert.ok(r.exemptFraction < 0.72 && r.exemptFraction > 0.7, String(r.exemptFraction));
  assert.ok(r.taxable > 0);
});

test('más de $100,000 de interés real: debes declarar; con tasa marginal estima el pago', () => {
  const s = makeState(
    [yieldAcc('a1', 'CETES Directo')],
    [opening('o', 'a1', 1000000), interest('i', 'a1', 150000)],
    normalizeYieldTax({ marginalRate: 30 })
  );
  const r = computeYieldTax(s, 2026, AFTER_2026);
  assert.equal(r.mustDeclare, true);
  assert.equal(r.taxable, r.real);
  assert.equal(r.isrOnInterest, round2(r.taxable * 0.3));
  assert.equal(r.balanceDue, round2(r.isrOnInterest - r.retained));
  assert.ok(r.retained > 9000 && r.retained < 9100);
});

test('si la inflación se come el rendimiento, te retuvieron de más (saldo a favor)', () => {
  const s = makeState(
    [yieldAcc('a1', 'CETES Directo')],
    [opening('o', 'a1', 100000), interest('i', 'a1', 3000)],
    { inflation: { 2026: 4 } }
  );
  const r = computeYieldTax(s, 2026, AFTER_2026);
  assert.ok(r.real < 0);
  assert.equal(r.taxable, 0);
  assert.equal(r.refundLikely, true);
});

test('el modo elegido por cuenta manda sobre el sugerido', () => {
  assert.equal(getTaxMode(yieldAcc('a1', 'Nu', 'total')), 'total');
  assert.equal(getTaxMode(yieldAcc('a1', 'Nu', 'inventado')), 'excedente');
  const s = makeState([yieldAcc('a1', 'Nu', 'ninguna')], [opening('o', 'a1', 1000000)]);
  assert.equal(computeYieldTax(s, 2026, AFTER_2026).retained, 0);
});

test('años disponibles y año futuro', () => {
  const s = makeState([yieldAcc('a1', 'DiDi')], []);
  assert.deepEqual(getTaxYears(s.accounts, '2027-03-01'), [2027, 2026]);
  assert.equal(computeYieldTax(s, 2028, '2027-03-01'), null);
});

test('registrar la retención: sale de la cuenta y queda como ISR a favor (activo)', () => {
  const s = makeState([yieldAcc('a1', 'DiDi')], [opening('o', 'a1', 5000)]);
  assert.throws(() => buildRetentionTransaction(s, 'a1', 0, '2026-06-30'), /mayor a \$0/);
  assert.throws(() => buildRetentionTransaction(s, 'a1', 6000, '2026-06-30'), /mayor al saldo/);
  const tx = buildRetentionTransaction(s, 'a1', 45.5, '2026-06-30');
  const isr = s.accounts.find((a) => a.id === ISR_ASSET_ACCOUNT.id);
  assert.equal(isr.type, 'activo');
  assert.match(isr.code, /^1\d\d$/);
  assert.deepEqual(tx.lines, [
    { accountId: 'acc_isr_favor', side: 'debit', amount: 45.5 },
    { accountId: 'a1', side: 'credit', amount: 45.5 },
  ]);
  s.transactions.push(tx);
  buildRetentionTransaction(s, 'a1', 10, '2026-07-31');
  assert.equal(s.accounts.filter((a) => a.id === 'acc_isr_favor').length, 1, 'no se duplica la cuenta');
  assert.equal(getRecordedRetentions(s.transactions, 2026).get('a1'), 45.5);
});

test('ajustes guardados se limpian (normalizeYieldTax / sanitizeState)', async () => {
  assert.deepEqual(normalizeYieldTax({ inflation: { 2026: '4.2', x: 3, 2025: 'abc', 2024: '' }, marginalRate: 31 }), { inflation: { 2026: 4.2 }, marginalRate: null });
  assert.deepEqual(normalizeYieldTax(null), { inflation: {}, marginalRate: null });
  const { sanitizeState, getInitialState } = await import('../js/storage.js');
  assert.deepEqual(getInitialState().yieldTax, { inflation: {}, marginalRate: null });
  assert.equal(sanitizeState({ yieldTax: { marginalRate: 30 } }).yieldTax.marginalRate, 30);
});

/* ---------- Después de un cierre de periodo (QA diciembre 2026: daba $0) ---------- */

async function closePeriod(state, label) {
  const { executePeriodClose } = await import('../js/accounting.js');
  const res = executePeriodClose(state, label);
  return {
    ...state,
    accounts: res.accounts,
    closedPeriods: [res.closedPeriodRecord, ...(state.closedPeriods || [])],
    transactions: res.newPeriodTransactions,
  };
}

function midYearInterest(id, accId, amount, month) {
  const to = `2026-${month}-28`;
  return { id, date: to, amount, yieldAccrual: { accountId: accId, from: `2026-${month}-01`, to, type: 'mensual' }, lines: [
    { accountId: accId, side: 'debit', amount },
    { accountId: 'acc_rendimientos', side: 'credit', amount },
  ] };
}

test('el ISR del año no cambia al cerrar el periodo (ni con dos cierres)', async () => {
  const { getFullHistoryTransactions } = await import('../js/accounting.js');
  const base = makeState([yieldAcc('a1', 'CETES Directo')], [
    opening('o', 'a1', 100000),
    midYearInterest('i1', 'a1', 800, '03'),
    midYearInterest('i2', 'a1', 820, '06'),
  ]);
  base.transactions.push(buildRetentionTransaction(base, 'a1', 450, '2026-06-30'));
  // Lo mismo, sin cierres: es la referencia
  const reference = structuredClone(base);
  const check = (st) => {
    const ref = computeYieldTax(reference, 2026, AFTER_2026);
    const got = computeYieldTax(st, 2026, AFTER_2026);
    for (const k of ['nominal', 'inflationAdj', 'real', 'retained', 'taxable']) assert.equal(got[k], ref[k], k);
    assert.equal(got.rows[0].avgBalance, ref.rows[0].avgBalance, 'saldo promedio');
    assert.equal(getRecordedRetentions(getFullHistoryTransactions(st), 2026).get('a1'), 450);
  };

  const closed1 = await closePeriod(base, 'Primer semestre');
  check(closed1);
  assert.equal(computeYieldTax(closed1, 2026, AFTER_2026).nominal, 1620, 'antes del arreglo daba $0');

  const sept = midYearInterest('i3', 'a1', 830, '09');
  closed1.transactions.push(sept);
  reference.transactions.push(structuredClone(sept));
  const closed2 = await closePeriod(closed1, 'Tercer trimestre');
  check(closed2);
  assert.equal(computeYieldTax(closed2, 2026, AFTER_2026).nominal, 2450);
});

test('historial completo: sin asientos de apertura repetidos y con los mismos saldos de hoy', async () => {
  const { getFullHistoryTransactions, isPeriodOpeningTx, buildTAccounts } = await import('../js/accounting.js');
  const base = makeState([yieldAcc('a1', 'DiDi')], [opening('o', 'a1', 50000), midYearInterest('i1', 'a1', 400, '04')]);
  assert.equal(getFullHistoryTransactions(base), base.transactions, 'sin cierres es la misma lista');

  const closed = await closePeriod(base, 'Cierre');
  assert.ok(closed.transactions.some(isPeriodOpeningTx));
  const full = getFullHistoryTransactions(closed);
  assert.equal(full.some(isPeriodOpeningTx), false);
  const bal = (txs) => buildTAccounts(txs, closed.accounts, 'all').tAccounts.find((t) => t.account.id === 'a1').balanceSigned;
  assert.equal(bal(full), bal(closed.transactions));
  assert.equal(bal(full), 50400);
});
