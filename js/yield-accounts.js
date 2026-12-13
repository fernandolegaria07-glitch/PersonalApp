/**
 * Cuentas con rendimiento (Mercado Pago, DiDi, Nu, SOFIPOs, etc.).
 *
 * Cada app es una cuenta de Activo normal en Cuentas T con un `yieldConfig`:
 *   {
 *     provider: 'Mercado Pago',
 *     payout: 'diario' | 'mensual',   // diario = el rendimiento se suma al saldo cada día (interés compuesto)
 *     startDate: 'YYYY-MM-DD',         // desde qué día empieza a rendir
 *     accruedThrough: 'YYYY-MM-DD',    // último día ya registrado en Cuentas T (lo mantiene la app)
 *     rates: [{ from: 'YYYY-MM-DD', annualRate: 15, capAmount: 25000 | null, rateAbove: 0 }],
 *   }
 *
 * - Los depósitos y retiros son transferencias normales.
 * - El rendimiento se calcula día por día con el saldo de cada día, la tasa vigente y el tope.
 * - Al terminar cada mes se registra un asiento: Debe cuenta / Haber 406 Rendimientos.
 * - "Ajustar a saldo real" registra la diferencia contra lo que dice la app real.
 */
import {
  round2,
  getTodayISO,
  addDaysISO,
  getTransactionLines,
  getNextAccountCode,
} from './accounting.js';

export const YIELD_INCOME_ACCOUNT = {
  id: 'acc_rendimientos',
  code: '406',
  name: 'Rendimientos / Intereses',
  type: 'ingresos',
  icon: '🌱',
  builtin: true,
};

export const YIELD_PAYOUTS = {
  diario: { label: 'Diario (se suma al saldo cada día)', short: 'Diario' },
  mensual: { label: 'Mensual (se paga al final del mes)', short: 'Mensual' },
};

/** Apps comunes en México. Las tasas cambian seguido: el usuario captura la suya. */
export const YIELD_PROVIDERS = [
  { name: 'Mercado Pago', icon: '💙' },
  { name: 'DiDi', icon: '🧡' },
  { name: 'Nu', icon: '💜' },
  { name: 'Klar', icon: '🖤' },
  { name: 'Stori', icon: '💚' },
  { name: 'Ualá', icon: '🩵' },
  { name: 'CETES Directo', icon: '🏛️' },
  { name: 'Otra', icon: '🌱' },
];

const ISO_RE = /^\d{4}-\d{2}-\d{2}$/;

export function isYieldAccount(account) {
  return Boolean(
    account &&
      account.type === 'activo' &&
      account.yieldConfig &&
      Array.isArray(account.yieldConfig.rates) &&
      account.yieldConfig.rates.length > 0
  );
}

/** Agrega la cuenta 406 si falta. Si el código 406 ya lo usa otra cuenta, toma el siguiente libre. */
export function ensureYieldIncomeAccount(accounts) {
  if (accounts.some((a) => a.id === YIELD_INCOME_ACCOUNT.id)) return false;
  const codeTaken = accounts.some((a) => String(a.code) === YIELD_INCOME_ACCOUNT.code);
  accounts.push({
    ...YIELD_INCOME_ACCOUNT,
    code: codeTaken ? getNextAccountCode(accounts, 'ingresos') : YIELD_INCOME_ACCOUNT.code,
  });
  return true;
}

/** Normaliza el historial de tasas: números válidos y orden por fecha. */
export function normalizeRates(rates = []) {
  return (Array.isArray(rates) ? rates : [])
    .map((r) => {
      const cap = Number(r?.capAmount);
      const hasCap = Number.isFinite(cap) && cap > 0;
      return {
        from: String(r?.from || '').slice(0, 10),
        annualRate: Math.max(0, Number(r?.annualRate) || 0),
        capAmount: hasCap ? round2(cap) : null,
        rateAbove: hasCap ? Math.max(0, Number(r?.rateAbove) || 0) : 0,
      };
    })
    .filter((r) => ISO_RE.test(r.from))
    .sort((a, b) => a.from.localeCompare(b.from));
}

/** Tasa vigente en una fecha (la más reciente con `from` <= fecha), o null si aún no hay tasa. */
export function getRateOn(rates, iso) {
  let found = null;
  for (const r of rates) {
    if (r.from <= iso) found = r;
    else break;
  }
  return found;
}

