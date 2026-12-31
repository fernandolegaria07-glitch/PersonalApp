/**
 * Detección de gastos raros (IA local, sin internet y gratis).
 *
 * Revisa tus gastos recientes y avisa de tres cosas:
 *  1. "alto"      Un gasto mucho más alto de lo normal en su categoría.
 *                 Usa el z-score robusto: z = 0.6745 · (monto − mediana) / MAD,
 *                 donde MAD es la mediana de las distancias a la mediana. A diferencia del promedio y la
 *                 desviación estándar, un solo gasto enorme no "contamina" lo que se considera normal.
 *                 Se marca si z > 3.5 (umbral clásico de Iglewicz y Hoaglin) y además es al menos el doble
 *                 de tu gasto típico.
 *  2. "duplicado" El mismo monto, en la misma categoría y con el mismo concepto, en 3 días o menos:
 *                 puede ser un cobro doble o un asiento capturado dos veces.
 *  3. "nuevo"     Un concepto que nunca habías usado y que además es caro comparado con tus gastos
 *                 (más que el 75% de ellos).
 *
 * Cada gasto se compara solo con los gastos ANTERIORES a él, como pasaría en la vida real.
 * Si marcas un aviso como "Está bien", se guarda en el propio gasto (anomalyDismissed) y ya no aparece.
 */
import { tokenize } from './expense-classifier.js';

export const ANOMALY_DEFAULTS = {
  lookbackDays: 30, // solo se revisan los gastos de los últimos 30 días
  minHistory: 5, // gastos previos en la categoría para saber qué es "normal"
  zThreshold: 3.5,
  minRatio: 2, // al menos el doble del gasto típico
  minExtra: 100, // y al menos $100 por encima (no avisar de $10 → $25)
  duplicateDays: 3,
  newMinHistory: 10, // gastos previos en total para saber si un concepto es nuevo
  newPercentile: 0.75,
  newMinAmount: 200,
};

export const ANOMALY_LABELS = {
  alto: { icon: '📈', title: 'Más alto de lo normal' },
  duplicado: { icon: '👯', title: 'Posible cobro doble' },
  nuevo: { icon: '🆕', title: 'Concepto nuevo y caro' },
};

export function median(values) {
  if (!values.length) return 0;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/** Mediana de las distancias absolutas a la mediana. */
export function medianAbsoluteDeviation(values, med = median(values)) {
  return median(values.map((v) => Math.abs(v - med)));
}

/** Percentil p (0–1) con interpolación lineal. */
export function percentile(values, p) {
  if (!values.length) return 0;
  const s = [...values].sort((a, b) => a - b);
  const pos = (s.length - 1) * p;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return s[lo] + (s[hi] - s[lo]) * (pos - lo);
}

/** z-score robusto; Infinity si todos tus gastos previos eran iguales y este es distinto. */
export function robustZScore(value, values) {
  const med = median(values);
  const mad = medianAbsoluteDeviation(values, med);
  if (mad === 0) return value === med ? 0 : (value > med ? Infinity : -Infinity);
  return (0.6745 * (value - med)) / mad;
}

const isoToUTC = (iso) => Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10)));

function daysBetween(a, b) {
  return Math.round(Math.abs(isoToUTC(a) - isoToUTC(b)) / 86400000);
}

function shiftDays(iso, delta) {
  return new Date(isoToUTC(iso) + delta * 86400000).toISOString().slice(0, 10);
}

const conceptKey = (text) => tokenize(text).sort().join(' ');

/** Gastos simples (un cargo a una cuenta 5xx), ordenados del más viejo al más nuevo. */
export function getExpenseRows(transactions, accounts) {
  const expenseAccounts = new Map((accounts || []).filter((a) => a.type === 'gastos').map((a) => [a.id, a]));
  const rows = [];
  for (const tx of transactions || []) {
    if (!tx || tx.kind !== 'gasto') continue;
    if (Array.isArray(tx.lines) && tx.lines.length > 2) continue;
    const accountId = tx.primaryAccountId || tx.debitAccountId;
    const amount = Number(tx.amount) || 0;
    if (!expenseAccounts.has(accountId) || amount <= 0 || !/^\d{4}-\d{2}-\d{2}/.test(tx.date || '')) continue;
    rows.push({
      tx,
      id: tx.id,
      date: tx.date.slice(0, 10),
      amount,
      accountId,
      account: expenseAccounts.get(accountId),
      concept: String(tx.concept || ''),
      key: conceptKey(tx.concept),
      words: tokenize(tx.concept),
    });
  }
  rows.sort((a, b) => a.date.localeCompare(b.date) || (a.tx.createdAt || 0) - (b.tx.createdAt || 0));
  return rows;
}

