/**
 * Módulos contables avanzados:
 * - Portabilidad: OFX (GnuCash), CSV (Excel/Sheets), Calendario (.ics)
 * - Opciones Predeterminadas (Plantillas de 2 o más cuentas)
 * - Reglas Recurrentes automáticas (sin duplicados)
 * - Presupuestos mensuales por cuenta de gasto (5xx) con semáforo
 * - Planes de Amortización (Pago único / N meses, con/sin intereses, ajuste exacto de centavos)
 * - Alertas / Notificaciones de Pasivo
 */
import {
  round2,
  getTodayISO,
  getCurrentMonthISO,
  parseLocalDate,
  formatLocalDateISO,
  addDaysISO,
  getTransactionLines,
  getTransactionTotalAmount,
  isGbmAssetAccount,
  getNextAccountCode,
} from './accounting.js';
import { memoDerived } from './derived-cache.js';

export const DEFAULT_PRESETS = [
  {
    id: 'preset_comida_efe',
    name: 'Comida en efectivo',
    concept: 'Comida',
    lines: [
      { accountId: 'acc_comida', side: 'debit' },
      { accountId: 'acc_efectivo', side: 'credit' },
    ],
  },
  {
    id: 'preset_compra_tdc',
    name: 'Compra con TDC',
    concept: 'Compra con tarjeta',
    lines: [
      { accountId: 'acc_compras', side: 'debit' },
      { accountId: 'acc_tdc', side: 'credit' },
    ],
  },
  {
    id: 'preset_pago_tdc',
    name: 'Pago TDC desde Banco',
    concept: 'Abono a tarjeta de crédito',
    lines: [
      { accountId: 'acc_tdc', side: 'debit' },
      { accountId: 'acc_banco', side: 'credit' },
    ],
  },
  {
    id: 'preset_sueldo_banco',
    name: 'Sueldo / Pago a Banco',
    concept: 'Pago recibido',
    lines: [
      { accountId: 'acc_banco', side: 'debit' },
      { accountId: 'acc_sueldo', side: 'credit' },
    ],
  },
  {
    id: 'preset_multi_dividido',
    name: 'Gasto dividido (3 cuentas)',
    concept: 'Compra mixta (efectivo + TDC)',
    lines: [
      { accountId: 'acc_compras', side: 'debit' },
      { accountId: 'acc_efectivo', side: 'credit' },
      { accountId: 'acc_tdc', side: 'credit' },
    ],
  },
];

export const RECURRING_FREQUENCIES = {
  semanal: { label: 'Semanal (cada 7 días)' },
  quincenal: { label: 'Quincenal (cada 14 días)' },
  mensual: { label: 'Mensual (mismo día)' },
  dia_mes: { label: 'Día específico del mes (1–31)' },
};

/* =========================================================
   UTILIDADES DE DESCARGA DE ARCHIVOS
   ========================================================= */