/** Rendimiento de UN día para un saldo, respetando el tope (lo que pasa del tope gana `rateAbove`). */
export function dailyInterestFor(balance, rate) {
  if (!rate || !(balance > 0)) return 0;
  const cap = rate.capAmount;
  const base = cap ? Math.min(balance, cap) : balance;
  const above = cap ? Math.max(0, balance - cap) : 0;
  return (base * rate.annualRate + above * rate.rateAbove) / 100 / 365;
}

/** Tasa anual efectiva para un saldo dado (mezcla de la tasa normal y la que aplica sobre el tope). */
export function effectiveAnnualRate(balance, rate) {
  if (!rate) return 0;
  if (!(balance > 0)) return rate.annualRate;
  return round2((dailyInterestFor(balance, rate) * 365 * 100) / balance);
}

/**
 * Prepara la consulta rápida del saldo de una cuenta de activo al cierre de cualquier día.
 * @returns {(iso: string) => number}
 */
export function buildBalanceLookup(accountId, transactions = []) {
  const deltas = new Map();
  for (const tx of transactions || []) {
    for (const l of getTransactionLines(tx)) {
      if (l.accountId !== accountId) continue;
      const d = String(tx.date || '').slice(0, 10);
      deltas.set(d, (deltas.get(d) || 0) + (l.side === 'debit' ? l.amount : -l.amount));
    }
  }
  const dates = [...deltas.keys()].sort();
  const cumulative = [];
  let run = 0;
  for (const d of dates) {
    run += deltas.get(d);
    cumulative.push(run);
  }
  // Búsqueda binaria: último movimiento con fecha <= iso
  return (iso) => {
    let lo = 0;
    let hi = dates.length - 1;
    let idx = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (dates[mid] <= iso) {
        idx = mid;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    return idx >= 0 ? cumulative[idx] : 0;
  };
}

/**
 * Calcula el rendimiento de los días fromISO..toISO (ambos incluidos).
 * Cada día gana sobre el saldo al cierre del día anterior. Con pago diario, lo ganado dentro
 * del tramo también genera rendimiento (interés compuesto).
 */
export function computeAccrual(account, transactions, fromISO, toISO, balanceAt = null) {
  const cfg = account?.yieldConfig || {};
  const rates = normalizeRates(cfg.rates);
  if (!fromISO || !toISO || fromISO > toISO || rates.length === 0) {
    return { amount: 0, days: 0, from: fromISO, to: toISO };
  }
  const lookup = balanceAt || buildBalanceLookup(account.id, transactions);
  const compound = cfg.payout !== 'mensual';
  let total = 0;
  let days = 0;
  for (let d = fromISO; d <= toISO; d = addDaysISO(d, 1)) {
    const rate = getRateOn(rates, d);
    const balance = lookup(addDaysISO(d, -1)) + (compound ? total : 0);
    total += dailyInterestFor(balance, rate);
    days += 1;
  }
  return { amount: round2(total), days, from: fromISO, to: toISO };
}

/** Último día cuyo rendimiento ya está en Cuentas T (por el config o por los asientos marcados). */
export function getAccruedThrough(account, transactions = []) {
  const cfg = account?.yieldConfig || {};
  let through = cfg.accruedThrough || (cfg.startDate ? addDaysISO(cfg.startDate, -1) : null);
  for (const tx of transactions || []) {
    const y = tx.yieldAccrual;
    if (y && y.accountId === account.id && y.to && (!through || y.to > through)) through = y.to;
  }
  return through;
}

function lastDayOfMonthISO(ym) {
  const [y, m] = ym.split('-').map(Number);
  const d = new Date(y, m, 0).getDate();
  return `${ym}-${String(d).padStart(2, '0')}`;
}

const MONTHS_ES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
export function monthShortLabel(ym) {
  const [y, m] = String(ym).split('-').map(Number);
  return `${MONTHS_ES[(m || 1) - 1]} ${y}`;
}

/** '2026-12-12' -> '12 dic 2026' (para mensajes). */
function fmtDate(iso) {
  const [y, m, d] = String(iso).split('-').map(Number);
  return `${d} ${MONTHS_ES[(m || 1) - 1]} ${y}`;
}

function providerName(account) {
  return account.yieldConfig?.provider && account.yieldConfig.provider !== 'Otra'
    ? account.yieldConfig.provider
    : account.name;
}

/** Asiento contable del rendimiento (positivo) o de un ajuste a la baja (negativo). */
export function buildYieldTransaction(
  account,
  amount,
  { from, to, type = 'rendimiento', concept, notes, incomeAccountId = YIELD_INCOME_ACCOUNT.id, idSuffix = '' }
) {
  const amt = round2(Math.abs(amount));
  const positive = amount > 0;
  const debitId = positive ? account.id : incomeAccountId;
  const creditId = positive ? incomeAccountId : account.id;
  return {
    id: `tx_yield_${account.id}_${to}${idSuffix}`,
    kind: positive ? 'ingreso' : 'poliza',
    date: to,
    amount: amt,
    concept,
    primaryAccountId: positive ? incomeAccountId : account.id,
    secondaryAccountId: positive ? account.id : incomeAccountId,
    debitAccountId: debitId,
    creditAccountId: creditId,
    lines: [
      { accountId: debitId, side: 'debit', amount: amt },
      { accountId: creditId, side: 'credit', amount: amt },
    ],
    reviewStatus: 'pending',
    yieldAccrual: { accountId: account.id, from, to, type },
    notes: notes || '',
    createdAt: Date.now(),
  };
}

/**
 * Registra en Cuentas T el rendimiento de cada mes YA TERMINADO de todas las cuentas con rendimiento.
 * Es idempotente: continúa desde el último día registrado.
 * @returns {{ count: number, total: number }}
 */
export function processYieldAccounts(state, todayISO = getTodayISO()) {
  const lastClosedDay = addDaysISO(`${todayISO.slice(0, 7)}-01`, -1); // último día del mes pasado
  return postYieldUntil(state, lastClosedDay);
}

/**
 * Registra el rendimiento hasta `untilISO` (incluido), un asiento por mes; el último puede ser
 * parcial. Se usa antes del Cierre de periodo para no perder los días del mes en curso.
 */
export function postYieldUntil(state, untilISO) {
  const accounts = state.accounts || [];
  const yieldAccounts = accounts.filter((a) => isYieldAccount(a) && !a.yieldConfig.paused);
  if (yieldAccounts.length === 0 || !ISO_RE.test(String(untilISO || ''))) return { count: 0, total: 0 };
  ensureYieldIncomeAccount(accounts);
  const incomeAccountId = YIELD_INCOME_ACCOUNT.id;
  let count = 0;
  let total = 0;

  for (const acc of yieldAccounts) {
    let through = getAccruedThrough(acc, state.transactions);
    if (!through || through >= untilISO) continue;
    // El saldo ya incluye lo registrado en meses anteriores (los asientos se agregan al estado)
    for (let guard = 0; guard < 240 && through < untilISO; guard += 1) {
      const from = addDaysISO(through, 1);
      const monthEnd = lastDayOfMonthISO(from.slice(0, 7));
      const to = monthEnd < untilISO ? monthEnd : untilISO;
      const res = computeAccrual(acc, state.transactions, from, to);
      if (res.amount >= 0.01) {
        state.transactions.push(
          buildYieldTransaction(acc, res.amount, {
            from,
            to,
            type: 'rendimiento',
            concept: `Rendimiento ${providerName(acc)} · ${monthShortLabel(to.slice(0, 7))}${to === monthEnd ? '' : ` (al ${to.slice(8)})`}`,
            notes: `Calculado automáticamente (${res.days} días)`,
            incomeAccountId,
          })
        );
        count += 1;
        total = round2(total + res.amount);
      }
      through = to;
    }
    acc.yieldConfig.accruedThrough = through;
  }
  return { count, total };
}

/**
 * Ajuste a saldo real: calcula la diferencia entre el saldo que dice la app real y el de Cuentas T
 * a una fecha. El ajuste ya incluye el rendimiento de los días no registrados.
 * No modifica el estado: devuelve el asiento propuesto (o null si no hay diferencia).
 */
export function buildRealBalanceAdjustment(state, accountId, realBalance, dateISO = getTodayISO()) {
  const acc = (state.accounts || []).find((a) => a.id === accountId);
  if (!isYieldAccount(acc)) throw new Error('La cuenta no tiene rendimiento configurado.');
  const real = round2(Number(realBalance));
  if (!Number.isFinite(real) || real < 0) throw new Error('Captura un saldo válido (0 o más).');
  if (!ISO_RE.test(String(dateISO || ''))) throw new Error('Elige la fecha del saldo.');
  const through = getAccruedThrough(acc, state.transactions);
  if (through && dateISO <= through) {
    throw new Error(`El rendimiento ya está registrado hasta el ${fmtDate(through)}. Elige una fecha posterior.`);
  }
  const ledgerBalance = round2(buildBalanceLookup(acc.id, state.transactions)(dateISO));
  const from = through ? addDaysISO(through, 1) : dateISO;
  const estimated = computeAccrual(acc, state.transactions, from, dateISO).amount;
  const diff = round2(real - ledgerBalance);
  const tx =
    Math.abs(diff) >= 0.01
      ? buildYieldTransaction(acc, diff, {
          from,
          to: dateISO,
          type: 'ajuste',
          concept: `${diff > 0 ? 'Rendimiento' : 'Ajuste'} ${providerName(acc)} (saldo real)`,
          notes: `Saldo real ${real.toFixed(2)} · la app estimaba ${round2(ledgerBalance + estimated).toFixed(2)}`,
          idSuffix: `_adj_${Date.now().toString(36)}`,
        })
      : null;
  return {
    accountId: acc.id,
    tx,
    ledgerBalance,
    estimated,
    real,
    diff,
    differenceVsEstimate: round2(real - ledgerBalance - estimated),
    from,
    to: dateISO,
  };
}

/** Aplica el ajuste devuelto por buildRealBalanceAdjustment. */
export function applyRealBalanceAdjustment(state, adjustment) {
  const acc = state.accounts.find((a) => a.id === adjustment.accountId);
  if (!acc) return;
  ensureYieldIncomeAccount(state.accounts);
  if (adjustment.tx) state.transactions.push(adjustment.tx);
  acc.yieldConfig.accruedThrough = adjustment.to;
}

/** Resumen de una cuenta con rendimiento para la pantalla. */
export function getYieldAccountSummary(account, transactions = [], todayISO = getTodayISO()) {
  const cfg = account.yieldConfig || {};
  const rates = normalizeRates(cfg.rates);
  const lookup = buildBalanceLookup(account.id, transactions);
  const ledgerBalance = round2(lookup(todayISO));
  const through = getAccruedThrough(account, transactions);
  const from = through ? addDaysISO(through, 1) : cfg.startDate || todayISO;
  // En curso: días aún no registrados, hasta HOY (se registran al cerrar el mes)
  const inProgress = cfg.paused
    ? { amount: 0, days: 0, from, to: todayISO }
    : computeAccrual(account, transactions, from, todayISO, lookup);
  const currentRate = getRateOn(rates, todayISO);
  const estimatedToday = round2(ledgerBalance + inProgress.amount);

  const history = (transactions || [])
    .filter((tx) => tx.yieldAccrual?.accountId === account.id)
    .map((tx) => {
      const out = getTransactionLines(tx).some((l) => l.accountId === account.id && l.side === 'credit');
      return {
        txId: tx.id,
        date: tx.date,
        from: tx.yieldAccrual.from,
        to: tx.yieldAccrual.to,
        type: tx.yieldAccrual.type,
        amount: round2((out ? -1 : 1) * (Number(tx.amount) || 0)),
      };
    })
    .sort((a, b) => b.date.localeCompare(a.date));

  const totalEarned = round2(history.reduce((s, h) => s + h.amount, 0));
  const thisYear = todayISO.slice(0, 4);
  const earnedThisYear = round2(
    history.filter((h) => h.date.startsWith(thisYear)).reduce((s, h) => s + h.amount, 0)
  );
  const yearlyAtToday = dailyInterestFor(estimatedToday, currentRate) * 365;

  return {
    account,
    rates,
    currentRate,
    effectiveRate: effectiveAnnualRate(estimatedToday, currentRate),
    ledgerBalance,
    inProgress,
    estimatedToday,
    accruedThrough: through,
    history,
    totalEarned,
    earnedThisYear,
    // Con el saldo de hoy y la tasa vigente
    monthlyEstimate: round2(yearlyAtToday / 12),
    annualEstimate: round2(yearlyAtToday),
    capExceeded: Boolean(currentRate?.capAmount && estimatedToday > currentRate.capAmount),
  };
}

function parseRateInput({ annualRate, capAmount, rateAbove }) {
  const rate = Number(annualRate);
  if (!Number.isFinite(rate) || rate < 0 || rate > 100) throw new Error('La tasa anual debe estar entre 0% y 100%.');
  const cap = Number(capAmount);
  const hasCap = Number.isFinite(cap) && cap > 0;
  const above = hasCap ? Number(rateAbove) || 0 : 0;
  if (above < 0 || above > 100) throw new Error('La tasa sobre el tope debe estar entre 0% y 100%.');
  return { annualRate: rate, capAmount: hasCap ? round2(cap) : null, rateAbove: above };
}

/**
 * Valida y arma un yieldConfig a partir del formulario.
 * Al editar se conserva el historial de tasas y solo cambia la tasa inicial; la fecha de inicio
 * solo se puede cambiar mientras no haya rendimiento registrado.
 */
export function buildYieldConfig({ provider, payout, startDate, annualRate, capAmount, rateAbove, existing = null, hasPosted = false }) {
  if (!ISO_RE.test(String(startDate || ''))) throw new Error('Elige la fecha desde la que rinde.');
  const rateEntry = { from: startDate, ...parseRateInput({ annualRate, capAmount, rateAbove }) };
  const cleanPayout = payout === 'mensual' ? 'mensual' : 'diario';
  if (existing) {
    const rates = normalizeRates(existing.rates);
    const keepStart = hasPosted ? existing.startDate || rates[0]?.from || startDate : startDate;
    const later = rates.slice(1).filter((r) => r.from > keepStart);
    return {
      ...existing,
      provider: String(provider || '').trim() || existing.provider || 'Otra',
      payout: cleanPayout,
      startDate: keepStart,
      rates: normalizeRates([{ ...rateEntry, from: keepStart }, ...later]),
    };
  }
  return {
    provider: String(provider || '').trim() || 'Otra',
    payout: cleanPayout,
    startDate,
    rates: [rateEntry],
  };
}

/** Agrega un cambio de tasa a partir de una fecha. No puede caer en días ya registrados. */
export function addRateChange(account, transactions, { from, annualRate, capAmount, rateAbove }) {
  if (!ISO_RE.test(String(from || ''))) throw new Error('Elige desde qué fecha aplica la nueva tasa.');
  const through = getAccruedThrough(account, transactions);
  if (through && from <= through) {
    throw new Error(`El rendimiento ya está registrado hasta el ${fmtDate(through)}. La nueva tasa debe empezar después.`);
  }
  const start = account.yieldConfig.startDate || normalizeRates(account.yieldConfig.rates)[0]?.from;
  if (start && from <= start) throw new Error('La nueva tasa debe empezar después de la fecha de inicio.');
  const entry = { from, ...parseRateInput({ annualRate, capAmount, rateAbove }) };
  const rates = normalizeRates(account.yieldConfig.rates).filter((r) => r.from !== from);
  rates.push(entry);
  account.yieldConfig.rates = normalizeRates(rates);
  return entry;
}

/** Quita un cambio de tasa (no el primero, ni uno ya usado en rendimientos registrados). */
export function removeRateChange(account, transactions, from) {
  const rates = normalizeRates(account.yieldConfig.rates);
  if (rates.length <= 1 || rates[0].from === from) throw new Error('No puedes quitar la tasa inicial; edítala.');
  const through = getAccruedThrough(account, transactions);
  if (through && from <= through) throw new Error('Esa tasa ya se usó en rendimientos registrados.');
  account.yieldConfig.rates = rates.filter((r) => r.from !== from);
}

/** ¿La cuenta ya tiene rendimientos registrados en Cuentas T? */
export function hasPostedYield(account, transactions = []) {
  return (transactions || []).some((tx) => tx.yieldAccrual?.accountId === account.id);
}
