/**
 * ISR de rendimientos (paso 9). Estimación para personas físicas en México.
 *
 * - Retención: el banco/app retiene cada año un % del CAPITAL (no de lo que ganas), según la Ley de Ingresos
 *   de la Federación: 0.50% en 2025, 0.90% en 2026, 0.68% en 2027.
 * - Exención (art. 93, fr. XX LISR): son exentos los intereses de cuentas de ahorro y SOFIPOs cuando el saldo
 *   promedio diario no pasa de 5 UMA anuales; si pasa, solo es exento lo proporcional a esas 5 UMA.
 * - Interés real = interés ganado − ajuste por inflación (saldo promedio × inflación del año). Solo el real paga ISR.
 * - Si tus intereses reales del año pasan de $100,000 debes declararlos en tu declaración anual; la retención
 *   se resta (acredita) de lo que te toque pagar, y si te retuvieron de más es saldo a favor.
 *
 * Es una ESTIMACIÓN: la cifra oficial está en la constancia de retenciones que te da cada institución.
 */
import { round2, getTodayISO, addDaysISO, getNextAccountCode, getFullHistoryTransactions } from './accounting.js';
import { isYieldAccount, getYieldAccountSummary, buildBalanceLookup } from './yield-accounts.js';

/** % anual sobre el capital (Ley de Ingresos de la Federación de cada año). */
export const ISR_RETENTION_RATES = { 2025: 0.5, 2026: 0.9, 2027: 0.68 };
/** UMA anual publicada por el INEGI (vigente desde febrero de cada año). */
export const UMA_ANNUAL = { 2025: 41273.52, 2026: 42794.64 };
/** Inflación anual (INPC). 2026 es la anual a noviembre; edítala cuando salga la de diciembre. */
export const DEFAULT_INFLATION = { 2025: 3.69, 2026: 3.88 };
export const EXEMPT_UMAS = 5;
export const DECLARE_LIMIT = 100000;
/** Tasas marginales de la tarifa anual de ISR (art. 152 LISR), para estimar lo que pagarías. */
export const MARGINAL_RATES = [1.92, 6.4, 10.88, 16, 17.92, 21.36, 23.52, 30, 32, 34, 35];

export const TAX_MODES = {
  excedente: {
    label: 'Retiene solo lo que pase de 5 UMA',
    hint: 'Lo típico en SOFIPOs y cuentas de ahorro. Cuenta para la exención.',
  },
  total: {
    label: 'Retiene sobre todo el saldo',
    hint: 'CETES, pagarés, plazo fijo y algunos fondos. Sin exención.',
  },
  ninguna: {
    label: 'No me retiene',
    hint: 'Igual debes considerar el interés en tu declaración.',
  },
};

export const ISR_ASSET_ACCOUNT = {
  id: 'acc_isr_favor',
  name: 'ISR retenido (a favor)',
  type: 'activo',
  icon: '🧾',
  builtin: true,
};

function lastKnown(table, year) {
  const years = Object.keys(table).map(Number).sort((a, b) => a - b);
  if (table[year] !== undefined) return { value: table[year], estimated: false };
  const prev = years.filter((y) => y <= year).pop() ?? years[0];
  return { value: table[prev], estimated: true, fromYear: prev };
}

export function getRetentionRate(year) {
  return lastKnown(ISR_RETENTION_RATES, Number(year));
}
export function getUmaAnnual(year) {
  return lastKnown(UMA_ANNUAL, Number(year));
}

export function defaultTaxMode(provider) {
  return /cetes/i.test(String(provider || '')) ? 'total' : 'excedente';
}
export function getTaxMode(account) {
  const m = account?.yieldConfig?.taxMode;
  return TAX_MODES[m] ? m : defaultTaxMode(account?.yieldConfig?.provider);
}

export function normalizeYieldTax(raw) {
  const inflation = {};
  for (const [y, v] of Object.entries(raw?.inflation || {})) {
    const n = Number(v);
    if (/^\d{4}$/.test(y) && v !== null && v !== '' && Number.isFinite(n) && n > -50 && n < 100) inflation[y] = round2(n);
  }
  const mr = Number(raw?.marginalRate);
  return { inflation, marginalRate: raw?.marginalRate != null && MARGINAL_RATES.includes(mr) ? mr : null };
}

