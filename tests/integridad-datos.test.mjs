/**
 * Que la información no se pierda ni se descuadre:
 * ids repetidos, asientos que sobreviven a SQLite, compras cuyo asiento se borró,
 * y descargas de precios que no pisan lo que el usuario guardó mientras tanto.
 * Ejecutar con:  node --test "tests/*.test.mjs"
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';
import { ensureUniqueIds, sanitizeState, parseBackupJSON, getInitialState } from '../js/storage.js';
import { ensureSQLiteSchema, writeStateToDatabase, readStateFromDatabase } from '../js/sqlite-db.js';
import {
  syncLotLedgerOnEdit,
  removeLotFromLedger,
  applyMarketRefresh,
} from '../js/investments.js';
import { buildTAccounts, DEFAULT_ACCOUNTS } from '../js/accounting.js';

/* ---------- sql.js (el mismo archivo que usa la app) ---------- */
const vendorFile = fileURLToPath(new URL('../vendor/sql-wasm.js', import.meta.url));
const sqlModule = { exports: {} };
// eslint-disable-next-line no-new-func
new Function('module', 'exports', 'require', '__dirname', '__filename', readFileSync(vendorFile, 'utf8'))(
  sqlModule, sqlModule.exports, createRequire(import.meta.url), dirname(vendorFile), vendorFile
);
const SQL = await sqlModule.exports({ locateFile: (f) => `${dirname(vendorFile)}/${f}` });

/** Guarda en SQLite y vuelve a leer, como al cerrar y abrir la app. */
function roundTrip(state) {
  const db = new SQL.Database();
  ensureSQLiteSchema(db);
  writeStateToDatabase(db, state);
  const out = sanitizeState(readStateFromDatabase(db));
  db.close();
  return out;
}

const accounts = structuredClone(DEFAULT_ACCOUNTS);
const bal = (state, id) =>
  buildTAccounts(state.transactions, state.accounts || accounts, 'all').tAccounts.find((t) => t.account.id === id).balanceSigned;

function stateWithPurchase() {
  const s = getInitialState();
  s.transactions = [
    { id: 'init', kind: 'saldo_inicial', date: '2026-01-01', amount: 20000, concept: 'Saldo inicial GBM+', debitAccountId: 'acc_gbm_cash', creditAccountId: 'acc_capital' },
    // Compra simple de 2 líneas, como la registra la app
    { id: 'buy1', kind: 'transferencia', date: '2026-03-01', amount: 1500, concept: 'Compra AMXB (América Móvil)',
      debitAccountId: 'acc_inversiones', creditAccountId: 'acc_gbm_cash',
      lines: [
        { accountId: 'acc_inversiones', side: 'debit', amount: 1500 },
        { accountId: 'acc_gbm_cash', side: 'credit', amount: 1500 },
      ] },
  ];
  s.investments = [
    { id: 'l1', ticker: 'AMXB', name: 'América Móvil', assetType: 'accion', currency: 'MXN', quantity: 100, buyPrice: 15, totalInvested: 1500, date: '2026-03-01', ledgerTxId: 'buy1', ledgerSourceAccountId: 'acc_gbm_cash' },
  ];
  return s;
}

/* ---------- ids ---------- */

test('ids: un registro sin id recibe uno nuevo y se conserva', () => {
  const s = { transactions: [{ id: 'a', amount: 1 }, { amount: 2 }, { id: '', amount: 3 }] };
  assert.equal(ensureUniqueIds(s), 2);
  assert.equal(s.transactions.length, 3);
  const ids = s.transactions.map((t) => t.id);
  assert.equal(new Set(ids).size, 3);
  assert.ok(ids.every((id) => typeof id === 'string' && id.length > 0));
});

test('ids: una copia exacta se quita y un registro distinto con el mismo id se renombra', () => {
  const s = {
    transactions: [
      { id: 'x', amount: 10, concept: 'A' },
      { id: 'x', amount: 10, concept: 'A' }, // copia exacta
      { id: 'x', amount: 99, concept: 'B' }, // otro asiento con el mismo id
    ],
  };
  ensureUniqueIds(s);
  assert.equal(s.transactions.length, 2);
  assert.equal(s.transactions[0].id, 'x');
  assert.notEqual(s.transactions[1].id, 'x');
  assert.equal(s.transactions[1].concept, 'B');
});

test('respaldo con ids repetidos y sin id: se restaura y SE PUEDE GUARDAR en SQLite', () => {
  const s = stateWithPurchase();
  s.transactions.push({ ...s.transactions[0], concept: 'Otro con id repetido' });
  s.transactions.push({ kind: 'gasto', date: '2026-03-02', amount: 50, concept: 'Sin id', debitAccountId: 'acc_gbm_cash', creditAccountId: 'acc_capital' });
  s.transactions.push({ kind: 'gasto', date: '2026-03-03', amount: 60, concept: 'Sin id 2', debitAccountId: 'acc_gbm_cash', creditAccountId: 'acc_capital' });
  const { state } = parseBackupJSON(JSON.stringify({ data: s }));
  assert.equal(state.transactions.length, 5);
  const back = roundTrip(state); // antes: "UNIQUE constraint failed: transactions.id"
  assert.equal(back.transactions.length, 5);
});

