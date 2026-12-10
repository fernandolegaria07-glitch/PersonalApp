/**
 * Paso 3 (eficiencia): el caché de dibujado no cambia resultados y nunca entrega datos viejos;
 * las descargas paralelas respetan el límite.   node --test "tests/*.test.mjs"
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withDerivedCache, memoDerived, isDerivedCacheActive } from '../js/derived-cache.js';
import { buildTAccounts, DEFAULT_ACCOUNTS } from '../js/accounting.js';
import { computePortfolioSummary, runWithConcurrency } from '../js/investments.js';

const accounts = structuredClone(DEFAULT_ACCOUNTS);
const tx = (id, amount) => ({ id, date: '2026-01-05', amount, lines: [
  { accountId: 'acc_comida', side: 'debit', amount },
  { accountId: 'acc_banco', side: 'credit', amount },
] });

test('dentro de un dibujado, el mismo cálculo se hace una sola vez', () => {
  let calls = 0;
  withDerivedCache(() => {
    const a = memoDerived('x', [1, 'a'], () => { calls += 1; return { v: 1 }; });
    const b = memoDerived('x', [1, 'a'], () => { calls += 1; return { v: 2 }; });
    assert.equal(a, b);
    memoDerived('x', [2, 'a'], () => { calls += 1; return {}; }); // otra clave → otro cálculo
  });
  assert.equal(calls, 2);
});

test('fuera del dibujado no se memoriza nada (siempre datos frescos)', () => {
  let calls = 0;
  memoDerived('y', [1], () => { calls += 1; });
  memoDerived('y', [1], () => { calls += 1; });
  assert.equal(calls, 2);
  assert.equal(isDerivedCacheActive(), false);
});

test('el caché se descarta aunque el dibujado falle', () => {
  assert.throws(() => withDerivedCache(() => { throw new Error('boom'); }));
  assert.equal(isDerivedCacheActive(), false);
});

test('Cuentas T con caché dan exactamente lo mismo que sin caché', () => {
  const transactions = [tx('a', 100), tx('b', 250.5)];
  const plain = buildTAccounts(transactions, accounts, 'all');
  const cached = withDerivedCache(() => buildTAccounts(transactions, accounts, 'all'));
  assert.deepEqual(cached, plain);
});

test('un asiento agregado después del dibujado sí se refleja (no hay datos viejos)', () => {
  const transactions = [tx('a', 100)];
  const bal = () => buildTAccounts(transactions, accounts, 'all').tAccounts.find((t) => t.account.id === 'acc_comida').balanceSigned;
  assert.equal(withDerivedCache(bal), 100);
  transactions.push(tx('b', 50));
  assert.equal(withDerivedCache(bal), 150);
});

test('dentro de un mismo dibujado, el portafolio se reutiliza (mismo objeto)', () => {
  const lots = [{ id: 'l', ticker: 'VOO', assetType: 'etf', currency: 'USD', quantity: 1, buyPrice: 500, totalInvested: 500, fxRate: 18, date: '2026-01-01' }];
  const quotes = {};
  const settings = { usdMxn: 18 };
  withDerivedCache(() => {
    const p1 = computePortfolioSummary(lots, quotes, settings);
    const p2 = computePortfolioSummary(lots, quotes, settings);
    assert.equal(p1, p2);
  });
  // Cambia el tipo de cambio → el siguiente dibujado recalcula
  const before = withDerivedCache(() => computePortfolioSummary(lots, quotes, settings).totalCurrentValueMXN);
  settings.usdMxn = 20;
  const after = withDerivedCache(() => computePortfolioSummary(lots, quotes, settings).totalCurrentValueMXN);
  assert.equal(before, 9000);
  assert.equal(after, 10000);
});

test('descargas paralelas: nunca más de 4 a la vez y todas se completan', async () => {
  let active = 0;
  let maxActive = 0;
  const done = [];
  await runWithConcurrency([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 4, async (n) => {
    active += 1;
    maxActive = Math.max(maxActive, active);
    try {
      await new Promise((r) => setTimeout(r, 5));
      if (n === 3) throw new Error('falla un activo');
      done.push(n);
    } finally {
      active -= 1;
    }
  });
  assert.equal(maxActive, 4);
  assert.equal(done.length, 9); // el que falla no detiene a los demás
});
