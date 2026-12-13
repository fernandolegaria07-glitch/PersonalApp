/**
 * Ventas de inversiones (QA diciembre 2026): centavos en ventas parciales en USD,
 * deshacer una venta y "En vivo" solo con el mercado abierto.
 * Ejecutar con:  node --test "tests/*.test.mjs"
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  executeInvestmentSale,
  undoInvestmentSale,
  canUndoInvestmentSale,
  computePortfolioSummary,
  getMarketSession,
  getLotCostMXN,
  holdingKeyOf,
} from '../js/investments.js';
import { buildTAccounts, DEFAULT_ACCOUNTS, round2 } from '../js/accounting.js';

const bal = (state, id) => buildTAccounts(state.transactions, state.accounts, 'all').tAccounts.find((t) => t.account.id === id)?.balanceSigned || 0;
const portfolioCost = (state) => round2(state.investments.reduce((s, l) => s + getLotCostMXN(l, 18), 0));

/** Compra registrada en 104 contra GBM+, como lo hace la app. */
function stateWithLots(lots) {
  const accounts = structuredClone(DEFAULT_ACCOUNTS);
  const cost = round2(lots.reduce((s, l) => s + getLotCostMXN(l, 18), 0));
  return {
    accounts,
    marketSettings: { usdMxn: 18 },
    investments: lots.map((l) => ({ ...l })),
    investmentSales: [],
    transactions: [
      { id: 'fondeo', date: '2026-01-01', lines: [
        { accountId: 'acc_gbm_cash', side: 'debit', amount: 100000 },
        { accountId: 'acc_capital', side: 'credit', amount: 100000 },
      ] },
      { id: 'compra', date: '2026-01-02', lines: [
        { accountId: 'acc_inversiones', side: 'debit', amount: cost },
        { accountId: 'acc_gbm_cash', side: 'credit', amount: cost },
      ] },
    ],
  };
}

const BTC = { id: 'btc1', ticker: 'BTC', assetType: 'cripto', currency: 'USD', quantity: 0.00012345, buyPrice: 97000.12, totalInvested: 11.974515, fxRate: 18.1234, date: '2026-01-02' };

/* ---------- Centavos ---------- */

test('venta parcial en USD: 104 y el portafolio quedan iguales al centavo (caso del QA)', () => {
  const state = stateWithLots([BTC]);
  const key = holdingKeyOf(BTC);
  executeInvestmentSale(state, { holdingKey: key, quantityToSell: 0.00006, grossProceedsMXN: 110, date: '2026-02-01' });
  assert.equal(bal(state, 'acc_inversiones'), portfolioCost(state), 'después de la venta parcial');

  executeInvestmentSale(state, { holdingKey: key, quantityToSell: 0.00006345, grossProceedsMXN: 120, date: '2026-03-01' });
  assert.equal(state.investments.length, 0);
  assert.equal(bal(state, 'acc_inversiones'), 0, 'sin lotes no quedan centavos en 104');
  assert.ok(buildTAccounts(state.transactions, state.accounts, 'all').totals.isBalanced);
});

test('muchas ventas parciales seguidas no acumulan diferencias', () => {
  const lot = { id: 'voo', ticker: 'VOO', assetType: 'etf', currency: 'USD', quantity: 7, totalInvested: 3333.33, fxRate: 19.4567, buyCommissionMXN: 33.33, date: '2026-01-02' };
  const state = stateWithLots([lot]);
  for (let i = 0; i < 6; i += 1) {
    executeInvestmentSale(state, { holdingKey: holdingKeyOf(lot), quantityToSell: 1, grossProceedsMXN: 9500 });
    assert.equal(bal(state, 'acc_inversiones'), portfolioCost(state), `venta ${i + 1}`);
  }
});

/* ---------- Deshacer ---------- */

