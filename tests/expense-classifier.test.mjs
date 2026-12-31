/**
 * Clasificador de gastos (Naive Bayes local).  node --test "tests/*.test.mjs"
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  tokenize,
  extractFeatures,
  getTrainingExamples,
  trainClassifier,
  predictProbabilities,
  suggestExpenseAccount,
  buildExpenseClassifier,
  evaluateClassifier,
} from '../js/expense-classifier.js';
import { DEFAULT_ACCOUNTS } from '../js/accounting.js';

const gasto = (concept, accountId, extra = {}) => ({
  id: `tx_${concept}`,
  kind: 'gasto',
  concept,
  amount: 100,
  primaryAccountId: accountId,
  secondaryAccountId: 'acc_banco',
  debitAccountId: accountId,
  creditAccountId: 'acc_banco',
  ...extra,
});

const HISTORY = [
  gasto('Uber a la escuela', 'acc_transporte'),
  gasto('Uber regreso a casa', 'acc_transporte'),
  gasto('Recarga metro', 'acc_transporte'),
  gasto('Tacos al pastor', 'acc_comida'),
  gasto('Comida en la escuela', 'acc_comida'),
  gasto('Tacos con amigos', 'acc_comida'),
  gasto('Spotify mensual', 'acc_servicios'),
  gasto('Netflix', 'acc_servicios'),
  gasto('Spotify', 'acc_servicios'),
];

test('tokenize quita acentos, signos, números y palabras vacías', () => {
  assert.deepEqual(tokenize('Café en OXXO #123 de la Esquina'), ['cafe', 'oxxo', 'esquina']);
  assert.deepEqual(tokenize(''), []);
  assert.deepEqual(tokenize(null), []);
});

test('los rasgos incluyen la palabra y sus trigramas', () => {
  const f = extractFeatures('Uber');
  assert.ok(f.includes('w:uber'));
  assert.ok(f.includes('g:_ub'));
  assert.ok(f.includes('g:er_'));
});

test('solo aprende de gastos simples con concepto y cuenta de gasto existente', () => {
  const txs = [
    ...HISTORY,
    { ...gasto('Beca', 'acc_beca'), kind: 'ingreso' },
    gasto('', 'acc_comida'),
    gasto('Cuenta borrada', 'acc_que_no_existe'),
    gasto('Multi', 'acc_comida', { lines: [{}, {}, {}] }),
  ];
  const ex = getTrainingExamples(txs, DEFAULT_ACCOUNTS);
  assert.equal(ex.length, HISTORY.length);
});

test('sugiere la cuenta correcta para conceptos parecidos a tu historial', () => {
  const model = trainClassifier(getTrainingExamples(HISTORY, DEFAULT_ACCOUNTS));
  assert.equal(suggestExpenseAccount(model, 'uber al centro')?.accountId, 'acc_transporte');
  assert.equal(suggestExpenseAccount(model, 'TACOS')?.accountId, 'acc_comida');
  assert.equal(suggestExpenseAccount(model, 'spotify premium')?.accountId, 'acc_servicios');
});

test('las probabilidades suman 1 y vienen ordenadas', () => {
  const model = trainClassifier(getTrainingExamples(HISTORY, DEFAULT_ACCOUNTS));
  const ranked = predictProbabilities(model, 'uber');
  const sum = ranked.reduce((s, r) => s + r.probability, 0);
  assert.ok(Math.abs(sum - 1) < 1e-9);
  for (let i = 1; i < ranked.length; i += 1) assert.ok(ranked[i - 1].probability >= ranked[i].probability);
});

test('no sugiere nada si no reconoce ninguna palabra o no hay datos', () => {
  const model = trainClassifier(getTrainingExamples(HISTORY, DEFAULT_ACCOUNTS));
  assert.equal(suggestExpenseAccount(model, 'zzzz qqqq'), null);
  assert.equal(suggestExpenseAccount(trainClassifier([]), 'uber'), null);
  const oneClass = trainClassifier([{ text: 'uber', label: 'acc_transporte' }, { text: 'uber 2', label: 'acc_transporte' }, { text: 'metro', label: 'acc_transporte' }]);
  assert.equal(suggestExpenseAccount(oneClass, 'uber'), null, 'con una sola cuenta no hay nada que decidir');
});

test('los ejemplos de arranque sugieren desde el primer día', () => {
  const model = buildExpenseClassifier([], DEFAULT_ACCOUNTS);
  assert.equal(suggestExpenseAccount(model, 'Netflix')?.accountId, 'acc_servicios');
  assert.equal(suggestExpenseAccount(model, 'farmacia')?.accountId, 'acc_salud');
  assert.equal(suggestExpenseAccount(model, 'uber')?.accountId, 'acc_transporte');
});

test('tu historial le gana a los ejemplos de arranque', () => {
  // Para ti "OXXO" es transporte (recargas de tarjeta), aunque el arranque diga comida
  const mine = [1, 2, 3, 4].map((i) => gasto(`OXXO recarga ${i}`, 'acc_transporte', { id: `o${i}` }));
  const model = buildExpenseClassifier(mine, DEFAULT_ACCOUNTS);
  assert.equal(suggestExpenseAccount(model, 'oxxo')?.accountId, 'acc_transporte');
});

test('ignora ejemplos de arranque de cuentas que ya no existen', () => {
  const accounts = DEFAULT_ACCOUNTS.filter((a) => a.id !== 'acc_salud');
  const model = buildExpenseClassifier([], accounts);
  assert.equal(model.classes.has('acc_salud'), false);
});

test('aprende "uber eats" como comida sin confundir "uber" a secas', () => {
  const mine = [
    ...HISTORY,
    gasto('Uber Eats pizza', 'acc_comida', { id: 'e1' }),
    gasto('Uber Eats sushi', 'acc_comida', { id: 'e2' }),
  ];
  const model = buildExpenseClassifier(mine, DEFAULT_ACCOUNTS);
  assert.equal(suggestExpenseAccount(model, 'uber eats hamburguesa')?.accountId, 'acc_comida');
  assert.equal(suggestExpenseAccount(model, 'uber')?.accountId, 'acc_transporte');
});

test('validación deja-uno-fuera: acierta en la mayoría de un historial realista', () => {
  const repeat = (concepts, acc) => concepts.map((c, i) => gasto(c, acc, { id: `${acc}_${i}` }));
  const history = [
    ...repeat(['Uber escuela', 'Uber casa', 'Uber centro', 'Recarga metro', 'Metro', 'Gasolina'], 'acc_transporte'),
    ...repeat(['Tacos', 'Tacos pastor', 'Comida cafeteria', 'Torta', 'Super despensa', 'Cafe'], 'acc_comida'),
    ...repeat(['Spotify', 'Spotify mensual', 'Netflix', 'Netflix mensual', 'Recarga Telcel', 'Telcel'], 'acc_servicios'),
    ...repeat(['Farmacia', 'Farmacia medicina', 'Consulta doctor'], 'acc_salud'),
  ];
  const r = evaluateClassifier(getTrainingExamples(history, DEFAULT_ACCOUNTS));
  assert.equal(r.total, history.length);
  assert.ok(r.evaluated >= history.length * 0.6, `se animó con ${r.evaluated} de ${r.total}`);
  assert.ok(r.accuracy >= 0.8, `precisión ${r.accuracy}`);
});
