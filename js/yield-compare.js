/**
 * Comparador de cuentas que rinden (paso 6).
 *
 * Opciones = tus cuentas con rendimiento + ofertas que quieras comparar (apps que aún no usas).
 * Cada opción paga por tramos: hasta el tope gana `annualRate`; arriba del tope gana `rateAbove`.
 * El mejor reparto llena primero el tramo con la tasa más alta, luego el siguiente, etc.
 *
 * Las ganancias son aproximadas: tasa anual simple con la tasa vigente de hoy, sin ISR.
 */
import { round2, getTodayISO } from './accounting.js';
import {
  isYieldAccount,
  getYieldAccountSummary,
  buildBalanceLookup,
  normalizeRates,
  getRateOn,
  YIELD_PROVIDERS,
} from './yield-accounts.js';

/** Cuentas que nunca se cuentan como "dinero que no rinde" (gasto diario, inversiones, cobros). */
const NOT_IDLE = new Set(['acc_isr_favor', 'acc_efectivo', 'acc_banco', 'acc_inversiones', 'acc_gbm_cash', 'acc_por_cobrar']);

/**
 * Tramos de una opción, primero el de abajo del tope.
 * Si la tasa de arriba del tope fuera mayor que la normal (raro), se toma la normal para no prometer de más.
 */
export function buildTiers(option) {
  const rate = Math.max(0, Number(option.annualRate) || 0);
  const cap = Number(option.capAmount) > 0 ? Number(option.capAmount) : null;
  if (!cap) return [{ rate, size: Infinity }];
  const above = Math.min(rate, Math.max(0, Number(option.rateAbove) || 0));
  return [
    { rate, size: cap },
    { rate: above, size: Infinity },
  ];
}

/** Ganancia anual aproximada de tener `amount` en una opción. */
export function annualYieldFor(option, amount) {
  let left = Math.max(0, Number(amount) || 0);
  let total = 0;
  for (const t of buildTiers(option)) {
    const used = Math.min(left, t.size);
    total += (used * t.rate) / 100;
    left -= used;
    if (left <= 0) break;
  }
  return round2(total);
}

/** Tasa efectiva anual de tener `amount` en una opción. */
export function effectiveRateFor(option, amount) {
  return amount > 0 ? round2((annualYieldFor(option, amount) * 100) / amount) : Number(option.annualRate) || 0;
}

/**
 * Mejor reparto de `amount` entre las opciones (llenado por tasa, de mayor a menor).
 * Con empate de tasa prefiere la opción donde ya tienes dinero, para no sugerir movimientos inútiles.
 * Como el tramo de arriba nunca paga más que el de abajo (buildTiers), el orden siempre llena primero el de abajo.
 * @returns {{ allocation: Record<string, number>, annual: number }}
 */
export function optimalAllocation(options, amount, current = {}) {
  const pieces = [];
  for (const opt of options) {
    let have = Math.max(0, Number(current[opt.id]) || 0);
    buildTiers(opt).forEach((t, idx) => {
      const held = Math.min(have, t.size); // lo que ya tienes dentro de este tramo
      have -= held;
      pieces.push({ id: opt.id, idx, rate: t.rate, size: t.size, held, used: 0 });
    });
  }
  pieces.sort((a, b) => b.rate - a.rate || a.idx - b.idx);
  const allocation = Object.fromEntries(options.map((o) => [o.id, 0]));
  let left = Math.max(0, Number(amount) || 0);
  let annual = 0;
  const take = (p, max) => {
    const used = Math.min(left, max);
    if (used <= 0) return;
    p.used += used;
    allocation[p.id] += used;
    annual += (used * p.rate) / 100;
    left -= used;
  };
  // Por grupos de la misma tasa: primero respeta lo que ya tienes, luego llena lo que falte.
  for (let i = 0; i < pieces.length && left > 0.000001; ) {
    let j = i;
    while (j < pieces.length && pieces[j].rate === pieces[i].rate) j += 1;
    const group = pieces.slice(i, j);
    for (const p of group) take(p, p.held);
    for (const p of group) take(p, p.size - p.used);
    i = j;
  }
  for (const k of Object.keys(allocation)) allocation[k] = round2(allocation[k]);
  return { allocation, annual: round2(annual) };
}

