/**
 * Metas de ahorro (paso 7).  node --test "tests/*.test.mjs"
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  requiredMonthly,
  monthsToReach,
  monthsBetween,
  getMonthlyPace,
  computeGoalsStatus,
  buildGoal,
  normalizeGoals,
  moveGoal,
} from '../js/savings-goals.js';
import { DEFAULT_ACCOUNTS, round2 } from '../js/accounting.js';

const TODAY = '2026-12-13';

test('cuánto apartar al mes sin rendimiento: lo que falta entre los meses', () => {
  assert.equal(requiredMonthly(6000, 30000, 6, 0), 4000);
  assert.equal(requiredMonthly(30000, 30000, 6, 0), 0);
  assert.equal(requiredMonthly(1000, 3000, 0.5, 0), 2000, 'menos de un mes: todo lo que falta');
});

test('con rendimiento hay que apartar menos', () => {
  const plain = requiredMonthly(6000, 30000, 6, 0);
  const withYield = requiredMonthly(6000, 30000, 6, 15);
  assert.ok(withYield < plain, `${withYield} < ${plain}`);
  // Comprobación: aportar eso cada mes llega justo a la meta
  let bal = 6000;
  for (let m = 0; m < 6; m += 1) bal = bal * (1 + 0.15 / 12) + withYield;
  assert.ok(Math.abs(bal - 30000) < 1, String(bal));
});

test('meses para llegar a tu ritmo', () => {
  assert.equal(monthsToReach(0, 12000, 1000, 0), 12);
  assert.equal(monthsToReach(12000, 12000, 0, 0), 0);
  assert.equal(monthsToReach(0, 12000, 0, 0), null, 'sin aportar ni rendimiento no llegas');
  const onlyYield = monthsToReach(5000, 6000, 0, 15);
  assert.ok(onlyYield > 14 && onlyYield < 15.5, String(onlyYield));
  assert.equal(monthsToReach(0, 1e12, 1, 0), null, 'más de 50 años');
});

test('meses entre fechas', () => {
  assert.equal(round2(monthsBetween('2026-12-13', '2027-06-13')), 6);
  assert.equal(monthsBetween('2026-12-13', '2026-12-01'), 0);
});

function makeState() {
  const accounts = structuredClone(DEFAULT_ACCOUNTS);
  accounts.push({ id: 'acc_didi', code: '107', name: 'DiDi', type: 'activo', icon: '🧡', yieldConfig: { provider: 'DiDi', payout: 'diario', startDate: TODAY, rates: [{ from: TODAY, annualRate: 12 }] } });
  const tx = (id, date, acc, amount, from = 'acc_banco') => ({ id, date, concept: id, lines: [
    { accountId: acc, side: 'debit', amount },
    { accountId: from, side: 'credit', amount },
  ] });
  return {
    accounts,
    transactions: [
      tx('t0', '2026-01-10', 'acc_didi', 3000, 'acc_capital'), // antes de los 90 días: no cuenta para el ritmo
      tx('t1', '2026-10-01', 'acc_didi', 1000),
      tx('t2', '2026-11-01', 'acc_didi', 1000),
      tx('t3', '2026-12-01', 'acc_didi', 1000),
      tx('t4', '2026-12-05', 'acc_ahorro', 2500, 'acc_capital'),
      { id: 'y1', date: '2026-11-30', concept: 'rend', yieldAccrual: { accountId: 'acc_didi' }, lines: [
        { accountId: 'acc_didi', side: 'debit', amount: 50 },
        { accountId: 'acc_rendimientos', side: 'credit', amount: 50 },
      ] },
    ],
  };
}

test('ritmo: depósitos de los últimos 3 meses sin contar rendimientos', () => {
  const { transactions } = makeState();
  assert.equal(getMonthlyPace('acc_didi', transactions, TODAY), round2((3000 / 90) * 30.4375));
  // El saldo inicial que ya tenías no es "ritmo"
  transactions.push({ id: 'init', kind: 'saldo_inicial', date: '2026-12-12', lines: [
    { accountId: 'acc_didi', side: 'debit', amount: 8000 },
    { accountId: 'acc_capital', side: 'credit', amount: 8000 },
  ] });
  assert.equal(getMonthlyPace('acc_didi', transactions, TODAY), round2((3000 / 90) * 30.4375));
});

test('dos metas en la misma cuenta: el saldo se reparte por prioridad', () => {
  const state = makeState(); // DiDi tiene 6,050
  const goals = [
    buildGoal({ id: 'g1', name: 'Celular', targetAmount: 5000, accountId: 'acc_didi' }, TODAY),
    buildGoal({ id: 'g2', name: 'Moto', targetAmount: 30000, targetDate: '2027-12-13', accountId: 'acc_didi' }, TODAY),
  ];
  const [cel, moto] = computeGoalsStatus(goals, state.accounts, state.transactions, TODAY);
  assert.equal(cel.saved, 5000);
  assert.equal(cel.done, true);
  assert.equal(cel.pct, 100);
  // DiDi tiene 6,050 + el rendimiento estimado de hoy (unos $2)
  assert.ok(moto.saved >= 1050 && moto.saved < 1053, String(moto.saved));
  assert.equal(moto.missing, round2(30000 - moto.saved));
  assert.equal(moto.sharedAccount, true);
  // Al invertir la prioridad, la moto toma todo
  const [moto2, cel2] = computeGoalsStatus(moveGoal(goals, 'g2', -1), state.accounts, state.transactions, TODAY);
  assert.equal(moto2.saved, round2(5000 + moto.saved));
  assert.equal(cel2.saved, 0);
});

test('¿vas a tiempo? compara tu ritmo con la fecha límite', () => {
  const state = makeState();
  const easy = buildGoal({ id: 'a', name: 'Viaje', targetAmount: 10000, targetDate: '2027-12-13', accountId: 'acc_didi' }, TODAY);
  const hard = buildGoal({ id: 'b', name: 'Auto', targetAmount: 100000, targetDate: '2027-06-13', accountId: 'acc_didi' }, TODAY);
  const [e] = computeGoalsStatus([easy], state.accounts, state.transactions, TODAY);
  const [h] = computeGoalsStatus([hard], state.accounts, state.transactions, TODAY);
  assert.equal(e.onTrack, true);
  assert.ok(e.paceDate < '2027-12-13');
  assert.equal(h.onTrack, false);
  assert.ok(h.monthlyNeeded > 15000 && h.monthlyNeeded < 16000, String(h.monthlyNeeded));
  assert.equal(h.annualRate, 12);
  assert.ok(h.yieldUntilDate > 0, 'el dinero ahorrado también gana hasta la fecha');
});

test('meta sin cuenta: avance a mano y sin ritmo', () => {
  const state = makeState();
  const g = buildGoal({ name: 'Regalo', icon: '🎁', targetAmount: 2000, targetDate: '2027-02-13', manualSaved: 500 }, TODAY);
  const [s] = computeGoalsStatus([g], state.accounts, state.transactions, TODAY);
  assert.equal(s.saved, 500);
  assert.equal(s.pct, 25);
  assert.equal(s.pace, null);
  assert.equal(s.onTrack, null);
  assert.equal(s.monthlyNeeded, 750);
});

test('una cuenta sin rendimiento (Ahorros) también sirve', () => {
  const state = makeState();
  const g = buildGoal({ name: 'Fondo de emergencia', targetAmount: 10000, accountId: 'acc_ahorro' }, TODAY);
  const [s] = computeGoalsStatus([g], state.accounts, state.transactions, TODAY);
  assert.equal(s.saved, 2500);
  assert.equal(s.annualRate, 0);
  assert.equal(s.monthlyNeeded, null, 'sin fecha no hay monto mensual');
  assert.ok(s.paceMonths > 8 && s.paceMonths < 10, String(s.paceMonths));
});

test('validaciones y limpieza al guardar', () => {
  assert.throws(() => buildGoal({ name: '', targetAmount: 100 }, TODAY), /nombre/);
  assert.throws(() => buildGoal({ name: 'X', targetAmount: 0 }, TODAY), /mayor a \$0/);
  assert.throws(() => buildGoal({ name: 'X', targetAmount: 10, targetDate: '2026-12-01' }, TODAY), /después de hoy/);
  const g = buildGoal({ name: 'X', targetAmount: 10, accountId: 'acc_ahorro', manualSaved: 99 }, TODAY);
  assert.equal(g.manualSaved, 0, 'con cuenta ligada no hay avance manual');
  assert.deepEqual(normalizeGoals([{ id: 'a', name: 'ok', targetAmount: 5 }, { id: 'b', name: '', targetAmount: 5 }, null]).map((x) => x.id), ['a']);
});

test('las metas sobreviven al guardar y restaurar (sanitizeState)', async () => {
  const { sanitizeState, getInitialState } = await import('../js/storage.js');
  assert.deepEqual(getInitialState().savingsGoals, []);
  const s = sanitizeState({ savingsGoals: [{ id: 'g1', name: 'Moto', targetAmount: 30000, targetDate: '2027-06-30' }, { bad: 1 }] });
  assert.deepEqual(s.savingsGoals.map((g) => [g.id, g.targetAmount, g.targetDate]), [['g1', 30000, '2027-06-30']]);
});
