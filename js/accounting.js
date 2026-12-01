/**
 * Motor contable automático (Partida Doble y Esquemas de Mayor / Cuentas T)
 * Naturaleza de cuentas:
 *  - activo:   Deudora   (+ Debe / - Haber)
 *  - gastos:   Deudora   (+ Debe / - Haber)
 *  - pasivo:   Acreedora (- Debe / + Haber)
 *  - capital:  Acreedora (- Debe / + Haber)
 *  - ingresos: Acreedora (- Debe / + Haber)
 */

export const ACCOUNT_TYPES = {
  activo: { label: 'Activo', nature: 'deudora', color: '#0a84ff', badgeBg: 'rgba(10, 132, 255, 0.14)' },
  pasivo: { label: 'Pasivo', nature: 'acreedora', color: '#ff9f0a', badgeBg: 'rgba(255, 159, 10, 0.16)' },
  capital: { label: 'Capital', nature: 'acreedora', color: '#af52de', badgeBg: 'rgba(175, 82, 222, 0.15)' },
  ingresos: { label: 'Ingresos', nature: 'acreedora', color: '#30d158', badgeBg: 'rgba(48, 209, 88, 0.15)' },
  gastos: { label: 'Gastos', nature: 'deudora', color: '#ff453a', badgeBg: 'rgba(255, 69, 58, 0.15)' },
};

export const DEFAULT_ACCOUNTS = [
  // Activos (medios de pago / dinero disponible)
  { id: 'acc_efectivo', name: 'Efectivo', type: 'activo', icon: '💵', builtin: true },
  { id: 'acc_banco', name: 'Banco / Débito', type: 'activo', icon: '🏦', builtin: true },
  { id: 'acc_ahorro', name: 'Ahorros', type: 'activo', icon: '🐷', builtin: true },
  { id: 'acc_inversiones', name: 'Inversiones', type: 'activo', icon: '📈', builtin: true },
  { id: 'acc_por_cobrar', name: 'Por Cobrar', type: 'activo', icon: '🤝', builtin: true },

  // Pasivos (deudas / tarjetas de crédito)
  { id: 'acc_tdc', name: 'Tarjeta de Crédito', type: 'pasivo', icon: '💳', builtin: true },
  { id: 'acc_prestamos', name: 'Préstamos / Deudas', type: 'pasivo', icon: '🧾', builtin: true },

  // Capital
  { id: 'acc_capital', name: 'Capital Inicial', type: 'capital', icon: '🏛️', builtin: true },

  // Ingresos
  { id: 'acc_sueldo', name: 'Sueldo / Trabajo', type: 'ingresos', icon: '💼', builtin: true },
  { id: 'acc_beca', name: 'Beca / Apoyo', type: 'ingresos', icon: '🎓', builtin: true },
  { id: 'acc_ventas', name: 'Ventas / Freelance', type: 'ingresos', icon: '⚡', builtin: true },
  { id: 'acc_otros_ing', name: 'Otros Ingresos', type: 'ingresos', icon: '✨', builtin: true },

  // Gastos
  { id: 'acc_comida', name: 'Comida', type: 'gastos', icon: '🍔', builtin: true },
  { id: 'acc_transporte', name: 'Transporte', type: 'gastos', icon: '🚇', builtin: true },
  { id: 'acc_escuela', name: 'Escuela / Libros', type: 'gastos', icon: '📚', builtin: true },
  { id: 'acc_servicios', name: 'Servicios / Apps', type: 'gastos', icon: '📱', builtin: true },
  { id: 'acc_ocio', name: 'Entretenimiento', type: 'gastos', icon: '🎮', builtin: true },
  { id: 'acc_salud', name: 'Salud', type: 'gastos', icon: '🩺', builtin: true },
  { id: 'acc_compras', name: 'Compras / Ropa', type: 'gastos', icon: '🛍️', builtin: true },
  { id: 'acc_otros_gas', name: 'Otros Gastos', type: 'gastos', icon: '📦', builtin: true },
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
};

/**
 * Convierte una operación amigable en su asiento contable exacto (Cargo / Debe y Abono / Haber).
 * @param {{ kind: string, primaryAccountId: string, secondaryAccountId: string, accounts: Array }} params
 * @returns {{ debitAccountId: string, creditAccountId: string }}
 */