export function getInflation(yieldTax, year) {
  const own = yieldTax?.inflation?.[String(year)];
  if (own !== undefined) return { value: own, custom: true, estimated: false };
  return { ...lastKnown(DEFAULT_INFLATION, Number(year)), custom: false };
}

/** Años con cuentas que rinden (del actual hacia atrás). */
export function getTaxYears(accounts = [], todayISO = getTodayISO()) {
  const current = Number(todayISO.slice(0, 4));
  const starts = accounts.filter(isYieldAccount).map((a) => Number(String(a.yieldConfig.startDate || todayISO).slice(0, 4)));
  const first = Math.min(current, ...starts);
  const out = [];
  for (let y = current; y >= first; y -= 1) out.push(y);
  return out;
}

/**
 * Estimación de ISR de un año para todas las cuentas que rinden.
 * Para el año en curso se calcula hasta hoy (incluye lo que va del mes sin registrar).
 */
export function computeYieldTax(state, year, todayISO = getTodayISO()) {
  const y = Number(year);
  const yearStart = `${y}-01-01`;
  const yearEnd = `${y}-12-31`;
  if (todayISO < yearStart) return null;
  const accounts = (state.accounts || []).filter(isYieldAccount);
  // Todo el año, también lo archivado en cierres de periodo (antes daba $0 después de un cierre)
  const transactions = getFullHistoryTransactions(state);
  const retention = getRetentionRate(y);
  const uma = getUmaAnnual(y);
  const inflation = getInflation(state.yieldTax, y);
  const exemptLimit = round2(uma.value * EXEMPT_UMAS);
  const periodEnd = todayISO < yearEnd ? todayISO : yearEnd;
  const isCurrent = todayISO <= yearEnd;

  const poolDaily = new Map(); // día -> suma de saldos de las cuentas que cuentan para la exención
  const rows = accounts.map((account) => {
    const mode = getTaxMode(account);
    const lookup = buildBalanceLookup(account.id, transactions);
    const startISO = account.yieldConfig.startDate > yearStart ? account.yieldConfig.startDate : yearStart;
    let balanceDays = 0;
    let daysHeld = 0;
    let retained = 0;
    for (let d = startISO; d <= periodEnd; d = addDaysISO(d, 1)) {
      const bal = Math.max(0, lookup(d));
      if (bal <= 0) continue;
      daysHeld += 1;
      balanceDays += bal;
      const base = mode === 'total' ? bal : mode === 'excedente' ? Math.max(0, bal - exemptLimit) : 0;
      retained += (base * retention.value) / 100 / 365;
      if (mode === 'excedente') poolDaily.set(d, (poolDaily.get(d) || 0) + bal);
    }
    const summary = getYieldAccountSummary(account, transactions, todayISO);
    const posted = summary.history.filter((h) => h.date >= yearStart && h.date <= yearEnd).reduce((s, h) => s + h.amount, 0);
    const nominal = round2(posted + (isCurrent ? summary.inProgress.amount : 0));
    const inflationAdj = round2((balanceDays * inflation.value) / 100 / 365);
    return {
      account,
      mode,
      avgBalance: daysHeld ? round2(balanceDays / daysHeld) : 0,
      daysHeld,
      nominal,
      inflationAdj,
      real: round2(nominal - inflationAdj),
      retained: round2(retained),
    };
  });

  // Exención: si el saldo promedio de las cuentas "excedente" pasa de 5 UMA, solo es exento lo proporcional
  const poolDays = [...poolDaily.values()];
  const poolAvg = poolDays.length ? round2(poolDays.reduce((s, v) => s + v, 0) / poolDays.length) : 0;
  const exemptFraction = poolAvg <= exemptLimit ? 1 : exemptLimit / poolAvg;
  const poolReal = rows.filter((r) => r.mode === 'excedente').reduce((s, r) => s + Math.max(0, r.real), 0);
  const exempt = round2(poolReal * exemptFraction);

  const nominal = round2(rows.reduce((s, r) => s + r.nominal, 0));
  const inflationAdj = round2(rows.reduce((s, r) => s + r.inflationAdj, 0));
  const real = round2(rows.reduce((s, r) => s + r.real, 0));
  const retained = round2(rows.reduce((s, r) => s + r.retained, 0));
  const taxable = round2(Math.max(0, real - exempt));
  const mustDeclare = real > DECLARE_LIMIT;

  const marginalRate = state.yieldTax?.marginalRate ?? null;
  const isrOnInterest = marginalRate === null ? null : round2((taxable * marginalRate) / 100);
  // > 0: pagarías en la anual; < 0: saldo a favor (te retuvieron de más)
  const balanceDue = isrOnInterest === null ? null : round2(isrOnInterest - retained);

  return {
    year: y,
    isCurrent,
    periodEnd,
    retentionRate: retention,
    uma,
    exemptLimit,
    inflation,
    rows,
    poolAvg,
    exemptFraction,
    nominal,
    inflationAdj,
    real,
    exempt,
    taxable,
    retained,
    mustDeclare,
    marginalRate,
    isrOnInterest,
    balanceDue,
    // Te conviene declarar aunque no sea obligatorio si te retuvieron más de lo que te toca pagar
    refundLikely: !mustDeclare && retained >= 1 && (balanceDue !== null ? balanceDue < 0 : taxable === 0),
  };
}

