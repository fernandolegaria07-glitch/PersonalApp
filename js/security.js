/**
 * Seguridad de tus datos (paso 8):
 * - Respaldo cifrado con contraseña (PBKDF2-SHA256 + AES-GCM 256, con la criptografía nativa del navegador).
 * - PIN de bloqueo (se guarda solo su huella PBKDF2, nunca el PIN).
 * - Recordatorio de respaldo.
 *
 * Importante: el PIN es una pantalla de privacidad. Los datos en el teléfono no quedan cifrados con él;
 * protege contra alguien que agarre tu teléfono desbloqueado, no contra quien tenga acceso técnico al equipo.
 */

const subtle = () => {
  const s = globalThis.crypto?.subtle;
  if (!s) throw new Error('Este navegador no permite cifrar. Actualiza iOS o usa Safari/Chrome recientes.');
  return s;
};

export const BACKUP_KDF_ITERATIONS = 600000; // recomendación OWASP para PBKDF2-SHA256
export const PIN_KDF_ITERATIONS = 150000;
export const ENCRYPTED_BACKUP_FORMAT = 'BalanceT-Cifrado';

export const LOCK_AFTER_OPTIONS = [
  { minutes: 0, label: 'Al salir' },
  { minutes: 1, label: '1 min' },
  { minutes: 5, label: '5 min' },
  { minutes: 15, label: '15 min' },
];

export const BACKUP_EVERY_OPTIONS = [
  { days: 7, label: 'Cada semana' },
  { days: 14, label: 'Cada 2 semanas' },
  { days: 30, label: 'Cada mes' },
  { days: 0, label: 'No recordarme' },
];

const DAY_MS = 86400000;

/* ---------- utilidades base64 / bytes ---------- */
export function bytesToBase64(bytes) {
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  return btoa(bin);
}

export function base64ToBytes(b64) {
  const bin = atob(String(b64 || ''));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

function randomBytes(n) {
  const b = new Uint8Array(n);
  globalThis.crypto.getRandomValues(b);
  return b;
}

async function deriveBits(secret, salt, iterations) {
  const key = await subtle().importKey('raw', new TextEncoder().encode(String(secret)), 'PBKDF2', false, ['deriveBits']);
  return new Uint8Array(await subtle().deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256));
}