export function resolveDoubleEntry({ kind, primaryAccountId, secondaryAccountId, accounts }) {
  const capitalAcc = accounts.find((a) => a.type === 'capital')?.id || 'acc_capital';

  switch (kind) {
    case 'gasto':
      // Cargo: Cuenta de Gasto (+Gasto) | Abono: Medio de pago (-Activo o +Pasivo)
      return {
        debitAccountId: primaryAccountId,
        creditAccountId: secondaryAccountId,
      };
    case 'ingreso':
      // Cargo: Cuenta destino (+Activo) | Abono: Cuenta de Ingreso (+Ingreso)
      return {
        debitAccountId: secondaryAccountId,
        creditAccountId: primaryAccountId,
      };
    case 'transferencia':
      // Cargo: Cuenta destino (+Activo) | Abono: Cuenta origen (-Activo)
      return {
        debitAccountId: secondaryAccountId,
        creditAccountId: primaryAccountId,
      };
    case 'pago_deuda':
      // Cargo: Cuenta de Pasivo (-Deuda) | Abono: Cuenta de Activo (-Dinero)
      return {
        debitAccountId: primaryAccountId,
        creditAccountId: secondaryAccountId,
      };
    case 'saldo_inicial': {
      const targetAcc = accounts.find((a) => a.id === primaryAccountId);
      if (targetAcc && targetAcc.type === 'pasivo') {
        // Deuda inicial: Cargo a Capital Inicial, Abono a Pasivo
        return {
          debitAccountId: capitalAcc,
          creditAccountId: primaryAccountId,
        };
      }
      // Dinero inicial: Cargo a Activo, Abono a Capital Inicial
      return {
        debitAccountId: primaryAccountId,
        creditAccountId: capitalAcc,
      };
    }
    default:
      return {
        debitAccountId: primaryAccountId,
        creditAccountId: secondaryAccountId,
      };
  }
}

/**
 * Construye todas las Cuentas T (Esquemas de Mayor) a partir de las transacciones.
 */