/* ---------- registrar la retención en Cuentas T ---------- */

export function ensureIsrAssetAccount(accounts) {
  const found = accounts.find((a) => a.id === ISR_ASSET_ACCOUNT.id);
  if (found) return found;
  const acc = { ...ISR_ASSET_ACCOUNT, code: getNextAccountCode(accounts, 'activo') };
  accounts.push(acc);
  return acc;
}

/**
 * La retención sale de tu cuenta y queda como ISR a tu favor (lo acreditas en la anual):
 * Debe "ISR retenido (a favor)" / Haber cuenta que rinde. No es un gasto.
 */
export function buildRetentionTransaction(state, accountId, amount, dateISO = getTodayISO()) {
  const value = round2(Number(amount));
  if (!Number.isFinite(value) || value <= 0) throw new Error('El monto retenido debe ser mayor a $0.');
  const account = state.accounts.find((a) => a.id === accountId);
  if (!isYieldAccount(account)) throw new Error('Elige una cuenta que rinde.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dateISO))) throw new Error('Revisa la fecha.');
  const balance = buildBalanceLookup(accountId, getFullHistoryTransactions(state))(dateISO);
  if (value > round2(balance + 0.001)) {
    throw new Error(`La retención no puede ser mayor al saldo de ${account.name} ese día.`);
  }
  const isrAcc = ensureIsrAssetAccount(state.accounts);
  return {
    id: `tx_isr_${Date.now()}`,
    kind: 'transferencia',
    date: dateISO,
    amount: value,
    concept: `ISR retenido · ${account.name}`,
    primaryAccountId: accountId,
    secondaryAccountId: isrAcc.id,
    debitAccountId: isrAcc.id,
    creditAccountId: accountId,
    lines: [
      { accountId: isrAcc.id, side: 'debit', amount: value },
      { accountId, side: 'credit', amount: value },
    ],
    isrRetention: { accountId, year: Number(dateISO.slice(0, 4)) },
    reviewStatus: 'pending',
    notes: 'Retención de ISR sobre intereses (acreditable en la declaración anual)',
    createdAt: Date.now(),
  };
}

/** ISR ya registrado como retenido en un año, por cuenta. */
export function getRecordedRetentions(transactions = [], year) {
  const out = new Map();
  for (const tx of transactions) {
    if (!tx.isrRetention || Number(tx.isrRetention.year) !== Number(year)) continue;
    out.set(tx.isrRetention.accountId, round2((out.get(tx.isrRetention.accountId) || 0) + (Number(tx.amount) || 0)));
  }
  return out;
}
