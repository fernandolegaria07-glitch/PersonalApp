/**
 * Persistencia local con SQLite (sql.js WASM + IndexedDB, sin límite de 5 MB)
 * + migración automática desde localStorage + Respaldo / Restauración JSON y .sqlite.
 * 100% en el dispositivo, privado y offline.
 */
import { DEFAULT_ACCOUNTS, getNextAccountCode } from './accounting.js';
import { DEFAULT_PRESETS } from './finance-modules.js';
import { migrateInvestmentLots } from './investments.js';
import { isYieldAccount, ensureYieldIncomeAccount } from './yield-accounts.js';
import { normalizeOffers } from './yield-compare.js';
import { normalizeGoals } from './savings-goals.js';
import { normalizeAnalyses } from './financial-history.js';
import { normalizeYieldTax } from './yield-tax.js';
import {
  getDefaultSecurity,
  normalizeSecurity,
  stripSecurityForBackup,
  isEncryptedBackup,
  encryptBackupPayload,
} from './security.js';
import {
  initSQLiteEngine,
  isSQLiteReady,
  persistStateToSQLite,
  exportBackupSQLiteBytes,
  parseSQLiteBackupBytes,
  getSQLiteDiagnostics,
  hasStoredDatabaseBytes,
} from './sqlite-db.js';

const STORAGE_KEY = 'balancet_pwa_state_v1';
export const DEFAULT_SIC_PROXY_URL = 'https://balance-sic.fernando-fapp.workers.dev';
let storageEngine = 'localstorage'; // 'sqlite' | 'localstorage'

/* ---------- Avisos de guardado: la app muestra un aviso fijo si un guardado falla ---------- */
let saveStatusListener = null;
let lastSaveOk = true;

/** cb(ok, error): se llama cuando un guardado falla y cuando vuelve a funcionar. */
export function onSaveStatus(cb) {
  saveStatusListener = typeof cb === 'function' ? cb : null;
}

function reportSave(ok, err = null) {
  if (ok === lastSaveOk && ok) return;
  lastSaveOk = ok;
  try {
    saveStatusListener?.(ok, err);
  } catch {
    // El aviso nunca debe romper el guardado
  }
}

/** Id nuevo, único aunque se creen muchos en el mismo milisegundo. */
export function makeUniqueId(prefix = 'id') {
  const rnd = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID().replace(/-/g, '').slice(0, 12)
    : `${Math.random().toString(36).slice(2, 10)}${Math.random().toString(36).slice(2, 6)}`;
  return `${prefix}_${Date.now()}_${rnd}`;
}

// Listas que en SQLite tienen "id" como llave única: un id repetido o faltante hace fallar TODO el guardado.
const ID_COLLECTIONS = {
  accounts: 'acc_fix',
  transactions: 'tx_fix',
  tasks: 'task_fix',
  investments: 'inv_fix',
  investmentSales: 'sale_fix',
  priceAlerts: 'pa_fix',
  cashflowItems: 'cf_fix',
  presets: 'preset_fix',
  recurringRules: 'rec_fix',
  budgets: 'bg_fix',
  amortizationPlans: 'am_fix',
  alerts: 'al_fix',
  closedPeriods: 'period_fix',
};

function stableJSON(value) {
  try {
    return JSON.stringify(value);
  } catch {
    return null;
  }
}

/**
 * Repara ids faltantes o repetidos (en el mismo objeto, sin copiarlo).
 * - Copia exacta con el mismo id: se quita (es un duplicado).
 * - Registro distinto con el mismo id, o sin id: recibe un id nuevo y se conserva.
 * Devuelve cuántos registros se repararon.
 */
export function ensureUniqueIds(state) {
  if (!state || typeof state !== 'object') return 0;
  let fixed = 0;
  for (const [key, prefix] of Object.entries(ID_COLLECTIONS)) {
    const list = state[key];
    if (!Array.isArray(list)) continue;
    const seen = new Map();
    const out = [];
    let changed = false;
    for (const item of list) {
      if (!item || typeof item !== 'object') {
        changed = true;
        fixed += 1;
        continue;
      }
      const id = item.id === undefined || item.id === null ? '' : String(item.id).trim();
      if (!id) {
        item.id = makeUniqueId(prefix);
        changed = true;
        fixed += 1;
      } else if (seen.has(id)) {
        changed = true;
        fixed += 1;
        if (stableJSON(seen.get(id)) === stableJSON(item)) continue; // copia exacta
        item.id = makeUniqueId(prefix);
      }
      seen.set(String(item.id), item);
      out.push(item);
    }
    if (changed) state[key] = out;
  }
  return fixed;
}

