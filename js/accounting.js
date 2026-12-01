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
