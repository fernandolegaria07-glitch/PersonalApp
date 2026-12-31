/**
 * Detección de gastos raros.  node --test "tests/*.test.mjs"
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  median,
  medianAbsoluteDeviation,
  percentile,
  robustZScore,
  getExpenseRows,
  detectExpenseAnomalies,
  dismissAnomaly,
} from '../js/expense-anomalies.js';
import { DEFAULT_ACCOUNTS } from '../js/accounting.js';

const TODAY = '2026-12-30';
let seq = 0;
const gasto = (date, concept, amount, accountId = 'acc_comida', extra = {}) => ({
  id: `tx_${seq += 1}`,
  kind: 'gasto',
  date,
  concept,
  amount,
  primaryAccountId: accountId,
  debitAccountId: accountId,
  creditAccountId: 'acc_banco',
  createdAt: seq,
  ...extra,
});

/** Historial "normal": comidas de $120–$180 en noviembre. */
const normalFood = () => [
  gasto('2026-11-02', 'Tacos', 120),
  gasto('2026-11-05', 'Torta', 150),
  gasto('2026-11-09', 'Cafeteria', 130),
  gasto('2026-11-14', 'Tacos', 180),
  gasto('2026-11-20', 'Sushi', 160),
  gasto('2026-11-25', 'Pizza', 140),
];

const detect = (txs, o = {}) => detectExpenseAnomalies(txs, DEFAULT_ACCOUNTS, { today: TODAY, ...o });
const types = (r) => r.flatMap((x) => x.flags.map((f) => f.type));

test('estadística básica: mediana, MAD, percentil y z robusto', () => {
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([1, 2, 3, 4]), 2.5);
  assert.equal(median([]), 0);
  assert.equal(medianAbsoluteDeviation([1, 2, 3, 4, 100]), 1);
  assert.equal(percentile([10, 20, 30, 40, 50], 0.75), 40);
  assert.equal(robustZScore(5, [5, 5, 5]), 0);
  assert.equal(robustZScore(9, [5, 5, 5]), Infinity);
  // un valor enorme previo casi no mueve lo "normal" (por eso es robusto)
  assert.ok(robustZScore(1000, [100, 110, 120, 130, 5000]) > 3.5);
});

test('solo cuenta gastos simples a cuentas 5xx con fecha', () => {
  const rows = getExpenseRows([
    gasto('2026-12-01', 'Tacos', 100),
    { ...gasto('2026-12-01', 'Beca', 100, 'acc_beca'), kind: 'ingreso' },
    gasto('2026-12-01', 'Multi', 100, 'acc_comida', { lines: [{}, {}, {}] }),
    gasto('', 'Sin fecha', 100),
    gasto('2026-12-01', 'Cero', 0),
  ], DEFAULT_ACCOUNTS);
  assert.deepEqual(rows.map((r) => r.concept), ['Tacos']);
});

test('avisa de un gasto mucho más alto de lo normal en su categoría', () => {
  const r = detect([...normalFood(), gasto('2026-12-20', 'Cena de navidad', 1200)]);
  assert.equal(r.length, 1);
  const f = r[0].flags.find((x) => x.type === 'alto');
  assert.ok(f, 'debe marcar "alto"');
  assert.equal(f.severity, 'alta'); // 1200 / 145 ≈ 8×
  assert.match(f.reason, /Comida/);
  assert.match(f.reason, /\$1,200\.00/);
});

test('no avisa de gastos dentro de lo normal ni sin historial suficiente', () => {
  assert.deepEqual(detect([...normalFood(), gasto('2026-12-20', 'Tacos', 190)]), []);
  // solo 3 comidas previas: todavía no sabe qué es normal
  assert.deepEqual(detect([...normalFood().slice(0, 3), gasto('2026-12-20', 'Tacos', 2000)]).flatMap((x) => x.flags.filter((f) => f.type === 'alto')), []);
  // el doble pero por poco dinero ($20 → $45): no vale la pena avisar
  const cheap = [1, 2, 3, 4, 5, 6].map((d) => gasto(`2026-11-0${d}`, 'Chicle', 20, 'acc_otros_gas'));
  assert.deepEqual(detect([...cheap, gasto('2026-12-20', 'Chicle', 45, 'acc_otros_gas')]), []);
});