test('deshacer una venta parcial regresa los títulos, el costo y el dinero', () => {
  const lot = { id: 'voo', ticker: 'VOO', assetType: 'etf', currency: 'USD', quantity: 3, totalInvested: 1500, fxRate: 20, buyCommissionMXN: 60, date: '2026-01-02' };
  const state = stateWithLots([lot]);
  const before = { inv: bal(state, 'acc_inversiones'), gbm: bal(state, 'acc_gbm_cash'), txs: state.transactions.length };
  const { saleRecord } = executeInvestmentSale(state, { holdingKey: holdingKeyOf(lot), quantityToSell: 1, grossProceedsMXN: 11000, taxMXN: 100 });
  assert.equal(state.investments[0].quantity, 2);

  const res = undoInvestmentSale(state, saleRecord.id);
  assert.equal(res.ledger, 'deleted');
  assert.equal(state.investments.length, 1);
  assert.equal(state.investments[0].quantity, 3);
  assert.equal(state.investments[0].totalInvested, 1500);
  assert.equal(state.investments[0].buyCommissionMXN, 60);
  assert.equal(state.investmentSales.length, 0);
  assert.equal(state.transactions.length, before.txs);
  assert.equal(bal(state, 'acc_inversiones'), before.inv);
  assert.equal(bal(state, 'acc_gbm_cash'), before.gbm);
});

test('deshacer una venta total regresa los lotes que se habían borrado', () => {
  const lots = [
    { id: 'a', ticker: 'AMXB', assetType: 'accion', currency: 'MXN', quantity: 100, totalInvested: 1500, date: '2026-01-02' },
    { id: 'b', ticker: 'AMXB', assetType: 'accion', currency: 'MXN', quantity: 50, totalInvested: 900, date: '2026-01-05' },
  ];
  const state = stateWithLots(lots);
  const { saleRecord } = executeInvestmentSale(state, { holdingKey: holdingKeyOf(lots[0]), quantityToSell: 150, grossProceedsMXN: 2700 });
  assert.equal(state.investments.length, 0);
  undoInvestmentSale(state, saleRecord.id);
  assert.deepEqual(state.investments.map((l) => [l.id, l.quantity, l.totalInvested]).sort(), [['a', 100, 1500], ['b', 50, 900]]);
  assert.equal(bal(state, 'acc_inversiones'), 2400);
});

test('solo se deshace la venta más reciente de cada activo', () => {
  const lot = { id: 'a', ticker: 'AMXB', assetType: 'accion', currency: 'MXN', quantity: 100, totalInvested: 1500, date: '2026-01-02' };
  const state = stateWithLots([lot]);
  const key = holdingKeyOf(lot);
  const first = executeInvestmentSale(state, { holdingKey: key, quantityToSell: 30, grossProceedsMXN: 500 }).saleRecord;
  first.createdAt -= 1000;
  const second = executeInvestmentSale(state, { holdingKey: key, quantityToSell: 30, grossProceedsMXN: 500 }).saleRecord;
  assert.equal(canUndoInvestmentSale(state, first.id).ok, false);
  assert.match(canUndoInvestmentSale(state, first.id).reason, /más reciente/);
  undoInvestmentSale(state, second.id);
  undoInvestmentSale(state, first.id);
  assert.equal(state.investments[0].quantity, 100);
  assert.equal(bal(state, 'acc_inversiones'), 1500);
});

test('no se deshace si ya gastaste el dinero de la venta', () => {
  const lot = { id: 'a', ticker: 'AMXB', assetType: 'accion', currency: 'MXN', quantity: 100, totalInvested: 1500, date: '2026-01-02' };
  const state = stateWithLots([lot]);
  const { saleRecord } = executeInvestmentSale(state, { holdingKey: holdingKeyOf(lot), quantityToSell: 100, grossProceedsMXN: 2000, destinationAccountId: 'acc_banco' });
  state.transactions.push({ id: 'gasto', date: '2026-02-01', lines: [
    { accountId: 'acc_comida', side: 'debit', amount: 1500 },
    { accountId: 'acc_banco', side: 'credit', amount: 1500 },
  ] });
  const check = canUndoInvestmentSale(state, saleRecord.id);
  assert.equal(check.ok, false);
  assert.match(check.reason, /ya usaste ese dinero/);
  assert.throws(() => undoInvestmentSale(state, saleRecord.id), /ya usaste ese dinero/);
  assert.equal(state.investments.length, 0, 'no se tocó nada');
});

