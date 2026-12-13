/**
 * Motor contable automático (Partida Doble, Asientos Multi-cuenta, Cuentas T,
 * Balance General, Estado de Resultados, Cierre de Periodo y Reporte Semanal).
 *
 * Naturaleza de cuentas:
 *  - activo (1xx):   Deudora   (+ Debe / - Haber)
 *  - pasivo (2xx):   Acreedora (- Debe / + Haber)
 *  - capital (3xx):  Acreedora (- Debe / + Haber)
 *  - ingresos (4xx): Acreedora (- Debe / + Haber)
 *  - gastos (5xx):   Deudora   (+ Debe / - Haber)
 */
import { memoDerived } from './derived-cache.js';

// Los colores son variables de css/styles.css: tonos oscuros en modo claro (los brillantes daban ~1.7:1 sobre blanco)
export const ACCOUNT_TYPES = {
  activo: { label: 'Activo', prefix: '1', nature: 'deudora', color: 'var(--type-activo)', badgeBg: 'rgba(10, 132, 255, 0.14)' },
  pasivo: { label: 'Pasivo', prefix: '2', nature: 'acreedora', color: 'var(--type-pasivo)', badgeBg: 'rgba(255, 159, 10, 0.16)' },
  capital: { label: 'Capital', prefix: '3', nature: 'acreedora', color: 'var(--type-capital)', badgeBg: 'rgba(175, 82, 222, 0.15)' },
  ingresos: { label: 'Ingresos', prefix: '4', nature: 'acreedora', color: 'var(--type-ingresos)', badgeBg: 'rgba(48, 209, 88, 0.15)' },
  gastos: { label: 'Gastos', prefix: '5', nature: 'deudora', color: 'var(--type-gastos)', badgeBg: 'rgba(255, 69, 58, 0.15)' },
};

export const DEFAULT_ACCOUNTS = [
  // Activos (1xx)
  { id: 'acc_efectivo', code: '101', name: 'Efectivo', type: 'activo', icon: '💵', builtin: true },
  { id: 'acc_banco', code: '102', name: 'Banco / Débito', type: 'activo', icon: '🏦', builtin: true },
  { id: 'acc_ahorro', code: '103', name: 'Ahorros', type: 'activo', icon: '🐷', builtin: true },
  { id: 'acc_inversiones', code: '104', name: 'Inversiones', type: 'activo', icon: '📈', builtin: true },
  { id: 'acc_por_cobrar', code: '105', name: 'Por Cobrar', type: 'activo', icon: '🤝', builtin: true },
  { id: 'acc_gbm_cash', code: '106', name: 'GBM+ (Disponible)', type: 'activo', icon: '💼', builtin: true },

  // Pasivos (2xx)
  { id: 'acc_tdc', code: '201', name: 'Tarjeta de Crédito', type: 'pasivo', icon: '💳', builtin: true },
  { id: 'acc_prestamos', code: '202', name: 'Préstamos / Deudas', type: 'pasivo', icon: '🧾', builtin: true },

  // Capital (3xx)
  { id: 'acc_capital', code: '301', name: 'Capital Inicial', type: 'capital', icon: '🏛️', builtin: true },
  { id: 'acc_resultados_ant', code: '302', name: 'Utilidad o Pérdida Ej. Anteriores', type: 'capital', icon: '📚', builtin: true },

  // Ingresos (4xx)
  { id: 'acc_sueldo', code: '401', name: 'Sueldo / Trabajo', type: 'ingresos', icon: '💼', builtin: true },
  { id: 'acc_beca', code: '402', name: 'Beca / Apoyo', type: 'ingresos', icon: '🎓', builtin: true },
  { id: 'acc_ventas', code: '403', name: 'Ventas / Freelance', type: 'ingresos', icon: '⚡', builtin: true },
  { id: 'acc_otros_ing', code: '404', name: 'Otros Ingresos', type: 'ingresos', icon: '✨', builtin: true },
  { id: 'acc_ganancia_inv', code: '405', name: 'Ganancia en Inversiones', type: 'ingresos', icon: '💹', builtin: true },

  // Gastos (5xx)
  { id: 'acc_comida', code: '501', name: 'Comida', type: 'gastos', icon: '🍔', builtin: true },
  { id: 'acc_transporte', code: '502', name: 'Transporte', type: 'gastos', icon: '🚇', builtin: true },
  { id: 'acc_escuela', code: '503', name: 'Escuela / Libros', type: 'gastos', icon: '📚', builtin: true },
  { id: 'acc_servicios', code: '504', name: 'Servicios / Apps', type: 'gastos', icon: '📱', builtin: true },
  { id: 'acc_ocio', code: '505', name: 'Entretenimiento', type: 'gastos', icon: '🎮', builtin: true },
  { id: 'acc_salud', code: '506', name: 'Salud', type: 'gastos', icon: '🩺', builtin: true },
  { id: 'acc_compras', code: '507', name: 'Compras / Ropa', type: 'gastos', icon: '🛍️', builtin: true },
  { id: 'acc_otros_gas', code: '508', name: 'Otros Gastos', type: 'gastos', icon: '📦', builtin: true },
  { id: 'acc_impuestos_inv', code: '509', name: 'Impuestos y Comisiones Inv.', type: 'gastos', icon: '🏛️', builtin: true },
  { id: 'acc_perdida_inv', code: '510', name: 'Pérdida en Inversiones', type: 'gastos', icon: '📉', builtin: true },
];

export const TRANSACTION_KINDS = {
  gasto: {
    label: 'Gasto',
    shortLabel: 'Gasto',
    description: 'Compras, comida, transporte, pagos con débito, efectivo o TDC',
    color: '#ff453a',
    icon: '↓',
  },
  ingreso: {
    label: 'Ingreso',
    shortLabel: 'Ingreso',
    description: 'Sueldo, beca, ventas o dinero que entra a tus cuentas',
    color: '#30d158',
    icon: '↑',
  },
  transferencia: {
    label: 'Transferencia',
    shortLabel: 'Transfer.',
    description: 'Mover dinero entre tus cuentas (ej. Banco a Efectivo o Ahorros)',
    color: '#0a84ff',
    icon: '⇄',
  },
  pago_deuda: {
    label: 'Pago de deuda',
    shortLabel: 'Pago deuda',
    description: 'Abonar a tu tarjeta de crédito o pagar un préstamo',
    color: '#ff9f0a',
    icon: '✓',
  },
  saldo_inicial: {
    label: 'Saldo inicial',
    shortLabel: 'Inicial',
    description: 'Registrar dinero o deuda con la que arrancas tu control',
    color: '#af52de',
    icon: '★',
  },
  poliza: {
    label: 'Póliza directa',
    shortLabel: 'Póliza',
    description: 'Elegir directamente Cargo (Debe) y Abono (Haber), simple o multi-cuenta',
    color: '#6366f1',
    icon: '⚖️',
  },
};

