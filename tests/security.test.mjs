/**
 * Seguridad (paso 8): respaldo cifrado, PIN y recordatorio.  node --test "tests/*.test.mjs"
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  encryptBackupPayload,
  decryptBackupEnvelope,
  isEncryptedBackup,
  validateBackupPassword,
  validatePin,
  hashPin,
  verifyPin,
  getLockoutDelayMs,
  shouldLockOnResume,
  normalizeSecurity,
  getBackupReminder,
  describeLastBackup,
  stripSecurityForBackup,
} from '../js/security.js';

const FAST = 1000; // iteraciones bajas solo para que las pruebas sean rápidas
const DAY = 86400000;
const payload = { app: 'BalanceT-ContaFlash', version: 3, data: { accounts: [{ id: 'acc_banco' }], transactions: [{ id: 't1', amount: 123.45, concept: 'Café ☕ ñ' }] } };

test('respaldo cifrado: con la contraseña correcta se recupera igual', async () => {
  const env = await encryptBackupPayload(payload, 'mi-clave-segura', FAST);
  assert.ok(isEncryptedBackup(env));
  assert.equal(env.kdf.iterations, FAST);
  assert.ok(!JSON.stringify(env).includes('Caf'), 'el contenido no se ve en el archivo');
  assert.deepEqual(await decryptBackupEnvelope(env, 'mi-clave-segura'), payload);
});

test('respaldo cifrado: contraseña incorrecta o archivo alterado se rechazan', async () => {
  const env = await encryptBackupPayload(payload, 'mi-clave-segura', FAST);
  await assert.rejects(decryptBackupEnvelope(env, 'otra-clave-123'), /Contraseña incorrecta/);
  const tampered = { ...env, data: (env.data.startsWith('A') ? 'B' : 'A') + env.data.slice(1) };
  await assert.rejects(decryptBackupEnvelope(tampered, 'mi-clave-segura'), /Contraseña incorrecta|dañado/);
});

test('cada respaldo usa sal e IV distintos', async () => {
  const a = await encryptBackupPayload(payload, 'mi-clave-segura', FAST);
  const b = await encryptBackupPayload(payload, 'mi-clave-segura', FAST);
  assert.notEqual(a.kdf.salt, b.kdf.salt);
  assert.notEqual(a.cipher.iv, b.cipher.iv);
  assert.notEqual(a.data, b.data);
});

test('la contraseña del respaldo pide 8+ caracteres y confirmación', () => {
  assert.throws(() => validateBackupPassword('corta'), /8 caracteres/);
  assert.throws(() => validateBackupPassword('larga-12345', 'otra-12345'), /no coinciden/);
  assert.equal(validateBackupPassword('larga-12345', 'larga-12345'), 'larga-12345');
  assert.equal(isEncryptedBackup({ app: 'BalanceT-ContaFlash', data: {} }), false);
});

test('PIN: se rechazan los fáciles de adivinar', () => {
  assert.throws(() => validatePin('12'), /4 a 8/);
  assert.throws(() => validatePin('12a4'), /4 a 8/);
  assert.throws(() => validatePin('0000'), /repetido/);
  assert.throws(() => validatePin('1234'), /consecutivo/);
  assert.throws(() => validatePin('9876'), /consecutivo/);
  assert.throws(() => validatePin('7890'), /consecutivo/);
  assert.throws(() => validatePin('2580', '2581'), /no coinciden/);
  assert.equal(validatePin('2580', '2580'), '2580');
});

test('PIN: solo se guarda su huella y se verifica', async () => {
  const rec = await hashPin('2580', FAST);
  assert.ok(!JSON.stringify(rec).includes('2580'));
  assert.equal(await verifyPin('2580', rec), true);
  assert.equal(await verifyPin('2581', rec), false);
  assert.equal(await verifyPin('2580', null), false);
  const other = await hashPin('2580', FAST);
  assert.notEqual(other.hash, rec.hash, 'la sal cambia la huella');
});

test('espera creciente tras intentos fallidos', () => {
  assert.equal(getLockoutDelayMs(4), 0);
  assert.equal(getLockoutDelayMs(5), 30000);
  assert.equal(getLockoutDelayMs(6), 60000);
  assert.equal(getLockoutDelayMs(7), 300000);
  assert.equal(getLockoutDelayMs(12), 900000);
});

test('al volver a la app se bloquea según el tiempo elegido', () => {
  const sec = { pin: { hash: 'x', salt: 'y' }, lockAfterMinutes: 5 };
  const now = 10_000_000;
  assert.equal(shouldLockOnResume(sec, now - 4 * 60000, now), false);
  assert.equal(shouldLockOnResume(sec, now - 5 * 60000, now), true);
  assert.equal(shouldLockOnResume({ ...sec, lockAfterMinutes: 0 }, now - 1000, now), true);
  assert.equal(shouldLockOnResume({ lockAfterMinutes: 0 }, now - 1000, now), false, 'sin PIN nunca bloquea');
});

test('configuración: valores inválidos vuelven a los de fábrica', () => {
  const s = normalizeSecurity({ lockAfterMinutes: 3, backupEveryDays: 9, pin: { hash: 1 }, lastBackupAt: -5 });
  assert.equal(s.lockAfterMinutes, 1);
  assert.equal(s.backupEveryDays, 14);
  assert.equal(s.pin, null);
  assert.equal(s.lastBackupAt, null);
});

test('recordatorio de respaldo: nunca, vencido, pospuesto o desactivado', () => {
  const now = 100 * DAY;
  assert.deepEqual(getBackupReminder({}, true, now), { due: true, never: true, daysSince: null });
  assert.equal(getBackupReminder({}, false, now).due, false, 'sin datos no molesta');
  assert.equal(getBackupReminder({ lastBackupAt: now - 13 * DAY }, true, now).due, false);
  assert.equal(getBackupReminder({ lastBackupAt: now - 14 * DAY }, true, now).due, true);
  assert.equal(getBackupReminder({ lastBackupAt: now - 20 * DAY, backupSnoozeUntil: now + DAY }, true, now).due, false);
  assert.equal(getBackupReminder({ lastBackupAt: now - 90 * DAY, backupEveryDays: 0 }, true, now).due, false);
  assert.equal(describeLastBackup({ lastBackupAt: now - 3 * DAY }, now), 'Último respaldo: hace 3 días');
  assert.equal(describeLastBackup({}, now), 'Nunca has hecho un respaldo');
});

test('los respaldos no llevan el PIN; la seguridad se limpia al cargar', async () => {
  const state = { accounts: [], transactions: [], security: { pin: { hash: 'h', salt: 's' } } };
  assert.equal('security' in stripSecurityForBackup(state), false);
  assert.ok(state.security, 'no modifica el estado original');
  const { sanitizeState } = await import('../js/storage.js');
  assert.equal(sanitizeState({}).security.pin, null);
  assert.equal(sanitizeState({ security: { pin: { hash: 'h', salt: 's', iterations: 10 } } }).security.pin.hash, 'h');
});
