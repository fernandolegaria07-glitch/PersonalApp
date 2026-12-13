/**
 * Pagar una cuota de amortización registra el asiento (QA diciembre 2026: no registraba nada).
 * Ejecutar con:  node --test "tests/*.test.mjs"
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildAmortizationSchedule,
  buildInstallmentPaymentTx,
  setInstallmentPaid,
  INTEREST_EXPENSE_ACCOUNT,
} from '../js/finance-modules.js';
import { DEFAULT_ACCOUNTS, buildTAccounts, round2 } from '../js/accounting.js';

function makeState() {
  const accounts = structuredClone(DEFAULT_ACCOUNTS);
  const tdc = accounts.find((a) => a.type === 'pasivo');
  const bank = accounts.find((a) => a.id === 'acc_banco') || accounts.find((a) => a.type === 'activo');
  const transactions = [
    { id: 'tx_sueldo', kind: 'saldo_inicial', date: '2026-01-01', amount: 50000, lines: [
      { accountId: bank.id, side: 'debit', amount: 50000 },
      { accountId: 'acc_capital', side: 'credit', amount: 50000 },
    ] },
    { id: 'tx_laptop', kind: 'gasto', date: '2026-01-10', amount: 18000, lines: [
      { accountId: 'acc_compras', side: 'debit', amount: 18000 },
      { accountId: tdc.id, side: 'credit', amount: 18000 },
    ] },
  ];
  const plan = {
    id: 'plan_laptop', name: 'Laptop', accountId: tdc.id, principal: 18000, mode: 'meses', months: 6,
    annualRate: 24, startDate: '2026-02-10', paidInstallments: [],
  };
  return { state: { accounts, transactions, amortizationPlans: [plan] }, plan, tdc, bank };
}

const balance = (state, id) => buildTAccounts(state.transactions, state.accounts, 'all').tAccounts.find((t) => t.account.id === id)?.balanceSigned || 0;

test('el pago de una cuota con interés baja la deuda, registra el gasto y sale del banco', () => {
  const { state, plan, tdc, bank } = makeState();
  const inst = buildAmortizationSchedule(plan).installments[0];
  assert.ok(inst.interest > 0);

  const tx = buildInstallmentPaymentTx(state, plan, { ...inst, total: 6 }, { fromAccountId: bank.id, dateISO: '2026-02-10' });
  state.transactions.push(tx);

  const debit = tx.lines.filter((l) => l.side === 'debit').reduce((s, l) => s + l.amount, 0);
  const credit = tx.lines.filter((l) => l.side === 'credit').reduce((s, l) => s + l.amount, 0);
  assert.equal(round2(debit), round2(credit), 'la partida cuadra');
  assert.equal(tx.amount, inst.payment);
  assert.equal(tx.concept, 'Laptop · Cuota 1/6');
  assert.deepEqual(tx.amortizationPayment, { planId: 'plan_laptop', number: 1 });

  assert.equal(balance(state, tdc.id), round2(18000 - inst.principal), 'la deuda baja solo por el capital');
  assert.equal(balance(state, INTEREST_EXPENSE_ACCOUNT.id), inst.interest, 'los intereses son gasto');
  assert.equal(balance(state, bank.id), round2(50000 - inst.payment));
  // La cuenta de intereses se creó una sola vez, como gasto 5xx
  const interestAccs = state.accounts.filter((a) => a.id === INTEREST_EXPENSE_ACCOUNT.id);
  assert.equal(interestAccs.length, 1);
  assert.equal(interestAccs[0].type, 'gastos');
  assert.match(interestAccs[0].code, /^5/);
});

test('pagar las 6 cuotas deja la deuda del plan en $0.00 exactos', () => {
  const { state, plan, tdc, bank } = makeState();
  const sched = buildAmortizationSchedule(plan);
  for (const inst of sched.installments) {
    const tx = buildInstallmentPaymentTx(state, plan, inst, { fromAccountId: bank.id, dateISO: inst.dueDate });
    state.transactions.push(tx);
    setInstallmentPaid(plan, inst.number, true, tx.id);
  }
  assert.equal(balance(state, tdc.id), 0);
  assert.equal(balance(state, INTEREST_EXPENSE_ACCOUNT.id), sched.totalInterest);
  assert.deepEqual(plan.paidInstallments, [1, 2, 3, 4, 5, 6]);
  assert.equal(Object.keys(plan.paidTxIds).length, 6);
  assert.equal(buildAmortizationSchedule(plan).installments.every((i) => i.paid), true);
});

test('cuota sin intereses (MSI): sin línea de intereses', () => {
  const { state, plan, bank } = makeState();
  plan.annualRate = 0;
  const inst = buildAmortizationSchedule(plan).installments[0];
  const tx = buildInstallmentPaymentTx(state, plan, inst, { fromAccountId: bank.id, dateISO: '2026-02-10' });
  assert.equal(tx.lines.length, 2);
  assert.equal(state.accounts.some((a) => a.id === INTEREST_EXPENSE_ACCOUNT.id), false);
});

test('marcar y desmarcar guarda y quita el vínculo con el asiento', () => {
  const { plan } = makeState();
  setInstallmentPaid(plan, 2, true, 'tx_a');
  setInstallmentPaid(plan, 1, true);
  assert.deepEqual(plan.paidInstallments, [1, 2]);
  assert.deepEqual(plan.paidTxIds, { 2: 'tx_a' });
  setInstallmentPaid(plan, 2, false);
  assert.deepEqual(plan.paidInstallments, [1]);
  assert.deepEqual(plan.paidTxIds, {});
});

test('errores claros: cuenta de pago inválida, fecha mala o deuda borrada', () => {
  const { state, plan, tdc, bank } = makeState();
  const inst = buildAmortizationSchedule(plan).installments[0];
  assert.throws(() => buildInstallmentPaymentTx(state, plan, inst, { fromAccountId: tdc.id }), /cuenta con la que pagaste/);
  assert.throws(() => buildInstallmentPaymentTx(state, plan, inst, { fromAccountId: 'acc_comida' }), /cuenta con la que pagaste/);
  assert.throws(() => buildInstallmentPaymentTx(state, plan, inst, { fromAccountId: bank.id, dateISO: '10/02/2026' }), /fecha/);
  assert.throws(() => buildInstallmentPaymentTx(state, { ...plan, accountId: 'nada' }, inst, { fromAccountId: bank.id }), /ya no existe/);
});