/**
 * Movimientos para pasar del reparto actual al sugerido.
 * Saca primero de donde rinde menos y lleva primero a donde rinde más.
 */
export function buildMoves(options, current, target, minAmount = 1) {
  const byId = new Map(options.map((o) => [o.id, o]));
  const rateOf = (id) => Number(byId.get(id).annualRate) || 0;
  const sources = options
    .map((o) => ({ id: o.id, extra: round2((current[o.id] || 0) - (target[o.id] || 0)) }))
    .filter((s) => s.extra >= minAmount)
    .sort((a, b) => rateOf(a.id) - rateOf(b.id));
  const dests = options
    .map((o) => ({ id: o.id, need: round2((target[o.id] || 0) - (current[o.id] || 0)) }))
    .filter((d) => d.need >= minAmount)
    .sort((a, b) => rateOf(b.id) - rateOf(a.id));

  const moves = [];
  const running = { ...current };
  const totalAnnual = (alloc) => options.reduce((s, o) => s + annualYieldFor(o, alloc[o.id] || 0), 0);
  for (const d of dests) {
    for (const s of sources) {
      if (d.need < minAmount) break;
      if (s.extra < minAmount) continue;
      const amount = round2(Math.min(s.extra, d.need));
      const before = totalAnnual(running);
      running[s.id] = round2((running[s.id] || 0) - amount);
      running[d.id] = round2((running[d.id] || 0) + amount);
      moves.push({ fromId: s.id, toId: d.id, amount, gainPerYear: round2(totalAnnual(running) - before) });
      s.extra = round2(s.extra - amount);
      d.need = round2(d.need - amount);
    }
  }
  return moves;
}

/** Normaliza las ofertas guardadas por el usuario (apps que quiere comparar). */
export function normalizeOffers(raw) {
  return (Array.isArray(raw) ? raw : [])
    .map((o) => {
      const cap = Number(o?.capAmount);
      const hasCap = Number.isFinite(cap) && cap > 0;
      return {
        id: String(o?.id || ''),
        name: String(o?.name || '').trim().slice(0, 40),
        icon: String(o?.icon || '🌱').slice(0, 4),
        annualRate: Math.min(100, Math.max(0, Number(o?.annualRate) || 0)),
        capAmount: hasCap ? round2(cap) : null,
        rateAbove: hasCap ? Math.min(100, Math.max(0, Number(o?.rateAbove) || 0)) : 0,
        notes: String(o?.notes || '').slice(0, 120),
      };
    })
    .filter((o) => o.id && o.name);
}

/** Crea o valida una oferta desde el formulario. */
export function buildOffer({ id, name, provider, annualRate, capAmount, rateAbove, notes }) {
  const rate = Number(annualRate);
  if (String(annualRate ?? '').trim() === '' || !Number.isFinite(rate) || rate < 0 || rate > 100) {
    throw new Error('La tasa anual debe estar entre 0% y 100%.');
  }
  const above = Number(rateAbove) || 0;
  if (above < 0 || above > 100) throw new Error('La tasa sobre el tope debe estar entre 0% y 100%.');
  const cleanName = String(name || (provider !== 'Otra' ? provider : '') || '').trim();
  if (!cleanName) throw new Error('Ponle un nombre a la opción.');
  const icon = YIELD_PROVIDERS.find((p) => p.name === provider)?.icon || '🌱';
  const [offer] = normalizeOffers([
    { id: id || `offer_${Date.now().toString(36)}`, name: cleanName, icon, annualRate: rate, capAmount, rateAbove: above, notes },
  ]);
  return offer;
}

/** Cuentas líquidas que no rinden y no son de gasto diario (por ejemplo, "Ahorros"). */
export function getIdleAccounts(accounts = [], transactions = [], todayISO = getTodayISO()) {
  return accounts
    .filter((a) => a.type === 'activo' && !isYieldAccount(a) && !NOT_IDLE.has(a.id) && !/gbm|cobrar/i.test(a.name || ''))
    .map((a) => ({ account: a, balance: round2(buildBalanceLookup(a.id, transactions)(todayISO)) }))
    .filter((x) => x.balance >= 1);
}

