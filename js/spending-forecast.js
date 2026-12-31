/**
 * Predicción del gasto del mes (IA local, sin internet y gratis).
 *
 * Junta dos estimaciones y les da más peso conforme avanza el mes:
 *  1. Tu ritmo de este mes: lo gastado ÷ días transcurridos × días del mes.
 *     Al principio del mes es poco confiable (un gasto grande el día 2 lo dispara).
 *  2. Tu historial: suavizado exponencial de tus meses completos anteriores
 *     (nivel = α·mes + (1−α)·nivel anterior, con α = 0.5: los meses recientes pesan más).
 *  Pronóstico = w·ritmo + (1−w)·historial, con w = fracción del mes que ya pasó, y nunca menos de lo ya gastado.
 *
 * El rango (de–a) sale de qué tanto se equivocó el suavizado exponencial en tus meses pasados,
 * y se hace más angosto conforme avanza el mes. La "prueba con tus meses pasados" (backtest) simula
 * que estabas a día 15 de cada mes anterior y mide qué tan lejos quedó el pronóstico de lo real.
 *
 * Gasto = cargos menos abonos a cuentas 5xx (igual que el KPI "Gastos" del Resumen),
 * sin la póliza de cierre de periodo ni las pérdidas/comisiones de inversiones (no son gasto del día a día).
 */
import { getTransactionLines, round2 } from './accounting.js';

export const FORECAST_DEFAULTS = {
  alpha: 0.5,
  maxHistoryMonths: 12,
  minHistoryMonths: 2,
  minDaysPaceOnly: 5, // sin historial, esperar 5 días antes de proyectar solo con el ritmo
  backtestDay: 15,
};

/** Cuentas de gasto que no cuentan para el gasto del día a día. */
export const EXCLUDED_ACCOUNTS = new Set(['acc_perdida_inv', 'acc_impuestos_inv']);