export function buildTAccounts(transactions, accounts, monthFilter = 'all') {
  const accountMap = new Map(accounts.map((a) => [a.id, a]));

  // Ordenar cronológicamente para numerar los asientos (#1, #2, ...)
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
  for (const acc of accounts) {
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
    });
  }

  let globalTotalDebit = 0;
  let globalTotalCredit = 0;

  sorted.forEach((tx, index) => {
    const entryNumber = index + 1;
    const amount = Number(tx.amount) || 0;
    if (amount <= 0) return;

    const debitEntry = ledger.get(tx.debitAccountId);
    const creditEntry = ledger.get(tx.creditAccountId);

    const debitAccName = accountMap.get(tx.debitAccountId)?.name || 'Cuenta eliminada';
    const creditAccName = accountMap.get(tx.creditAccountId)?.name || 'Cuenta eliminada';

    if (debitEntry) {
      debitEntry.debits.push({
        entryNumber,
        txId: tx.id,
        date: tx.date,
        concept: tx.concept,
        amount,
        counterpartName: creditAccName,
        kind: tx.kind,
      });
      debitEntry.totalDebit += amount;
      globalTotalDebit += amount;
    }

    if (creditEntry) {
      creditEntry.credits.push({
        entryNumber,
        txId: tx.id,
        date: tx.date,
        concept: tx.concept,
        amount,
        counterpartName: debitAccName,
        kind: tx.kind,
      });
      creditEntry.totalCredit += amount;
      globalTotalCredit += amount;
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
      sumSaldoDeudor += diff;
    } else {
      item.saldoDeudor = 0;
      item.saldoAcreedor = Math.abs(diff);
      sumSaldoAcreedor += Math.abs(diff);
    }

    // Saldo según su naturaleza natural (positivo si coincide con su naturaleza)
    item.balanceSigned =
      item.typeMeta.nature === 'deudora'
        ? round2(item.totalDebit - item.totalCredit)
        : round2(item.totalCredit - item.totalDebit);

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
 * Calcula métricas clave del tablero financiero.
 */
export function computeDashboardSummary(transactions, accounts, currentMonth) {
  const { tAccounts: allLedger } = buildTAccounts(transactions, accounts, 'all');
  const { tAccounts: monthLedger } = buildTAccounts(transactions, accounts, currentMonth);

  const totalAssets = round2(
    allLedger
      .filter((t) => t.account.type === 'activo')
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
    .filter((t) => t.account.type === 'activo' || t.account.type === 'pasivo')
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

/**
 * Utilidades de fecha local (evita desfases de zona horaria con YYYY-MM-DD).
 */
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

/**
 * Devuelve el lunes (inicio de semana) en formato YYYY-MM-DD para cualquier fecha dada.
 */
export function getWeekStartISO(iso = getTodayISO()) {
  const dt = parseLocalDate(iso);
  const day = dt.getDay(); // 0=dom, 1=lun, ..., 6=sáb
  const diffToMonday = day === 0 ? -6 : 1 - day;
  dt.setDate(dt.getDate() + diffToMonday);
  return formatLocalDateISO(dt);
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

  // Días transcurridos para promedio diario realista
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
    };

    for (const tx of list) {
      const amt = Number(tx.amount) || 0;
      if (amt <= 0) continue;
      if (countByKind[tx.kind] !== undefined) countByKind[tx.kind] += 1;

      if (tx.kind === 'ingreso') {
        income += amt;
      } else if (tx.kind === 'gasto') {
        expenses += amt;
        const payAcc = accountMap.get(tx.creditAccountId);
        if (payAcc?.type === 'pasivo') creditCardExpenses += amt;
        else cashOrBankExpenses += amt;
      } else if (tx.kind === 'transferencia') {
        transfers += amt;
      } else if (tx.kind === 'pago_deuda') {
        debtPayments += amt;
      } else if (tx.kind === 'saldo_inicial') {
        initialEntries += amt;
      }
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

  // Desglose diario (Lunes a Domingo)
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

  // Desglose por categoría de gasto, fuente de ingreso y medio de pago
  const expenseCatMap = new Map();
  const incomeCatMap = new Map();
  const paymentMethodMap = new Map();

  let largestExpense = null;
  const smallExpenses = []; // Gasto hormiga (<= $150 MXN)

  for (const tx of weekTxs) {
    const amt = Number(tx.amount) || 0;
    if (amt <= 0) continue;
    const dayBucket = dailyMap.get(tx.date);
    if (dayBucket) dayBucket.count += 1;

    if (tx.kind === 'gasto') {
      if (dayBucket) dayBucket.expenses = round2(dayBucket.expenses + amt);

      if (!largestExpense || amt > Number(largestExpense.amount)) {
        largestExpense = tx;
      }
      if (amt <= 150) {
        smallExpenses.push(tx);
      }

      const catAcc = accountMap.get(tx.debitAccountId) || { id: tx.debitAccountId, name: 'Otros gastos', icon: '📦', type: 'gastos' };
      const existingCat = expenseCatMap.get(catAcc.id) || { account: catAcc, total: 0, count: 0 };
      existingCat.total = round2(existingCat.total + amt);
      existingCat.count += 1;
      expenseCatMap.set(catAcc.id, existingCat);

      const payAcc = accountMap.get(tx.creditAccountId) || { id: tx.creditAccountId, name: 'Otra cuenta', icon: '💳', type: 'activo' };
      const existingPay = paymentMethodMap.get(payAcc.id) || { account: payAcc, total: 0, count: 0 };
      existingPay.total = round2(existingPay.total + amt);
      existingPay.count += 1;
      paymentMethodMap.set(payAcc.id, existingPay);
    } else if (tx.kind === 'ingreso') {
      if (dayBucket) dayBucket.income = round2(dayBucket.income + amt);

      const srcAcc = accountMap.get(tx.creditAccountId) || { id: tx.creditAccountId, name: 'Otros ingresos', icon: '✨', type: 'ingresos' };
      const existingSrc = incomeCatMap.get(srcAcc.id) || { account: srcAcc, total: 0, count: 0 };
      existingSrc.total = round2(existingSrc.total + amt);
      existingSrc.count += 1;
      incomeCatMap.set(srcAcc.id, existingSrc);
    }
  }

  const maxDailyValue = Math.max(
    ...daily.map((d) => Math.max(d.expenses, d.income)),
    0
  );

  const peakExpenseDay = daily.reduce(
    (best, d) => (d.expenses > (best?.expenses || 0) ? d : best),
    null
  );

  const expenseCategories = [...expenseCatMap.values()]
    .sort((a, b) => b.total - a.total)
    .map((item) => ({
      ...item,
      pct: current.expenses > 0 ? Math.round((item.total / current.expenses) * 100) : 0,
    }));

  const incomeCategories = [...incomeCatMap.values()]
    .sort((a, b) => b.total - a.total)
    .map((item) => ({
      ...item,
      pct: current.income > 0 ? Math.round((item.total / current.income) * 100) : 0,
    }));

  const paymentMethods = [...paymentMethodMap.values()]
    .sort((a, b) => b.total - a.total)
    .map((item) => ({
      ...item,
      pct: current.expenses > 0 ? Math.round((item.total / current.expenses) * 100) : 0,
    }));

  // Saldo global actual de Por Cobrar y Deudas para alertas contextuales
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

  // Motor de análisis e insights automáticos
  const insights = [];

  if (weekTxs.length === 0) {
    insights.push({
      tone: 'info',
      icon: '📝',
      title: 'Semana sin movimientos',
      text: 'Aún no hay registros en esta semana. Cuando captures tus gastos, ingresos o transferencias, aquí aparecerá tu análisis automático.',
    });
  } else {
    // 1. Balance y tasa de ahorro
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
          title: `Gastos por encima de ingresos`,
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

    // 2. Comparativa vs semana anterior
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
      } else {
        insights.push({
          tone: 'info',
          icon: '➖',
          title: 'Gasto idéntico a la semana pasada',
          text: `Mantuviste exactamente el mismo nivel de gasto (${formatCurrency(current.expenses)}).`,
        });
      }
    }

    // 3. Principal categoría de gasto
    if (expenseCategories.length > 0) {
      const top = expenseCategories[0];
      insights.push({
        tone: top.pct >= 45 ? 'warn' : 'info',
        icon: top.account.icon || '🏷️',
        title: `Mayor categoría: ${top.account.name} (${top.pct}%)`,
        text: `Concentró ${formatCurrency(top.total)} en ${top.count} ${top.count === 1 ? 'movimiento' : 'movimientos'}${largestExpense ? `. Tu gasto más alto fue "${largestExpense.concept}" (${formatCurrency(largestExpense.amount)}).` : '.'}`,
      });
    }

    // 4. Día pico de gasto
    if (peakExpenseDay && peakExpenseDay.expenses > 0 && current.countByKind.gasto > 1) {
      const dayPct = Math.round((peakExpenseDay.expenses / current.expenses) * 100);
      insights.push({
        tone: 'info',
        icon: '📅',
        title: `Día con más gasto: ${peakExpenseDay.fullLabel}`,
        text: `El ${peakExpenseDay.fullLabel} concentró ${formatCurrency(peakExpenseDay.expenses)} (${dayPct}% del gasto semanal).`,
      });
    }

    // 5. Detector de gasto hormiga (3+ gastos <= $150 MXN)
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

    // 6. Uso de tarjeta de crédito / deuda
    if (current.expenses > 0 && current.creditCardExpenses > 0) {
      const tdcPct = Math.round((current.creditCardExpenses / current.expenses) * 100);
      if (tdcPct >= 50) {
        insights.push({
          tone: 'warn',
          icon: '💳',
          title: `${tdcPct}% de tus gastos fueron a crédito`,
          text: `Cargaste ${formatCurrency(current.creditCardExpenses)} a tarjetas o deudas esta semana. Aparta dinero para no pagar intereses en tu corte.`,
        });
      }
    }

    // 7. Pagos a deuda realizados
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

    // 8. Recordatorio de cuentas por cobrar abiertas
    if (receivableBalance > 0) {
      insights.push({
        tone: 'tip',
        icon: '🤝',
        title: `Tienes ${formatCurrency(receivableBalance)} por cobrar`,
        text: 'Recuerda dar seguimiento a ese saldo en tus Cuentas T y registrarlo como Transferencia a tu Efectivo/Banco cuando te paguen.',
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
 * Datos de demostración realistas para que el usuario vea las Cuentas T llenas al instante.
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
    {
      id: 'task_demo_3',
      title: 'Apartar ahorro semanal de $300',
      notes: 'Transferir a cuenta de ahorros',
      category: 'Personal',
      priority: 'media',
      dueDate: '',
      completed: true,
      createdAt: now - 100000,
    },
  ];

  return { transactions, tasks };
}
