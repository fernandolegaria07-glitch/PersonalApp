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
} from './sqlite-db.js';

const STORAGE_KEY = 'balancet_pwa_state_v1';
export const DEFAULT_SIC_PROXY_URL = 'https://balance-sic.fernando-fapp.workers.dev';
let storageEngine = 'localstorage'; // 'sqlite' | 'localstorage'

export function getInitialState() {
  return {
    version: 3,
    theme: 'auto', // 'auto' | 'light' | 'dark'
    simpleMode: false, // true: textos sin términos contables (Entró / Salió / Te queda)
    yieldOffers: [], // Comparador: apps que quieres comparar sin tener cuenta (paso 6)
    savingsGoals: [], // Metas de ahorro, en orden de prioridad (paso 7)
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
      return { state: sanitized, engine: 'sqlite', migrated: false };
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
    return {
      state: loadState(),
      engine: 'localstorage',
      migrated: false,
      error: err,
    };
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
  if (storageEngine === 'sqlite' && isSQLiteReady()) {
    try {
      return persistStateToSQLite(state).catch((err) => {
        console.error('Error guardando SQLite en IndexedDB:', err);
      });
    } catch (err) {
      console.error('Error serializando estado en SQLite:', err);
      return Promise.resolve(false);
    }
  }

  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch (err) {
    console.error('Error guardando estado local:', err);
  }
  return Promise.resolve(true);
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
      sicProxyUrl:
        typeof rawSettings.sicProxyUrl === 'string' && rawSettings.sicProxyUrl.trim()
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
    exportedAt,
  };
}

/** Contenido de un respaldo: todos tus datos, sin el PIN ni la configuración de bloqueo del teléfono. */
export function buildBackupPayload(state) {
  return {
    app: 'BalanceT-ContaFlash',
    version: 3,
    exportedAt: new Date().toISOString(),
    data: stripSecurityForBackup(state),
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
  const envelope = await encryptBackupPayload(buildBackupPayload(state), password);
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
