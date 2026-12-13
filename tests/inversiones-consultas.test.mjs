/**
 * Consultas de precios con la actualización cada minuto: USDT, reintentos, límites de cuotas,
 * respaldos del tipo de cambio y el proxy SIC que se puede apagar.
 * Internet simulado (fetch falso). Ejecutar con:  node --test "tests/*.test.mjs"
 */
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { refreshAllMarketData, refreshMarketHistory, fetchUsdMxnRate } from '../js/investments.js';
import { sanitizeState, DEFAULT_SIC_PROXY_URL } from '../js/storage.js';

let calls = [];
let handler = () => null;

const json = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

beforeEach(() => {
  calls = [];
  handler = () => null;
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    const res = handler(String(url));
    if (!res) throw new TypeError('Sin conexión (prueba)');
    return res;
  };
});

const lot = (ticker, assetType = 'cripto', currency = 'USD') => ({ id: ticker, ticker, assetType, currency, quantity: 1, totalInvested: 1 });
const noProxy = { sicProxyUrl: '', usdMxnUpdatedAt: Date.now() };

test('USDT tiene precio (antes quedaba vacío) y no consulta internet', async () => {
  const res = await refreshAllMarketData([lot('USDT')], {}, noProxy);
  assert.equal(res.marketQuotes.USDT?.price, 1);
  assert.equal(res.updatedCount, 1);
  assert.equal(calls.filter((u) => u.includes('binance') || u.includes('coingecko')).length, 0);
});

test('USDT no pide histórico a Binance (era un 400 cada minuto)', async () => {
  await refreshMarketHistory([lot('USDT')], {}, noProxy, { force: true });
  assert.equal(calls.length, 0);
});

test('un ticker que falla no se vuelve a pedir al minuto, pero 🔄 (force) sí lo reintenta', async () => {
  const investments = [lot('NOEXISTE1')];
  const first = await refreshAllMarketData(investments, {}, noProxy);
  assert.deepEqual(first.failedTickers, ['NOEXISTE1']);
  const afterFirst = calls.length;
  assert.ok(afterFirst > 0);

  const second = await refreshAllMarketData(investments, {}, noProxy);
  assert.equal(calls.length, afterFirst, 'no debe consultar de nuevo');
  assert.equal(second.skippedRecentFailures, 1);

  await refreshAllMarketData(investments, {}, noProxy, { force: true });
  assert.ok(calls.length > afterFirst, 'el botón 🔄 sí reintenta');
});

test('un histórico que falla se reintenta como máximo cada hora', async () => {
  const investments = [lot('NOEXISTE2')];
  await refreshMarketHistory(investments, {}, noProxy);
  const n = calls.length;
  assert.ok(n > 0);
  await refreshMarketHistory(investments, {}, noProxy);
  await refreshMarketHistory(investments, {}, noProxy);
  assert.equal(calls.length, n);
});

test('dólar: con datos recientes no se consultan servicios públicos cada minuto', async () => {
  handler = (u) => (u.includes('er-api') ? json({ rates: { MXN: 19.5 } }) : null);
  const res = await refreshAllMarketData([], {}, { sicProxyUrl: '', usdMxn: 19, usdMxnUpdatedAt: Date.now() - 60_000 });
  assert.equal(res.fxUpdated, false);
  assert.equal(calls.length, 0);

  // Después de 30 min sí
  const later = await refreshAllMarketData([], {}, { sicProxyUrl: '', usdMxn: 19, usdMxnUpdatedAt: Date.now() - 31 * 60_000 });
  assert.equal(later.fxUpdated, true);
  assert.equal(later.marketSettings.usdMxn, 19.5);
});

test('dólar: el respaldo Frankfurter usa su dirección nueva (la vieja era bloqueada por CORS)', async () => {
  handler = (u) => (u.startsWith('https://api.frankfurter.dev/v1/latest') ? json({ rates: { MXN: 19.9094 } }) : null);
  const fx = await fetchUsdMxnRate({ sicProxyUrl: '' });
  assert.equal(fx?.rate, 19.9094);
  assert.ok(!calls.some((u) => u.includes('frankfurter.app')));
});

test('proxy SIC: quitarlo en ⚡ API se respeta al reabrir; datos viejos sin URL usan el de fábrica', () => {
  const off = sanitizeState({ accounts: [], marketSettings: { sicProxyUrl: '', sicProxyDisabled: true } });
  assert.equal(off.marketSettings.sicProxyUrl, '');
  const legacy = sanitizeState({ accounts: [], marketSettings: { sicProxyUrl: '' } });
  assert.equal(legacy.marketSettings.sicProxyUrl, DEFAULT_SIC_PROXY_URL);
  const custom = sanitizeState({ accounts: [], marketSettings: { sicProxyUrl: ' https://mi.proxy ' } });
  assert.equal(custom.marketSettings.sicProxyUrl, 'https://mi.proxy');
});
