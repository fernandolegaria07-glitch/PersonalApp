/**
 * Comparador de cuentas que rinden (paso 6).  node --test "tests/*.test.mjs"
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  annualYieldFor,
  optimalAllocation,
  buildMoves,
  compareYieldOptions,
  buildOffer,
  normalizeOffers,
  getIdleAccounts,
} from '../js/yield-compare.js';
import { DEFAULT_ACCOUNTS } from '../js/accounting.js';

const TODAY = '2026-12-12';
const mp = { id: 'mp', annualRate: 15, capAmount: 25000, rateAbove: 0 };
const didi = { id: 'didi', annualRate: 16, capAmount: 10000, rateAbove: 8 };
const nu = { id: 'nu', annualRate: 14, capAmount: null, rateAbove: 0 };

test('ganancia anual respeta el tope y la tasa de arriba', () => {
  assert.equal(annualYieldFor(mp, 30000), 3750); // 25,000 × 15%; lo demás 0%
  assert.equal(annualYieldFor(didi, 15000), 2000); // 10,000 × 16% + 5,000 × 8%
  assert.equal(annualYieldFor(nu, 50000), 7000);
  assert.equal(annualYieldFor(mp, 0), 0);
});

test('el mejor reparto llena primero la tasa más alta hasta su tope', () => {
  const { allocation, annual } = optimalAllocation([mp, didi, nu], 50000);
  // 16% DiDi (10k) → 15% MP (25k) → 14% Nu (15k)
  assert.deepEqual(allocation, { mp: 25000, didi: 10000, nu: 15000 });
  assert.equal(annual, 1600 + 3750 + 2100);
});

test('arriba de todos los topes usa la mejor tasa sobrante', () => {
  const { allocation } = optimalAllocation([mp, didi], 40000);
  // 16% DiDi 10k → 15% MP 25k → 8% DiDi arriba del tope 5k (mejor que 0% de MP)
  assert.deepEqual(allocation, { mp: 25000, didi: 15000 });
});

test('si arriba del tope pagara más (raro), no se promete de más', () => {
  const weird = { id: 'w', annualRate: 5, capAmount: 1000, rateAbove: 20 };
  assert.equal(annualYieldFor(weird, 2000), 100); // ambos tramos al 5%
});

test('con empate de tasa no sugiere mover dinero', () => {
  const a = { id: 'a', annualRate: 15 };
  const b = { id: 'b', annualRate: 15 };
  const current = { a: 1000, b: 9000 };
  const best = optimalAllocation([a, b], 10000, current);
  assert.deepEqual(buildMoves([a, b], current, best.allocation), []);
});

test('movimientos: saca de donde rinde menos y lleva a donde rinde más, con su ganancia', () => {
  const current = { mp: 30000, didi: 0, nu: 0 };
  const best = optimalAllocation([mp, didi, nu], 30000, current);
  assert.deepEqual(best.allocation, { mp: 20000, didi: 10000, nu: 0 });
  const moves = buildMoves([mp, didi, nu], current, best.allocation);
  assert.equal(moves.length, 1);
  assert.deepEqual([moves[0].fromId, moves[0].toId, moves[0].amount], ['mp', 'didi', 10000]);
  // Hoy 3,750; después 20,000×15% + 10,000×16% = 4,600
  assert.equal(moves[0].gainPerYear, 850);
});

function makeState() {
  const accounts = structuredClone(DEFAULT_ACCOUNTS);
  accounts.push(
    { id: 'acc_mp', code: '107', name: 'Mercado Pago', type: 'activo', icon: '💙', yieldConfig: { provider: 'Mercado Pago', payout: 'diario', startDate: TODAY, rates: [{ from: TODAY, annualRate: 15, capAmount: 25000, rateAbove: 0 }] } },
    { id: 'acc_didi', code: '108', name: 'DiDi', type: 'activo', icon: '🧡', yieldConfig: { provider: 'DiDi', payout: 'diario', startDate: TODAY, rates: [{ from: TODAY, annualRate: 16, capAmount: 10000, rateAbove: 8 }] } },
  );
  const tx = (id, acc, amount) => ({ id, date: '2026-12-01', concept: id, lines: [
    { accountId: acc, side: 'debit', amount },
    { accountId: 'acc_capital', side: 'credit', amount },
  ] });
  return {
    accounts,
    transactions: [tx('t1', 'acc_mp', 30000), tx('t2', 'acc_didi', 2000), tx('t3', 'acc_ahorro', 8000), tx('t4', 'acc_banco', 5000)],
  };
}

test('comparación con tus cuentas: hoy vs mejor reparto y qué mover', () => {
  const state = makeState();
  const r = compareYieldOptions({ ...state, todayISO: TODAY });
  assert.equal(r.isSimulation, false);
  assert.ok(r.currentTotal > 32000 && r.currentTotal < 32020, 'saldos + el rendimiento del día de hoy');
  // Mejor: DiDi 10k al 16% y el resto en MP al 15%
  assert.ok(r.gainPerYear > 800 && r.gainPerYear < 840, String(r.gainPerYear));
  assert.equal(r.moves.length, 1);
  assert.equal(r.moves[0].from.name, 'Mercado Pago');
  assert.equal(r.moves[0].to.name, 'DiDi');
  assert.ok(Math.abs(r.moves[0].amount - 8000) < 5, String(r.moves[0].amount));
  assert.equal(r.rows[0].name, 'DiDi', 'ordenadas por tasa');
  assert.equal(r.bestRate, Math.round((r.bestAnnual * 10000) / r.total) / 100);
});

test('una oferta (app que aún no tienes) aparece en el reparto y en los movimientos', () => {
  const state = makeState();
  const offers = [buildOffer({ name: 'Nu', provider: 'Nu', annualRate: 15.5 })];
  const r = compareYieldOptions({ ...state, offers, todayISO: TODAY });
  const nuRow = r.rows.find((x) => x.kind === 'oferta');
  assert.equal(nuRow.icon, '💜');
  assert.equal(nuRow.current, 0);
  // 16% DiDi 10k, luego 15.5% Nu con todo lo demás
  assert.equal(nuRow.suggested, Math.round((r.total - 10000) * 100) / 100);
  assert.ok(r.moves.some((m) => m.to.kind === 'oferta' && m.from.name === 'Mercado Pago'));
});

test('simulación con otro monto: muestra el reparto sin sugerir movimientos', () => {
  const state = makeState();
  const r = compareYieldOptions({ ...state, amount: 100000, todayISO: TODAY });
  assert.equal(r.isSimulation, true);
  assert.equal(r.total, 100000);
  assert.deepEqual(r.moves, []);
  assert.equal(r.currentAnnual, null);
  // DiDi 10k×16% + MP 25k×15% + DiDi arriba del tope 65k×8%
  assert.equal(r.bestAnnual, 1600 + 3750 + 5200);
});

test('dinero que no rinde: Ahorros sí, Banco y Efectivo no', () => {
  const state = makeState();
  const idle = getIdleAccounts(state.accounts, state.transactions, TODAY);
  assert.deepEqual(idle.map((x) => [x.account.id, x.balance]), [['acc_ahorro', 8000]]);
  const r = compareYieldOptions({ ...state, amount: 32000, todayISO: TODAY });
  assert.equal(r.idleTotal, 8000);
  // Con 32k ya repartidos (DiDi 10k, MP 22k): 3k más al 15% en MP y 5k al 8% en DiDi
  assert.equal(r.idleExtraAnnual, 450 + 400);
  assert.deepEqual(r.idleSplit.map((x) => [x.option.name, x.amount]), [['DiDi', 5000], ['Mercado Pago', 3000]]);
});

test('las ofertas se limpian al guardar y validan la tasa', () => {
  const clean = normalizeOffers([{ id: 'o1', name: '  Klar ', annualRate: 300, capAmount: '0', rateAbove: 9 }, { id: '', name: 'x' }, null]);
  assert.deepEqual(clean, [{ id: 'o1', name: 'Klar', icon: '🌱', annualRate: 100, capAmount: null, rateAbove: 0, notes: '' }]);
  assert.throws(() => buildOffer({ name: 'X', annualRate: '' }), /entre 0% y 100%/);
  assert.throws(() => buildOffer({ provider: 'Otra', annualRate: 10 }), /nombre/);
});

test('cuentas en pausa no entran al comparador', () => {
  const state = makeState();
  state.accounts.find((a) => a.id === 'acc_didi').yieldConfig.paused = true;
  const r = compareYieldOptions({ ...state, todayISO: TODAY });
  assert.deepEqual(r.rows.map((x) => x.name), ['Mercado Pago']);
});

test('las ofertas sobreviven al guardar y restaurar (sanitizeState)', async () => {
  const { sanitizeState, getInitialState } = await import('../js/storage.js');
  assert.deepEqual(getInitialState().yieldOffers, []);
  const restored = sanitizeState({ yieldOffers: [{ id: 'o1', name: 'Nu', icon: '💜', annualRate: 14 }, { bad: true }] });
  assert.deepEqual(restored.yieldOffers.map((o) => [o.id, o.name, o.annualRate]), [['o1', 'Nu', 14]]);
  assert.deepEqual(sanitizeState({}).yieldOffers, []);
});