const money = (n) => `$${Number(n).toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/**
 * Gastos raros recientes, del más nuevo al más viejo:
 * [{ txId, tx, date, amount, concept, account, flags: [{ type, severity: 'alta'|'media', reason }] }]
 */
export function detectExpenseAnomalies(transactions, accounts, options = {}) {
  const o = { ...ANOMALY_DEFAULTS, ...options };
  const today = o.today || new Date().toISOString().slice(0, 10);
  const from = shiftDays(today, -o.lookbackDays);
  const rows = getExpenseRows(transactions, accounts);
  const results = [];

  rows.forEach((row, i) => {
    if (row.date < from || row.date > today) return;
    const prior = rows.slice(0, i);
    const dismissed = new Set(Array.isArray(row.tx.anomalyDismissed) ? row.tx.anomalyDismissed : []);
    const flags = [];

    // 1. Más alto de lo normal en su categoría
    const sameCat = prior.filter((r) => r.accountId === row.accountId).map((r) => r.amount);
    if (!dismissed.has('alto') && sameCat.length >= o.minHistory) {
      const typical = median(sameCat);
      const z = robustZScore(row.amount, sameCat);
      if (z > o.zThreshold && row.amount >= typical * o.minRatio && row.amount - typical >= o.minExtra) {
        const times = row.amount / typical;
        flags.push({
          type: 'alto',
          severity: times >= 5 ? 'alta' : 'media',
          reason: `Gastaste ${money(row.amount)} en ${row.account.name}; lo normal para ti es ${money(typical)} (${times.toFixed(1)}× más).`,
        });
      }
    }

    // 2. Posible duplicado: mismo monto, categoría y concepto en pocos días (se marca el segundo)
    if (!dismissed.has('duplicado')) {
      const twin = [...prior].reverse().find((r) =>
        r.accountId === row.accountId
        && Math.abs(r.amount - row.amount) < 0.01
        && r.key === row.key
        && daysBetween(r.date, row.date) <= o.duplicateDays);
      if (twin) {
        const when = twin.date === row.date ? 'el mismo día' : `el ${twin.date}`;
        flags.push({
          type: 'duplicado',
          severity: 'alta',
          reason: `Mismo monto (${money(row.amount)}) y concepto que «${twin.concept || 'sin concepto'}» ${when}. ¿Se cobró dos veces?`,
          twinId: twin.id,
        });
      }
    }

    // 3. Concepto nunca visto y caro comparado con tus gastos
    if (!dismissed.has('nuevo') && prior.length >= o.newMinHistory && row.words.length) {
      const seen = new Set(prior.flatMap((r) => r.words));
      const isNew = row.words.every((w) => !seen.has(w));
      const p = percentile(prior.map((r) => r.amount), o.newPercentile);
      if (isNew && row.amount > p && row.amount >= o.newMinAmount) {
        flags.push({
          type: 'nuevo',
          severity: 'media',
          reason: `Primera vez que registras «${row.concept}», y ${money(row.amount)} es más que el ${Math.round(o.newPercentile * 100)}% de tus gastos.`,
        });
      }
    }

    if (flags.length) {
      results.push({
        txId: row.id,
        tx: row.tx,
        date: row.date,
        amount: row.amount,
        concept: row.concept,
        account: row.account,
        flags,
      });
    }
  });

  return results.reverse();
}

/** Marca como revisados los avisos de un gasto (devuelve la transacción nueva, no modifica la original). */
export function dismissAnomaly(tx, types) {
  const prev = Array.isArray(tx.anomalyDismissed) ? tx.anomalyDismissed : [];
  return { ...tx, anomalyDismissed: [...new Set([...prev, ...types])] };
}
