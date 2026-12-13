/**
 * Metas de ahorro (paso 7).
 *
 * Una meta: { id, name, icon, targetAmount, targetDate: 'YYYY-MM-DD' | null, accountId: string | null,
 *             manualSaved: number, createdAt, completedAt }
 * - Con cuenta ligada: el avance es el saldo de esa cuenta (si rinde, el saldo estimado de hoy).
 *   Si varias metas usan la misma cuenta, el saldo se reparte en orden de prioridad (el orden de la lista).
 * - Sin cuenta: el avance es lo que vas apartando a mano (manualSaved).
 * - "Cuánto apartar al mes" considera el rendimiento de la cuenta (si rinde).
 * - "¿Vas a tiempo?" usa tu ritmo real: lo que depositaste en esa cuenta los últimos 3 meses (sin contar rendimientos).
 */
import { round2, getTodayISO, addDaysISO, parseLocalDate, getTransactionLines } from './accounting.js';
import {
  isYieldAccount,
  getYieldAccountSummary,
  buildBalanceLookup,
  normalizeRates,
  getRateOn,
  effectiveAnnualRate,
} from './yield-accounts.js';

const ISO_RE = /^\d{4}-\d{2}-\d{2}$/;
const PACE_DAYS = 90;
const MAX_MONTHS = 600; // 50 años: más allá decimos "a este ritmo no llegas"

export const GOAL_ICONS = ['🏍️', '🚗', '✈️', '🏠', '💻', '📱', '🎓', '💍', '🎁', '🛟', '🏖️', '🎯'];

/* ---------- normalización ---------- */
export function normalizeGoals(raw) {
  return (Array.isArray(raw) ? raw : [])
    .map((g) => ({
      id: String(g?.id || ''),
      name: String(g?.name || '').trim().slice(0, 40),
      icon: String(g?.icon || '🎯').slice(0, 4),
      targetAmount: round2(Math.max(0, Number(g?.targetAmount) || 0)),
      targetDate: ISO_RE.test(String(g?.targetDate || '')) ? g.targetDate : null,
      accountId: g?.accountId ? String(g.accountId) : null,
      manualSaved: round2(Math.max(0, Number(g?.manualSaved) || 0)),
      createdAt: Number(g?.createdAt) || 0,
      completedAt: Number(g?.completedAt) || null,
    }))
    .filter((g) => g.id && g.name && g.targetAmount > 0);
}

export function buildGoal({ id, name, icon, targetAmount, targetDate, accountId, manualSaved, createdAt }, todayISO = getTodayISO()) {
  const cleanName = String(name || '').trim();
  if (!cleanName) throw new Error('Ponle nombre a tu meta.');
  const target = Number(targetAmount);
  if (!Number.isFinite(target) || target <= 0) throw new Error('El monto de la meta debe ser mayor a $0.');
  const date = String(targetDate || '').trim();
  if (date && !ISO_RE.test(date)) throw new Error('Revisa la fecha límite.');
  if (date && date <= todayISO) throw new Error('La fecha límite debe ser después de hoy.');
  const [goal] = normalizeGoals([
    {
      id: id || `goal_${Date.now().toString(36)}`,
      name: cleanName,
      icon,
      targetAmount: target,
      targetDate: date || null,
      accountId: accountId || null,
      manualSaved: accountId ? 0 : manualSaved,
      createdAt: createdAt || Date.now(),
    },
  ]);
  return goal;
}

/* ---------- cálculos ---------- */

/** Meses (con fracción) entre dos fechas. */
export function monthsBetween(fromISO, toISO) {
  const a = parseLocalDate(fromISO);
  const b = parseLocalDate(toISO);
  const whole = (b.getFullYear() - a.getFullYear()) * 12 + (b.getMonth() - a.getMonth());
  return Math.max(0, whole + (b.getDate() - a.getDate()) / 30.4375);
}

export function addMonthsISO(iso, months) {
  return addDaysISO(iso, Math.round(months * 30.4375));
}

/**
 * Aportación mensual necesaria para llegar a `target` en `months`, empezando con `current`,
 * con una tasa anual `annualRate` (interés compuesto mensual).
 */
export function requiredMonthly(current, target, months, annualRate = 0) {
  const missing = target - current;
  if (missing <= 0) return 0;
  if (!(months >= 1)) return round2(missing); // menos de un mes: todo lo que falta
  const i = Math.max(0, annualRate) / 100 / 12;
  if (i === 0) return round2(missing / months);
  const growth = Math.pow(1 + i, months);
  const fromCurrent = current * growth;
  if (fromCurrent >= target) return 0;
  return round2(((target - fromCurrent) * i) / (growth - 1));
}

/** Meses para llegar a `target` aportando `monthly` al mes (null si no llegas en 50 años). */
export function monthsToReach(current, target, monthly, annualRate = 0) {
  if (current >= target) return 0;
  const i = Math.max(0, annualRate) / 100 / 12;
  if (monthly <= 0 && (i === 0 || current <= 0)) return null;
  let bal = current;
  for (let m = 1; m <= MAX_MONTHS; m += 1) {
    const prev = bal;
    bal = bal * (1 + i) + monthly;
    if (bal >= target) return round2(m - 1 + (target - prev) / (bal - prev));
  }
  return null;
}