test('venta archivada en un cierre: se registra el asiento inverso con fecha de hoy', () => {
  const lot = { id: 'a', ticker: 'AMXB', assetType: 'accion', currency: 'MXN', quantity: 100, totalInvested: 1500, date: '2026-01-02' };
  const state = stateWithLots([lot]);
  const { saleRecord, createdTx } = executeInvestmentSale(state, { holdingKey: holdingKeyOf(lot), quantityToSell: 100, grossProceedsMXN: 2000 });
  // Simula el cierre: el asiento de la venta queda archivado
  state.transactions = state.transactions.filter((t) => t.id !== createdTx.id);
  state.closedPeriods = [{ id: 'p1', archivedTransactions: [createdTx] }];
  const res = undoInvestmentSale(state, saleRecord.id, '2026-12-13');
  assert.equal(res.ledger, 'reversed');
  const rev = state.transactions.find((t) => t.id.startsWith('tx_saleundo_'));
  assert.equal(rev.date, '2026-12-13');
  for (const l of createdTx.lines) {
    assert.ok(rev.lines.some((r) => r.accountId === l.accountId && r.amount === l.amount && r.side !== l.side));
  }
  assert.equal(state.investments[0].quantity, 100);
});

test('venta de antes de esta versión (sin detalle de lotes): se rehace un lote con el mismo costo', () => {
  const state = stateWithLots([]);
  state.investmentSales = [{
    id: 'vieja', ticker: 'VOO', name: 'Vanguard', assetType: 'etf', currency: 'USD', quantitySold: 2,
    costBasisMXN: 18000, netProceedsMXN: 0, destinationAccountId: 'acc_gbm_cash', date: '2026-05-01', txId: null, createdAt: 1,
  }];
  undoInvestmentSale(state, 'vieja');
  assert.equal(state.investments.length, 1);
  assert.equal(state.investments[0].quantity, 2);
  assert.equal(getLotCostMXN(state.investments[0], 18), 18000);
  const p = computePortfolioSummary(state.investments, {}, { usdMxn: 18 });
  assert.equal(p.holdings[0].ticker, 'VOO');
});

/* ---------- Horario del mercado ---------- */

test('"En vivo" solo con el mercado abierto (NY, BMV y cripto 24/7)', () => {
  const at = (iso) => Date.parse(iso);
  // Lunes 14 dic 2026
  assert.equal(getMarketSession('accion', 'USD', at('2026-12-14T15:00:00Z')).open, true); // 10:00 NY
  assert.equal(getMarketSession('accion', 'USD', at('2026-12-14T14:00:00Z')).open, false); // 9:00 NY
  assert.equal(getMarketSession('etf', 'USD', at('2026-12-14T21:30:00Z')).open, false); // 16:30 NY
  assert.equal(getMarketSession('fibra', 'MXN', at('2026-12-14T15:00:00Z')).open, true); // 9:00 CDMX
  assert.equal(getMarketSession('accion', 'MXN', at('2026-12-14T21:10:00Z')).open, false); // 15:10 CDMX
  // Domingo 13 dic 2026
  assert.equal(getMarketSession('accion', 'USD', at('2026-12-13T16:00:00Z')).open, false);
  assert.equal(getMarketSession('cripto', 'USD', at('2026-12-13T03:00:00Z')).open, true);
  assert.equal(getMarketSession('accion', 'USD', at('2026-12-14T15:00:00Z')).market, 'Bolsa de NY');
});