export function downloadTextFile(content, filename, mimeType = 'text/plain;charset=utf-8') {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

/* =========================================================
   CU-02: EXPORTAR PENDIENTES A OFX (COMPATIBLE GNUCASH)
   ========================================================= */
function sanitizeOfxText(str, maxLen = 64) {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[<>]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

export function buildOFXContent(pendingTransactions, accounts) {
  const accountMap = new Map(accounts.map((a) => [a.id, a]));
  const now = new Date();
  const dtServer = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}${String(now.getSeconds()).padStart(2, '0')}`;

  const sorted = [...pendingTransactions].sort((a, b) => (a.date || '').localeCompare(b.date || ''));
  const dtStart = (sorted[0]?.date || getTodayISO()).replaceAll('-', '') + '000000';
  const dtEnd = (sorted[sorted.length - 1]?.date || getTodayISO()).replaceAll('-', '') + '235959';

  const stmtTrns = [];

  for (const tx of sorted) {
    const lines = getTransactionLines(tx);
    const total = getTransactionTotalAmount(tx);
    if (total <= 0) continue;

    const dtPosted = (tx.date || getTodayISO()).replaceAll('-', '') + '120000';
    const debitNames = lines
      .filter((l) => l.side === 'debit')
      .map((l) => accountMap.get(l.accountId)?.name || l.accountId)
      .join(' + ');
    const creditNames = lines
      .filter((l) => l.side === 'credit')
      .map((l) => accountMap.get(l.accountId)?.name || l.accountId)
      .join(' + ');

    const isOutflow = tx.kind === 'gasto' || tx.kind === 'pago_deuda';
    const signedAmt = isOutflow ? -Math.abs(total) : Math.abs(total);
    const trnType = isOutflow ? 'DEBIT' : 'CREDIT';
    const memo = sanitizeOfxText(`Debe: ${debitNames} | Haber: ${creditNames}${tx.notes ? ' | ' + tx.notes : ''}`, 240);

    stmtTrns.push(
      [
        '<STMTTRN>',
        `<TRNTYPE>${trnType}`,
        `<DTPOSTED>${dtPosted}`,
        `<TRNAMT>${signedAmt.toFixed(2)}`,
        `<FITID>${sanitizeOfxText(tx.id, 32)}`,
        `<NAME>${sanitizeOfxText(tx.concept || 'Asiento contable', 32)}`,
        `<MEMO>${memo}`,
        '</STMTTRN>',
      ].join('\n')
    );
  }

  return [
    'OFXHEADER:100',
    'DATA:OFXSGML',
    'VERSION:102',
    'SECURITY:NONE',
    'ENCODING:UTF-8',
    'CHARSET:NONE',
    'COMPRESSION:NONE',
    'OLDFILEUID:NONE',
    'NEWFILEUID:NONE',
    '',
    '<OFX>',
    '<SIGNONMSGSRSV1>',
    '<SONRS>',
    '<STATUS>',
    '<CODE>0',
    '<SEVERITY>INFO',
    '</STATUS>',
    `<DTSERVER>${dtServer}`,
    '<LANGUAGE>SPA',
    '</SONRS>',
    '</SIGNONMSGSRSV1>',
    '<BANKMSGSRSV1>',
    '<STMTTRNRS>',
    '<TRNUID>1',
    '<STATUS>',
    '<CODE>0',
    '<SEVERITY>INFO',
    '</STATUS>',
    '<STMTRS>',
    '<CURDEF>MXN',
    '<BANKACCTFROM>',
    '<BANKID>BALANCET',
    '<ACCTID>DIARIO-GENERAL',
    '<ACCTTYPE>CHECKING',
    '</BANKACCTFROM>',
    '<BANKTRANLIST>',
    `<DTSTART>${dtStart}`,
    `<DTEND>${dtEnd}`,
    ...stmtTrns,
    '</BANKTRANLIST>',
    '<LEDGERBAL>',
    '<BALAMT>0.00',
    `<DTASOF>${dtServer}`,
    '</LEDGERBAL>',
    '</STMTRS>',
    '</STMTTRNRS>',
    '</BANKMSGSRSV1>',
    '</OFX>',
  ].join('\n');
}

export function exportPendingToOFX(state) {
  const pending = (state.transactions || []).filter((tx) => (tx.reviewStatus || 'pending') !== 'reviewed');
  if (pending.length === 0) return { exportedCount: 0 };

  const ofx = buildOFXContent(pending, state.accounts || []);
  const dateStamp = getTodayISO();
  downloadTextFile(ofx, `balancet-pendientes-${dateStamp}.ofx`, 'application/x-ofx;charset=utf-8');

  for (const tx of pending) {
    tx.reviewStatus = 'reviewed';
  }
  return { exportedCount: pending.length };
}

/* =========================================================
   CU-04: EXPORTAR LIBRO DIARIO A CSV (EXCEL / GOOGLE SHEETS)
   ========================================================= */
function csvCell(val) {
  const s = String(val ?? '');
  if (/[",\n\r]/.test(s)) {
    return `"${s.replaceAll('"', '""')}"`;
  }
  return s;
}

export function buildLedgerCSVContent(transactions, accounts) {
  const accountMap = new Map(accounts.map((a) => [a.id, a]));
  const header = ['Fecha', 'Estado', 'Tipo', 'Concepto', 'Cuenta Cargo (Debe)', 'Cuenta Abono (Haber)', 'Monto MXN', 'Notas'];
  const rows = [header.map(csvCell).join(',')];

  const sorted = [...transactions].sort((a, b) => (a.date || '').localeCompare(b.date || '') || (a.createdAt || 0) - (b.createdAt || 0));

  for (const tx of sorted) {
    const lines = getTransactionLines(tx);
    const debits = lines.filter((l) => l.side === 'debit');
    const credits = lines.filter((l) => l.side === 'credit');
    const statusLabel = (tx.reviewStatus || 'pending') === 'reviewed' ? 'Revisado' : 'Por revisar';

    if (debits.length === 1 && credits.length === 1) {
      const dAcc = accountMap.get(debits[0].accountId);
      const cAcc = accountMap.get(credits[0].accountId);
      rows.push(
        [
          tx.date || '',
          statusLabel,
          tx.kind || 'poliza',
          tx.concept || '',
          dAcc ? `${dAcc.code || ''} ${dAcc.name}`.trim() : debits[0].accountId,
          cAcc ? `${cAcc.code || ''} ${cAcc.name}`.trim() : credits[0].accountId,
          debits[0].amount.toFixed(2),
          tx.notes || '',
        ].map(csvCell).join(',')
      );
    } else {
      // Asiento multi-cuenta: una fila por línea para claridad contable en Excel
      for (const l of lines) {
        const acc = accountMap.get(l.accountId);
        const label = acc ? `${acc.code || ''} ${acc.name}`.trim() : l.accountId;
        rows.push(
          [
            tx.date || '',
            statusLabel,
            `${tx.kind || 'poliza'} (multi)`,
            tx.concept || '',
            l.side === 'debit' ? label : '',
            l.side === 'credit' ? label : '',
            l.amount.toFixed(2),
            tx.notes || '',
          ].map(csvCell).join(',')
        );
      }
    }
  }

  return '\uFEFF' + rows.join('\r\n');
}

export function exportLedgerToCSV(transactions, accounts) {
  const csv = buildLedgerCSVContent(transactions, accounts);
  downloadTextFile(csv, `balancet-diario-${getTodayISO()}.csv`, 'text/csv;charset=utf-8');
}

/* =========================================================
   CU-13 & CU-14: REGLAS RECURRENTES AUTOMÁTICAS
   ========================================================= */