async function deriveAesKey(password, salt, iterations) {
  const bits = await deriveBits(password, salt, iterations);
  return subtle().importKey('raw', bits, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

/* ---------- respaldo cifrado ---------- */
export function validateBackupPassword(password, confirmation) {
  const p = String(password || '');
  if (p.length < 8) throw new Error('La contraseña debe tener al menos 8 caracteres.');
  if (confirmation !== undefined && p !== confirmation) throw new Error('Las contraseñas no coinciden.');
  return p;
}

/** Cifra un objeto (el respaldo completo) y devuelve el sobre que se guarda en el archivo. */
export async function encryptBackupPayload(payload, password, iterations = BACKUP_KDF_ITERATIONS) {
  validateBackupPassword(password);
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const key = await deriveAesKey(password, salt, iterations);
  const plain = new TextEncoder().encode(JSON.stringify(payload));
  const cipher = new Uint8Array(await subtle().encrypt({ name: 'AES-GCM', iv }, key, plain));
  return {
    format: ENCRYPTED_BACKUP_FORMAT,
    version: 1,
    encryptedAt: new Date().toISOString(),
    kdf: { name: 'PBKDF2', hash: 'SHA-256', iterations, salt: bytesToBase64(salt) },
    cipher: { name: 'AES-GCM', iv: bytesToBase64(iv) },
    data: bytesToBase64(cipher),
  };
}

export function isEncryptedBackup(obj) {
  return Boolean(obj && obj.format === ENCRYPTED_BACKUP_FORMAT && obj.kdf && obj.cipher && typeof obj.data === 'string');
}

/** Descifra el sobre. Lanza "Contraseña incorrecta" si no coincide o el archivo fue alterado. */
export async function decryptBackupEnvelope(envelope, password) {
  if (!isEncryptedBackup(envelope)) throw new Error('El archivo no es un respaldo cifrado de BalanceT.');
  const iterations = Number(envelope.kdf.iterations) || BACKUP_KDF_ITERATIONS;
  const key = await deriveAesKey(password, base64ToBytes(envelope.kdf.salt), iterations);
  let plain;
  try {
    plain = await subtle().decrypt({ name: 'AES-GCM', iv: base64ToBytes(envelope.cipher.iv) }, key, base64ToBytes(envelope.data));
  } catch {
    throw new Error('Contraseña incorrecta (o el archivo está dañado).');
  }
  return JSON.parse(new TextDecoder().decode(plain));
}

/* ---------- PIN ---------- */
export function validatePin(pin, confirmation) {
  const p = String(pin || '');
  if (!/^\d{4,8}$/.test(p)) throw new Error('El PIN debe tener de 4 a 8 números.');
  if (/^(\d)\1+$/.test(p)) throw new Error('Evita un PIN con el mismo número repetido.');
  const digits = p.split('').map(Number);
  const asc = digits.every((d, i) => i === 0 || d === (digits[i - 1] + 1) % 10);
  const desc = digits.every((d, i) => i === 0 || d === (digits[i - 1] + 9) % 10);
  if (asc || desc) throw new Error('Evita un PIN consecutivo como 1234.');
  if (confirmation !== undefined && p !== confirmation) throw new Error('Los PIN no coinciden.');
  return p;
}

export async function hashPin(pin, iterations = PIN_KDF_ITERATIONS) {
  const salt = randomBytes(16);
  const hash = await deriveBits(pin, salt, iterations);
  return { hash: bytesToBase64(hash), salt: bytesToBase64(salt), iterations };
}

/** Compara en tiempo constante la huella del PIN capturado contra la guardada. */
export async function verifyPin(pin, record) {
  if (!record?.hash || !record?.salt) return false;
  const hash = await deriveBits(String(pin || ''), base64ToBytes(record.salt), Number(record.iterations) || PIN_KDF_ITERATIONS);
  const expected = base64ToBytes(record.hash);
  if (expected.length !== hash.length) return false;
  let diff = 0;
  for (let i = 0; i < hash.length; i += 1) diff |= hash[i] ^ expected[i];
  return diff === 0;
}

/** Espera obligatoria tras varios intentos fallidos: 5 → 30 s, 6 → 1 min, 7 → 5 min, 8+ → 15 min. */
export function getLockoutDelayMs(failedAttempts) {
  const n = Number(failedAttempts) || 0;
  if (n < 5) return 0;
  return [30000, 60000, 300000][n - 5] ?? 900000;
}

/** ¿Hay que pedir el PIN al volver a la app? */
export function shouldLockOnResume(security, hiddenAtMs, nowMs = Date.now()) {
  if (!security?.pin) return false;
  if (!hiddenAtMs) return true;
  const minutes = Math.max(0, Number(security.lockAfterMinutes) || 0);
  return nowMs - hiddenAtMs >= minutes * 60000;
}

/* ---------- configuración y recordatorio ---------- */
export function getDefaultSecurity() {
  return {
    pin: null,
    lockAfterMinutes: 1,
    failedAttempts: 0,
    lockedUntil: 0,
    lastBackupAt: null,
    backupEveryDays: 14,
    backupSnoozeUntil: 0,
  };
}

export function normalizeSecurity(raw) {
  const base = getDefaultSecurity();
  if (!raw || typeof raw !== 'object') return base;
  const pin =
    raw.pin && typeof raw.pin.hash === 'string' && typeof raw.pin.salt === 'string'
      ? { hash: raw.pin.hash, salt: raw.pin.salt, iterations: Number(raw.pin.iterations) || PIN_KDF_ITERATIONS }
      : null;
  const lockAfter = Number(raw.lockAfterMinutes);
  const every = Number(raw.backupEveryDays);
  return {
    pin,
    lockAfterMinutes: LOCK_AFTER_OPTIONS.some((o) => o.minutes === lockAfter) ? lockAfter : base.lockAfterMinutes,
    failedAttempts: Math.max(0, Number(raw.failedAttempts) || 0),
    lockedUntil: Math.max(0, Number(raw.lockedUntil) || 0),
    lastBackupAt: Number(raw.lastBackupAt) > 0 ? Number(raw.lastBackupAt) : null,
    backupEveryDays: BACKUP_EVERY_OPTIONS.some((o) => o.days === every) ? every : base.backupEveryDays,
    backupSnoozeUntil: Math.max(0, Number(raw.backupSnoozeUntil) || 0),
  };
}

/** Lo que se guarda en un respaldo: sin PIN ni intentos (son del teléfono, no de tus datos). */
export function stripSecurityForBackup(state) {
  const rest = { ...(state || {}) };
  delete rest.security;
  return rest;
}

/**
 * Recordatorio de respaldo.
 * @returns {{ due: boolean, never: boolean, daysSince: number|null }}
 */
export function getBackupReminder(security, hasData, nowMs = Date.now()) {
  const s = normalizeSecurity(security);
  const never = !s.lastBackupAt;
  const daysSince = never ? null : Math.floor((nowMs - s.lastBackupAt) / DAY_MS);
  const due =
    Boolean(hasData) &&
    s.backupEveryDays > 0 &&
    nowMs >= s.backupSnoozeUntil &&
    (never || daysSince >= s.backupEveryDays);
  return { due, never, daysSince };
}

export function describeLastBackup(security, nowMs = Date.now()) {
  const s = normalizeSecurity(security);
  if (!s.lastBackupAt) return 'Nunca has hecho un respaldo';
  const days = Math.floor((nowMs - s.lastBackupAt) / DAY_MS);
  if (days <= 0) return 'Último respaldo: hoy';
  if (days === 1) return 'Último respaldo: ayer';
  return `Último respaldo: hace ${days} días`;
}
