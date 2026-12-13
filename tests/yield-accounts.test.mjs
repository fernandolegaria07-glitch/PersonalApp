/**
 * Cuentas con rendimiento (Mercado Pago, DiDi, Nu...).  node --test "tests/*.test.mjs"
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  processYieldAccounts,
  postYieldUntil,
  computeAccrual,
  buildRealBalanceAdjustment,
  applyRealBalanceAdjustment,
  getYieldAccountSummary,
  ensureYieldIncomeAccount,
  addRateChange,
  removeRateChange,
  buildYieldConfig,
  getAccruedThrough,
  effectiveAnnualRate,
  normalizeRates,
} from '../js/yield-accounts.js';
import { buildTAccounts, DEFAULT_ACCOUNTS, round2 } from '../js/accounting.js';

const MP = 'acc_mp';

function makeState({ rates = [{ from: '2026-11-01', annualRate: 15 }], payout = 'diario', startDate = '2026-11-01', deposit = 10000, depositDate = '2026-10-31' } = {}) {
  const accounts = structuredClone(DEFAULT_ACCOUNTS);
  accounts.push({ id: MP, code: '107', name: 'Mercado Pago', type: 'activo', icon: '💙', yieldConfig: { provider: 'Mercado Pago', payout, startDate, rates } });
  return {
    accounts,
    transactions: [
      { id: 'dep1', date: depositDate, concept: 'Depósito', lines: [
        { accountId: MP, side: 'debit', amount: deposit },
        { accountId: 'acc_banco', side: 'credit', amount: deposit },
      ] },
    ],
  };
}
const bal = (state, id) => buildTAccounts(state.transactions, state.accounts, 'all').tAccounts.find((t) => t.account.id === id)?.balanceSigned ?? 0;
const balanced = (state) => buildTAccounts(state.transactions, state.accounts, 'all').totals.isBalanced;
const yieldTxs = (state) => state.transactions.filter((t) => t.yieldAccrual);
const mp = (state) => state.accounts.find((a) => a.id === MP);

test('pago diario: registra noviembre con interés compuesto día por día', () => {
  const state = makeState();
  const res = processYieldAccounts(state, '2026-12-12');
  assert.equal(res.count, 1);
  const expected = round2(10000 * (Math.pow(1 + 0.15 / 365, 30) - 1));
  const [tx] = yieldTxs(state);
  assert.equal(tx.amount, expected);
  assert.equal(tx.date, '2026-11-30');
  assert.equal(tx.concept, 'Rendimiento Mercado Pago · nov 2026');
  assert.equal(bal(state, MP), round2(10000 + expected));
  assert.equal(bal(state, 'acc_rendimientos'), expected);
  assert.ok(balanced(state));
  assert.equal(mp(state).yieldConfig.accruedThrough, '2026-11-30');
});

test('es idempotente: al abrir la app otra vez no duplica', () => {
  const state = makeState();
  processYieldAccounts(state, '2026-12-12');
  const again = processYieldAccounts(state, '2026-12-20');
  assert.equal(again.count, 0);
  assert.equal(yieldTxs(state).length, 1);
});

test('el mes en curso no se registra hasta que termina, pero se ve como estimado', () => {
  const state = makeState({ startDate: '2026-12-01', rates: [{ from: '2026-12-01', annualRate: 15 }] });
  assert.equal(processYieldAccounts(state, '2026-12-12').count, 0);
  const s = getYieldAccountSummary(mp(state), state.transactions, '2026-12-12');
  assert.equal(s.inProgress.days, 12);
  assert.equal(s.inProgress.amount, round2(10000 * (Math.pow(1 + 0.15 / 365, 12) - 1)));
  assert.equal(s.ledgerBalance, 10000);
  assert.equal(s.estimatedToday, round2(10000 + s.inProgress.amount));
});

test('pago mensual: interés simple sobre el saldo de cada día', () => {
  const state = makeState({ payout: 'mensual' });
  processYieldAccounts(state, '2026-12-01');
  assert.equal(yieldTxs(state)[0].amount, round2((10000 * 0.15 * 30) / 365));
});

test('tope: lo que pasa de $25,000 gana la tasa de arriba del tope', () => {
  const rates = [{ from: '2026-11-01', annualRate: 15, capAmount: 25000, rateAbove: 5 }];
  const state = makeState({ payout: 'mensual', deposit: 40000, rates });
  processYieldAccounts(state, '2026-12-01');
  assert.equal(yieldTxs(state)[0].amount, round2(((25000 * 0.15 + 15000 * 0.05) * 30) / 365));
  assert.equal(effectiveAnnualRate(40000, normalizeRates(rates)[0]), 11.25);
});

test('cambio de tasa a mitad de mes: cada día usa la tasa vigente', () => {
  const state = makeState({ payout: 'mensual', rates: [{ from: '2026-11-01', annualRate: 15 }, { from: '2026-11-16', annualRate: 10 }] });
  processYieldAccounts(state, '2026-12-01');
  assert.equal(yieldTxs(state)[0].amount, round2((10000 * 0.15 * 15) / 365 + (10000 * 0.10 * 15) / 365));
});

test('un depósito a mitad de mes empieza a rendir al día siguiente', () => {
  const state = makeState({ payout: 'mensual' });
  state.transactions.push({ id: 'dep2', date: '2026-11-20', concept: 'Depósito', lines: [
    { accountId: MP, side: 'debit', amount: 5000 },
    { accountId: 'acc_banco', side: 'credit', amount: 5000 },
  ] });
  processYieldAccounts(state, '2026-12-01');
  // 10,000 los 30 días + 5,000 del 21 al 30 (10 días)
  assert.equal(yieldTxs(state)[0].amount, round2((10000 * 0.15 * 30) / 365 + (5000 * 0.15 * 10) / 365));
});

test('se pone al corriente varios meses y cada mes rinde sobre lo ya ganado', () => {
  const state = makeState({ startDate: '2026-09-01', depositDate: '2026-08-31', rates: [{ from: '2026-09-01', annualRate: 15 }] });
  const res = processYieldAccounts(state, '2026-12-12');
  assert.equal(res.count, 3);
  assert.deepEqual(yieldTxs(state).map((t) => t.date), ['2026-09-30', '2026-10-31', '2026-11-30']);
  const expectedBalance = round2(10000 * Math.pow(1 + 0.15 / 365, 91));
  assert.ok(Math.abs(bal(state, MP) - expectedBalance) <= 0.02, `${bal(state, MP)} vs ${expectedBalance}`);
  assert.ok(balanced(state));
});

test('sin saldo no genera asientos pero sí avanza', () => {
  const state = makeState();
  state.transactions = [];
  assert.equal(processYieldAccounts(state, '2026-12-12').count, 0);
  assert.equal(mp(state).yieldConfig.accruedThrough, '2026-11-30');
});

test('una cuenta en pausa no rinde', () => {
  const state = makeState();
  mp(state).yieldConfig.paused = true;
  assert.equal(processYieldAccounts(state, '2026-12-12').count, 0);
});

test('ajustar a saldo real registra la diferencia y continúa desde esa fecha', () => {
  const state = makeState({ startDate: '2026-12-01', rates: [{ from: '2026-12-01', annualRate: 15 }] });
  const adj = buildRealBalanceAdjustment(state, MP, 10050.25, '2026-12-12');
  assert.equal(adj.ledgerBalance, 10000);
  assert.equal(adj.diff, 50.25);
  assert.equal(adj.tx.amount, 50.25);
  assert.equal(state.transactions.length, 1, 'no modifica el estado antes de confirmar');
  applyRealBalanceAdjustment(state, adj);
  assert.equal(bal(state, MP), 10050.25);
  assert.equal(getAccruedThrough(mp(state), state.transactions), '2026-12-12');
  // El cierre de diciembre solo cuenta del 13 al 31, sobre el saldo ajustado
  processYieldAccounts(state, '2027-01-02');
  const dec = yieldTxs(state).find((t) => t.yieldAccrual.type === 'rendimiento');
  assert.equal(dec.yieldAccrual.from, '2026-12-13');
  assert.equal(dec.amount, round2(10050.25 * (Math.pow(1 + 0.15 / 365, 19) - 1)));
  assert.ok(balanced(state));
});

test('un ajuste a la baja (por ejemplo ISR retenido) reduce la cuenta y los rendimientos', () => {
  const state = makeState();
  processYieldAccounts(state, '2026-12-01');
  const nov = yieldTxs(state)[0].amount;
  const adj = buildRealBalanceAdjustment(state, MP, round2(10000 + nov - 10), '2026-12-05');
  applyRealBalanceAdjustment(state, adj);
  assert.equal(adj.tx.lines.find((l) => l.accountId === MP).side, 'credit');
  assert.equal(bal(state, 'acc_rendimientos'), round2(nov - 10));
  const s = getYieldAccountSummary(mp(state), state.transactions, '2026-12-05');
  assert.equal(s.totalEarned, round2(nov - 10));
  assert.ok(balanced(state));
});

test('no se puede ajustar en días ya registrados', () => {
  const state = makeState();
  processYieldAccounts(state, '2026-12-12');
  assert.throws(() => buildRealBalanceAdjustment(state, MP, 10000, '2026-11-15'), /ya está registrado/);
});

test('registrar hasta hoy (antes del cierre de periodo) deja el último mes parcial', () => {
  const state = makeState();
  const res = postYieldUntil(state, '2026-12-12');
  assert.equal(res.count, 2);
  const last = yieldTxs(state).at(-1);
  assert.deepEqual([last.yieldAccrual.from, last.yieldAccrual.to], ['2026-12-01', '2026-12-12']);
  assert.equal(last.concept, 'Rendimiento Mercado Pago · dic 2026 (al 12)');
  processYieldAccounts(state, '2027-01-03');
  assert.equal(yieldTxs(state).at(-1).yieldAccrual.from, '2026-12-13');
});

test('cambios de tasa: no se aceptan en días ya registrados', () => {
  const state = makeState();
  processYieldAccounts(state, '2026-12-12');
  const acc = mp(state);
  assert.throws(() => addRateChange(acc, state.transactions, { from: '2026-11-20', annualRate: 12 }), /ya está registrado/);
  addRateChange(acc, state.transactions, { from: '2026-12-05', annualRate: 12, capAmount: 25000, rateAbove: 0 });
  assert.equal(acc.yieldConfig.rates.length, 2);
  assert.equal(getYieldAccountSummary(acc, state.transactions, '2026-12-12').currentRate.annualRate, 12);
  removeRateChange(acc, state.transactions, '2026-12-05');
  assert.equal(acc.yieldConfig.rates.length, 1);
  assert.throws(() => removeRateChange(acc, state.transactions, '2026-11-01'), /tasa inicial/);
});

test('la cuenta 406 toma el siguiente código si 406 ya está ocupado', () => {
  const accounts = structuredClone(DEFAULT_ACCOUNTS);
  accounts.push({ id: 'acc_custom_x', code: '406', name: 'Propinas', type: 'ingresos' });
  ensureYieldIncomeAccount(accounts);
  assert.equal(accounts.find((a) => a.id === 'acc_rendimientos').code, '407');
  assert.equal(ensureYieldIncomeAccount(accounts), false, 'no la duplica');
});

test('editar la tasa inicial conserva los cambios de tasa posteriores', () => {
  const existing = { provider: 'DiDi', payout: 'diario', startDate: '2026-11-01', rates: [{ from: '2026-11-01', annualRate: 15 }, { from: '2026-12-01', annualRate: 12 }] };
  const cfg = buildYieldConfig({ provider: 'DiDi', payout: 'mensual', startDate: '2026-10-01', annualRate: 14, existing, hasPosted: true });
  assert.equal(cfg.startDate, '2026-11-01', 'con rendimientos ya registrados no cambia el inicio');
  assert.deepEqual(cfg.rates.map((r) => [r.from, r.annualRate]), [['2026-11-01', 14], ['2026-12-01', 12]]);
  assert.equal(cfg.payout, 'mensual');
  assert.throws(() => buildYieldConfig({ startDate: '2026-11-01', annualRate: 150 }), /entre 0% y 100%/);
});

test('antes de la primera tasa vigente no rinde', () => {
  const state = makeState({ rates: [{ from: '2026-11-10', annualRate: 15 }], payout: 'mensual' });
  assert.equal(computeAccrual(mp(state), state.transactions, '2026-11-01', '2026-11-30').amount, round2((10000 * 0.15 * 21) / 365));
});
