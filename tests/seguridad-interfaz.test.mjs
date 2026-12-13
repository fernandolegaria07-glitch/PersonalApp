/**
 * Tanda 3 del QA de diciembre 2026: textos que no pueden inyectar HTML, respaldos sin claves de API
 * y el proxy SIC que solo atiende a la app.
 * Ejecutar con:  node --test "tests/*.test.mjs"
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';
import { cleanIcon, sanitizeState, buildBackupPayload, parseBackupJSON, getInitialState } from '../js/storage.js';
import { ensureSQLiteSchema, writeStateToDatabase, readStateFromDatabase, scrubBackupDatabase } from '../js/sqlite-db.js';
import proxy from '../cloudflare-worker/sic-proxy.js';

/* ---------- sql.js (el mismo archivo que usa la app) ---------- */
const vendorFile = fileURLToPath(new URL('../vendor/sql-wasm.js', import.meta.url));
const sqlModule = { exports: {} };
// eslint-disable-next-line no-new-func
new Function('module', 'exports', 'require', '__dirname', '__filename', readFileSync(vendorFile, 'utf8'))(
  sqlModule, sqlModule.exports, createRequire(import.meta.url), dirname(vendorFile), vendorFile
);
const SQL = await sqlModule.exports({ locateFile: (f) => `${dirname(vendorFile)}/${f}` });

function stateWithKeys() {
  const state = getInitialState();
  state.marketSettings.finnhubKey = 'fh-secreta';
  state.marketSettings.twelveDataKey = 'td-secreta';
  state.security = { ...state.security, pin: { hash: 'x', salt: 'y' } };
  return state;
}

/* ---------- Íconos ---------- */

test('cleanIcon quita el marcado y deja los emojis', () => {
  assert.equal(cleanIcon('🏦'), '🏦');
  assert.equal(cleanIcon('👨‍👩‍👧'), '👨‍👩‍👧');
  assert.equal(cleanIcon('<img src=x onerror=alert(1)>').includes('<'), false);
  assert.equal(/[<>"'=&]/.test(cleanIcon('"><svg onload=alert(1)>')), false);
  assert.equal(cleanIcon('   ', '🏷️'), '🏷️');
  assert.equal(cleanIcon(null), '');
  assert.ok(Array.from(cleanIcon('abcdefghijklmnop')).length <= 8);
});

test('un respaldo con un ícono malicioso se limpia al importarlo', () => {
  const raw = getInitialState();
  raw.accounts = raw.accounts.map((a, i) => (i === 0 ? { ...a, icon: '<img src=x onerror=alert(1)>' } : a));
  const { state } = parseBackupJSON(JSON.stringify(raw));
  assert.equal(/[<>"'=]/.test(state.accounts[0].icon), false);
  // Las demás cuentas conservan su emoji
  assert.equal(state.accounts[1].icon, raw.accounts[1].icon);
});

test('sanitizeState no inventa ícono para cuentas que no tenían', () => {
  const raw = getInitialState();
  delete raw.accounts[0].icon;
  const out = sanitizeState(raw);
  assert.equal(out.accounts[0].icon, undefined);
});

/* ---------- Respaldos ---------- */

test('el respaldo JSON normal no lleva claves de API; el cifrado sí', () => {
  const state = stateWithKeys();
  const plain = buildBackupPayload(state);
  assert.equal(plain.data.marketSettings.finnhubKey, '');
  assert.equal(plain.data.marketSettings.twelveDataKey, '');
  assert.equal('security' in plain.data, false);

  const forEncrypted = buildBackupPayload(state, { includeApiKeys: true });
  assert.equal(forEncrypted.data.marketSettings.finnhubKey, 'fh-secreta');
  assert.equal(forEncrypted.data.marketSettings.twelveDataKey, 'td-secreta');

  // No se toca el estado en uso
  assert.equal(state.marketSettings.finnhubKey, 'fh-secreta');
});

test('el respaldo .sqlite sale sin PIN ni claves de API y con lo demás intacto', () => {
  const state = stateWithKeys();
  state.marketSettings.usdMxn = 18.7;
  const db = new SQL.Database();
  ensureSQLiteSchema(db);
  writeStateToDatabase(db, state);

  const copy = new SQL.Database(db.export());
  scrubBackupDatabase(copy);
  const out = readStateFromDatabase(copy);
  copy.close();

  assert.equal(out.marketSettings.finnhubKey, '');
  assert.equal(out.marketSettings.twelveDataKey, '');
  assert.equal(out.marketSettings.usdMxn, 18.7);
  assert.equal(out.security ?? null, null);

  // La base original conserva las claves
  const original = readStateFromDatabase(db);
  db.close();
  assert.equal(original.marketSettings.finnhubKey, 'fh-secreta');
});

/* ---------- Proxy SIC (Cloudflare Worker) ---------- */

async function callProxy(path, origin, env) {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({
    chart: { result: [{ meta: { symbol: 'VOO.MX', regularMarketPrice: 9000, currency: 'MXN' }, timestamp: [1700000000], indicators: { quote: [{ close: [9000] }] } }] },
  }));
  try {
    return await proxy.fetch(new Request(`https://proxy.test${path}`, { headers: origin ? { Origin: origin } : {} }), env);
  } finally {
    globalThis.fetch = realFetch;
  }
}

test('el proxy atiende a la app y rechaza páginas ajenas', async () => {
  const app = await callProxy('/quote?symbol=VOO.MX', 'https://fernandolegaria07-glitch.github.io');
  assert.equal(app.status, 200);
  assert.equal(app.headers.get('Access-Control-Allow-Origin'), 'https://fernandolegaria07-glitch.github.io');

  const ajeno = await callProxy('/quote?symbol=VOO.MX', 'https://otro-sitio.example');
  assert.equal(ajeno.status, 403);
  assert.equal(ajeno.headers.get('Access-Control-Allow-Origin'), null);

  const local = await callProxy('/fx', 'http://localhost:4173');
  assert.equal(local.status, 200);

  // Abrirlo directo (sin Origin) sigue sirviendo para probarlo
  assert.equal((await callProxy('/fx', null)).status, 200);

  // ALLOWED_ORIGINS reemplaza la lista por defecto
  const env = { ALLOWED_ORIGINS: 'https://mi-app.vercel.app/' };
  assert.equal((await callProxy('/fx', 'https://mi-app.vercel.app', env)).status, 200);
  assert.equal((await callProxy('/fx', 'https://fernandolegaria07-glitch.github.io', env)).status, 403);
});

test('el proxy solo acepta rangos de histórico conocidos', async () => {
  const origin = 'https://fernandolegaria07-glitch.github.io';
  assert.equal((await callProxy('/history?symbol=VOO.MX&range=1y', origin)).status, 200);
  assert.equal((await callProxy('/history?symbol=VOO.MX', origin)).status, 200);
  assert.equal((await callProxy('/history?symbol=VOO.MX&range=99y', origin)).status, 400);
});