export function advanceMonthsClamped(isoDate, monthsToAdd, forcedDay = null) {
  const dt = parseLocalDate(isoDate);
  const origDay = forcedDay !== null ? Math.max(1, Math.min(31, Number(forcedDay) || 1)) : dt.getDate();
  const targetYear = dt.getFullYear() + Math.floor((dt.getMonth() + monthsToAdd) / 12);
  const rawMonth = (dt.getMonth() + monthsToAdd) % 12;
  const targetMonth = rawMonth < 0 ? rawMonth + 12 : rawMonth;
  const lastDayOfTarget = new Date(targetYear, targetMonth + 1, 0).getDate();
  const clampedDay = Math.min(origDay, lastDayOfTarget);
  return formatLocalDateISO(new Date(targetYear, targetMonth, clampedDay));
}

function daysBetweenISO(fromISO, toISO) {
  const [y1, m1, d1] = fromISO.split('-').map(Number);
  const [y2, m2, d2] = toISO.split('-').map(Number);
  return Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / 86400000);
}

function monthsBetweenISO(fromISO, toISO) {
  const [y1, m1] = fromISO.split('-').map(Number);
  const [y2, m2] = toISO.split('-').map(Number);
  return (y2 - y1) * 12 + (m2 - m1);
}

/**
 * Fechas de una regla recurrente entre `fromISO` (opcional) y `upToISO`, ambos incluidos.
 * El cálculo salta directamente a la primera ocurrencia >= fromISO, así una regla que empezó
 * hace años sigue funcionando: el tope de 120 solo limita cuántas fechas se devuelven por llamada.
 */
export function getRecurringDueDates(rule, upToISO = getTodayISO(), fromISO = null) {
  if (!rule || rule.paused || !rule.startDate) return [];
  if (rule.startDate > upToISO) return [];

  const lowerISO = fromISO && fromISO > rule.startDate ? fromISO : rule.startDate;
  if (lowerISO > upToISO) return [];

  const dates = [];
  const freq = rule.frequency || 'mensual';
  const maxOccurrences = 120; // Seguridad contra loops infinitos (por llamada)

  if (freq === 'semanal' || freq === 'quincenal') {
    const step = freq === 'semanal' ? 7 : 14;
    const skipSteps = Math.max(0, Math.ceil(daysBetweenISO(rule.startDate, lowerISO) / step));
    let cursor = addDaysISO(rule.startDate, skipSteps * step);
    while (cursor <= upToISO && dates.length < maxOccurrences) {
      dates.push(cursor);
      cursor = addDaysISO(cursor, step);
    }
  } else if (freq === 'mensual') {
    // Empieza un mes antes del límite inferior por los días recortados (ej. 31 → 30/28)
    let step = Math.max(0, monthsBetweenISO(rule.startDate, lowerISO) - 1);
    while (dates.length < maxOccurrences) {
      const candidate = advanceMonthsClamped(rule.startDate, step);
      if (candidate > upToISO) break;
      if (candidate >= lowerISO) dates.push(candidate);
      step += 1;
    }
  } else if (freq === 'dia_mes') {
    const dayOfMonth = Math.max(1, Math.min(31, Number(rule.dayOfMonth) || parseLocalDate(rule.startDate).getDate()));
    const startDt = parseLocalDate(rule.startDate);
    let step = Math.max(0, monthsBetweenISO(rule.startDate, lowerISO) - 1);
    while (dates.length < maxOccurrences) {
      const baseMonthISO = formatLocalDateISO(new Date(startDt.getFullYear(), startDt.getMonth() + step, 1));
      const candidate = advanceMonthsClamped(baseMonthISO, 0, dayOfMonth);
      if (candidate > upToISO) break;
      if (candidate >= lowerISO) dates.push(candidate);
      step += 1;
    }
  }

  return dates;
}

/** Última fecha ya generada de una regla (según recurringExecutions), o null. */
export function getLastRecurringExecutionISO(ruleId, recurringExecutions = {}) {
  const prefix = `${ruleId}__`;
  let last = null;
  for (const key of Object.keys(recurringExecutions || {})) {
    if (!key.startsWith(prefix)) continue;
    const iso = key.slice(prefix.length);
    if (!last || iso > last) last = iso;
  }
  return last;
}

/**
 * Ejecuta todas las reglas recurrentes activas vencidas o de hoy sin duplicar (CU-14).
 */