export function getInitialState() {
  return {
    version: 3,
    theme: 'auto', // 'auto' | 'light' | 'dark'
    simpleMode: false, // true: textos sin términos contables (Entró / Salió / Te queda)
    yieldOffers: [], // Comparador: apps que quieres comparar sin tener cuenta (paso 6)
    savingsGoals: [], // Metas de ahorro, en orden de prioridad (paso 7)
    financialAnalyses: [], // Análisis financieros guardados (solo los números, nunca el PDF)
    yieldTax: normalizeYieldTax(null), // ISR de rendimientos: inflación propia por año y tasa marginal (paso 9)
    security: getDefaultSecurity(), // PIN y recordatorio de respaldo (paso 8). No viaja en los respaldos.
    accounts: structuredClone(DEFAULT_ACCOUNTS),
    transactions: [],
    tasks: [],
    investments: [],
    investmentSales: [],
    priceAlerts: [],
    cashflowItems: [],
    marketQuotes: {},
    portfolioHistory: [],
    marketHistory: {},
    marketSettings: {
      usdMxn: 20.0,
      usdMxnUpdatedAt: null,
      usdMxnSource: 'Referencia',
      sicProxyUrl: DEFAULT_SIC_PROXY_URL,
      finnhubKey: '',
      twelveDataKey: '',
    },
    presets: structuredClone(DEFAULT_PRESETS),
    recurringRules: [],
    recurringExecutions: {},
    budgets: [],
    amortizationPlans: [],
    alerts: [],
    closedPeriods: [],
  };
}

function readLegacyLocalStorage() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    return JSON.parse(raw);
  } catch (err) {
    console.error('Error leyendo respaldo previo en localStorage:', err);
    return null;
  }
}

export function loadState() {
  const parsed = readLegacyLocalStorage();
  if (!parsed) return getInitialState();
  return sanitizeState(parsed);
}

/**
 * Inicializa la base de datos SQLite en IndexedDB y migra automáticamente
 * cualquier dato existente en localStorage sin pérdida de información.
 */
export async function initStorage() {
  try {
    const { hasStoredDb, rawState } = await initSQLiteEngine();
    storageEngine = 'sqlite';

    if (hasStoredDb && rawState) {
      const sanitized = sanitizeState(rawState);
      return {
        state: sanitized,
        engine: 'sqlite',
        migrated: false,
        strandedLocal: readStrandedLocalChanges(),
      };
    }

    // Primera ejecución en SQLite: migrar desde localStorage si había datos
    const legacy = readLegacyLocalStorage();
    const initialState = legacy ? sanitizeState(legacy) : getInitialState();
    await persistStateToSQLite(initialState);

    if (legacy) {
      try {
        // Liberar el espacio de localStorage una vez confirmada la escritura en IndexedDB
        localStorage.removeItem(STORAGE_KEY);
      } catch {
        // Ignore cleanup failure
      }
    }

    return {
      state: initialState,
      engine: 'sqlite',
      migrated: Boolean(legacy),
    };
  } catch (err) {
    console.warn('No se pudo iniciar SQLite WASM; usando respaldo en localStorage:', err);
    storageEngine = 'localstorage';
    // ¿Este teléfono ya tiene tus datos en la base? Entonces la app arranca sin ellos y hay que avisar.
    const hasDatabase = await hasStoredDatabaseBytes().catch(() => false);
    return {
      state: loadState(),
      engine: 'localstorage',
      migrated: false,
      error: err,
      databaseUnavailable: hasDatabase,
    };
  }
}

/*
 * Cambios capturados en una sesión en la que la base no abrió: quedaron en localStorage.
 * Al volver a abrir con la base, ya no se leen de ahí; la app ofrece descargarlos como respaldo.
 */
export function readStrandedLocalChanges() {
  const legacy = readLegacyLocalStorage();
  if (!legacy || typeof legacy !== 'object') return null;
  const hasData = ['transactions', 'investments', 'tasks', 'budgets'].some(
    (k) => Array.isArray(legacy[k]) && legacy[k].length > 0
  );
  return hasData ? sanitizeState(legacy) : null;
}

export function clearStrandedLocalChanges() {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Ignorar
  }
}

