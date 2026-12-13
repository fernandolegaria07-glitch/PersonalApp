/**
 * Antigüedad de los precios y ritmo de actualización automática.
 * Ejecutar con:  node --test "tests/*.test.mjs"
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describeQuoteAge, getAutoRefreshIntervalMs, LIVE_QUOTE_FRESH_MS } from '../js/investments.js';

const NOW = Date.UTC(2026, 11, 13, 18, 0, 0);
const MIN = 60 * 1000;

test('sin fecha de actualización no muestra texto ni "En vivo"', () => {
  assert.deepEqual(describeQuoteAge(null, NOW), { text: '', fresh: false });
  assert.deepEqual(describeQuoteAge(undefined, NOW), { text: '', fresh: false });
  assert.deepEqual(describeQuoteAge(0, NOW), { text: '', fresh: false });
});

test('textos de antigüedad en minutos, horas y días', () => {
  assert.equal(describeQuoteAge(NOW - 20 * 1000, NOW).text, 'hace un momento');
  assert.equal(describeQuoteAge(NOW - 2 * MIN, NOW).text, 'hace 2 min');
  assert.equal(describeQuoteAge(NOW - 59 * MIN, NOW).text, 'hace 59 min');
  assert.equal(describeQuoteAge(NOW - 3 * 60 * MIN, NOW).text, 'hace 3 h');
  assert.equal(describeQuoteAge(NOW - 24 * 60 * MIN, NOW).text, 'hace 1 día');
  assert.equal(describeQuoteAge(NOW - 3 * 24 * 60 * MIN, NOW).text, 'hace 3 días');
});

test('solo es "En vivo" si tiene menos de 5 minutos', () => {
  assert.equal(describeQuoteAge(NOW - 4 * MIN, NOW).fresh, true);
  assert.equal(describeQuoteAge(NOW - LIVE_QUOTE_FRESH_MS, NOW).fresh, false);
  assert.equal(describeQuoteAge(NOW - 2 * 60 * MIN, NOW).fresh, false);
});

test('un reloj del teléfono atrasado no da tiempos negativos', () => {
  assert.equal(describeQuoteAge(NOW + 30 * 1000, NOW).text, 'hace un momento');
});

test('intervalo automático: 1 min normalmente, 5 min si Twelve Data es la fuente principal', () => {
  assert.equal(getAutoRefreshIntervalMs({}), MIN);
  assert.equal(getAutoRefreshIntervalMs({ finnhubKey: 'x' }), MIN);
  assert.equal(getAutoRefreshIntervalMs({ sicProxyUrl: 'https://p.example.workers.dev', twelveDataKey: 'x' }), MIN);
  assert.equal(getAutoRefreshIntervalMs({ twelveDataKey: 'x' }), 5 * MIN);
  assert.equal(getAutoRefreshIntervalMs({ twelveDataKey: '   ' }), MIN);
});
