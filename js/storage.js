/**
 * Persistencia local (LocalStorage) + Respaldo / Restauración JSON completa (CU-03, CU-05)
 * 100% en el dispositivo, retrocompatible con versiones anteriores.
 */
import { DEFAULT_ACCOUNTS, getNextAccountCode } from './accounting.js';
import { DEFAULT_PRESETS } from './finance-modules.js';

const STORAGE_KEY = 'balancet_pwa_state_v1';

export function getInitialState() {
  return {
    version: 3,
    theme: 'auto', // 'auto' | 'light' | 'dark'
    accounts: structuredClone(DEFAULT_ACCOUNTS),
    transactions: [],
    tasks: [],
    investments: [],
    investmentSales: [],
    priceAlerts: [],
    cashflowItems: [],
    marketQuotes: {},
    marketSettings: {
      usdMxn: 20.0,
      usdMxnUpdatedAt: null,
      usdMxnSource: 'Referencia',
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

export function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return getInitialState();
    const parsed = JSON.parse(raw);
    return sanitizeState(parsed);
  } catch (err) {
    console.error('Error cargando estado local:', err);
    return getInitialState();
  }
}

export function saveState(state) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    return true;
  } catch (err) {
    console.error('Error guardando estado local:', err);
    return false;
  }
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

  return {
    version: 3,
    theme: ['auto', 'light', 'dark'].includes(raw.theme) ? raw.theme : 'auto',
    accounts,
    transactions,
    tasks: Array.isArray(raw.tasks) ? raw.tasks : [],
    investments: Array.isArray(raw.investments) ? raw.investments : [],
    investmentSales: Array.isArray(raw.investmentSales) ? raw.investmentSales : [],
    priceAlerts: Array.isArray(raw.priceAlerts) ? raw.priceAlerts : [],
    cashflowItems: Array.isArray(raw.cashflowItems) ? raw.cashflowItems : [],
    marketQuotes: raw.marketQuotes && typeof raw.marketQuotes === 'object' ? raw.marketQuotes : {},
    marketSettings: {
      usdMxn: Number(rawSettings.usdMxn) > 0 ? Number(rawSettings.usdMxn) : 20.0,
      usdMxnUpdatedAt: rawSettings.usdMxnUpdatedAt || null,
      usdMxnSource: rawSettings.usdMxnSource || 'Referencia',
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
}

export function exportBackupJSON(state) {
  const payload = {
    app: 'BalanceT-ContaFlash',
    version: 3,
    exportedAt: new Date().toISOString(),
    data: state,
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const dateStamp = new Date().toISOString().slice(0, 10);
  a.href = url;
  a.download = `contaflash-backup-${dateStamp}.json`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function parseBackupJSON(text) {
  const parsed = JSON.parse(text);
  const candidate = parsed?.data && typeof parsed.data === 'object' ? parsed.data : parsed;
  if (!candidate || typeof candidate !== 'object') {
    throw new Error('El archivo no contiene un JSON válido.');
  }
  if (!Array.isArray(candidate.transactions) && !Array.isArray(candidate.accounts)) {
    throw new Error('El archivo no tiene la estructura válida de respaldo (faltan cuentas o asientos).');
  }
  const sanitized = sanitizeState(candidate);
  return {
    state: sanitized,
    summary: {
      accounts: sanitized.accounts.length,
      transactions: sanitized.transactions.length,
      budgets: sanitized.budgets.length,
      recurringRules: sanitized.recurringRules.length,
      amortizationPlans: sanitized.amortizationPlans.length,
      alerts: sanitized.alerts.length,
      closedPeriods: sanitized.closedPeriods.length,
      investments: sanitized.investments.length,
      tasks: sanitized.tasks.length,
      exportedAt: parsed?.exportedAt || null,
    },
  };
}
