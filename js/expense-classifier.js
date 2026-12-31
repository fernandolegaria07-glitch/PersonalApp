/**
 * Clasificador de gastos con Naive Bayes (IA local, sin internet y gratis).
 *
 * Aprende de tus gastos ya registrados: para cada cuenta de gasto (5xx) cuenta qué palabras aparecen
 * en sus conceptos. Cuando escribes un concepto nuevo ("Uber al centro"), calcula qué tan probable es
 * cada cuenta y sugiere la más probable si está lo bastante segura.
 *
 * La idea del modelo (Naive Bayes multinomial):
 *   P(cuenta | palabras) ∝ P(cuenta) · Π P(palabra | cuenta)
 *   - P(cuenta) = qué tan seguido usas esa cuenta (prior).
 *   - P(palabra | cuenta) = (veces que salió la palabra en esa cuenta + 1) / (palabras de la cuenta + vocabulario)
 *     El "+1" (suavizado de Laplace) evita que una palabra nunca vista dé probabilidad 0.
 *   Se suma en logaritmos para no perder precisión con números muy pequeños.
 *
 * Todo corre en el teléfono: no se envía nada a ningún servidor.
 */

/** Palabras que no ayudan a distinguir categorías. */
const STOPWORDS = new Set([
  'de', 'del', 'la', 'el', 'los', 'las', 'en', 'y', 'a', 'al', 'con', 'por', 'para', 'un', 'una',
  'mi', 'mis', 'que', 'se', 'su', 'sus', 'lo', 'o', 'e', 'the', 'and', 'of',
]);

/** Mínimos para confiar en una sugerencia. */
export const CLASSIFIER_DEFAULTS = {
  minExamples: 3, // gastos de entrenamiento en total
  minConfidence: 0.55, // probabilidad de la mejor cuenta
};