/*
 * Guardado agrupado: cada guardado reescribe TODA la base (todas las tablas + exportar el archivo
 * SQLite a IndexedDB). Los guardados pedidos en el mismo momento (p. ej. snapshot + asiento + alerta
 * dentro de un mismo toque) se agrupan en una sola escritura, que corre justo después de actualizar
 * la pantalla (así la interfaz responde primero).
 *
 * La espera es 0 ms a propósito: probado en navegador, una espera mayor (400 ms) perdía el último
 * cambio si la app se recargaba o cerraba en ese lapso, porque IndexedDB cancela escrituras que
 * empiezan durante el cierre de la página. `flushPendingSave()` sigue llamándose al ocultar/cerrar
 * la app y antes de recargar, como red de seguridad.
 */
const SAVE_DEBOUNCE_MS = 0;
let pendingSaveState = null;
let pendingSaveTimer = null;

function writeStateNow(state) {
  // Un id repetido o faltante haría fallar este y todos los guardados siguientes
  ensureUniqueIds(state);

  if (storageEngine === 'sqlite' && isSQLiteReady()) {
    try {
      return persistStateToSQLite(state).then(
        () => {
          reportSave(true);
          return true;
        },
        (err) => {
          console.error('Error guardando SQLite en IndexedDB:', err);
          reportSave(false, err);
          return false;
        }
      );
    } catch (err) {
      console.error('Error serializando estado en SQLite:', err);
      reportSave(false, err);
      return Promise.resolve(false);
    }
  }

  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    reportSave(true);
    return Promise.resolve(true);
  } catch (err) {
    console.error('Error guardando estado local:', err);
    reportSave(false, err);
    return Promise.resolve(false);
  }
}

export function saveState(state) {
  pendingSaveState = state;
  clearTimeout(pendingSaveTimer);
  pendingSaveTimer = setTimeout(() => {
    flushPendingSave();
  }, SAVE_DEBOUNCE_MS);
  return true;
}

/** Escribe de inmediato cualquier guardado pendiente. Devuelve una promesa que termina al quedar en disco. */
export function flushPendingSave() {
  clearTimeout(pendingSaveTimer);
  pendingSaveTimer = null;
  if (!pendingSaveState) return Promise.resolve(false);
  const state = pendingSaveState;
  pendingSaveState = null;
  return writeStateNow(state);
}

export function hasPendingSave() {
  return pendingSaveState !== null;
}

export function getStorageInfo() {
  if (storageEngine === 'sqlite' && isSQLiteReady()) {
    const diag = getSQLiteDiagnostics();
    return {
      engine: 'sqlite',
      label: 'SQLite (WASM) + IndexedDB',
      sizeBytes: diag.sizeBytes,
      counts: diag.counts,
    };
  }
  let sizeBytes = 0;
  try {
    const raw = localStorage.getItem(STORAGE_KEY) || '';
    sizeBytes = new Blob([raw]).size;
  } catch {
    sizeBytes = 0;
  }
  return {
    engine: 'localstorage',
    label: 'LocalStorage (respaldo)',
    sizeBytes,
    counts: null,
  };
}

/**
 * Ícono de cuenta seguro para pintarse dentro de HTML: sin caracteres de marcado y corto.
 * Un respaldo editado a mano podría traer `<img onerror=…>` como "emoji".
 */