export function daysInMonth(monthISO) {
  const [y, m] = monthISO.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

export function shiftMonth(monthISO, delta) {
  const [y, m] = monthISO.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return d.toISOString().slice(0, 7);
}

/** Movimientos de gasto por mes: Map(mes → [{ day, accountId, amount }]) (amount negativo = devolución). */
export function getExpenseEntriesByMonth(transactions, accounts) {
  const expenseIds = new Set((accounts || []).filter((a) => a.type === 'gastos' && !EXCLUDED_ACCOUNTS.has(a.id)).map((a) => a.id));
  const byMonth = new Map();
  for (const tx of transactions || []) {
    if (!tx || /^tx_close_/.test(String(tx.id || '')) || !/^\d{4}-\d{2}-\d{2}/.test(tx.date || '')) continue;
    const month = tx.date.slice(0, 7);
    const day = Number(tx.date.slice(8, 10));
    for (const l of getTransactionLines(tx)) {
      if (!expenseIds.has(l.accountId)) continue;
      const amount = l.side === 'debit' ? l.amount : -l.amount;
      if (!byMonth.has(month)) byMonth.set(month, []);
      byMonth.get(month).push({ day, accountId: l.accountId, amount });
    }
  }
  return byMonth;
}

const sum = (entries, filter = () => true) => round2(entries.filter(filter).reduce((s, e) => s + e.amount, 0));

/** Suavizado exponencial simple: { level, errors } (errors = error al predecir cada mes con los anteriores). */
export function exponentialSmoothing(values, alpha = FORECAST_DEFAULTS.alpha) {
  if (!values.length) return { level: 0, errors: [] };
  let level = values[0];
  const errors = [];
  for (let i = 1; i < values.length; i += 1) {
    errors.push(values[i] - level);
    level = alpha * values[i] + (1 - alpha) * level;
  }
  return { level, errors };
}

function median(values) {
  if (!values.length) return 0;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/**
 * Meses completos anteriores a `month` (del más viejo al más nuevo) con su total.
 * Empieza en tu primer mes con gastos; si ese primer mes empezó después del día 7, se salta (estaría incompleto).
 * Los meses sin gastos entre medias cuentan como $0.
 */
export function getMonthlyHistory(byMonth, month, maxMonths = FORECAST_DEFAULTS.maxHistoryMonths) {
  const months = [...byMonth.keys()].filter((m) => m < month).sort();
  if (!months.length) return [];
  let first = months[0];
  const firstDay = Math.min(...byMonth.get(first).map((e) => e.day));
  if (firstDay > 7) first = shiftMonth(first, 1);
  const out = [];
  for (let m = first; m < month; m = shiftMonth(m, 1)) {
    out.push({ month: m, total: sum(byMonth.get(m) || []) });
  }
  return out.slice(-maxMonths);
}

/** El corazón del modelo: pronóstico de un mes con lo gastado hasta el día `dayOfMonth`. */
export function forecastFromParts({ spentSoFar, dayOfMonth, totalDays, history }, options = {}) {
  const o = { ...FORECAST_DEFAULTS, ...options };
  const w = Math.min(1, Math.max(0, dayOfMonth / totalDays));
  const pace = dayOfMonth > 0 ? (spentSoFar / dayOfMonth) * totalDays : 0;
  const values = history.map((h) => h.total);

  if (values.length < o.minHistoryMonths) {
    if (dayOfMonth < o.minDaysPaceOnly) return null;
    const forecast = Math.max(spentSoFar, pace);
    const half = forecast * 0.35 * (1 - w);
    return {
      method: 'ritmo',
      forecast: round2(forecast),
      low: round2(Math.max(spentSoFar, forecast - half)),
      high: round2(forecast + half),
      pace: round2(pace),
      baseline: null,
      weightPace: 1,
    };
  }

  const { level, errors } = exponentialSmoothing(values, o.alpha);
  const forecast = Math.max(spentSoFar, w * pace + (1 - w) * level);
  const typicalError = errors.length >= 2 ? median(errors.map(Math.abs)) : level * 0.25;
  const half = Math.max(typicalError, forecast * 0.1) * (1 - w);
  return {
    method: 'mezcla',
    forecast: round2(forecast),
    low: round2(Math.max(spentSoFar, forecast - half)),
    high: round2(forecast + half),
    pace: round2(pace),
    baseline: round2(level),
    weightPace: round2(w),
  };
}

/**
 * Prueba con tus meses pasados: para cada mes con historial suficiente, pronostica con lo gastado
 * hasta el día `backtestDay` y compara con el total real. → { months, medianErrorPct } o null.
 */
export function backtestForecast(byMonth, history, options = {}) {
  const o = { ...FORECAST_DEFAULTS, ...options };
  const results = [];
  history.forEach((h, i) => {
    const prev = history.slice(0, i);
    if (prev.length < o.minHistoryMonths || h.total <= 0) return;
    const totalDays = daysInMonth(h.month);
    const day = Math.min(o.backtestDay, totalDays);
    const spentSoFar = sum(byMonth.get(h.month) || [], (e) => e.day <= day);
    const f = forecastFromParts({ spentSoFar, dayOfMonth: day, totalDays, history: prev }, o);
    if (!f) return;
    results.push({ month: h.month, forecast: f.forecast, actual: h.total, errorPct: Math.abs(f.forecast - h.total) / h.total });
  });
  if (!results.length) return null;
  return { months: results, medianErrorPct: round2(median(results.map((r) => r.errorPct)) * 100) };
}

/**
 * Pronóstico del mes de `today` para el Resumen.
 * → null si todavía no hay datos suficientes (o no hay ningún gasto que pronosticar), o
 *   { month, dayOfMonth, totalDays, spentSoFar, forecast, low, high, method, pace, baseline, weightPace,
 *     lastMonth, vsLastMonthPct, backtest, categories: [{ account, spentSoFar, forecast, budget, overBudget }] }
 */
export function forecastMonthSpending(transactions, accounts, { today, budgets = [], ...options } = {}) {
  const todayISO = today || new Date().toISOString().slice(0, 10);
  const month = todayISO.slice(0, 7);
  const dayOfMonth = Number(todayISO.slice(8, 10));
  const totalDays = daysInMonth(month);
  const byMonth = getExpenseEntriesByMonth(transactions, accounts);
  const current = (byMonth.get(month) || []).filter((e) => e.day <= dayOfMonth);
  const spentSoFar = sum(current);
  const history = getMonthlyHistory(byMonth, month, options.maxHistoryMonths);

  const total = forecastFromParts({ spentSoFar, dayOfMonth, totalDays, history }, options);
  if (!total || total.forecast <= 0) return null; // nada gastado y nada que esperar

  const lastMonth = history.length ? history[history.length - 1] : null;
  const vsLastMonthPct = lastMonth && lastMonth.total > 0
    ? Math.round(((total.forecast - lastMonth.total) / lastMonth.total) * 100)
    : null;

  // Por categoría, con el mismo modelo y su propio historial
  const accountMap = new Map((accounts || []).map((a) => [a.id, a]));
  const budgetMap = new Map((budgets || []).map((b) => [b.accountId, round2(Number(b.limit) || 0)]));
  // Categorías de este mes, de tu historial (la renta del día 28 aún no aparece el día 5) y con presupuesto
  const catIds = new Set([
    ...current.map((e) => e.accountId),
    ...history.flatMap((h) => (byMonth.get(h.month) || []).map((e) => e.accountId)),
    ...[...budgetMap.keys()].filter((id) => accountMap.has(id)),
  ]);
  const categories = [];
  for (const accountId of catIds) {
    if (EXCLUDED_ACCOUNTS.has(accountId) || accountMap.get(accountId)?.type !== 'gastos') continue;
    const only = (e) => e.accountId === accountId;
    const catHistory = history.map((h) => ({ month: h.month, total: sum(byMonth.get(h.month) || [], only) }));
    const catSpent = sum(current, only);
    const f = forecastFromParts({ spentSoFar: catSpent, dayOfMonth, totalDays, history: catHistory }, { ...options, minDaysPaceOnly: 0 });
    const forecast = f ? f.forecast : catSpent;
    const budget = budgetMap.get(accountId) || null;
    if (forecast <= 0 && !budget) continue;
    categories.push({
      account: accountMap.get(accountId),
      spentSoFar: catSpent,
      forecast,
      budget,
      overBudget: Boolean(budget && forecast > budget),
    });
  }
  categories.sort((a, b) => Number(b.overBudget) - Number(a.overBudget) || b.forecast - a.forecast);

  return {
    month,
    dayOfMonth,
    totalDays,
    spentSoFar,
    ...total,
    lastMonth,
    vsLastMonthPct,
    backtest: backtestForecast(byMonth, history, options),
    categories,
  };
}
