/**
 * Editar / borrar compras mantiene Cuentas T cuadradas.  node --test "tests/*.test.mjs"
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  syncLotLedgerOnEdit,
  removeLotFromLedger,
  migrateInvestmentLots,
  executeInvestmentSale,
  holdingKeyOf,
} from '../js/investments.js';
import { buildTAccounts, DEFAULT_ACCOUNTS } from '../js/accounting.js';

const accounts = structuredClone(DEFAULT_ACCOUNTS);
const bal = (state, id) => buildTAccounts(state.transactions, accounts, 'all').tAccounts.find((t) => t.account.id === id).balanceSigned;
const balanced = (state) => buildTAccounts(state.transactions, accounts, 'all').totals.isBalanced;

function makeState() {
  // GBM+ con $30,000; compra de 2 VOO por 1,000 USD a $19.50 + $30 comisión = $19,530
  const lot = { id: 'l1', ticker: 'VOO', name: 'Vanguard', assetType: 'etf', currency: 'USD', quantity: 2, buyPrice: 500, totalInvested: 1000, fxRate: 19.5, buyCommissionMXN: 30, date: '2026-02-01', ledgerTxId: 'buy1', ledgerSourceAccountId: 'acc_gbm_cash' };
  return {
    accounts,
    marketSettings: { usdMxn: 18 },
    investments: [lot],
    transactions: [
      { id: 'init', date: '2026-01-01', concept: 'Saldo inicial GBM+', lines: [
        { accountId: 'acc_gbm_cash', side: 'debit', amount: 30000 },
        { accountId: 'acc_capital', side: 'credit', amount: 30000 },
      ] },
      { id: 'buy1', date: '2026-02-01', concept: 'Compra VOO (Vanguard)', amount: 19530, lines: [
        { accountId: 'acc_inversiones', side: 'debit', amount: 19530 },
        { accountId: 'acc_gbm_cash', side: 'credit', amount: 19530 },
      ] },
    ],
  };
}

test('editar el tipo de cambio ajusta el asiento de compra por la diferencia', () => {
  const state = makeState();
  const oldLot = state.investments[0];
  const newLot = { ...oldLot, fxRate: 20 }; // 1000 × 20 + 30 = 20,030 → +500
  const res = syncLotLedgerOnEdit(state, oldLot, newLot, 18);
  assert.equal(res.action, 'updated');
  assert.equal(res.deltaMXN, 500);
  assert.equal(bal(state, 'acc_inversiones'), 20030);
  assert.equal(bal(state, 'acc_gbm_cash'), 9970);
  assert.equal(state.transactions.length, 2); // no crea asientos extra
  assert.ok(balanced(state));
});

test('editar la fecha mueve también la fecha del asiento', () => {
  const state = makeState();
  const oldLot = state.investments[0];
  syncLotLedgerOnEdit(state, oldLot, { ...oldLot, date: '2026-02-05' }, 18);
  assert.equal(state.transactions.find((t) => t.id === 'buy1').date, '2026-02-05');
});

test('editar una compra sin asiento vinculado no toca Cuentas T', () => {
  const state = makeState();
  const oldLot = { ...state.investments[0], ledgerTxId: null };
  const res = syncLotLedgerOnEdit(state, oldLot, { ...oldLot, fxRate: 21 }, 18);
  assert.equal(res.action, 'none');
  assert.equal(bal(state, 'acc_inversiones'), 19530);
});

test('si el asiento fue archivado por un cierre, crea un ajuste en lugar de modificar el pasado', () => {
  const state = makeState();
  // Un cierre real guarda el asiento original en closedPeriods[].archivedTransactions
  state.closedPeriods = [{ id: 'p1', archivedTransactions: state.transactions.filter((t) => t.id === 'buy1') }];
  state.transactions = state.transactions.filter((t) => t.id !== 'buy1');
  state.transactions.push({ id: 'open', date: '2026-03-01', concept: 'Apertura', lines: [
    { accountId: 'acc_inversiones', side: 'debit', amount: 19530 },
    { accountId: 'acc_gbm_cash', side: 'credit', amount: 19530 },
  ] });
  const oldLot = state.investments[0];
  const res = syncLotLedgerOnEdit(state, oldLot, { ...oldLot, quantity: 1.5, totalInvested: 750 }, 18); // 750×19.5+30 = 14,655
  assert.equal(res.action, 'adjusted');
  assert.equal(res.deltaMXN, -4875);
  assert.equal(bal(state, 'acc_inversiones'), 14655);
  assert.ok(balanced(state));
});

test('borrar una compra intacta elimina su asiento y regresa el dinero', () => {
  const state = makeState();
  const res = removeLotFromLedger(state, state.investments[0], 18);
  assert.equal(res.action, 'deleted');
  assert.equal(res.accountId, 'acc_gbm_cash');
  assert.equal(bal(state, 'acc_inversiones'), 0);
  assert.equal(bal(state, 'acc_gbm_cash'), 30000);
});

test('borrar el resto de una compra parcialmente vendida registra reversa solo del costo restante', () => {
  const state = makeState();
  executeInvestmentSale(state, { holdingKey: holdingKeyOf(state.investments[0]), quantityToSell: 1, grossProceedsMXN: 10000, recordInLedger: true });
  assert.equal(bal(state, 'acc_inversiones'), 9765); // queda la mitad del costo

  const res = removeLotFromLedger(state, state.investments[0], 18);
  assert.equal(res.action, 'reversed');
  assert.equal(res.amountMXN, 9765);
  assert.equal(bal(state, 'acc_inversiones'), 0);
  assert.ok(state.transactions.some((t) => t.id === 'buy1')); // la compra original se conserva (ya hubo venta)
  assert.ok(balanced(state));
});

test('la migración vincula compras antiguas en pesos con su asiento', () => {
  const state = {
    investments: [{ id: 'm1', ticker: 'WALMEX', currency: 'MXN', assetType: 'accion', quantity: 10, totalInvested: 650, date: '2025-04-10' }],
    transactions: [
      { id: 'otra', date: '2025-04-10', concept: 'Compra WALMEX (otra)', lines: [
        { accountId: 'acc_inversiones', side: 'debit', amount: 999 },
        { accountId: 'acc_banco', side: 'credit', amount: 999 },
      ] },
      { id: 'wm', date: '2025-04-10', concept: 'Compra WALMEX (Walmart)', lines: [
        { accountId: 'acc_inversiones', side: 'debit', amount: 650 },
        { accountId: 'acc_impuestos_inv', side: 'debit', amount: 7.54 },
        { accountId: 'acc_banco', side: 'credit', amount: 657.54 },
      ] },
    ],
  };
  assert.equal(migrateInvestmentLots(state), 1);
  assert.equal(state.investments[0].ledgerTxId, 'wm'); // el monto debe coincidir, no solo el nombre
  assert.equal(state.investments[0].ledgerSourceAccountId, 'acc_banco');
});

test('editar un asiento antiguo con línea de comisión conserva esa línea', () => {
  const state = {
    accounts,
    investments: [],
    transactions: [{ id: 'wm', date: '2025-04-10', concept: 'Compra WALMEX (Walmart)', lines: [
      { accountId: 'acc_inversiones', side: 'debit', amount: 650 },
      { accountId: 'acc_impuestos_inv', side: 'debit', amount: 7.54 },
      { accountId: 'acc_banco', side: 'credit', amount: 657.54 },
    ] }],
  };
  const oldLot = { id: 'm1', ticker: 'WALMEX', name: 'Walmart', currency: 'MXN', assetType: 'accion', quantity: 10, totalInvested: 650, date: '2025-04-10', ledgerTxId: 'wm' };
  syncLotLedgerOnEdit(state, oldLot, { ...oldLot, quantity: 11, totalInvested: 715 }, 18);
  const tx = state.transactions[0];
  assert.deepEqual(tx.lines.map((l) => l.amount), [715, 7.54, 722.54]);
  assert.equal(tx.amount, 722.54);
  assert.ok(balanced(state));
});