/** Quita acentos y signos: "Café OXXO #123" → ["cafe", "oxxo"]. */
export function tokenize(text) {
  const clean = String(text || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ');
  return clean
    .split(' ')
    .filter((w) => w.length >= 2 && !STOPWORDS.has(w) && !/^\d+$/.test(w));
}

/**
 * Rasgos que ve el modelo: las palabras completas, los pares de palabras seguidas y los trigramas de letras.
 * Los trigramas ayudan con errores de dedo y variantes ("uber" ≈ "ubereats", "oxo" ≈ "oxxo").
 */
export function extractFeatures(text) {
  const features = [];
  const words = tokenize(text);
  // Pares de palabras seguidas: "uber eats" se distingue de "uber" a secas
  for (let i = 0; i + 1 < words.length; i += 1) features.push(`b:${words[i]}_${words[i + 1]}`);
  for (const word of words) {
    features.push(`w:${word}`);
    const padded = `_${word}_`;
    for (let i = 0; i + 3 <= padded.length; i += 1) features.push(`g:${padded.slice(i, i + 3)}`);
  }
  return features;
}

/** Gastos que sirven para aprender: de un solo renglón, con concepto y con una cuenta de gasto que siga existiendo. */
export function getTrainingExamples(transactions, accounts) {
  const expenseIds = new Set((accounts || []).filter((a) => a.type === 'gastos').map((a) => a.id));
  const examples = [];
  for (const tx of transactions || []) {
    if (!tx || tx.kind !== 'gasto') continue;
    if (Array.isArray(tx.lines) && tx.lines.length > 2) continue;
    const label = tx.primaryAccountId || tx.debitAccountId;
    if (!expenseIds.has(label)) continue;
    const text = String(tx.concept || '').trim();
    if (!text) continue;
    examples.push({ text, label });
  }
  return examples;
}

/** Entrena el modelo con ejemplos { text, label }. */
export function trainClassifier(examples) {
  const classes = new Map(); // label → { docs, totalFeatures, counts: Map(feature → n) }
  const vocabulary = new Set();
  let totalDocs = 0;

  for (const { text, label } of examples || []) {
    const features = extractFeatures(text);
    if (!features.length || !label) continue;
    let cls = classes.get(label);
    if (!cls) {
      cls = { docs: 0, totalFeatures: 0, counts: new Map() };
      classes.set(label, cls);
    }
    cls.docs += 1;
    totalDocs += 1;
    for (const f of features) {
      cls.counts.set(f, (cls.counts.get(f) || 0) + 1);
      cls.totalFeatures += 1;
      vocabulary.add(f);
    }
  }
  return { classes, vocabulary, totalDocs };
}

/**
 * Probabilidad de cada cuenta para un concepto, de mayor a menor: [{ label, probability }].
 * Devuelve [] si el modelo no tiene datos o si ninguna palabra del concepto se ha visto antes.
 */
export function predictProbabilities(model, text) {
  if (!model || !model.totalDocs || !model.classes.size) return [];
  const features = extractFeatures(text).filter((f) => model.vocabulary.has(f));
  if (!features.length) return [];

  const vocabSize = model.vocabulary.size;
  const scores = [];
  for (const [label, cls] of model.classes) {
    let logP = Math.log(cls.docs / model.totalDocs);
    const denom = cls.totalFeatures + vocabSize;
    for (const f of features) logP += Math.log(((cls.counts.get(f) || 0) + 1) / denom);
    scores.push({ label, logP });
  }
  // softmax en logaritmos → probabilidades que suman 1
  const max = Math.max(...scores.map((s) => s.logP));
  const exps = scores.map((s) => ({ label: s.label, e: Math.exp(s.logP - max) }));
  const sum = exps.reduce((acc, s) => acc + s.e, 0);
  return exps
    .map((s) => ({ label: s.label, probability: s.e / sum }))
    .sort((a, b) => b.probability - a.probability);
}

/**
 * La sugerencia para mostrar en el formulario, o null si no hay suficiente seguridad.
 * → { accountId, confidence, alternatives: [{ accountId, confidence }] }
 */
export function suggestExpenseAccount(model, text, options = {}) {
  const { minExamples, minConfidence } = { ...CLASSIFIER_DEFAULTS, ...options };
  if (!model || model.totalDocs < minExamples || model.classes.size < 2) return null;
  const ranked = predictProbabilities(model, text);
  if (!ranked.length || ranked[0].probability < minConfidence) return null;
  return {
    accountId: ranked[0].label,
    confidence: ranked[0].probability,
    alternatives: ranked.slice(1, 3).map((r) => ({ accountId: r.label, confidence: r.probability })),
  };
}

/**
 * Ejemplos de arranque para que sugiera algo desde el primer día, antes de que tengas historial.
 * Solo se usan los de cuentas que sigan existiendo; tus gastos reales pesan más conforme registras.
 */
export const SEED_EXAMPLES = [
  ['Uber viaje', 'acc_transporte'], ['DiDi viaje', 'acc_transporte'], ['Metro metrobus recarga tarjeta', 'acc_transporte'],
  ['Gasolina Pemex', 'acc_transporte'], ['Camion pasaje', 'acc_transporte'],
  ['Spotify', 'acc_servicios'], ['Netflix', 'acc_servicios'], ['Recarga Telcel celular', 'acc_servicios'],
  ['Internet Telmex Totalplay', 'acc_servicios'], ['Luz CFE', 'acc_servicios'], ['iCloud Apple', 'acc_servicios'],
  ['Comida tacos', 'acc_comida'], ['Super Walmart Soriana despensa', 'acc_comida'], ['Rappi pedido', 'acc_comida'],
  ['Cafe Starbucks', 'acc_comida'], ['Restaurante cena', 'acc_comida'], ['OXXO botana refresco', 'acc_comida'],
  ['Farmacia medicinas', 'acc_salud'], ['Doctor consulta', 'acc_salud'], ['Dentista', 'acc_salud'],
  ['Cine boletos', 'acc_ocio'], ['Videojuego Steam PlayStation', 'acc_ocio'], ['Concierto fiesta', 'acc_ocio'],
  ['Libros cuadernos papeleria', 'acc_escuela'], ['Colegiatura inscripcion', 'acc_escuela'], ['Copias impresiones', 'acc_escuela'],
  ['Ropa tenis zapatos', 'acc_compras'], ['Amazon Mercado Libre compra', 'acc_compras'], ['Liverpool Shein', 'acc_compras'],
].map(([text, label]) => ({ text, label }));

/** Atajo: entrena con el estado de la app (tus gastos + ejemplos de arranque de cuentas que existan). */
export function buildExpenseClassifier(transactions, accounts, { useSeed = true } = {}) {
  const expenseIds = new Set((accounts || []).filter((a) => a.type === 'gastos').map((a) => a.id));
  const seed = useSeed ? SEED_EXAMPLES.filter((ex) => expenseIds.has(ex.label)) : [];
  return trainClassifier([...seed, ...getTrainingExamples(transactions, accounts)]);
}

/**
 * Qué tan bien adivina el modelo, probando cada gasto con un modelo entrenado sin él
 * (validación "deja uno fuera"). Útil para ver si el modelo aprende de verdad.
 * → { total, evaluated, correct, accuracy }  (evaluated = los que el modelo se animó a sugerir)
 */
export function evaluateClassifier(examples, options = {}) {
  let evaluated = 0;
  let correct = 0;
  examples.forEach((ex, i) => {
    const model = trainClassifier(examples.filter((_, j) => j !== i));
    const s = suggestExpenseAccount(model, ex.text, options);
    if (!s) return;
    evaluated += 1;
    if (s.accountId === ex.label) correct += 1;
  });
  return {
    total: examples.length,
    evaluated,
    correct,
    accuracy: evaluated ? correct / evaluated : 0,
  };
}
