/**
 * Persistencia local (LocalStorage) + Respaldo / Restauración JSON
 * 100% en el dispositivo, sin cuentas ni servidores externos.
 */
import { DEFAULT_ACCOUNTS } from './accounting.js';

const STORAGE_KEY = 'balancet_pwa_state_v1';

export function getInitialState() {
  return {
    version: 1,
    theme: 'auto', // 'auto' | 'light' | 'dark'
    accounts: structuredClone(DEFAULT_ACCOUNTS),
    transactions: [],
    tasks: [],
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

  const accounts = Array.isArray(raw.accounts) && raw.accounts.length > 0
    ? raw.accounts
    : base.accounts;

  // Asegurar que exista al menos una cuenta de capital para saldos iniciales
  const hasCapital = accounts.some((a) => a.type === 'capital');
  if (!hasCapital) {
    accounts.push({ id: 'acc_capital', name: 'Capital Inicial', type: 'capital', icon: '🏛️', builtin: true });
  }

  return {
    version: 1,
    theme: ['auto', 'light', 'dark'].includes(raw.theme) ? raw.theme : 'auto',
    accounts,
    transactions: Array.isArray(raw.transactions) ? raw.transactions : [],
    tasks: Array.isArray(raw.tasks) ? raw.tasks : [],
  };
}

export function exportBackupJSON(state) {
  const payload = {
    app: 'BalanceT',
    exportedAt: new Date().toISOString(),
    data: state,
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const dateStamp = new Date().toISOString().slice(0, 10);
  a.href = url;
  a.download = `balancet-respaldo-${dateStamp}.json`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function parseBackupJSON(text) {
  const parsed = JSON.parse(text);
  const candidate = parsed?.data && typeof parsed.data === 'object' ? parsed.data : parsed;
  if (!Array.isArray(candidate?.transactions) || !Array.isArray(candidate?.tasks)) {
    throw new Error('El archivo no tiene el formato válido de respaldo de BalanceT.');
  }
  return sanitizeState(candidate);
}