test('lo "normal" es por categoría: $800 es raro en Transporte pero no en Escuela', () => {
  const txs = [
    ...[1, 2, 3, 4, 5].map((d) => gasto(`2026-11-0${d}`, 'Metro', 30, 'acc_transporte')),
    ...[1, 2, 3, 4, 5].map((d) => gasto(`2026-11-1${d}`, 'Colegiatura', 800, 'acc_escuela')),
    gasto('2026-12-10', 'Taxi aeropuerto', 800, 'acc_transporte'),
    gasto('2026-12-11', 'Colegiatura', 800, 'acc_escuela'),
  ];
  const r = detect(txs);
  const alto = r.filter((x) => x.flags.some((f) => f.type === 'alto'));
  assert.deepEqual(alto.map((x) => x.concept), ['Taxi aeropuerto']);
});

test('avisa de un posible cobro doble y marca solo el segundo', () => {
  const first = gasto('2026-12-12', 'Spotify', 129, 'acc_servicios');
  const second = gasto('2026-12-13', 'spotify', 129, 'acc_servicios');
  const r = detect([first, second]);
  assert.equal(r.length, 1);
  assert.equal(r[0].txId, second.id);
  assert.equal(r[0].flags[0].type, 'duplicado');
  assert.equal(r[0].flags[0].twinId, first.id);
});

test('no es duplicado si cambia el monto, el concepto, o pasa más de 3 días (suscripción mensual)', () => {
  assert.deepEqual(detect([gasto('2026-12-12', 'Spotify', 129, 'acc_servicios'), gasto('2026-12-12', 'Spotify', 130, 'acc_servicios')]), []);
  assert.deepEqual(detect([gasto('2026-12-12', 'Tacos', 100), gasto('2026-12-12', 'Torta', 100)]), []);
  assert.deepEqual(detect([gasto('2026-11-12', 'Spotify', 129, 'acc_servicios'), gasto('2026-12-12', 'Spotify', 129, 'acc_servicios')]), []);
});

test('avisa de un concepto nuevo y caro, pero no de uno nuevo y barato', () => {
  const history = [...normalFood(), ...[1, 2, 3, 4, 5].map((d) => gasto(`2026-11-1${d}`, 'Metro', 30, 'acc_transporte'))];
  const r = detect([...history, gasto('2026-12-15', 'Liverpool chamarra', 1500, 'acc_compras')]);
  assert.deepEqual(types(r), ['nuevo']);
  assert.match(r[0].flags[0].reason, /Liverpool chamarra/);

  assert.deepEqual(detect([...history, gasto('2026-12-15', 'Paleta', 25, 'acc_compras')]), []);
  assert.deepEqual(detect([...history, gasto('2026-12-15', 'Tacos de canasta', 400, 'acc_compras')]).flatMap((x) => x.flags.filter((f) => f.type === 'nuevo')), [], '"tacos" ya lo conocía');
});

test('solo revisa los últimos 30 días', () => {
  const r = detect([...normalFood(), gasto('2026-11-28', 'Cena', 1200)], { today: '2027-02-15' });
  assert.deepEqual(r, []);
});

test('"Está bien" quita ese aviso sin cambiar la transacción original', () => {
  const big = gasto('2026-12-20', 'Cena de navidad', 1200);
  const ok = dismissAnomaly(big, ['alto']);
  assert.equal(big.anomalyDismissed, undefined);
  assert.deepEqual(ok.anomalyDismissed, ['alto']);
  assert.deepEqual(detect([...normalFood(), ok]), []);
  assert.deepEqual(dismissAnomaly(ok, ['alto', 'nuevo']).anomalyDismissed, ['alto', 'nuevo']);
});

test('ordena del más reciente al más viejo', () => {
  const r = detect([
    ...normalFood(),
    gasto('2026-12-05', 'Cena', 1200),
    gasto('2026-12-20', 'Banquete', 1500),
  ]);
  assert.deepEqual(r.map((x) => x.concept), ['Banquete', 'Cena']);
});