export function cleanIcon(icon, fallback = '') {
  const text = Array.from(String(icon ?? '').replace(/[<>&"'`=\\]/g, '').trim()).slice(0, 8).join('');
  return text || fallback;
}

export function sanitizeState(raw) {
  const base = getInitialState();
  if (!raw || typeof raw !== 'object') return base;

  const defaultById = new Map(DEFAULT_ACCOUNTS.map((a) => [a.id, a]));
  const accounts = Array.isArray(raw.accounts) && raw.accounts.length > 0
    ? raw.accounts.map((a) => ({ ...a }))
    : structuredClone(DEFAULT_ACCOUNTS);

  // Asegurar cuentas mínimas clave (incluyendo GBM+ e impuestos/resultados de inversión)
  const requiredIds = [
    'acc_capital',
    'acc_resultados_ant',
    'acc_inversiones',
    'acc_gbm_cash',
    'acc_ganancia_inv',
    'acc_impuestos_inv',
    'acc_perdida_inv',
  ];
  for (const reqId of requiredIds) {
    if (!accounts.some((a) => a.id === reqId)) {
      const def = defaultById.get(reqId);
      if (def) accounts.push({ ...def });
    }
  }

  // Cuentas con rendimiento (Mercado Pago, DiDi...): asegurar la cuenta 406 de Rendimientos
  if (accounts.some(isYieldAccount)) ensureYieldIncomeAccount(accounts);

  // Asignar código contable (1xx..5xx) si viene de una versión anterior sin código
  for (const acc of accounts) {
    if (acc.icon != null) acc.icon = cleanIcon(acc.icon);
    if (!acc.code) {
      const def = defaultById.get(acc.id);
      acc.code = def?.code || getNextAccountCode(accounts, acc.type || 'activo');
    }
  }

  const rawSettings = raw.marketSettings && typeof raw.marketSettings === 'object' ? raw.marketSettings : {};

  const transactions = Array.isArray(raw.transactions)
    ? raw.transactions.map((tx) => ({
        ...tx,
        reviewStatus: tx.reviewStatus === 'reviewed' ? 'reviewed' : 'pending',
      }))
    : [];

  const sanitized = {
    version: 3,
    theme: ['auto', 'light', 'dark'].includes(raw.theme) ? raw.theme : 'auto',
    simpleMode: raw.simpleMode === true,
    yieldOffers: normalizeOffers(raw.yieldOffers),
    savingsGoals: normalizeGoals(raw.savingsGoals),
    financialAnalyses: normalizeAnalyses(raw.financialAnalyses),
    yieldTax: normalizeYieldTax(raw.yieldTax),
    security: normalizeSecurity(raw.security),
    accounts,
    transactions,
    tasks: Array.isArray(raw.tasks) ? raw.tasks : [],
    investments: Array.isArray(raw.investments) ? raw.investments : [],
    investmentSales: Array.isArray(raw.investmentSales) ? raw.investmentSales : [],
    priceAlerts: Array.isArray(raw.priceAlerts) ? raw.priceAlerts : [],
    cashflowItems: Array.isArray(raw.cashflowItems) ? raw.cashflowItems : [],
    marketQuotes: raw.marketQuotes && typeof raw.marketQuotes === 'object' ? raw.marketQuotes : {},
    portfolioHistory: Array.isArray(raw.portfolioHistory) ? raw.portfolioHistory : [],
    marketHistory: raw.marketHistory && typeof raw.marketHistory === 'object' ? raw.marketHistory : {},
    marketSettings: {
      usdMxn: Number(rawSettings.usdMxn) > 0 ? Number(rawSettings.usdMxn) : 20.0,
      usdMxnUpdatedAt: rawSettings.usdMxnUpdatedAt || null,
      usdMxnSource: rawSettings.usdMxnSource || 'Referencia',
      // Vacío por versiones antiguas → proxy de fábrica. Vacío porque lo quitaste en ⚡ API → sin proxy.
      sicProxyDisabled: rawSettings.sicProxyDisabled === true,
      sicProxyUrl:
        rawSettings.sicProxyDisabled === true
          ? ''
          : typeof rawSettings.sicProxyUrl === 'string' && rawSettings.sicProxyUrl.trim()
            ? rawSettings.sicProxyUrl.trim()
            : DEFAULT_SIC_PROXY_URL,
      finnhubKey: typeof rawSettings.finnhubKey === 'string' ? rawSettings.finnhubKey : '',
      twelveDataKey: typeof rawSettings.twelveDataKey === 'string' ? rawSettings.twelveDataKey : '',
    },
    presets: Array.isArray(raw.presets) ? raw.presets : structuredClone(DEFAULT_PRESETS),
    recurringRules: Array.isArray(raw.recurringRules) ? raw.recurringRules : [],
    recurringExecutions: raw.recurringExecutions && typeof raw.recurringExecutions === 'object' ? raw.recurringExecutions : {},
    budgets: Array.isArray(raw.budgets) ? raw.budgets : [],
    amortizationPlans: Array.isArray(raw.amortizationPlans) ? raw.amortizationPlans : [],
    alerts: Array.isArray(raw.alerts) ? raw.alerts : [],
    closedPeriods: Array.isArray(raw.closedPeriods) ? raw.closedPeriods : [],
  };

  // Ids faltantes o repetidos (p. ej. un respaldo editado a mano) harían fallar todos los guardados
  ensureUniqueIds(sanitized);
  // Recupera el tipo de cambio de compra de lotes antiguos en USD y limpia cantidades (idempotente)
  migrateInvestmentLots(sanitized);
  return sanitized;
}

function buildBackupSummary(sanitized, exportedAt = null) {
  return {
    accounts: sanitized.accounts.length,
    transactions: sanitized.transactions.length,
    budgets: sanitized.budgets.length,
    recurringRules: sanitized.recurringRules.length,
    amortizationPlans: sanitized.amortizationPlans.length,
    alerts: sanitized.alerts.length,
    closedPeriods: sanitized.closedPeriods.length,
    investments: sanitized.investments.length,
    tasks: sanitized.tasks.length,
    financialAnalyses: sanitized.financialAnalyses.length,
    exportedAt,
  };
}

/** Copia del estado sin tus claves de API (Finnhub, Twelve Data). */
export function stripApiKeys(state) {
  if (!state?.marketSettings) return state;
  return { ...state, marketSettings: { ...state.marketSettings, finnhubKey: '', twelveDataKey: '' } };
}

/**
 * Contenido de un respaldo: todos tus datos, sin el PIN ni la configuración de bloqueo del teléfono.
 * Las claves de API solo van en el respaldo cifrado: un JSON sin cifrar se comparte y se queda en la nube.
 */
export function buildBackupPayload(state, { includeApiKeys = false } = {}) {
  return {
    app: 'BalanceT-ContaFlash',
    version: 3,
    exportedAt: new Date().toISOString(),
    data: stripSecurityForBackup(includeApiKeys ? state : stripApiKeys(state)),
  };
}

/**
 * Guarda un archivo. En iPhone abre "Compartir" (Guardar en Archivos, iCloud Drive, AirDrop...);
 * si no se puede, lo descarga. Devuelve false si cancelaste.
 */
export async function saveBackupFile(blob, filename) {
  const file = typeof File === 'function' ? new File([blob], filename, { type: blob.type }) : null;
  if (file && navigator.canShare?.({ files: [file] }) && navigator.share) {
    try {
      await navigator.share({ files: [file], title: filename });
      return true;
    } catch (err) {
      if (err?.name === 'AbortError') return false;
      // NotAllowedError u otro: seguimos con la descarga normal
    }
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return true;
}

function dateStamp() {
  return new Date().toISOString().slice(0, 10);
}

export async function exportBackupJSON(state) {
  const blob = new Blob([JSON.stringify(buildBackupPayload(state), null, 2)], { type: 'application/json' });
  return saveBackupFile(blob, `contaflash-backup-${dateStamp()}.json`);
}

/** Respaldo cifrado: el archivo solo se puede abrir con tu contraseña. */
export async function exportEncryptedBackup(state, password) {
  const envelope = await encryptBackupPayload(buildBackupPayload(state, { includeApiKeys: true }), password);
  const blob = new Blob([JSON.stringify(envelope)], { type: 'application/json' });
  return saveBackupFile(blob, `balancet-cifrado-${dateStamp()}.json`);
}

export async function exportBackupSQLite(state) {
  const bytes = await exportBackupSQLiteBytes(state);
  const blob = new Blob([bytes], { type: 'application/vnd.sqlite3' });
  return saveBackupFile(blob, `balancet-db-${dateStamp()}.sqlite`);
}

/** Error que avisa que el archivo está cifrado: trae el sobre para pedir la contraseña. */
export class EncryptedBackupError extends Error {
  constructor(envelope) {
    super('Este respaldo está cifrado: escribe su contraseña.');
    this.name = 'EncryptedBackupError';
    this.envelope = envelope;
  }
}

export function parseBackupJSON(text) {
  const parsed = typeof text === 'string' ? JSON.parse(text) : text;
  if (isEncryptedBackup(parsed)) throw new EncryptedBackupError(parsed);
  const candidate = parsed?.data && typeof parsed.data === 'object' ? parsed.data : parsed;
  if (!candidate || typeof candidate !== 'object') {
    throw new Error('El archivo no contiene un JSON válido.');
  }
  if (!Array.isArray(candidate.transactions) && !Array.isArray(candidate.accounts)) {
    throw new Error('El archivo no tiene la estructura válida de respaldo (faltan cuentas o asientos).');
  }
  const sanitized = sanitizeState(candidate);
  return {
    format: 'json',
    state: sanitized,
    summary: buildBackupSummary(sanitized, parsed?.exportedAt || null),
  };
}

export async function parseBackupSQLite(arrayBuffer) {
  const bytes = arrayBuffer instanceof Uint8Array ? arrayBuffer : new Uint8Array(arrayBuffer);
  const rawState = await parseSQLiteBackupBytes(bytes);
  const sanitized = sanitizeState(rawState);
  return {
    format: 'sqlite',
    state: sanitized,
    summary: buildBackupSummary(sanitized, null),
  };
}
