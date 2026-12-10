/**
 * Caché de cálculos derivados que vive SOLO durante un dibujado de pantalla.
 *
 * Mientras se dibuja una vista, los datos no cambian, pero varias partes de la pantalla piden lo mismo
 * (portafolio, Cuentas T, alertas...). Dentro de `withDerivedCache(fn)` cada cálculo se hace una sola vez;
 * al terminar `fn` el caché se descarta, así los manejadores de eventos siempre calculan con datos frescos.
 *
 * Las claves se comparan por identidad (===): arreglos/objetos del estado + valores primitivos.
 */
let store = null;

export function withDerivedCache(fn) {
  if (store) return fn(); // ya hay un caché activo (llamada anidada)
  store = new Map();
  try {
    return fn();
  } finally {
    store = null;
  }
}

export function isDerivedCacheActive() {
  return store !== null;
}

/**
 * Devuelve el resultado memorizado de `compute()` para `name` + `keyParts`, o lo calcula.
 * Fuera de `withDerivedCache` simplemente llama a `compute()`.
 */
export function memoDerived(name, keyParts, compute) {
  if (!store) return compute();
  let entries = store.get(name);
  if (!entries) {
    entries = [];
    store.set(name, entries);
  }
  for (const entry of entries) {
    if (entry.keys.length === keyParts.length && entry.keys.every((k, i) => k === keyParts[i])) {
      return entry.value;
    }
  }
  const value = compute();
  entries.push({ keys: keyParts, value });
  return value;
}
