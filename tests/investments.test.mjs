/**
 * Pruebas del motor de inversiones. Ejecutar con:  node --test "tests/*.test.mjs"
 * (sin dependencias; usa el runner nativo de Node 18+)
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  computePortfolioSummary,
  executeInvestmentSale,
  consumeLotsFIFO,
  migrateInvestmentLots,
  holdingKeyOf,
  roundQty,
} from '../js/investments.js';
import { buildTAccounts, DEFAULT_ACCOUNTS } from '../js/accounting.js';

const accounts = structuredClone(DEFAULT_ACCOUNTS);

test('cantidades fraccionarias de cripto no se redondean a 0', () => {
  const lots = [{ id: 'a', ticker: 'BTC', assetType: 'cripto', currency: 'USD', quantity: 0.0035, buyPrice: 60000, totalInvested: 210, fxRate: 18, date: '2026-01-10' }];
  const quotes = { BTC: { price: 90000, currency: 'USD', provider: 'Binance', source: 'live' } };
  const p = computePortfolioSummary(lots, quotes, { usdMxn: 18 });
  assert.equal(p.holdings[0].totalQuantity, 0.0035);
  assert.equal(p.holdings[0].avgBuyPriceNative, 60000);
  assert.equal(p.holdings[0].currentValueMXN, round(0.0035 * 90000 * 18));
});

test('se puede vender una fracción de cripto', () => {
  const state = {
    investments: [{ id: 'a', ticker: 'BTC', assetType: 'cripto', currency: 'USD', quantity: 0.0035, buyPrice: 60000, totalInvested: 210, fxRate: 18, date: '2026-01-10' }],
    marketSettings: { usdMxn: 18 },
    transactions: [],
    accounts,
  };
  const key = holdingKeyOf(state.investments[0]);
  const { saleRecord } = executeInvestmentSale(state, { holdingKey: key, quantityToSell: 0.0015, grossProceedsMXN: 2430, recordInLedger: false });
  assert.equal(saleRecord.costBasisMXN, round(210 * (0.0015 / 0.0035) * 18));
  assert.equal(state.investments[0].quantity, 0.002);
});

test('el costo en USD usa el tipo de cambio de COMPRA, no el de hoy', () => {
  // Pagué 1,000 USD a $20 = $20,000 MXN. Hoy el dólar está en $18 y el precio no cambió.
  const lots = [{ id: 'v', ticker: 'VOO', assetType: 'etf', currency: 'USD', quantity: 2, buyPrice: 500, totalInvested: 1000, fxRate: 20, date: '2025-01-01' }];
  const p = computePortfolioSummary(lots, {}, { usdMxn: 18 });
  assert.equal(p.totalInvestedMXN, 20000);
  assert.equal(p.totalCurrentValueMXN, 18000);
  assert.equal(p.totalGainMXN, -2000);
  assert.equal(p.totalPriceGainMXN, 0);
  assert.equal(p.totalFxGainMXN, -2000);
});

test('el desglose precio + dólar − comisión suma la ganancia total', () => {
  const lots = [{ id: 'v', ticker: 'VOO', assetType: 'etf', currency: 'USD', quantity: 2, buyPrice: 500, totalInvested: 1000, fxRate: 17.5, buyCommissionMXN: 50, date: '2025-01-01' }];
  const quotes = { VOO: { price: 560, currency: 'USD', source: 'live', provider: 'Yahoo (EE. UU.)' } };
  const p = computePortfolioSummary(lots, quotes, { usdMxn: 18.3 });
  const h = p.holdings[0];
  assert.equal(round(h.priceGainMXN + h.fxGainMXN - h.buyCommissionMXN), h.gainMXN);
  assert.equal(h.totalInvestedMXN, 17550); // 1000 × 17.5 + 50 de comisión
});

test('FIFO: vende primero el lote más antiguo con su propio tipo de cambio', () => {
  const lots = [
    { id: 'nuevo', ticker: 'AAPL', assetType: 'accion', currency: 'USD', quantity: 1, totalInvested: 200, fxRate: 19, date: '2026-03-01' },
    { id: 'viejo', ticker: 'AAPL', assetType: 'accion', currency: 'USD', quantity: 1, totalInvested: 150, fxRate: 17, date: '2025-03-01', buyCommissionMXN: 10 },
  ];
  const r = consumeLotsFIFO(lots, holdingKeyOf(lots[0]), 1.5, 18);
  // viejo completo: 150×17+10 = 2560 ; medio nuevo: 100×19 = 1900
  assert.equal(r.costBasisMXN, 4460);
  assert.equal(r.updatedLots.length, 1);
  assert.equal(r.updatedLots[0].id, 'nuevo');
  assert.equal(r.updatedLots[0].quantity, 0.5);
  assert.equal(r.updatedLots[0].totalInvested, 100);
});

test('venta con asiento contable cuadra y cancela exactamente 104 Inversiones', () => {
  const state = {
    investments: [{ id: 'v', ticker: 'VOO', assetType: 'etf', currency: 'USD', quantity: 2, totalInvested: 1000, fxRate: 20, buyCommissionMXN: 58, date: '2025-01-01' }],
    marketSettings: { usdMxn: 18 },
    accounts,
    transactions: [
      { id: 'buy', date: '2025-01-01', concept: 'Compra VOO (x)', lines: [
        { accountId: 'acc_inversiones', side: 'debit', amount: 20058 },
        { accountId: 'acc_gbm_cash', side: 'credit', amount: 20058 },
      ] },
    ],
  };
  executeInvestmentSale(state, { holdingKey: holdingKeyOf(state.investments[0]), quantityToSell: 2, grossProceedsMXN: 21000, commissionMXN: 61, taxMXN: 88, recordInLedger: true });
  const { tAccounts, totals } = buildTAccounts(state.transactions, accounts, 'all');
  assert.ok(totals.isBalanced);
  assert.equal(tAccounts.find((t) => t.account.id === 'acc_inversiones').balanceSigned, 0);
  assert.equal(tAccounts.find((t) => t.account.id === 'acc_capital').balanceSigned, 0);
  assert.equal(tAccounts.find((t) => t.account.id === 'acc_ganancia_inv').balanceSigned, 942); // 21000 − 20058
});

test('migración recupera el tipo de cambio del asiento de compra antiguo', () => {
  const state = {
    investments: [
      { id: 'l1', ticker: 'VOO', currency: 'USD', assetType: 'etf', quantity: 2, totalInvested: 1000, date: '2025-05-02' },
      { id: 'l2', ticker: 'MSFT', currency: 'USD', assetType: 'accion', quantity: 1, totalInvested: 400, date: '2025-06-01' },
      { id: 'l3', ticker: 'WALMEX', currency: 'MXN', assetType: 'accion', quantity: 10, totalInvested: 600, date: '2025-06-01' },
    ],
    transactions: [
      { id: 'tx1', date: '2025-05-02', concept: 'Compra VOO (Vanguard)', lines: [
        { accountId: 'acc_inversiones', side: 'debit', amount: 19523.4 },
        { accountId: 'acc_impuestos_inv', side: 'debit', amount: 20 },
        { accountId: 'acc_gbm_cash', side: 'credit', amount: 19543.4 },
      ] },
    ],
  };
  assert.equal(migrateInvestmentLots(state), 1);
  assert.equal(state.investments[0].fxRate, 19.5234);
  assert.equal(state.investments[0].ledgerTxId, 'tx1');
  assert.equal(state.investments[1].fxRate, undefined); // sin asiento: queda marcado como faltante
  assert.equal(migrateInvestmentLots(state), 0); // idempotente

  const p = computePortfolioSummary(state.investments, {}, { usdMxn: 18 });
  assert.equal(p.missingFxLots, 1);
});

test('roundQty conserva 8 decimales', () => {
  assert.equal(roundQty(0.123456789), 0.12345679);
  assert.equal(roundQty(0.1 + 0.2), 0.3);
});

function round(n) {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}