test('un id repetido que aparece con la app abierta tampoco rompe el guardado', () => {
  const s = stateWithPurchase();
  s.tasks = [{ id: 't1', title: 'A' }, { id: 't1', title: 'B' }];
  ensureUniqueIds(s); // lo hace writeStateNow antes de cada guardado
  assert.doesNotThrow(() => roundTrip(s));
});

/* ---------- asientos que pasan por SQLite ---------- */

test('las líneas de un asiento de 2 líneas sobreviven a guardar y abrir', () => {
  const back = roundTrip(stateWithPurchase());
  const tx = back.transactions.find((t) => t.id === 'buy1');
  assert.equal(tx.lines?.length, 2);
  // Asientos simples sin líneas también quedan con las suyas, iguales a cargo/abono
  const init = back.transactions.find((t) => t.id === 'init');
  assert.deepEqual(init.lines.map((l) => [l.accountId, l.side, l.amount]), [
    ['acc_gbm_cash', 'debit', 20000],
    ['acc_capital', 'credit', 20000],
  ]);
});

test('después de reabrir, editar una compra corrige su asiento original (sin ajustes extra)', () => {
  const s = roundTrip(stateWithPurchase());
  const oldLot = s.investments[0];
  const res = syncLotLedgerOnEdit(s, oldLot, { ...oldLot, buyPrice: 16, totalInvested: 1600 }, 20);
  assert.equal(res.action, 'updated');
  assert.equal(s.transactions.length, 2);
  assert.equal(s.transactions.find((t) => t.id === 'buy1').amount, 1600);
  assert.equal(bal(s, 'acc_gbm_cash'), 18400);
});

test('después de reabrir, borrar una compra elimina su asiento (sin reversa con fecha de hoy)', () => {
  const s = roundTrip(stateWithPurchase());
  const res = removeLotFromLedger(s, s.investments[0], 20);
  assert.equal(res.action, 'deleted');
  assert.equal(s.transactions.length, 1);
  assert.equal(bal(s, 'acc_gbm_cash'), 20000);
});

test('una compra cuyo asiento viejo no tiene líneas (solo cargo/abono) se encuentra igual', () => {
  const s = stateWithPurchase();
  delete s.transactions[1].lines;
  const res = removeLotFromLedger(s, s.investments[0], 20);
  assert.equal(res.action, 'deleted');
  assert.equal(bal(s, 'acc_gbm_cash'), 20000);
});

test('si el asiento de la compra se borró en Contabilidad, borrar la compra NO crea dinero', () => {
  const s = stateWithPurchase();
  s.transactions = s.transactions.filter((t) => t.id !== 'buy1'); // borrado a mano
  const res = removeLotFromLedger(s, s.investments[0], 20);
  assert.equal(res.action, 'none');
  assert.equal(bal(s, 'acc_gbm_cash'), 20000); // antes: $21,500
  assert.equal(bal(s, 'acc_inversiones'), 0); // antes: −$1,500
});

test('si el asiento de la compra se borró, editar la compra no crea ajustes', () => {
  const s = stateWithPurchase();
  s.transactions = s.transactions.filter((t) => t.id !== 'buy1');
  const oldLot = s.investments[0];
  const res = syncLotLedgerOnEdit(s, oldLot, { ...oldLot, totalInvested: 1600 }, 20);
  assert.equal(res.action, 'none');
  assert.equal(s.transactions.length, 1);
});

/* ---------- descargas de precios ---------- */

test('una descarga de precios no borra claves de API guardadas mientras corría', () => {
  const state = {
    marketQuotes: { BTC: { price: 1 } },
    marketHistory: {},
    marketSettings: { usdMxn: 18, finnhubKey: '', sicProxyUrl: 'https://p' },
  };
  const before = { quotes: state.marketQuotes, history: state.marketHistory };
  const startedWith = { ...state.marketSettings };
  // Mientras descarga, el usuario guarda su clave
  state.marketSettings = { ...state.marketSettings, finnhubKey: 'NUEVA' };
  const result = {
    marketQuotes: { ...before.quotes, BTC: { price: 2 } },
    marketSettings: { ...startedWith, usdMxn: 19.5, usdMxnUpdatedAt: 123, usdMxnSource: 'X' },
    fxUpdated: true,
  };
  applyMarketRefresh(state, before, result, { marketHistory: {} });
  assert.equal(state.marketSettings.finnhubKey, 'NUEVA');
  assert.equal(state.marketSettings.usdMxn, 19.5);
  assert.equal(state.marketQuotes.BTC.price, 2);
});

test('un precio manual guardado durante la descarga se conserva si ese ticker no se descargó', () => {
  const quotes = { VOO: { price: 500, source: 'live' }, BTC: { price: 1 } };
  const state = { marketQuotes: quotes, marketHistory: {}, marketSettings: {} };
  const before = { quotes, history: {} };
  state.marketQuotes = { ...quotes, VOO: { price: 555, source: 'manual' } }; // el usuario lo cambia
  const result = { marketQuotes: { ...quotes, BTC: { price: 2 } }, fxUpdated: false }; // VOO falló
  applyMarketRefresh(state, before, result, null);
  assert.equal(state.marketQuotes.VOO.price, 555);
  assert.equal(state.marketQuotes.BTC.price, 2);
});