/** Depósitos netos promedio por mes en una cuenta (últimos 90 días, sin rendimientos ni saldos iniciales). */
export function getMonthlyPace(accountId, transactions = [], todayISO = getTodayISO()) {
  const from = addDaysISO(todayISO, -PACE_DAYS);
  let net = 0;
  for (const tx of transactions) {
    // Ni rendimientos, ni retenciones de ISR, ni el dinero que ya tenías (saldo inicial) cuentan como "ritmo"
    if (tx.yieldAccrual || tx.isrRetention || tx.kind === 'saldo_inicial') continue;
    const d = String(tx.date || '');
    if (d <= from || d > todayISO) continue;
    for (const l of getTransactionLines(tx)) {
      if (l.accountId === accountId) net += l.side === 'debit' ? l.amount : -l.amount;
    }
  }
  return round2((net / PACE_DAYS) * 30.4375);
}

function accountBalanceToday(account, transactions, todayISO) {
  if (isYieldAccount(account)) return getYieldAccountSummary(account, transactions, todayISO).estimatedToday;
  return round2(buildBalanceLookup(account.id, transactions)(todayISO));
}

function accountAnnualRate(account, balance, todayISO) {
  if (!isYieldAccount(account) || account.yieldConfig.paused) return 0;
  const rate = getRateOn(normalizeRates(account.yieldConfig.rates), todayISO);
  return effectiveAnnualRate(Math.max(balance, 1), rate);
}

/** Estado de todas las metas, en orden de prioridad. */
export function computeGoalsStatus(goals = [], accounts = [], transactions = [], todayISO = getTodayISO()) {
  const list = normalizeGoals(goals);
  const accById = new Map(accounts.map((a) => [a.id, a]));
  const remainingByAccount = new Map(); // saldo de la cuenta que no tomaron las metas anteriores
  const goalsPerAccount = new Map();
  for (const g of list) if (g.accountId) goalsPerAccount.set(g.accountId, (goalsPerAccount.get(g.accountId) || 0) + 1);

  return list.map((g) => {
    const account = g.accountId ? accById.get(g.accountId) || null : null;
    let saved;
    let annualRate = 0;
    let pace = null;
    if (account) {
      if (!remainingByAccount.has(account.id)) {
        remainingByAccount.set(account.id, Math.max(0, accountBalanceToday(account, transactions, todayISO)));
      }
      const available = remainingByAccount.get(account.id);
      saved = round2(Math.min(available, g.targetAmount));
      remainingByAccount.set(account.id, round2(available - saved));
      annualRate = accountAnnualRate(account, available, todayISO);
      pace = getMonthlyPace(account.id, transactions, todayISO);
    } else {
      saved = round2(Math.min(g.manualSaved, g.targetAmount));
    }

    const missing = round2(Math.max(0, g.targetAmount - saved));
    const pct = Math.min(100, Math.floor((saved / g.targetAmount) * 1000) / 10);
    const done = missing < 0.01;
    const monthsLeft = g.targetDate ? round2(monthsBetween(todayISO, g.targetDate)) : null;
    const overdue = Boolean(g.targetDate && g.targetDate < todayISO && !done);
    const monthlyNeeded = done || !g.targetDate ? (done ? 0 : null) : requiredMonthly(saved, g.targetAmount, monthsLeft, annualRate);

    // A tu ritmo real (solo metas con cuenta): cuándo llegarías
    let paceMonths = null;
    let paceDate = null;
    let onTrack = null;
    if (!done && account) {
      paceMonths = monthsToReach(saved, g.targetAmount, Math.max(0, pace), annualRate);
      paceDate = paceMonths === null ? null : addMonthsISO(todayISO, paceMonths);
      if (g.targetDate) onTrack = paceDate !== null && paceDate <= g.targetDate;
    }

    return {
      ...g,
      account,
      sharedAccount: Boolean(account && goalsPerAccount.get(account.id) > 1),
      saved,
      missing,
      pct,
      done,
      overdue,
      annualRate,
      monthsLeft,
      monthlyNeeded,
      pace,
      paceMonths,
      paceDate,
      onTrack,
      // Lo que tu dinero gana solo hasta la fecha límite (si la cuenta rinde)
      yieldUntilDate:
        !done && annualRate > 0 && monthsLeft
          ? round2(saved * (Math.pow(1 + annualRate / 100 / 12, monthsLeft) - 1))
          : 0,
    };
  });
}

/** Cambia la prioridad de una meta (sube o baja una posición). */
export function moveGoal(goals, id, delta) {
  const list = [...goals];
  const i = list.findIndex((g) => g.id === id);
  const j = i + delta;
  if (i < 0 || j < 0 || j >= list.length) return list;
  [list[i], list[j]] = [list[j], list[i]];
  return list;
}