export function round2(n) {
  return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
}

export function formatCurrency(amount) {
  const value = Number(amount) || 0;
  return new Intl.NumberFormat('es-MX', {
    style: 'currency',
    currency: 'MXN',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(value);
}

export function getTodayISO() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function getCurrentMonthISO() {
  return getTodayISO().slice(0, 7);
}

export function parseLocalDate(iso) {
  const [y, m, d] = String(iso || getTodayISO()).split('-').map(Number);
  return new Date(y, (m || 1) - 1, d || 1);
}

export function formatLocalDateISO(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function addDaysISO(iso, days) {
  const dt = parseLocalDate(iso);
  dt.setDate(dt.getDate() + days);
  return formatLocalDateISO(dt);
}

export function getWeekStartISO(iso = getTodayISO()) {
  const dt = parseLocalDate(iso);
  const day = dt.getDay();
  const diffToMonday = day === 0 ? -6 : 1 - day;
  dt.setDate(dt.getDate() + diffToMonday);
  return formatLocalDateISO(dt);
}

/**
 * Genera el siguiente código contable disponible (1xx..5xx) para una cuenta nueva.
 */
export function getNextAccountCode(accounts, type) {
  const prefix = ACCOUNT_TYPES[type]?.prefix || '1';
  const samePrefix = accounts
    .map((a) => Number(a.code))
    .filter((n) => Number.isFinite(n) && String(n).startsWith(prefix));
  if (samePrefix.length === 0) return `${prefix}01`;
  return String(Math.max(...samePrefix) + 1);
}

/**
 * Devuelve las líneas contables normalizadas de cualquier asiento (simple o multi-cuenta).
 * @returns {Array<{ accountId: string, side: 'debit'|'credit', amount: number }>}
 */
export function getTransactionLines(tx) {
  if (!tx) return [];
  if (Array.isArray(tx.lines) && tx.lines.length >= 2) {
    return tx.lines
      .map((l) => ({
        accountId: l.accountId,
        side: l.side === 'credit' ? 'credit' : 'debit',
        amount: round2(Number(l.amount) || 0),
      }))
      .filter((l) => l.accountId && l.amount > 0);
  }

  const amt = round2(Number(tx.amount) || 0);
  if (amt <= 0) return [];
  const lines = [];
  if (tx.debitAccountId) lines.push({ accountId: tx.debitAccountId, side: 'debit', amount: amt });
  if (tx.creditAccountId) lines.push({ accountId: tx.creditAccountId, side: 'credit', amount: amt });
  return lines;
}

export function isMultiAccountTx(tx) {
  return Array.isArray(tx?.lines) && tx.lines.length > 2;
}

export function getTransactionTotalAmount(tx) {
  const lines = getTransactionLines(tx);
  const sumDebit = round2(lines.filter((l) => l.side === 'debit').reduce((s, l) => s + l.amount, 0));
  return sumDebit > 0 ? sumDebit : round2(Number(tx?.amount) || 0);
}

export function getLiabilityCreditsInTx(tx, accounts) {
  const accountMap = new Map(accounts.map((a) => [a.id, a]));
  return getTransactionLines(tx)
    .filter((l) => l.side === 'credit' && accountMap.get(l.accountId)?.type === 'pasivo')
    .map((l) => ({ ...l, account: accountMap.get(l.accountId) }));
}

/**
 * Convierte una operación amigable en su asiento contable exacto (Cargo / Debe y Abono / Haber).
 */
export function resolveDoubleEntry({ kind, primaryAccountId, secondaryAccountId, accounts }) {
  const capitalAcc = accounts.find((a) => a.type === 'capital')?.id || 'acc_capital';

  switch (kind) {
    case 'gasto':
      return { debitAccountId: primaryAccountId, creditAccountId: secondaryAccountId };
    case 'ingreso':
      return { debitAccountId: secondaryAccountId, creditAccountId: primaryAccountId };
    case 'transferencia':
      return { debitAccountId: secondaryAccountId, creditAccountId: primaryAccountId };
    case 'pago_deuda':
      return { debitAccountId: primaryAccountId, creditAccountId: secondaryAccountId };
    case 'poliza':
      return { debitAccountId: primaryAccountId, creditAccountId: secondaryAccountId };
    case 'saldo_inicial': {
      const targetAcc = accounts.find((a) => a.id === primaryAccountId);
      if (targetAcc && targetAcc.type === 'pasivo') {
        return { debitAccountId: capitalAcc, creditAccountId: primaryAccountId };
      }
      return { debitAccountId: primaryAccountId, creditAccountId: capitalAcc };
    }
    default:
      return { debitAccountId: primaryAccountId, creditAccountId: secondaryAccountId };
  }
}

/**
 * Construye todas las Cuentas T (Esquemas de Mayor), Balanza de Comprobación
 * y partidas pendientes por liquidar en cuentas de Pasivo (CU-19).
 */
export function buildTAccounts(transactions, accounts, monthFilter = 'all') {
  // Se reutiliza dentro de un mismo dibujado de pantalla (ver derived-cache.js)
  return memoDerived(
    'buildTAccounts',
    [transactions, accounts, monthFilter, transactions?.length, accounts?.length],
    () => buildTAccountsUncached(transactions, accounts, monthFilter)
  );
}

function buildTAccountsUncached(transactions, accounts, monthFilter) {
  const accountMap = new Map(accounts.map((a) => [a.id, a]));

  const sorted = [...transactions]
    .filter((tx) => {
      if (monthFilter === 'all') return true;
      return (tx.date || '').startsWith(monthFilter);
    })
    .sort((a, b) => {
      const dateDiff = (a.date || '').localeCompare(b.date || '');
      if (dateDiff !== 0) return dateDiff;
      return (a.createdAt || 0) - (b.createdAt || 0);
    });

  const ledger = new Map();
  const sortedAccounts = [...accounts].sort((a, b) =>
    String(a.code || '999').localeCompare(String(b.code || '999'), undefined, { numeric: true })
  );

  for (const acc of sortedAccounts) {
    ledger.set(acc.id, {
      account: acc,
      typeMeta: ACCOUNT_TYPES[acc.type] || ACCOUNT_TYPES.activo,
      debits: [],
      credits: [],
      totalDebit: 0,
      totalCredit: 0,
      saldoDeudor: 0,
      saldoAcreedor: 0,
      balanceSigned: 0,
      isSettled: false,
      pendingItems: [], // Partidas pendientes por liquidar (Pasivos)
    });
  }

  let globalTotalDebit = 0;
  let globalTotalCredit = 0;

  sorted.forEach((tx, index) => {
    const entryNumber = index + 1;
    const lines = getTransactionLines(tx);
    if (lines.length === 0) return;

    const debitLines = lines.filter((l) => l.side === 'debit');
    const creditLines = lines.filter((l) => l.side === 'credit');
    const debitSummary = debitLines.map((l) => accountMap.get(l.accountId)?.name || 'Cuenta').join(', ');
    const creditSummary = creditLines.map((l) => accountMap.get(l.accountId)?.name || 'Cuenta').join(', ');

    for (const line of lines) {
      const entry = ledger.get(line.accountId);
      if (!entry) continue;

      if (line.side === 'debit') {
        entry.debits.push({
          entryNumber,
          txId: tx.id,
          date: tx.date,
          concept: tx.concept,
          amount: line.amount,
          counterpartName: creditSummary,
          kind: tx.kind,
          reviewStatus: tx.reviewStatus || 'pending',
        });
        entry.totalDebit = round2(entry.totalDebit + line.amount);
        globalTotalDebit = round2(globalTotalDebit + line.amount);
      } else {
        entry.credits.push({
          entryNumber,
          txId: tx.id,
          date: tx.date,
          concept: tx.concept,
          amount: line.amount,
          counterpartName: debitSummary,
          kind: tx.kind,
          reviewStatus: tx.reviewStatus || 'pending',
        });
        entry.totalCredit = round2(entry.totalCredit + line.amount);
        globalTotalCredit = round2(globalTotalCredit + line.amount);
      }
    }
  });

  const result = [];
  let sumSaldoDeudor = 0;
  let sumSaldoAcreedor = 0;

  for (const item of ledger.values()) {
    const diff = round2(item.totalDebit - item.totalCredit);
    item.totalDebit = round2(item.totalDebit);
    item.totalCredit = round2(item.totalCredit);

    if (Math.abs(diff) < 0.005) {
      item.saldoDeudor = 0;
      item.saldoAcreedor = 0;
      item.isSettled = item.debits.length > 0 || item.credits.length > 0;
    } else if (diff > 0) {
      item.saldoDeudor = diff;
      item.saldoAcreedor = 0;
      sumSaldoDeudor = round2(sumSaldoDeudor + diff);
    } else {
      item.saldoDeudor = 0;
      item.saldoAcreedor = Math.abs(diff);
      sumSaldoAcreedor = round2(sumSaldoAcreedor + Math.abs(diff));
    }

    item.balanceSigned =
      item.typeMeta.nature === 'deudora'
        ? round2(item.totalDebit - item.totalCredit)
        : round2(item.totalCredit - item.totalDebit);

    // Partidas pendientes por liquidar en cuentas de Pasivo (FIFO sobre abonos menos cargos)
    if (item.account.type === 'pasivo' && item.saldoAcreedor > 0) {
      let remainingPayments = item.totalDebit;
      const openItems = [];
      for (const cr of item.credits) {
        if (remainingPayments >= cr.amount - 0.005) {
          remainingPayments = round2(Math.max(0, remainingPayments - cr.amount));
          continue;
        }
        const pendingAmt = round2(cr.amount - remainingPayments);
        remainingPayments = 0;
        if (pendingAmt > 0.005) {
          openItems.push({
            txId: cr.txId,
            entryNumber: cr.entryNumber,
            date: cr.date,
            concept: cr.concept,
            originalAmount: cr.amount,
            pendingAmount: pendingAmt,
          });
        }
      }
      item.pendingItems = openItems;
    }

    result.push(item);
  }

  return {
    tAccounts: result,
    activeTAccounts: result.filter((t) => t.debits.length > 0 || t.credits.length > 0),
    totals: {
      totalDebit: round2(globalTotalDebit),
      totalCredit: round2(globalTotalCredit),
      sumSaldoDeudor: round2(sumSaldoDeudor),
      sumSaldoAcreedor: round2(sumSaldoAcreedor),
      isBalanced:
        Math.abs(globalTotalDebit - globalTotalCredit) < 0.01 &&
        Math.abs(sumSaldoDeudor - sumSaldoAcreedor) < 0.01,
    },
  };
}

/**
 * Control de integridad al eliminar cuenta contable (CU-22).
 */
export function checkAccountDeletionIntegrity(accountId, state) {
  const accounts = state.accounts || [];
  if (accounts.length <= 2) {
    return {
      canDelete: false,
      reason: 'Debes conservar al menos 2 cuentas en el catálogo contable.',
      linkedPresets: [],
      linkedRecurring: [],
    };
  }

  const { tAccounts } = buildTAccounts(state.transactions || [], accounts, 'all');
  const tAcc = tAccounts.find((t) => t.account.id === accountId);
  if (tAcc && Math.abs(tAcc.balanceSigned) >= 0.01) {
    return {
      canDelete: false,
      reason: `La cuenta "${tAcc.account.name}" tiene un saldo activo de ${formatCurrency(Math.abs(tAcc.balanceSigned))}. Solo se pueden eliminar cuentas saldadas ($0.00).`,
      linkedPresets: [],
      linkedRecurring: [],
    };
  }

  const linkedPresets = (state.presets || []).filter((p) =>
    (p.lines || []).some((l) => l.accountId === accountId)
  );
  const linkedRecurring = (state.recurringRules || []).filter(
    (r) => r.debitAccountId === accountId || r.creditAccountId === accountId
  );

  return {
    canDelete: true,
    reason: null,
    linkedPresets,
    linkedRecurring,
    account: tAcc?.account || accounts.find((a) => a.id === accountId),
  };
}

export function isGbmAssetAccount(account) {
  if (!account || account.type !== 'activo') return false;
  if (account.id === 'acc_gbm_cash' || account.id === 'acc_inversiones') return true;
  return String(account.name || '').toLowerCase().includes('gbm');
}

/**
 * Balance General actual (CU-32) y comprobación Activo = Pasivo + Capital.
 */
export function computeBalanceSheet(transactions, accounts) {
  const { tAccounts } = buildTAccounts(transactions, accounts, 'all');
  const incomeStmt = computeIncomeStatement(transactions, accounts, 'all');

  const assets = tAccounts
    .filter((t) => t.account.type === 'activo' && Math.abs(t.balanceSigned) >= 0.01)
    .map((t) => ({ account: t.account, balance: t.balanceSigned }));

  const liabilities = tAccounts
    .filter((t) => t.account.type === 'pasivo' && Math.abs(t.balanceSigned) >= 0.01)
    .map((t) => ({ account: t.account, balance: t.balanceSigned, pendingItems: t.pendingItems || [] }));

  const equity = tAccounts
    .filter((t) => t.account.type === 'capital' && Math.abs(t.balanceSigned) >= 0.01)
    .map((t) => ({ account: t.account, balance: t.balanceSigned }));

  const totalAssets = round2(assets.reduce((s, a) => s + a.balance, 0));
  const gbmAssetsTotal = round2(
    assets.filter((a) => isGbmAssetAccount(a.account)).reduce((s, a) => s + a.balance, 0)
  );
  const totalAssetsWithoutGbm = round2(totalAssets - gbmAssetsTotal);
  const totalLiabilities = round2(liabilities.reduce((s, l) => s + l.balance, 0));
  const totalCapitalBase = round2(equity.reduce((s, c) => s + c.balance, 0));
  const currentPeriodResult = incomeStmt.netResult;
  const totalEquity = round2(totalCapitalBase + currentPeriodResult);
  const netWorth = round2(totalAssets - totalLiabilities);
  const netWorthWithoutGbm = round2(totalAssetsWithoutGbm - totalLiabilities);
  const pasivoMasCapital = round2(totalLiabilities + totalEquity);
  const isBalanced = Math.abs(totalAssets - pasivoMasCapital) < 0.02;

  return {
    assets,
    liabilities,
    equity,
    totalAssets,
    gbmAssetsTotal,
    totalAssetsWithoutGbm,
    totalLiabilities,
    totalCapitalBase,
    currentPeriodResult,
    totalEquity,
    netWorth,
    netWorthWithoutGbm,
    pasivoMasCapital,
    isBalanced,
  };
}

/**
 * Estado de Resultados del periodo (CU-33).
 */
export function computeIncomeStatement(transactions, accounts, monthFilter = 'all') {
  const { tAccounts } = buildTAccounts(transactions, accounts, monthFilter);

  const incomes = tAccounts
    .filter((t) => t.account.type === 'ingresos' && Math.abs(t.balanceSigned) >= 0.01)
    .map((t) => ({ account: t.account, balance: t.balanceSigned }))
    .sort((a, b) => b.balance - a.balance);

  const expenses = tAccounts
    .filter((t) => t.account.type === 'gastos' && Math.abs(t.balanceSigned) >= 0.01)
    .map((t) => ({ account: t.account, balance: t.balanceSigned }))
    .sort((a, b) => b.balance - a.balance);

  const totalIncome = round2(incomes.reduce((s, i) => s + i.balance, 0));
  const totalExpenses = round2(expenses.reduce((s, e) => s + e.balance, 0));
  const netResult = round2(totalIncome - totalExpenses);
  const savingsPct = totalIncome > 0 ? round2((netResult / totalIncome) * 100) : 0;

  return {
    incomes,
    expenses,
    totalIncome,
    totalExpenses,
    netResult,
    savingsPct,
  };
}

/** Asiento de apertura que genera un cierre de periodo (repite saldos que ya están en lo archivado). */
export function isPeriodOpeningTx(tx) {
  return Boolean(tx?.periodOpening || (tx?.kind === 'saldo_inicial' && /^tx_open_/.test(String(tx.id || ''))));
}

/**
 * Historial completo para cálculos que miran hacia atrás (ISR anual, rendimiento del año):
 * los asientos archivados de todos los cierres más los vivos, sin los asientos de apertura
 * de cada cierre (esos solo repiten saldos que ya están en lo archivado).
 * Los saldos coinciden con los de los asientos vivos desde el último cierre y son correctos antes de él.
 */
export function getFullHistoryTransactions(state) {
  const periods = Array.isArray(state?.closedPeriods) ? state.closedPeriods : [];
  const live = state?.transactions || [];
  if (periods.length === 0) return live;
  const seen = new Set();
  const out = [];
  const add = (tx) => {
    if (!tx || isPeriodOpeningTx(tx)) return;
    if (tx.id && seen.has(tx.id)) return;
    if (tx.id) seen.add(tx.id);
    out.push(tx);
  };
  // closedPeriods guarda el más reciente primero
  for (let i = periods.length - 1; i >= 0; i -= 1) {
    for (const tx of periods[i]?.archivedTransactions || []) add(tx);
  }
  for (const tx of live) add(tx);
  return out;
}

/**
 * Cierre / Corte de Periodo (CU-34):
 * - Salda en $0.00 Ingresos y Gastos transfiriendo utilidad/pérdida a 302 (Utilidad o Pérdida Ej. Anteriores).
 * - Archiva pólizas del periodo cerrado y guarda el Balance General oficial del ejercicio.
 * - Abre el nuevo periodo con saldos iniciales de Activo, Capital y Pasivo (desglosando
 *   partidas individuales pendientes de Pasivo sin duplicar importes).
 */
export function executePeriodClose(state, periodLabel = '') {
  const accounts = [...(state.accounts || [])];
  const transactions = [...(state.transactions || [])];

  if (transactions.length === 0) {
    throw new Error('No hay movimientos en el periodo actual para realizar un cierre.');
  }

  let retAcc = accounts.find((a) => a.id === 'acc_resultados_ant');
  if (!retAcc) {
    retAcc = {
      id: 'acc_resultados_ant',
      code: '302',
      name: 'Utilidad o Pérdida Ej. Anteriores',
      type: 'capital',
      icon: '📚',
      builtin: true,
    };
    accounts.push(retAcc);
  }

  const today = getTodayISO();
  const label = periodLabel.trim() || `Ejercicio cerrado al ${today}`;

  const preCloseIncome = computeIncomeStatement(transactions, accounts, 'all');
  const preCloseBalance = computeBalanceSheet(transactions, accounts);
  const { tAccounts: preCloseLedger } = buildTAccounts(transactions, accounts, 'all');

  // 1. Póliza de cierre de resultados (salda 4xx y 5xx contra 302)
  const closingLines = [];
  for (const inc of preCloseIncome.incomes) {
    if (inc.balance > 0) {
      closingLines.push({ accountId: inc.account.id, side: 'debit', amount: inc.balance });
    } else if (inc.balance < 0) {
      closingLines.push({ accountId: inc.account.id, side: 'credit', amount: Math.abs(inc.balance) });
    }
  }
  for (const exp of preCloseIncome.expenses) {
    if (exp.balance > 0) {
      closingLines.push({ accountId: exp.account.id, side: 'credit', amount: exp.balance });
    } else if (exp.balance < 0) {
      closingLines.push({ accountId: exp.account.id, side: 'debit', amount: Math.abs(exp.balance) });
    }
  }
  if (preCloseIncome.netResult > 0) {
    closingLines.push({ accountId: retAcc.id, side: 'credit', amount: preCloseIncome.netResult });
  } else if (preCloseIncome.netResult < 0) {
    closingLines.push({ accountId: retAcc.id, side: 'debit', amount: Math.abs(preCloseIncome.netResult) });
  }

  const archivedTransactions = [...transactions];
  if (closingLines.length >= 2) {
    const closeAmt = round2(closingLines.filter((l) => l.side === 'debit').reduce((s, l) => s + l.amount, 0));
    archivedTransactions.push({
      id: `tx_close_${Date.now()}`,
      kind: 'poliza',
      date: today,
      amount: closeAmt,
      concept: `Póliza de cierre de resultados (${label})`,
      lines: closingLines,
      reviewStatus: 'reviewed',
      notes: 'Cierre automático de cuentas de ingresos y gastos',
      createdAt: Date.now(),
    });
  }

  // Balance post-cierre oficial (donde 4xx y 5xx están en $0.00 y 302 ya absorbió netResult)
  const postCloseBalance = computeBalanceSheet(archivedTransactions, accounts);
  const { tAccounts: postCloseLedger } = buildTAccounts(archivedTransactions, accounts, 'all');

  const closedPeriodRecord = {
    id: `period_${Date.now()}`,
    label,
    closedAt: today,
    createdAt: Date.now(),
    balanceSheet: postCloseBalance,
    incomeStatement: preCloseIncome,
    zeroedResultAccounts: [
      ...preCloseIncome.incomes.map((i) => ({ ...i.account, finalBeforeClose: i.balance, afterClose: 0 })),
      ...preCloseIncome.expenses.map((e) => ({ ...e.account, finalBeforeClose: e.balance, afterClose: 0 })),
    ],
    archivedCount: archivedTransactions.length,
    archivedTransactions,
  };

  // 2. Generar asientos de apertura del nuevo periodo (con partidas individuales en Pasivo)
  const newPeriodTransactions = [];
  const openingDate = today;
  const nowTs = Date.now();
  const baseOpeningLines = [];

  // Activos -> saldo inicial
  for (const t of postCloseLedger) {
    if (t.account.type === 'activo' && Math.abs(t.balanceSigned) >= 0.01) {
      baseOpeningLines.push({
        accountId: t.account.id,
        side: t.balanceSigned > 0 ? 'debit' : 'credit',
        amount: Math.abs(t.balanceSigned),
      });
    }
  }

  // Capital -> saldo inicial (incluye 302 ya actualizado)
  for (const t of postCloseLedger) {
    if (t.account.type === 'capital' && Math.abs(t.balanceSigned) >= 0.01) {
      baseOpeningLines.push({
        accountId: t.account.id,
        side: t.balanceSigned > 0 ? 'credit' : 'debit',
        amount: Math.abs(t.balanceSigned),
      });
    }
  }

  // Pasivos -> desglosados por partida individual pendiente (sin duplicar importes)
  const passiveOpeningItems = [];
  for (const t of postCloseLedger) {
    if (t.account.type === 'pasivo' && Math.abs(t.balanceSigned) >= 0.01) {
      if (t.balanceSigned > 0 && t.pendingItems && t.pendingItems.length > 0) {
        for (const item of t.pendingItems) {
          passiveOpeningItems.push({
            accountId: t.account.id,
            concept: `Saldo pendiente: ${item.concept}`,
            date: item.date || openingDate,
            amount: item.pendingAmount,
          });
        }
      } else {
        baseOpeningLines.push({
          accountId: t.account.id,
          side: t.balanceSigned > 0 ? 'credit' : 'debit',
          amount: Math.abs(t.balanceSigned),
        });
      }
    }
  }

  // Si hay partidas individuales de pasivo, usamos una cuenta puente temporal? No:
  // Cada partida individual de pasivo va como Abono a Pasivo y Cargo a Capital Inicial?
  // Mejor: para no alterar el saldo real de Capital ni duplicar, incluimos todas las líneas
  // de Pasivo dentro de asientos balanceados:
  // - Cada partida pendiente de pasivo entra como asiento individual (Cargo a Puente/Activo? No,
  //   si lo metemos contra acc_capital y compensamos exactamente en el asiento de apertura general,
  //   el saldo final de CADA cuenta —Activo, Pasivo y Capital— queda 100% EXACTO y cada partida
  //   pendiente de Pasivo tiene su propia póliza individual para Amortización y Alertas!).
  const bridgeAccId = accounts.find((a) => a.id === 'acc_capital')?.id || retAcc.id;
  let totalPassiveItems = 0;

  passiveOpeningItems.forEach((pItem, idx) => {
    totalPassiveItems = round2(totalPassiveItems + pItem.amount);
    newPeriodTransactions.push({
      id: `tx_open_p_${nowTs}_${idx}`,
      kind: 'saldo_inicial',
      periodOpening: true,
      date: openingDate,
      amount: pItem.amount,
      concept: pItem.concept,
      primaryAccountId: pItem.accountId,
      secondaryAccountId: bridgeAccId,
      debitAccountId: bridgeAccId,
      creditAccountId: pItem.accountId,
      lines: [
        { accountId: bridgeAccId, side: 'debit', amount: pItem.amount },
        { accountId: pItem.accountId, side: 'credit', amount: pItem.amount },
      ],
      reviewStatus: 'reviewed',
      notes: `Trasladado del cierre (${label}) · Fecha original: ${pItem.date}`,
      createdAt: nowTs + idx + 1,
    });
  });

  // Compensación exacta del puente en la póliza general de apertura
  if (totalPassiveItems > 0) {
    baseOpeningLines.push({
      accountId: bridgeAccId,
      side: 'credit',
      amount: totalPassiveItems,
    });
  }

  // Consolidar líneas del mismo accountId en la póliza de apertura general
  const mergedOpeningMap = new Map();
  for (const line of baseOpeningLines) {
    const signed = line.side === 'debit' ? line.amount : -line.amount;
    mergedOpeningMap.set(line.accountId, round2((mergedOpeningMap.get(line.accountId) || 0) + signed));
  }
  const finalOpeningLines = [];
  for (const [accountId, net] of mergedOpeningMap.entries()) {
    if (Math.abs(net) < 0.01) continue;
    finalOpeningLines.push({
      accountId,
      side: net > 0 ? 'debit' : 'credit',
      amount: Math.abs(net),
    });
  }

  if (finalOpeningLines.length >= 2) {
    const openDebitSum = round2(finalOpeningLines.filter((l) => l.side === 'debit').reduce((s, l) => s + l.amount, 0));
    newPeriodTransactions.unshift({
      id: `tx_open_${nowTs}`,
      kind: 'saldo_inicial',
      periodOpening: true,
      date: openingDate,
      amount: openDebitSum,
      concept: `Asiento de apertura (después de ${label})`,
      lines: finalOpeningLines,
      reviewStatus: 'reviewed',
      notes: 'Saldos iniciales trasladados automáticamente del cierre de periodo',
      createdAt: nowTs,
    });
  }

  return {
    accounts,
    closedPeriodRecord,
    newPeriodTransactions,
    preCloseBalance,
    postCloseBalance,
  };
}

/**
 * Calcula métricas clave del tablero financiero.
 */
export function computeDashboardSummary(transactions, accounts, currentMonth) {
  const { tAccounts: allLedger } = buildTAccounts(transactions, accounts, 'all');
  const { tAccounts: monthLedger } = buildTAccounts(transactions, accounts, currentMonth);

  // Excluir cuentas de GBM+/Inversiones del Patrimonio Neto líquido en Resumen
  const totalAssets = round2(
    allLedger
      .filter((t) => t.account.type === 'activo' && !isGbmAssetAccount(t.account))
      .reduce((acc, t) => acc + t.balanceSigned, 0)
  );

  const totalLiabilities = round2(
    allLedger
      .filter((t) => t.account.type === 'pasivo')
      .reduce((acc, t) => acc + t.balanceSigned, 0)
  );

  const netWorth = round2(totalAssets - totalLiabilities);

  const monthIncome = round2(
    monthLedger
      .filter((t) => t.account.type === 'ingresos')
      .reduce((acc, t) => acc + t.balanceSigned, 0)
  );

  const monthExpenses = round2(
    monthLedger
      .filter((t) => t.account.type === 'gastos')
      .reduce((acc, t) => acc + t.balanceSigned, 0)
  );

  const monthNet = round2(monthIncome - monthExpenses);

  const liquidAccounts = allLedger
    .filter((t) => (t.account.type === 'activo' && !isGbmAssetAccount(t.account)) || t.account.type === 'pasivo')
    .filter((t) => t.debits.length > 0 || t.credits.length > 0 || Math.abs(t.balanceSigned) > 0);

  return {
    totalAssets,
    totalLiabilities,
    netWorth,
    monthIncome,
    monthExpenses,
    monthNet,
    liquidAccounts,
  };
}

/**
 * Genera el reporte semanal completo y el análisis financiero automático (lunes a domingo).
 */
export function computeWeeklyReport(transactions, accounts, weekStartISO = getWeekStartISO()) {
  const accountMap = new Map(accounts.map((a) => [a.id, a]));
  const weekEndISO = addDaysISO(weekStartISO, 6);
  const prevWeekStartISO = addDaysISO(weekStartISO, -7);
  const prevWeekEndISO = addDaysISO(weekStartISO, -1);
  const todayISO = getTodayISO();
  const currentWeekStartISO = getWeekStartISO(todayISO);

  const isCurrentWeek = weekStartISO === currentWeekStartISO;
  const isFutureWeek = weekStartISO > currentWeekStartISO;

  let elapsedDays = 7;
  if (isCurrentWeek) {
    const startDt = parseLocalDate(weekStartISO);
    const todayDt = parseLocalDate(todayISO);
    elapsedDays = Math.max(1, Math.min(7, Math.floor((todayDt - startDt) / 86400000) + 1));
  } else if (isFutureWeek) {
    elapsedDays = 1;
  }

  const inRange = (tx, start, end) => Boolean(tx.date) && tx.date >= start && tx.date <= end;

  const weekTxs = [...transactions]
    .filter((tx) => inRange(tx, weekStartISO, weekEndISO))
    .sort((a, b) => (b.date || '').localeCompare(a.date || '') || (b.createdAt || 0) - (a.createdAt || 0));

  const prevTxs = transactions.filter((tx) => inRange(tx, prevWeekStartISO, prevWeekEndISO));

  const summarize = (list) => {
    let income = 0;
    let expenses = 0;
    let transfers = 0;
    let debtPayments = 0;
    let initialEntries = 0;
    let creditCardExpenses = 0;
    let cashOrBankExpenses = 0;
    const countByKind = {
      gasto: 0,
      ingreso: 0,
      transferencia: 0,
      pago_deuda: 0,
      saldo_inicial: 0,
      poliza: 0,
    };

    for (const tx of list) {
      const lines = getTransactionLines(tx);
      if (lines.length === 0) continue;
      if (countByKind[tx.kind] !== undefined) countByKind[tx.kind] += 1;

      const txExpenseLines = lines.filter((l) => l.side === 'debit' && accountMap.get(l.accountId)?.type === 'gastos');
      const txIncomeLines = lines.filter((l) => l.side === 'credit' && accountMap.get(l.accountId)?.type === 'ingresos');
      const txPassiveCredits = lines.filter((l) => l.side === 'credit' && accountMap.get(l.accountId)?.type === 'pasivo');
      const txPassiveDebits = lines.filter((l) => l.side === 'debit' && accountMap.get(l.accountId)?.type === 'pasivo');

      const expSum = txExpenseLines.reduce((s, l) => s + l.amount, 0);
      const incSum = txIncomeLines.reduce((s, l) => s + l.amount, 0);

      if (expSum > 0) {
        expenses += expSum;
        const passCreditSum = txPassiveCredits.reduce((s, l) => s + l.amount, 0);
        if (passCreditSum > 0) {
          creditCardExpenses += Math.min(expSum, passCreditSum);
          cashOrBankExpenses += Math.max(0, expSum - passCreditSum);
        } else {
          cashOrBankExpenses += expSum;
        }
      }
      if (incSum > 0) income += incSum;

      if (tx.kind === 'transferencia') transfers += getTransactionTotalAmount(tx);
      if (tx.kind === 'pago_deuda' || (expSum === 0 && txPassiveDebits.length > 0)) {
        debtPayments += txPassiveDebits.reduce((s, l) => s + l.amount, 0);
      }
      if (tx.kind === 'saldo_inicial') initialEntries += getTransactionTotalAmount(tx);
    }

    return {
      income: round2(income),
      expenses: round2(expenses),
      net: round2(income - expenses),
      transfers: round2(transfers),
      debtPayments: round2(debtPayments),
      initialEntries: round2(initialEntries),
      creditCardExpenses: round2(creditCardExpenses),
      cashOrBankExpenses: round2(cashOrBankExpenses),
      count: list.length,
      countByKind,
    };
  };

  const current = summarize(weekTxs);
  const previous = summarize(prevTxs);

  const calcDeltaPct = (curr, prev) => {
    if (prev <= 0) return curr > 0 ? null : 0;
    return Math.round(((curr - prev) / prev) * 100);
  };

  const savingsRate = current.income > 0
    ? Math.round(((current.income - current.expenses) / current.income) * 100)
    : null;

  const avgDailyExpense = round2(current.expenses / elapsedDays);

  const dayNames = ['Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb', 'Dom'];
  const dayFullNames = ['lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado', 'domingo'];
  const daily = dayNames.map((shortLabel, idx) => {
    const date = addDaysISO(weekStartISO, idx);
    return {
      date,
      shortLabel,
      fullLabel: dayFullNames[idx],
      isToday: date === todayISO,
      expenses: 0,
      income: 0,
      count: 0,
    };
  });
  const dailyMap = new Map(daily.map((d) => [d.date, d]));

  const expenseCatMap = new Map();
  const incomeCatMap = new Map();
  const paymentMethodMap = new Map();

  let largestExpense = null;
  const smallExpenses = [];

  for (const tx of weekTxs) {
    const lines = getTransactionLines(tx);
    if (lines.length === 0) continue;
    const dayBucket = dailyMap.get(tx.date);
    if (dayBucket) dayBucket.count += 1;

    const expLines = lines.filter((l) => l.side === 'debit' && accountMap.get(l.accountId)?.type === 'gastos');
    const incLines = lines.filter((l) => l.side === 'credit' && accountMap.get(l.accountId)?.type === 'ingresos');

    if (expLines.length > 0) {
      const txExpTotal = round2(expLines.reduce((s, l) => s + l.amount, 0));
      if (dayBucket) dayBucket.expenses = round2(dayBucket.expenses + txExpTotal);
      if (!largestExpense || txExpTotal > Number(largestExpense.amount)) {
        largestExpense = { ...tx, amount: txExpTotal };
      }
      if (txExpTotal <= 150) smallExpenses.push({ ...tx, amount: txExpTotal });

      for (const l of expLines) {
        const catAcc = accountMap.get(l.accountId) || { id: l.accountId, name: 'Otros gastos', icon: '📦', type: 'gastos' };
        const existingCat = expenseCatMap.get(catAcc.id) || { account: catAcc, total: 0, count: 0 };
        existingCat.total = round2(existingCat.total + l.amount);
        existingCat.count += 1;
        expenseCatMap.set(catAcc.id, existingCat);
      }

      const payLines = lines.filter((l) => l.side === 'credit' && ['activo', 'pasivo'].includes(accountMap.get(l.accountId)?.type));
      for (const pl of payLines) {
        const payAcc = accountMap.get(pl.accountId);
        const existingPay = paymentMethodMap.get(payAcc.id) || { account: payAcc, total: 0, count: 0 };
        existingPay.total = round2(existingPay.total + pl.amount);
        existingPay.count += 1;
        paymentMethodMap.set(payAcc.id, existingPay);
      }
    }

    if (incLines.length > 0) {
      const txIncTotal = round2(incLines.reduce((s, l) => s + l.amount, 0));
      if (dayBucket) dayBucket.income = round2(dayBucket.income + txIncTotal);

      for (const l of incLines) {
        const srcAcc = accountMap.get(l.accountId) || { id: l.accountId, name: 'Otros ingresos', icon: '✨', type: 'ingresos' };
        const existingSrc = incomeCatMap.get(srcAcc.id) || { account: srcAcc, total: 0, count: 0 };
        existingSrc.total = round2(existingSrc.total + l.amount);
        existingSrc.count += 1;
        incomeCatMap.set(srcAcc.id, existingSrc);
      }
    }
  }

  const maxDailyValue = Math.max(...daily.map((d) => Math.max(d.expenses, d.income)), 0);
  const peakExpenseDay = daily.reduce((best, d) => (d.expenses > (best?.expenses || 0) ? d : best), null);

  const expenseCategories = [...expenseCatMap.values()]
    .sort((a, b) => b.total - a.total)
    .map((item) => ({ ...item, pct: current.expenses > 0 ? Math.round((item.total / current.expenses) * 100) : 0 }));

  const incomeCategories = [...incomeCatMap.values()]
    .sort((a, b) => b.total - a.total)
    .map((item) => ({ ...item, pct: current.income > 0 ? Math.round((item.total / current.income) * 100) : 0 }));

  const paymentMethods = [...paymentMethodMap.values()]
    .sort((a, b) => b.total - a.total)
    .map((item) => ({ ...item, pct: current.expenses > 0 ? Math.round((item.total / current.expenses) * 100) : 0 }));

  const { tAccounts: allLedger } = buildTAccounts(transactions, accounts, 'all');
  const receivableBalance = round2(
    allLedger
      .filter((t) => t.account.id === 'acc_por_cobrar' || t.account.name.toLowerCase().includes('por cobrar'))
      .reduce((sum, t) => sum + Math.max(0, t.balanceSigned), 0)
  );
  const totalDebtBalance = round2(
    allLedger
      .filter((t) => t.account.type === 'pasivo')
      .reduce((sum, t) => sum + Math.max(0, t.balanceSigned), 0)
  );

  const insights = [];
  if (weekTxs.length === 0) {
    insights.push({
      tone: 'info',
      icon: '📝',
      title: 'Semana sin movimientos',
      text: 'Aún no hay registros en esta semana. Cuando captures tus gastos, ingresos o transferencias, aquí aparecerá tu análisis automático.',
    });
  } else {
    if (current.income > 0) {
      if (current.net >= 0) {
        insights.push({
          tone: savingsRate >= 20 ? 'good' : 'info',
          icon: savingsRate >= 20 ? '🎯' : '⚖️',
          title: savingsRate >= 20 ? `Buen ritmo de ahorro (${savingsRate}%)` : `Balance positivo (+${formatCurrency(current.net)})`,
          text: savingsRate >= 20
            ? `Conservaste ${formatCurrency(current.net)} de tus ${formatCurrency(current.income)} de ingresos esta semana. ¡Excelente disciplina!`
            : `Tus ingresos superaron tus gastos por ${formatCurrency(current.net)} (${savingsRate}% de ahorro). Intenta apuntar al 20% si puedes.`,
        });
      } else {
        insights.push({
          tone: 'warn',
          icon: '⚠️',
          title: 'Gastos por encima de ingresos',
          text: `Gastaste ${formatCurrency(Math.abs(current.net))} más de lo que ingresó esta semana (${formatCurrency(current.expenses)} vs ${formatCurrency(current.income)}).`,
        });
      }
    } else if (current.expenses > 0) {
      insights.push({
        tone: 'info',
        icon: '📉',
        title: `Promedio diario de ${formatCurrency(avgDailyExpense)}`,
        text: `Llevas ${formatCurrency(current.expenses)} en gastos en ${elapsedDays} ${elapsedDays === 1 ? 'día' : 'días'} (sin ingresos registrados en esta semana).`,
      });
    }

    const expDiff = round2(current.expenses - previous.expenses);
    const expPct = calcDeltaPct(current.expenses, previous.expenses);
    if (previous.expenses > 0 && current.expenses > 0) {
      if (expDiff < 0) {
        insights.push({
          tone: 'good',
          icon: '📉',
          title: `Gastaste ${Math.abs(expPct)}% menos que la semana pasada`,
          text: `Ahorraste ${formatCurrency(Math.abs(expDiff))} frente a los ${formatCurrency(previous.expenses)} de la semana anterior.`,
        });
      } else if (expDiff > 0) {
        insights.push({
          tone: expPct >= 25 ? 'warn' : 'info',
          icon: '📈',
          title: `Tus gastos subieron ${expPct}% vs la semana pasada`,
          text: `Son ${formatCurrency(expDiff)} más que la semana anterior (${formatCurrency(previous.expenses)}).`,
        });
      }
    }

    if (expenseCategories.length > 0) {
      const top = expenseCategories[0];
      insights.push({
        tone: top.pct >= 45 ? 'warn' : 'info',
        icon: top.account.icon || '🏷️',
        title: `Mayor categoría: ${top.account.name} (${top.pct}%)`,
        text: `Concentró ${formatCurrency(top.total)} en ${top.count} ${top.count === 1 ? 'movimiento' : 'movimientos'}${largestExpense ? `. Tu gasto más alto fue "${largestExpense.concept}" (${formatCurrency(largestExpense.amount)}).` : '.'}`,
      });
    }

    if (peakExpenseDay && peakExpenseDay.expenses > 0 && current.expenses > peakExpenseDay.expenses) {
      const dayPct = Math.round((peakExpenseDay.expenses / current.expenses) * 100);
      insights.push({
        tone: 'info',
        icon: '📅',
        title: `Día con más gasto: ${peakExpenseDay.fullLabel}`,
        text: `El ${peakExpenseDay.fullLabel} concentró ${formatCurrency(peakExpenseDay.expenses)} (${dayPct}% del gasto semanal).`,
      });
    }

    if (smallExpenses.length >= 3) {
      const smallSum = round2(smallExpenses.reduce((s, t) => s + Number(t.amount), 0));
      const smallPct = current.expenses > 0 ? Math.round((smallSum / current.expenses) * 100) : 0;
      insights.push({
        tone: smallPct >= 25 ? 'warn' : 'tip',
        icon: '🐜',
        title: `Gasto hormiga: ${formatCurrency(smallSum)}`,
        text: `Se detectaron ${smallExpenses.length} gastos pequeños (≤ $150) que representan el ${smallPct}% de tus gastos de la semana.`,
      });
    }

    if (current.expenses > 0 && current.creditCardExpenses > 0) {
      const tdcPct = Math.round((current.creditCardExpenses / current.expenses) * 100);
      if (tdcPct >= 50) {
        insights.push({
          tone: 'warn',
          icon: '💳',
          title: `${tdcPct}% de tus gastos fueron a crédito`,
          text: `Cargaste ${formatCurrency(current.creditCardExpenses)} a tarjetas o deudas esta semana. Aparta dinero para no pagar intereses.`,
        });
      }
    }

    if (current.debtPayments > 0) {
      insights.push({
        tone: 'good',
        icon: '✅',
        title: `Abonaste ${formatCurrency(current.debtPayments)} a tus deudas`,
        text: totalDebtBalance > 0
          ? `¡Bien hecho! Aún te queda un saldo pendiente total en pasivos de ${formatCurrency(totalDebtBalance)}.`
          : '¡Felicidades! Tus cuentas de deuda están saldadas en $0.00.',
      });
    }

    if (receivableBalance > 0) {
      insights.push({
        tone: 'tip',
        icon: '🤝',
        title: `Tienes ${formatCurrency(receivableBalance)} por cobrar`,
        text: 'Recuerda dar seguimiento a ese saldo en tus Cuentas T y registrarlo como Transferencia cuando te paguen.',
      });
    }
  }

  return {
    weekStartISO,
    weekEndISO,
    prevWeekStartISO,
    prevWeekEndISO,
    isCurrentWeek,
    isFutureWeek,
    elapsedDays,
    current,
    previous,
    deltas: {
      expensesDiff: round2(current.expenses - previous.expenses),
      expensesPct: calcDeltaPct(current.expenses, previous.expenses),
      incomeDiff: round2(current.income - previous.income),
      incomePct: calcDeltaPct(current.income, previous.income),
    },
    savingsRate,
    avgDailyExpense,
    daily,
    maxDailyValue,
    peakExpenseDay,
    expenseCategories,
    incomeCategories,
    paymentMethods,
    largestExpense,
    receivableBalance,
    totalDebtBalance,
    insights,
    transactions: weekTxs,
  };
}

/**
 * Datos de demostración realistas.
 */
export function createSampleData() {
  const today = getTodayISO();
  const monthPrefix = today.slice(0, 7);
  const day = (d) => `${monthPrefix}-${String(Math.min(d, Number(today.slice(8, 10)) || 1)).padStart(2, '0')}`;
  const now = Date.now();

  const transactions = [
    {
      id: 'tx_demo_1',
      kind: 'saldo_inicial',
      date: day(1),
      amount: 3500,
      concept: 'Saldo inicial en cuenta de débito',
      primaryAccountId: 'acc_banco',
      secondaryAccountId: 'acc_capital',
      debitAccountId: 'acc_banco',
      creditAccountId: 'acc_capital',
      reviewStatus: 'reviewed',
      notes: '',
      createdAt: now - 600000,
    },
    {
      id: 'tx_demo_2',
      kind: 'ingreso',
      date: day(2),
      amount: 2800,
      concept: 'Beca mensual / Apoyo',
      primaryAccountId: 'acc_beca',
      secondaryAccountId: 'acc_banco',
      debitAccountId: 'acc_banco',
      creditAccountId: 'acc_beca',
      reviewStatus: 'reviewed',
      notes: 'Depósito mensual',
      createdAt: now - 500000,
    },
    {
      id: 'tx_demo_3',
      kind: 'transferencia',
      date: day(3),
      amount: 800,
      concept: 'Retiro en cajero para cartera',
      primaryAccountId: 'acc_banco',
      secondaryAccountId: 'acc_efectivo',
      debitAccountId: 'acc_efectivo',
      creditAccountId: 'acc_banco',
      reviewStatus: 'pending',
      notes: '',
      createdAt: now - 400000,
    },
    {
      id: 'tx_demo_4',
      kind: 'gasto',
      date: day(4),
      amount: 145,
      concept: 'Comida en la escuela',
      primaryAccountId: 'acc_comida',
      secondaryAccountId: 'acc_efectivo',
      debitAccountId: 'acc_comida',
      creditAccountId: 'acc_efectivo',
      reviewStatus: 'pending',
      notes: '',
      createdAt: now - 300000,
    },
    {
      id: 'tx_demo_5',
      kind: 'gasto',
      date: day(5),
      amount: 650,
      concept: 'Audífonos y cuadernos (TDC)',
      primaryAccountId: 'acc_escuela',
      secondaryAccountId: 'acc_tdc',
      debitAccountId: 'acc_escuela',
      creditAccountId: 'acc_tdc',
      reviewStatus: 'pending',
      notes: 'Compra con tarjeta de crédito',
      createdAt: now - 200000,
    },
    {
      id: 'tx_demo_6',
      kind: 'pago_deuda',
      date: day(6),
      amount: 400,
      concept: 'Abono a tarjeta de crédito',
      primaryAccountId: 'acc_tdc',
      secondaryAccountId: 'acc_banco',
      debitAccountId: 'acc_tdc',
      creditAccountId: 'acc_banco',
      reviewStatus: 'pending',
      notes: '',
      createdAt: now - 100000,
    },
  ];

  const tasks = [
    {
      id: 'task_demo_1',
      title: 'Revisar corte de tarjeta de crédito',
      notes: 'Confirmar fecha límite de pago para no generar intereses',
      category: 'Finanzas',
      priority: 'alta',
      dueDate: today,
      completed: false,
      createdAt: now - 300000,
    },
    {
      id: 'task_demo_2',
      title: 'Entregar práctica de Métodos Numéricos',
      notes: 'Subir código y reporte en PDF',
      category: 'Escuela',
      priority: 'alta',
      dueDate: today,
      completed: false,
      createdAt: now - 200000,
    },
  ];

  return { transactions, tasks };
}