/**
 * Comparación completa para la pantalla.
 * @param {object} p
 * @param {number|null} p.amount  Monto a repartir. null = lo que tienes hoy en cuentas que rinden.
 */
export function compareYieldOptions({ accounts = [], transactions = [], offers = [], amount = null, todayISO = getTodayISO() }) {
  const yieldAccounts = accounts.filter((a) => isYieldAccount(a) && !a.yieldConfig.paused);
  const options = [];
  const current = {};

  for (const acc of yieldAccounts) {
    const s = getYieldAccountSummary(acc, transactions, todayISO);
    const rate = getRateOn(normalizeRates(acc.yieldConfig.rates), todayISO);
    options.push({
      id: acc.id,
      kind: 'cuenta',
      name: acc.name,
      icon: acc.icon || '🌱',
      annualRate: rate?.annualRate || 0,
      capAmount: rate?.capAmount || null,
      rateAbove: rate?.rateAbove || 0,
    });
    current[acc.id] = Math.max(0, s.estimatedToday);
  }
  for (const o of normalizeOffers(offers)) {
    options.push({ ...o, kind: 'oferta' });
    current[o.id] = 0;
  }

  const currentTotal = round2(Object.values(current).reduce((s, v) => s + v, 0));
  const isSimulation = amount !== null && amount !== undefined && Math.abs(Number(amount) - currentTotal) >= 0.01;
  const total = isSimulation ? Math.max(0, round2(Number(amount) || 0)) : currentTotal;

  const currentAnnual = round2(options.reduce((s, o) => s + annualYieldFor(o, current[o.id]), 0));
  const best = optimalAllocation(options, total, isSimulation ? {} : current);
  const moves = isSimulation ? [] : buildMoves(options, current, best.allocation);

  // Dinero que no rinde: cuánto más ganarías si lo sumas al mejor reparto
  const idle = getIdleAccounts(accounts, transactions, todayISO);
  const idleTotal = round2(idle.reduce((s, x) => s + x.balance, 0));
  const withIdle = idleTotal > 0 && options.length > 0 ? optimalAllocation(options, total + idleTotal, best.allocation) : null;
  const idleExtraAnnual = withIdle ? round2(withIdle.annual - best.annual) : 0;
  // A dónde iría ese dinero (puede repartirse en varias opciones por los topes)
  const idleSplit = withIdle
    ? options
        .map((o) => ({ option: o, amount: round2((withIdle.allocation[o.id] || 0) - (best.allocation[o.id] || 0)) }))
        .filter((x) => x.amount >= 1)
        .sort((a, b) => b.amount - a.amount)
    : [];

  const rows = options
    .map((o) => ({
      ...o,
      current: round2(current[o.id] || 0),
      currentAnnual: annualYieldFor(o, current[o.id] || 0),
      effectiveRate: effectiveRateFor(o, current[o.id] || 0),
      suggested: round2(best.allocation[o.id] || 0),
      suggestedAnnual: annualYieldFor(o, best.allocation[o.id] || 0),
    }))
    .sort((a, b) => b.annualRate - a.annualRate || b.current - a.current);

  const optionById = Object.fromEntries(options.map((o) => [o.id, o]));
  return {
    options,
    rows,
    isSimulation,
    total,
    currentTotal,
    currentAnnual: isSimulation ? null : currentAnnual,
    bestAnnual: best.annual,
    gainPerYear: isSimulation ? null : round2(best.annual - currentAnnual),
    bestRate: total > 0 ? round2((best.annual * 100) / total) : 0,
    currentRate: !isSimulation && currentTotal > 0 ? round2((currentAnnual * 100) / currentTotal) : 0,
    moves: moves.map((m) => ({ ...m, from: optionById[m.fromId], to: optionById[m.toId] })),
    idle,
    idleTotal,
    idleExtraAnnual,
    idleSplit,
  };
}