export function processRecurringRules(state, todayISO = getTodayISO()) {
  const rules = state.recurringRules || [];
  if (!state.recurringExecutions || typeof state.recurringExecutions !== 'object') {
    state.recurringExecutions = {};
  }
  const accountMap = new Map((state.accounts || []).map((a) => [a.id, a]));
  let generatedCount = 0;

  for (const rule of rules) {
    if (rule.paused) continue;
    // Continuar desde la última fecha generada (no desde el inicio), para que el tope de 120
    // nunca detenga una regla antigua.
    const lastExecISO = getLastRecurringExecutionISO(rule.id, state.recurringExecutions);
    const dueDates = getRecurringDueDates(rule, todayISO, lastExecISO);
    const debitAcc = accountMap.get(rule.debitAccountId);
    const creditAcc = accountMap.get(rule.creditAccountId);
    if (!debitAcc || !creditAcc) continue;

    // Inferir kind amigable para la vista
    let inferredKind = 'poliza';
    if (debitAcc.type === 'gastos') inferredKind = 'gasto';
    else if (creditAcc.type === 'ingresos') inferredKind = 'ingreso';
    else if (debitAcc.type === 'pasivo' && creditAcc.type === 'activo') inferredKind = 'pago_deuda';
    else if (debitAcc.type === 'activo' && creditAcc.type === 'activo') inferredKind = 'transferencia';

    for (const dt of dueDates) {
      const execKey = `${rule.id}__${dt}`;
      if (state.recurringExecutions[execKey]) continue;

      const amt = round2(Number(rule.amount) || 0);
      if (amt <= 0) continue;

      const txId = `tx_rec_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      state.transactions.push({
        id: txId,
        kind: inferredKind,
        date: dt,
        amount: amt,
        concept: rule.concept || 'Movimiento recurrente',
        primaryAccountId: inferredKind === 'ingreso' || inferredKind === 'transferencia' ? rule.creditAccountId : rule.debitAccountId,
        secondaryAccountId: inferredKind === 'ingreso' || inferredKind === 'transferencia' ? rule.debitAccountId : rule.creditAccountId,
        debitAccountId: rule.debitAccountId,
        creditAccountId: rule.creditAccountId,
        lines: [
          { accountId: rule.debitAccountId, side: 'debit', amount: amt },
          { accountId: rule.creditAccountId, side: 'credit', amount: amt },
        ],
        reviewStatus: 'pending',
        recurringRuleId: rule.id,
        notes: `Generado automáticamente (${RECURRING_FREQUENCIES[rule.frequency]?.label || rule.frequency})`,
        createdAt: Date.now() + generatedCount,
      });

      state.recurringExecutions[execKey] = { txId, generatedAt: Date.now() };
      generatedCount += 1;
    }
  }

  return generatedCount;
}

/* =========================================================
   CU-08, CU-24 & CU-25: PRESUPUESTOS MENSUALES (SERIE 5xx)
   ========================================================= */
export function computeBudgetsStatus(transactions, accounts, budgets = [], monthISO = getCurrentMonthISO()) {
  const accountMap = new Map(accounts.map((a) => [a.id, a]));
  const spentByAccount = new Map();

  for (const tx of transactions || []) {
    if (!(tx.date || '').startsWith(monthISO)) continue;
    const lines = getTransactionLines(tx);
    for (const l of lines) {
      const acc = accountMap.get(l.accountId);
      if (!acc || acc.type !== 'gastos') continue;
      const delta = l.side === 'debit' ? l.amount : -l.amount;
      spentByAccount.set(acc.id, round2((spentByAccount.get(acc.id) || 0) + delta));
    }
  }

  let totalLimit = 0;
  let totalSpent = 0;

  const items = (budgets || [])
    .map((b) => {
      const acc = accountMap.get(b.accountId);
      if (!acc) return null;
      const limit = round2(Number(b.limit) || 0);
      const spent = round2(Math.max(0, spentByAccount.get(acc.id) || 0));
      const remaining = round2(limit - spent);
      const pct = limit > 0 ? Math.round((spent / limit) * 100) : 0;
      const level = pct >= 100 ? 'over' : pct >= 75 ? 'warn' : 'ok';

      totalLimit = round2(totalLimit + limit);
      totalSpent = round2(totalSpent + spent);

      return {
        ...b,
        account: acc,
        limit,
        spent,
        remaining,
        pct,
        level,
      };
    })
    .filter(Boolean)
    .sort((a, b) => b.pct - a.pct);

  const totalRemaining = round2(totalLimit - totalSpent);
  const totalPct = totalLimit > 0 ? Math.round((totalSpent / totalLimit) * 100) : 0;
  const totalLevel = totalPct >= 100 ? 'over' : totalPct >= 75 ? 'warn' : 'ok';

  return {
    monthISO,
    items,
    totalLimit,
    totalSpent,
    totalRemaining,
    totalPct,
    totalLevel,
  };
}

export function getExpenseBudgetImpact(accountId, extraAmount, transactions, accounts, budgets, monthISO = getCurrentMonthISO()) {
  const status = computeBudgetsStatus(transactions, accounts, budgets, monthISO);
  const item = status.items.find((i) => i.accountId === accountId);
  if (!item) return null;

  const addAmt = Math.max(0, Number(extraAmount) || 0);
  const projectedSpent = round2(item.spent + addAmt);
  const projectedRemaining = round2(item.limit - projectedSpent);
  const projectedPct = item.limit > 0 ? Math.round((projectedSpent / item.limit) * 100) : 0;
  const projectedLevel = projectedPct >= 100 ? 'over' : projectedPct >= 75 ? 'warn' : 'ok';

  return {
    ...item,
    projectedSpent,
    projectedRemaining,
    projectedPct,
    projectedLevel,
  };
}

/* =========================================================
   CU-26 a CU-30: AMORTIZACIÓN DE PASIVOS (EXACTO EN CENTAVOS)
   ========================================================= */
/** Gasto por los intereses de tus deudas (planes de amortización con interés). */
export const INTEREST_EXPENSE_ACCOUNT = {
  id: 'acc_intereses_deuda',
  name: 'Intereses de deudas',
  type: 'gastos',
  icon: '💸',
  builtin: true,
};

export function ensureInterestExpenseAccount(accounts) {
  const found = accounts.find((a) => a.id === INTEREST_EXPENSE_ACCOUNT.id);
  if (found) return found;
  const acc = { ...INTEREST_EXPENSE_ACCOUNT, code: getNextAccountCode(accounts, 'gastos') };
  accounts.push(acc);
  return acc;
}

/**
 * Asiento del pago de una cuota:
 *   Debe  Pasivo del plan ............ capital de la cuota (baja la deuda)
 *   Debe  Intereses de deudas (5xx) .. interés de la cuota (si tiene)
 *   Haber Cuenta con la que pagaste .. total de la cuota
 * Agrega la cuenta de intereses a `state.accounts` si hace falta.
 */
export function buildInstallmentPaymentTx(state, plan, installment, { fromAccountId, dateISO = getTodayISO() } = {}) {
  const liability = state.accounts.find((a) => a.id === plan?.accountId);
  if (!liability) throw new Error('La cuenta de la deuda de este plan ya no existe.');
  const from = state.accounts.find((a) => a.id === fromAccountId);
  if (!from || !['activo', 'pasivo'].includes(from.type) || from.id === liability.id) {
    throw new Error('Elige la cuenta con la que pagaste.');
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dateISO))) throw new Error('Revisa la fecha del pago.');
  const principal = round2(Number(installment?.principal) || 0);
  const interest = round2(Number(installment?.interest) || 0);
  const payment = round2(principal + interest);
  if (payment <= 0) throw new Error('La cuota no tiene monto.');

  const lines = [];
  if (principal > 0) lines.push({ accountId: liability.id, side: 'debit', amount: principal });
  if (interest > 0) {
    const interestAcc = ensureInterestExpenseAccount(state.accounts);
    lines.push({ accountId: interestAcc.id, side: 'debit', amount: interest });
  }
  lines.push({ accountId: from.id, side: 'credit', amount: payment });

  const total = installment?.total || null;
  return {
    id: `tx_amort_${Date.now()}_${installment.number}`,
    kind: 'pago_deuda',
    date: dateISO,
    amount: payment,
    concept: `${plan.name || 'Plan de pago'} · Cuota ${installment.number}${total ? `/${total}` : ''}`,
    primaryAccountId: liability.id,
    secondaryAccountId: from.id,
    debitAccountId: liability.id,
    creditAccountId: from.id,
    lines,
    amortizationPayment: { planId: plan.id, number: installment.number },
    reviewStatus: 'reviewed',
    notes: interest > 0 ? `Capital ${principal.toFixed(2)} + intereses ${interest.toFixed(2)}` : '',
    createdAt: Date.now(),
  };
}

/** Marca o desmarca una cuota como pagada y guarda (o quita) el asiento ligado. */
export function setInstallmentPaid(plan, number, paid, txId = null) {
  const set = new Set(plan.paidInstallments || []);
  const links = { ...(plan.paidTxIds || {}) };
  if (paid) {
    set.add(number);
    if (txId) links[number] = txId;
    else delete links[number];
  } else {
    set.delete(number);
    delete links[number];
  }
  plan.paidInstallments = [...set].sort((a, b) => a - b);
  plan.paidTxIds = links;
  return plan;
}

export function buildAmortizationSchedule({
  mode = 'meses', // 'unico' | 'meses'
  principal = 0,
  months = 1,
  annualRate = 0,
  startDate = getTodayISO(),
  paidInstallments = [],
}) {
  const principalCents = Math.max(0, Math.round((Number(principal) || 0) * 100));
  const n = mode === 'unico' ? 1 : Math.max(1, Math.min(120, Math.round(Number(months) || 1)));
  const rate = Math.max(0, Number(annualRate) || 0);
  const paidSet = new Set(paidInstallments || []);
  const installments = [];

  if (principalCents <= 0) {
    return { installments: [], totalPrincipal: 0, totalInterest: 0, totalPayable: 0 };
  }

  let totalInterestCents = 0;

  if (n === 1 || rate === 0) {
    const baseCents = Math.floor(principalCents / n);
    let remainingCents = principalCents;

    for (let i = 1; i <= n; i += 1) {
      const dueDate = advanceMonthsClamped(startDate, i - 1);
      const cuotaCents = i === n ? remainingCents : baseCents;
      remainingCents -= cuotaCents;

      installments.push({
        number: i,
        dueDate,
        monthISO: dueDate.slice(0, 7),
        principal: round2(cuotaCents / 100),
        interest: 0,
        payment: round2(cuotaCents / 100),
        remainingBalance: round2(remainingCents / 100),
        paid: paidSet.has(i),
      });
    }
  } else {
    // Sistema francés con ajuste exacto de centavos en la última cuota
    const r = rate / 100 / 12;
    const rawPayment = (principalCents / 100) * (r / (1 - Math.pow(1 + r, -n)));
    const fixedPaymentCents = Math.round(rawPayment * 100);
    let balanceCents = principalCents;

    for (let i = 1; i <= n; i += 1) {
      const dueDate = advanceMonthsClamped(startDate, i - 1);
      const interestCents = Math.round(balanceCents * r);
      let principalPartCents;
      let paymentCents;

      if (i === n) {
        principalPartCents = balanceCents;
        paymentCents = principalPartCents + interestCents;
      } else {
        principalPartCents = Math.min(balanceCents, Math.max(0, fixedPaymentCents - interestCents));
        paymentCents = principalPartCents + interestCents;
      }

      balanceCents -= principalPartCents;
      totalInterestCents += interestCents;

      installments.push({
        number: i,
        dueDate,
        monthISO: dueDate.slice(0, 7),
        principal: round2(principalPartCents / 100),
        interest: round2(interestCents / 100),
        payment: round2(paymentCents / 100),
        remainingBalance: round2(Math.max(0, balanceCents) / 100),
        paid: paidSet.has(i),
      });
    }
  }

  return {
    installments,
    totalPrincipal: round2(principalCents / 100),
    totalInterest: round2(totalInterestCents / 100),
    totalPayable: round2((principalCents + totalInterestCents) / 100),
  };
}

export function computeMonthlyAmortizationProjection(plans = [], accounts = [], onlyPending = false) {
  const accountMap = new Map(accounts.map((a) => [a.id, a]));
  const monthMap = new Map();

  for (const plan of plans) {
    const schedule = buildAmortizationSchedule(plan);
    const acc = accountMap.get(plan.accountId);

    for (const inst of schedule.installments) {
      if (onlyPending && inst.paid) continue;
      const bucket = monthMap.get(inst.monthISO) || {
        monthISO: inst.monthISO,
        totalDue: 0,
        pendingDue: 0,
        items: [],
      };
      bucket.totalDue = round2(bucket.totalDue + inst.payment);
      if (!inst.paid) bucket.pendingDue = round2(bucket.pendingDue + inst.payment);
      bucket.items.push({
        planId: plan.id,
        planName: plan.name,
        accountName: acc?.name || 'Pasivo',
        accountIcon: acc?.icon || '💳',
        totalInstallments: schedule.installments.length,
        ...inst,
      });
      monthMap.set(inst.monthISO, bucket);
    }
  }

  return [...monthMap.values()]
    .sort((a, b) => a.monthISO.localeCompare(b.monthISO))
    .map((m) => ({
      ...m,
      items: m.items.sort((a, b) => a.dueDate.localeCompare(b.dueDate)),
    }));
}

/* =========================================================
   CU-09, CU-18, CU-29 & CU-31: ALERTAS Y CALENDARIO .ICS
   ========================================================= */
export function getDueAndUpcomingAlerts(alerts = [], daysAhead = 3) {
  const now = new Date();
  const limitMs = now.getTime() + daysAhead * 86400000;

  return [...alerts]
    .filter((a) => !a.dismissed && a.datetime)
    .map((a) => {
      const dt = new Date(a.datetime);
      const ts = dt.getTime();
      return {
        ...a,
        timestamp: ts,
        isOverdue: Number.isFinite(ts) && ts <= now.getTime(),
        isSoon: Number.isFinite(ts) && ts > now.getTime() && ts <= limitMs,
      };
    })
    .filter((a) => a.isOverdue || a.isSoon)
    .sort((a, b) => a.timestamp - b.timestamp);
}

export function generateAlertICS(alert) {
  const dt = new Date(alert.datetime || Date.now());
  const pad = (n) => String(n).padStart(2, '0');
  const formatLocalICS = (d) =>
    `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}T${pad(d.getHours())}${pad(d.getMinutes())}00`;

  const endDt = new Date(dt.getTime() + 30 * 60000);
  const leadDays = Math.max(0, Number(alert.leadDays) || 0);
  const triggerStr = leadDays > 0 ? `-P${leadDays}D` : '-PT15M';

  const summary = String(alert.title || 'Recordatorio de Pasivo · BalanceT').replace(/[\r\n]/g, ' ');
  const desc = [
    alert.accountName ? `Cuenta: ${alert.accountName}` : '',
    alert.amount ? `Monto: $${Number(alert.amount).toFixed(2)} MXN` : '',
    alert.notes || '',
  ]
    .filter(Boolean)
    .join('\\n');

  const ics = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//BalanceT//Finanzas Personales//ES',
    'BEGIN:VEVENT',
    `UID:${alert.id || Date.now()}@balancet.local`,
    `DTSTAMP:${formatLocalICS(new Date())}`,
    `DTSTART:${formatLocalICS(dt)}`,
    `DTEND:${formatLocalICS(endDt)}`,
    `SUMMARY:${summary}`,
    `DESCRIPTION:${desc}`,
    'BEGIN:VALARM',
    `TRIGGER:${triggerStr}`,
    'ACTION:DISPLAY',
    `DESCRIPTION:${summary}`,
    'END:VALARM',
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');

  downloadTextFile(ics, `recordatorio-${(alert.id || 'pago').slice(0, 16)}.ics`, 'text/calendar;charset=utf-8');
}

export async function triggerTestNotification(alert) {
  const title = alert?.title || 'Prueba de notificación · BalanceT';
  // `body` permite mandar cualquier mensaje (p. ej. una alerta de precio), no solo recordatorios de pago
  const body = alert?.body
    ? String(alert.body)
    : alert?.amount
    ? `Recordatorio de pago por $${Number(alert.amount).toFixed(2)} MXN.`
    : 'Tus alertas de Pasivo están funcionando correctamente.';

  if ('Notification' in window) {
    try {
      let perm = Notification.permission;
      if (perm === 'default') perm = await Notification.requestPermission();
      if (perm === 'granted') {
        new Notification(title, { body, icon: './icons/icon-192.png' });
        return { nativeSent: true, message: 'Notificación de prueba enviada' };
      }
    } catch {
      // Fallback to in-app toast
    }
  }
  return { nativeSent: false, message: `🔔 ${title}: ${body}` };
}

/* =========================================================
   PROYECCIÓN DE FLUJO DE EFECTIVO CON CALENDARIO MENSUAL
   ========================================================= */
function isLiquidCashAccount(account) {
  if (!account || account.type !== 'activo') return false;
  if (isGbmAssetAccount(account)) return false;
  if (account.id === 'acc_por_cobrar') return false;
  if (String(account.name || '').toLowerCase().includes('por cobrar')) return false;
  return true;
}

function getTxLiquidCashDelta(tx, accountMap) {
  const lines = getTransactionLines(tx);
  let delta = 0;
  for (const l of lines) {
    const acc = accountMap.get(l.accountId);
    if (!isLiquidCashAccount(acc)) continue;
    delta += l.side === 'debit' ? l.amount : -l.amount;
  }
  return round2(delta);
}

/**
 * Construye el calendario mensual completo de flujo de dinero (entradas, salidas y saldo acumulado día por día).
 */
export function computeMonthlyCashFlowCalendar(state, monthISO = getCurrentMonthISO(), options = {}) {
  const o = options || {};
  // Se reutiliza dentro de un mismo dibujado de pantalla (ver derived-cache.js)
  return memoDerived(
    'computeMonthlyCashFlowCalendar',
    [state, monthISO, o.includeRecurring ?? true, o.includeAmortization ?? true, o.customStartBalance ?? null,
      state?.transactions, state?.transactions?.length, state?.cashflowItems?.length],
    () => computeMonthlyCashFlowCalendarUncached(state, monthISO, o)
  );
}

function computeMonthlyCashFlowCalendarUncached(state, monthISO, options) {
  const {
    includeRecurring = true,
    includeAmortization = true,
    customStartBalance = null,
  } = options;

  const accounts = state.accounts || [];
  const accountMap = new Map(accounts.map((a) => [a.id, a]));
  const transactions = state.transactions || [];
  const recurringRules = state.recurringRules || [];
  const recurringExecs = state.recurringExecutions || {};
  const amortizationPlans = state.amortizationPlans || [];
  const cashflowItems = state.cashflowItems || [];

  const [y, m] = monthISO.split('-').map(Number);
  const firstDateObj = new Date(y, (m || 1) - 1, 1);
  const lastDay = new Date(y, m || 1, 0).getDate();
  const monthStartISO = `${y}-${String(m).padStart(2, '0')}-01`;
  const monthEndISO = `${y}-${String(m).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
  const todayISO = getTodayISO();

  // Offset Lunes=0 .. Domingo=6 para la cuadrícula del calendario
  const rawDow = firstDateObj.getDay();
  const startWeekdayOffset = rawDow === 0 ? 6 : rawDow - 1;

  // Saldo líquido real al inicio del mes (todos los movimientos reales anteriores al día 1 del mes)
  let realOpeningBalance = 0;
  for (const tx of transactions) {
    if (!tx.date || tx.date >= monthStartISO) continue;
    realOpeningBalance = round2(realOpeningBalance + getTxLiquidCashDelta(tx, accountMap));
  }

  // Si estamos proyectando un mes futuro, también arrastramos proyecciones intermedias (>= hoy y < inicio del mes)
  let carriedProjectedDelta = 0;
  if (monthStartISO > todayISO) {
    for (const item of cashflowItems) {
      if (!item.date || item.date < todayISO || item.date >= monthStartISO) continue;
      const amt = round2(Number(item.amount) || 0);
      carriedProjectedDelta = round2(carriedProjectedDelta + (item.kind === 'ingreso' ? amt : -amt));
    }
    if (includeAmortization) {
      for (const plan of amortizationPlans) {
        const sched = buildAmortizationSchedule(plan);
        for (const inst of sched.installments) {
          if (inst.paid || inst.dueDate < todayISO || inst.dueDate >= monthStartISO) continue;
          carriedProjectedDelta = round2(carriedProjectedDelta - inst.payment);
        }
      }
    }
  }

  const openingBalance = customStartBalance !== null && Number.isFinite(Number(customStartBalance))
    ? round2(Number(customStartBalance))
    : round2(realOpeningBalance + carriedProjectedDelta);

  // Saldo líquido real al día de hoy (referencia informativa)
  let currentRealLiquidBalance = 0;
  for (const tx of transactions) {
    if (!tx.date || tx.date > todayISO) continue;
    currentRealLiquidBalance = round2(currentRealLiquidBalance + getTxLiquidCashDelta(tx, accountMap));
  }

  // Inicializar días del mes (1..lastDay)
  const days = [];
  const dayMap = new Map();
  for (let d = 1; d <= lastDay; d += 1) {
    const iso = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    const bucket = {
      day: d,
      date: iso,
      isToday: iso === todayISO,
      isPast: iso < todayISO,
      isFuture: iso > todayISO,
      inflows: 0,
      outflows: 0,
      netDelta: 0,
      startBalance: 0,
      endBalance: 0,
      entries: [],
    };
    days.push(bucket);
    dayMap.set(iso, bucket);
  }

  // 1. Movimientos reales del mes
  for (const tx of transactions) {
    if (!tx.date || !tx.date.startsWith(monthISO)) continue;
    const delta = getTxLiquidCashDelta(tx, accountMap);
    if (Math.abs(delta) < 0.01) continue;
    const bucket = dayMap.get(tx.date);
    if (!bucket) continue;
    bucket.entries.push({
      id: tx.id,
      source: 'real',
      kind: delta >= 0 ? 'ingreso' : 'gasto',
      concept: tx.concept || 'Movimiento real',
      amount: Math.abs(delta),
      date: tx.date,
      txId: tx.id,
      notes: tx.notes || '',
    });
  }

  // 2. Reglas recurrentes proyectadas dentro del mes (solo fechas >= hoy y no generadas aún)
  if (includeRecurring) {
    for (const rule of recurringRules) {
      if (rule.paused || !rule.startDate) continue;
      const dAcc = accountMap.get(rule.debitAccountId);
      const cAcc = accountMap.get(rule.creditAccountId);
      const amt = round2(Number(rule.amount) || 0);
      if (amt <= 0) continue;

      let delta = 0;
      if (isLiquidCashAccount(dAcc)) delta += amt;
      if (isLiquidCashAccount(cAcc)) delta -= amt;
      delta = round2(delta);
      if (Math.abs(delta) < 0.01) continue;

      const dates = getRecurringDueDates(rule, monthEndISO, monthStartISO);
      for (const dt of dates) {
        const execKey = `${rule.id}__${dt}`;
        if (recurringExecs[execKey]) continue; // Ya existe como movimiento real
        if (dt < todayISO) continue; // Fechas pasadas sin ejecutar no se inventan
        const bucket = dayMap.get(dt);
        if (!bucket) continue;
        bucket.entries.push({
          id: `proj_rec_${rule.id}_${dt}`,
          source: 'recurrente',
          kind: delta >= 0 ? 'ingreso' : 'gasto',
          concept: `${rule.concept} (Recurrente)`,
          amount: Math.abs(delta),
          date: dt,
          notes: RECURRING_FREQUENCIES[rule.frequency]?.label || '',
        });
      }
    }
  }

  // 3. Cuotas pendientes de planes de amortización
  if (includeAmortization) {
    for (const plan of amortizationPlans) {
      const sched = buildAmortizationSchedule(plan);
      for (const inst of sched.installments) {
        if (inst.paid || !inst.dueDate.startsWith(monthISO)) continue;
        const bucket = dayMap.get(inst.dueDate);
        if (!bucket) continue;
        bucket.entries.push({
          id: `proj_am_${plan.id}_${inst.number}`,
          source: 'amortizacion',
          kind: 'gasto',
          concept: `${plan.name} (Cuota ${inst.number}/${sched.installments.length})`,
          amount: inst.payment,
          date: inst.dueDate,
          notes: 'Pago programado de amortización',
        });
      }
    }
  }

  // 4. Ingresos / Gastos manuales de Proyección (pasados o futuros)
  for (const item of cashflowItems) {
    if (!item.date || !item.date.startsWith(monthISO)) continue;
    const bucket = dayMap.get(item.date);
    if (!bucket) continue;
    const amt = round2(Number(item.amount) || 0);
    if (amt <= 0) continue;
    bucket.entries.push({
      id: item.id,
      source: 'proyeccion',
      kind: item.kind === 'ingreso' ? 'ingreso' : 'gasto',
      concept: item.concept || (item.kind === 'ingreso' ? 'Ingreso proyectado' : 'Gasto proyectado'),
      amount: amt,
      date: item.date,
      notes: item.notes || '',
      cashflowItemId: item.id,
    });
  }

  // Calcular saldo acumulado día por día
  let running = openingBalance;
  let totalInflows = 0;
  let totalOutflows = 0;
  let minBalance = openingBalance;
  let minBalanceDay = null;
  let maxBalance = openingBalance;
  let maxBalanceDay = null;
  let deficitDaysCount = 0;
  let firstDeficitDay = null;

  for (const day of days) {
    day.startBalance = running;
    for (const entry of day.entries) {
      if (entry.kind === 'ingreso') {
        day.inflows = round2(day.inflows + entry.amount);
        totalInflows = round2(totalInflows + entry.amount);
      } else {
        day.outflows = round2(day.outflows + entry.amount);
        totalOutflows = round2(totalOutflows + entry.amount);
      }
    }
    day.netDelta = round2(day.inflows - day.outflows);
    running = round2(running + day.netDelta);
    day.endBalance = running;

    if (minBalanceDay === null || day.endBalance < minBalance) {
      minBalance = day.endBalance;
      minBalanceDay = day;
    }
    if (maxBalanceDay === null || day.endBalance > maxBalance) {
      maxBalance = day.endBalance;
      maxBalanceDay = day;
    }
    if (day.endBalance < -0.005) {
      deficitDaysCount += 1;
      if (!firstDeficitDay) firstDeficitDay = day;
    }
  }

  const endingBalance = running;
  const netMonthFlow = round2(totalInflows - totalOutflows);
  const maxShortfall = minBalance < 0 ? round2(Math.abs(minBalance)) : 0;

  return {
    monthISO,
    monthStartISO,
    monthEndISO,
    startWeekdayOffset,
    openingBalance,
    realOpeningBalance,
    currentRealLiquidBalance,
    endingBalance,
    totalInflows,
    totalOutflows,
    netMonthFlow,
    minBalance,
    minBalanceDay,
    maxBalance,
    maxBalanceDay,
    deficitDaysCount,
    firstDeficitDay,
    maxShortfall,
    days,
  };
}
