/**
 * Motor de base de datos SQLite en el navegador (sql.js WASM + IndexedDB).
 * - Elimina el límite de ~5 MB de localStorage guardando el binario .sqlite en IndexedDB.
 * - Esquema relacional normalizado compatible con sqlite3 CLI, Python y DB Browser for SQLite.
 * - 100% local, privado y offline.
 */

const IDB_NAME = 'balancet_sqlite_storage';
const IDB_VERSION = 1;
const IDB_STORE = 'sqlite_files';
const IDB_KEY = 'balancet_main_db';

export const SQLITE_SCHEMA_VERSION = 1;

let sqlModulePromise = null;
let activeDb = null;
let idbWriteQueue = Promise.resolve();
let lastSavedByteLength = 0;

/* =========================================================
   INDEXEDDB (PERSISTENCIA BINARIA SIN LÍMITE DE 5 MB)
   ========================================================= */
function openIdb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB no está disponible en este navegador.'));
      return;
    }
    const req = indexedDB.open(IDB_NAME, IDB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) {
        db.createObjectStore(IDB_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('No se pudo abrir IndexedDB.'));
  });
}

async function readBytesFromIdb() {
  const db = await openIdb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, 'readonly');
    const store = tx.objectStore(IDB_STORE);
    const req = store.get(IDB_KEY);
    req.onsuccess = () => {
      const val = req.result;
      if (val instanceof Uint8Array) {
        resolve(val);
      } else if (val?.bytes instanceof Uint8Array) {
        resolve(val.bytes);
      } else if (val?.bytes instanceof ArrayBuffer) {
        resolve(new Uint8Array(val.bytes));
      } else {
        resolve(null);
      }
    };
    req.onerror = () => reject(req.error || new Error('Error leyendo IndexedDB.'));
    tx.oncomplete = () => db.close();
  });
}

async function writeBytesToIdb(bytes) {
  const db = await openIdb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, 'readwrite');
    const store = tx.objectStore(IDB_STORE);
    store.put(
      {
        bytes,
        schemaVersion: SQLITE_SCHEMA_VERSION,
        updatedAt: Date.now(),
      },
      IDB_KEY
    );
    let settled = false;
    const finish = (err) => {
      if (settled) return;
      settled = true;
      try {
        db.close();
      } catch {
        // Ya cerrada
      }
      if (err) reject(err);
      else resolve(true);
    };
    tx.oncomplete = () => finish(null);
    tx.onerror = () => finish(tx.error || new Error('Error escribiendo en IndexedDB.'));
    // Sin esto, una escritura cancelada (disco lleno, cierre de la página) nunca terminaba
    // y la cola de guardados se quedaba esperando: ningún cambio posterior llegaba al disco.
    tx.onabort = () => finish(tx.error || new Error('Se canceló la escritura en IndexedDB.'));
  });
}

// Si una escritura no responde, la cola sigue con la siguiente después de este tiempo.
// No cuenta como error: si la escritura de verdad falla, su propio error lo avisa.
const IDB_QUEUE_RELEASE_MS = 15000;

/** ¿Hay una base guardada en este teléfono? (no necesita SQLite, solo IndexedDB) */
export async function hasStoredDatabaseBytes() {
  const bytes = await readBytesFromIdb();
  return Boolean(bytes && bytes.byteLength > 0);
}

function enqueueIdbWrite(bytes) {
  lastSavedByteLength = bytes.byteLength;
  const write = idbWriteQueue.then(() => writeBytesToIdb(bytes));
  // La cola nunca queda rechazada (el error lo recibe quien llamó, vía `write`)
  idbWriteQueue = Promise.race([
    write,
    new Promise((resolve) => setTimeout(resolve, IDB_QUEUE_RELEASE_MS)),
  ]).catch(() => {});
  return write;
}

/* =========================================================
   CARGA DE SQL.JS (WASM LOCAL OFFLINE)
   ========================================================= */
export async function getSqlModule(customInitFn = null) {
  if (sqlModulePromise) return sqlModulePromise;

  const initFn = customInitFn || (typeof globalThis !== 'undefined' ? globalThis.initSqlJs : null);
  if (typeof initFn !== 'function') {
    throw new Error('sql.js no se cargó correctamente (initSqlJs no encontrado).');
  }

  sqlModulePromise = initFn({
    locateFile: (file) => `./vendor/${file}`,
  });
  // Si falla (p. ej. sin memoria en iPhone), permitir un nuevo intento en vez de recordar el error
  sqlModulePromise.catch(() => {
    sqlModulePromise = null;
  });
  return sqlModulePromise;
}

/* =========================================================
   ESQUEMA SQLITE RELACIONAL NORMALIZADO
   ========================================================= */
export function ensureSQLiteSchema(db) {
  db.run(`
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS app_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS app_settings (
      key TEXT PRIMARY KEY,
      value_json TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS accounts (
      id TEXT PRIMARY KEY,
      code TEXT,
      name TEXT NOT NULL,
      type TEXT NOT NULL,
      icon TEXT,
      builtin INTEGER NOT NULL DEFAULT 0,
      extra_json TEXT
    );

    CREATE TABLE IF NOT EXISTS transactions (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      date TEXT NOT NULL,
      amount REAL NOT NULL DEFAULT 0,
      concept TEXT,
      debit_account_id TEXT,
      credit_account_id TEXT,
      review_status TEXT NOT NULL DEFAULT 'pending',
      notes TEXT,
      created_at INTEGER,
      extra_json TEXT
    );

    CREATE TABLE IF NOT EXISTS transaction_lines (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      tx_id TEXT NOT NULL,
      line_index INTEGER NOT NULL DEFAULT 0,
      account_id TEXT NOT NULL,
      side TEXT NOT NULL CHECK(side IN ('debit', 'credit')),
      amount REAL NOT NULL DEFAULT 0,
      FOREIGN KEY (tx_id) REFERENCES transactions(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS tasks (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      category TEXT,
      priority TEXT,
      due_date TEXT,
      notes TEXT,
      completed INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER,
      extra_json TEXT
    );

    CREATE TABLE IF NOT EXISTS investments (
      id TEXT PRIMARY KEY,
      ticker TEXT NOT NULL,
      name TEXT,
      asset_type TEXT,
      currency TEXT,
      quantity REAL NOT NULL DEFAULT 0,
      buy_price REAL NOT NULL DEFAULT 0,
      total_invested REAL NOT NULL DEFAULT 0,
      current_price REAL,
      annual_rate REAL,
      date TEXT,
      notes TEXT,
      created_at INTEGER,
      extra_json TEXT
    );

    CREATE TABLE IF NOT EXISTS investment_sales (
      id TEXT PRIMARY KEY,
      ticker TEXT NOT NULL,
      name TEXT,
      asset_type TEXT,
      currency TEXT,
      quantity_sold REAL NOT NULL DEFAULT 0,
      cost_basis_mxn REAL NOT NULL DEFAULT 0,
      gross_proceeds_mxn REAL NOT NULL DEFAULT 0,
      commission_mxn REAL NOT NULL DEFAULT 0,
      tax_mxn REAL NOT NULL DEFAULT 0,
      net_proceeds_mxn REAL NOT NULL DEFAULT 0,
      gross_gain_loss_mxn REAL NOT NULL DEFAULT 0,
      net_gain_loss_mxn REAL NOT NULL DEFAULT 0,
      return_pct REAL NOT NULL DEFAULT 0,
      destination_account_id TEXT,
      date TEXT,
      notes TEXT,
      tx_id TEXT,
      created_at INTEGER,
      extra_json TEXT
    );

    CREATE TABLE IF NOT EXISTS price_alerts (
      id TEXT PRIMARY KEY,
      ticker TEXT NOT NULL,
      condition TEXT,
      target_value REAL,
      currency TEXT,
      enabled INTEGER NOT NULL DEFAULT 1,
      dismissed INTEGER NOT NULL DEFAULT 0,
      last_triggered_at INTEGER,
      notes TEXT,
      created_at INTEGER,
      extra_json TEXT
    );

    CREATE TABLE IF NOT EXISTS cashflow_items (
      id TEXT PRIMARY KEY,
      title TEXT,
      kind TEXT,
      amount REAL NOT NULL DEFAULT 0,
      date TEXT,
      account_id TEXT,
      completed INTEGER NOT NULL DEFAULT 0,
      notes TEXT,
      created_at INTEGER,
      extra_json TEXT
    );

    CREATE TABLE IF NOT EXISTS market_quotes (
      ticker TEXT PRIMARY KEY,
      price REAL NOT NULL DEFAULT 0,
      change_pct REAL,
      currency TEXT,
      source TEXT,
      provider TEXT,
      updated_at INTEGER,
      extra_json TEXT
    );

    CREATE TABLE IF NOT EXISTS portfolio_history (
      date TEXT PRIMARY KEY,
      total_value_mxn REAL NOT NULL DEFAULT 0,
      total_invested_mxn REAL NOT NULL DEFAULT 0,
      usd_mxn REAL NOT NULL DEFAULT 20,
      timestamp INTEGER,
      extra_json TEXT
    );

    CREATE TABLE IF NOT EXISTS market_history (
      ticker TEXT PRIMARY KEY,
      currency TEXT,
      provider TEXT,
      updated_at INTEGER,
      closes_json TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS presets (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      concept TEXT,
      lines_json TEXT NOT NULL,
      extra_json TEXT
    );

    CREATE TABLE IF NOT EXISTS recurring_rules (
      id TEXT PRIMARY KEY,
      name TEXT,
      frequency TEXT,
      start_date TEXT,
      paused INTEGER NOT NULL DEFAULT 0,
      payload_json TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS recurring_executions (
      exec_key TEXT PRIMARY KEY,
      value_json TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS budgets (
      id TEXT PRIMARY KEY,
      account_id TEXT,
      month TEXT,
      limit_amount REAL NOT NULL DEFAULT 0,
      payload_json TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS amortization_plans (
      id TEXT PRIMARY KEY,
      title TEXT,
      account_id TEXT,
      total_amount REAL NOT NULL DEFAULT 0,
      payload_json TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS alerts (
      id TEXT PRIMARY KEY,
      target_type TEXT,
      account_id TEXT,
      title TEXT,
      amount REAL NOT NULL DEFAULT 0,
      datetime TEXT,
      dismissed INTEGER NOT NULL DEFAULT 0,
      payload_json TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS closed_periods (
      id TEXT PRIMARY KEY,
      label TEXT,
      closed_at TEXT,
      payload_json TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_tx_date ON transactions(date);
    CREATE INDEX IF NOT EXISTS idx_tx_lines_tx ON transaction_lines(tx_id);
    CREATE INDEX IF NOT EXISTS idx_tx_lines_acc ON transaction_lines(account_id);
    CREATE INDEX IF NOT EXISTS idx_inv_ticker ON investments(ticker);
    CREATE INDEX IF NOT EXISTS idx_tasks_due ON tasks(due_date);

    CREATE VIEW IF NOT EXISTS v_cuentas_t AS
    SELECT
      a.id,
      a.code,
      a.name,
      a.type,
      ROUND(COALESCE(SUM(CASE WHEN l.side = 'debit' THEN l.amount ELSE 0 END), 0), 2) AS movimiento_deudor,
      ROUND(COALESCE(SUM(CASE WHEN l.side = 'credit' THEN l.amount ELSE 0 END), 0), 2) AS movimiento_acreedor,
      COUNT(l.id) AS total_movimientos
    FROM accounts a
    LEFT JOIN transaction_lines l ON l.account_id = a.id
    GROUP BY a.id, a.code, a.name, a.type
    ORDER BY CAST(COALESCE(a.code, '999') AS INTEGER), a.name;
  `);

  db.run(
    `INSERT OR REPLACE INTO app_meta (key, value) VALUES ('app', 'BalanceT'), ('schema_version', ?)`,
    [String(SQLITE_SCHEMA_VERSION)]
  );
}

/* =========================================================
   UTILIDADES DE SERIALIZACIÓN / DESERIALIZACIÓN
   ========================================================= */
function extractExtra(obj, knownKeys) {
  const extra = {};
  let hasAny = false;
  for (const [k, v] of Object.entries(obj || {})) {
    if (!knownKeys.has(k) && v !== undefined) {
      extra[k] = v;
      hasAny = true;
    }
  }
  return hasAny ? JSON.stringify(extra) : null;
}

function parseJsonSafe(raw, fallback = null) {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function queryRows(db, sql, params = []) {
  const stmt = db.prepare(sql);
  if (params.length > 0) stmt.bind(params);
  const rows = [];
  while (stmt.step()) {
    rows.push(stmt.getAsObject());
  }
  stmt.free();
  return rows;
}

/* =========================================================
   ESCRIBIR ESTADO COMPLETO EN SQLITE (TRANSACCIÓN ATÓMICA)
   ========================================================= */
export function writeStateToDatabase(db, state) {
  ensureSQLiteSchema(db);

  db.run('BEGIN TRANSACTION');
  try {
    const tablesToClear = [
      'transaction_lines',
      'transactions',
      'accounts',
      'tasks',
      'investments',
      'investment_sales',
      'price_alerts',
      'cashflow_items',
      'market_quotes',
      'portfolio_history',
      'market_history',
      'presets',
      'recurring_rules',
      'recurring_executions',
      'budgets',
      'amortization_plans',
      'alerts',
      'closed_periods',
      'app_settings',
    ];
    for (const table of tablesToClear) {
      db.run(`DELETE FROM ${table}`);
    }

    // 1. Settings globales
    const stmtSet = db.prepare('INSERT INTO app_settings (key, value_json) VALUES (?, ?)');
    stmtSet.run(['version', JSON.stringify(state.version ?? 3)]);
    stmtSet.run(['theme', JSON.stringify(state.theme || 'auto')]);
    stmtSet.run(['simpleMode', JSON.stringify(state.simpleMode === true)]);
    stmtSet.run(['yieldOffers', JSON.stringify(Array.isArray(state.yieldOffers) ? state.yieldOffers : [])]);
    if (state.security) stmtSet.run(['security', JSON.stringify(state.security)]);
    stmtSet.run(['savingsGoals', JSON.stringify(Array.isArray(state.savingsGoals) ? state.savingsGoals : [])]);
    stmtSet.run(['financialAnalyses', JSON.stringify(Array.isArray(state.financialAnalyses) ? state.financialAnalyses : [])]);
    if (state.yieldTax) stmtSet.run(['yieldTax', JSON.stringify(state.yieldTax)]);
    stmtSet.run(['marketSettings', JSON.stringify(state.marketSettings || {})]);
    stmtSet.free();

    // 2. Cuentas
    const accKnown = new Set(['id', 'code', 'name', 'type', 'icon', 'builtin']);
    const stmtAcc = db.prepare(
      'INSERT INTO accounts (id, code, name, type, icon, builtin, extra_json) VALUES (?, ?, ?, ?, ?, ?, ?)'
    );
    for (const acc of state.accounts || []) {
      stmtAcc.run([
        String(acc.id),
        acc.code ?? null,
        String(acc.name || ''),
        String(acc.type || 'activo'),
        acc.icon ?? null,
        acc.builtin ? 1 : 0,
        extractExtra(acc, accKnown),
      ]);
    }
    stmtAcc.free();

    // 3. Asientos y líneas de partida doble
    const txKnown = new Set([
      'id', 'kind', 'date', 'amount', 'concept',
      'debitAccountId', 'creditAccountId', 'lines',
      'reviewStatus', 'notes', 'createdAt',
    ]);
    const stmtTx = db.prepare(
      `INSERT INTO transactions
        (id, kind, date, amount, concept, debit_account_id, credit_account_id, review_status, notes, created_at, extra_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const stmtLine = db.prepare(
      `INSERT INTO transaction_lines (tx_id, line_index, account_id, side, amount)
       VALUES (?, ?, ?, ?, ?)`
    );
    for (const tx of state.transactions || []) {
      const txId = String(tx.id);
      const amount = Number(tx.amount) || 0;
      stmtTx.run([
        txId,
        String(tx.kind || 'poliza'),
        String(tx.date || ''),
        amount,
        tx.concept ?? '',
        tx.debitAccountId ?? null,
        tx.creditAccountId ?? null,
        tx.reviewStatus === 'reviewed' ? 'reviewed' : 'pending',
        tx.notes ?? '',
        tx.createdAt ?? null,
        extractExtra(tx, txKnown),
      ]);

      // Guardar líneas explícitas o derivar las 2 líneas de un asiento simple para consultas SQL (v_cuentas_t)
      const explicitLines = Array.isArray(tx.lines) && tx.lines.length >= 2 ? tx.lines : null;
      const linesToStore = explicitLines || [
        ...(tx.debitAccountId && amount > 0 ? [{ accountId: tx.debitAccountId, side: 'debit', amount }] : []),
        ...(tx.creditAccountId && amount > 0 ? [{ accountId: tx.creditAccountId, side: 'credit', amount }] : []),
      ];

      linesToStore.forEach((line, idx) => {
        if (!line?.accountId) return;
        stmtLine.run([
          txId,
          idx,
          String(line.accountId),
          line.side === 'credit' ? 'credit' : 'debit',
          Number(line.amount) || 0,
        ]);
      });
    }
    stmtTx.free();
    stmtLine.free();

    // 4. Tareas
    const taskKnown = new Set(['id', 'title', 'category', 'priority', 'dueDate', 'notes', 'completed', 'createdAt']);
    const stmtTask = db.prepare(
      `INSERT INTO tasks (id, title, category, priority, due_date, notes, completed, created_at, extra_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const t of state.tasks || []) {
      stmtTask.run([
        String(t.id),
        String(t.title || ''),
        t.category ?? null,
        t.priority ?? null,
        t.dueDate ?? '',
        t.notes ?? '',
        t.completed ? 1 : 0,
        t.createdAt ?? null,
        extractExtra(t, taskKnown),
      ]);
    }
    stmtTask.free();

    // 5. Inversiones (lotes)
    const invKnown = new Set([
      'id', 'ticker', 'name', 'assetType', 'currency', 'quantity',
      'buyPrice', 'totalInvested', 'currentPrice', 'annualRate',
      'date', 'notes', 'createdAt',
    ]);
    const stmtInv = db.prepare(
      `INSERT INTO investments
        (id, ticker, name, asset_type, currency, quantity, buy_price, total_invested, current_price, annual_rate, date, notes, created_at, extra_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const inv of state.investments || []) {
      stmtInv.run([
        String(inv.id),
        String(inv.ticker || ''),
        inv.name ?? '',
        inv.assetType ?? 'accion',
        inv.currency ?? 'MXN',
        Number(inv.quantity) || 0,
        Number(inv.buyPrice) || 0,
        Number(inv.totalInvested) || 0,
        inv.currentPrice != null ? Number(inv.currentPrice) : null,
        inv.annualRate != null ? Number(inv.annualRate) : null,
        inv.date ?? '',
        inv.notes ?? '',
        inv.createdAt ?? null,
        extractExtra(inv, invKnown),
      ]);
    }
    stmtInv.free();

    // 6. Ventas de inversiones
    const saleKnown = new Set([
      'id', 'ticker', 'name', 'assetType', 'currency', 'quantitySold',
      'costBasisMXN', 'grossProceedsMXN', 'commissionMXN', 'taxMXN',
      'netProceedsMXN', 'grossGainLossMXN', 'netGainLossMXN', 'returnPct',
      'destinationAccountId', 'date', 'notes', 'txId', 'createdAt',
    ]);
    const stmtSale = db.prepare(
      `INSERT INTO investment_sales
        (id, ticker, name, asset_type, currency, quantity_sold, cost_basis_mxn, gross_proceeds_mxn,
         commission_mxn, tax_mxn, net_proceeds_mxn, gross_gain_loss_mxn, net_gain_loss_mxn,
         return_pct, destination_account_id, date, notes, tx_id, created_at, extra_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const s of state.investmentSales || []) {
      stmtSale.run([
        String(s.id),
        String(s.ticker || ''),
        s.name ?? '',
        s.assetType ?? 'accion',
        s.currency ?? 'MXN',
        Number(s.quantitySold) || 0,
        Number(s.costBasisMXN) || 0,
        Number(s.grossProceedsMXN) || 0,
        Number(s.commissionMXN) || 0,
        Number(s.taxMXN) || 0,
        Number(s.netProceedsMXN) || 0,
        Number(s.grossGainLossMXN) || 0,
        Number(s.netGainLossMXN) || 0,
        Number(s.returnPct) || 0,
        s.destinationAccountId ?? null,
        s.date ?? '',
        s.notes ?? '',
        s.txId ?? null,
        s.createdAt ?? null,
        extractExtra(s, saleKnown),
      ]);
    }
    stmtSale.free();

    // 7. Alertas de precio
    const paKnown = new Set([
      'id', 'ticker', 'condition', 'targetValue', 'currency',
      'enabled', 'dismissed', 'lastTriggeredAt', 'notes', 'createdAt',
    ]);
    const stmtPa = db.prepare(
      `INSERT INTO price_alerts
        (id, ticker, condition, target_value, currency, enabled, dismissed, last_triggered_at, notes, created_at, extra_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const pa of state.priceAlerts || []) {
      stmtPa.run([
        String(pa.id),
        String(pa.ticker || ''),
        pa.condition ?? 'above',
        Number(pa.targetValue) || 0,
        pa.currency ?? 'MXN',
        pa.enabled === false ? 0 : 1,
        pa.dismissed ? 1 : 0,
        pa.lastTriggeredAt ?? null,
        pa.notes ?? '',
        pa.createdAt ?? null,
        extractExtra(pa, paKnown),
      ]);
    }
    stmtPa.free();

    // 8. Flujo de efectivo proyectado
    const cfKnown = new Set(['id', 'title', 'kind', 'amount', 'date', 'accountId', 'completed', 'notes', 'createdAt']);
    const stmtCf = db.prepare(
      `INSERT INTO cashflow_items
        (id, title, kind, amount, date, account_id, completed, notes, created_at, extra_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const cf of state.cashflowItems || []) {
      stmtCf.run([
        String(cf.id),
        cf.title ?? '',
        cf.kind ?? 'gasto',
        Number(cf.amount) || 0,
        cf.date ?? '',
        cf.accountId ?? null,
        cf.completed ? 1 : 0,
        cf.notes ?? '',
        cf.createdAt ?? null,
        extractExtra(cf, cfKnown),
      ]);
    }
    stmtCf.free();

    // 9. Cotizaciones en caché
    const qKnown = new Set(['price', 'changePct', 'currency', 'source', 'provider', 'updatedAt']);
    const stmtQ = db.prepare(
      `INSERT INTO market_quotes
        (ticker, price, change_pct, currency, source, provider, updated_at, extra_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const [ticker, q] of Object.entries(state.marketQuotes || {})) {
      if (!q || typeof q !== 'object') continue;
      stmtQ.run([
        String(ticker),
        Number(q.price) || 0,
        typeof q.changePct === 'number' ? q.changePct : null,
        q.currency ?? null,
        q.source ?? null,
        q.provider ?? null,
        q.updatedAt ?? null,
        extractExtra(q, qKnown),
      ]);
    }
    stmtQ.free();

    // 9b. Historial de valor del portafolio (snapshots diarios)
    const phKnown = new Set(['date', 'totalValueMXN', 'totalInvestedMXN', 'usdMxn', 'timestamp']);
    const stmtPh = db.prepare(
      `INSERT OR REPLACE INTO portfolio_history
        (date, total_value_mxn, total_invested_mxn, usd_mxn, timestamp, extra_json)
       VALUES (?, ?, ?, ?, ?, ?)`
    );
    for (const snap of state.portfolioHistory || []) {
      if (!snap?.date) continue;
      stmtPh.run([
        String(snap.date),
        Number(snap.totalValueMXN) || 0,
        Number(snap.totalInvestedMXN) || 0,
        Number(snap.usdMxn) || 20,
        snap.timestamp ?? null,
        extractExtra(snap, phKnown),
      ]);
    }
    stmtPh.free();

    // 9c. Historial de precios diarios por ticker (caché para gráfica)
    const stmtMh = db.prepare(
      `INSERT OR REPLACE INTO market_history
        (ticker, currency, provider, updated_at, closes_json)
       VALUES (?, ?, ?, ?, ?)`
    );
    for (const [ticker, entry] of Object.entries(state.marketHistory || {})) {
      if (!entry || typeof entry !== 'object') continue;
      stmtMh.run([
        String(ticker),
        entry.currency ?? 'USD',
        entry.provider ?? '',
        entry.updatedAt ?? null,
        JSON.stringify(entry.closes || {}),
      ]);
    }
    stmtMh.free();

    // 10. Plantillas predeterminadas
    const prKnown = new Set(['id', 'name', 'concept', 'lines']);
    const stmtPr = db.prepare(
      'INSERT INTO presets (id, name, concept, lines_json, extra_json) VALUES (?, ?, ?, ?, ?)'
    );
    for (const pr of state.presets || []) {
      stmtPr.run([
        String(pr.id),
        String(pr.name || ''),
        pr.concept ?? '',
        JSON.stringify(pr.lines || []),
        extractExtra(pr, prKnown),
      ]);
    }
    stmtPr.free();

    // 11. Reglas recurrentes y ejecuciones
    const stmtRr = db.prepare(
      'INSERT INTO recurring_rules (id, name, frequency, start_date, paused, payload_json) VALUES (?, ?, ?, ?, ?, ?)'
    );
    for (const r of state.recurringRules || []) {
      stmtRr.run([
        String(r.id),
        r.name ?? r.concept ?? '',
        r.frequency ?? '',
        r.startDate ?? '',
        r.paused ? 1 : 0,
        JSON.stringify(r),
      ]);
    }
    stmtRr.free();

    const stmtRe = db.prepare('INSERT INTO recurring_executions (exec_key, value_json) VALUES (?, ?)');
    for (const [k, v] of Object.entries(state.recurringExecutions || {})) {
      stmtRe.run([String(k), JSON.stringify(v)]);
    }
    stmtRe.free();

    // 12. Presupuestos
    const stmtB = db.prepare(
      'INSERT INTO budgets (id, account_id, month, limit_amount, payload_json) VALUES (?, ?, ?, ?, ?)'
    );
    for (const b of state.budgets || []) {
      stmtB.run([
        String(b.id),
        b.accountId ?? null,
        b.month ?? null,
        Number(b.limitAmount ?? b.amount) || 0,
        JSON.stringify(b),
      ]);
    }
    stmtB.free();

    // 13. Planes de amortización
    const stmtAm = db.prepare(
      'INSERT INTO amortization_plans (id, title, account_id, total_amount, payload_json) VALUES (?, ?, ?, ?, ?)'
    );
    for (const p of state.amortizationPlans || []) {
      stmtAm.run([
        String(p.id),
        p.title ?? p.concept ?? '',
        p.accountId ?? null,
        Number(p.totalAmount) || 0,
        JSON.stringify(p),
      ]);
    }
    stmtAm.free();

    // 14. Alertas de pasivo
    const stmtAl = db.prepare(
      'INSERT INTO alerts (id, target_type, account_id, title, amount, datetime, dismissed, payload_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    );
    for (const a of state.alerts || []) {
      stmtAl.run([
        String(a.id),
        a.targetType ?? null,
        a.accountId ?? null,
        a.title ?? '',
        Number(a.amount) || 0,
        a.datetime ?? '',
        a.dismissed ? 1 : 0,
        JSON.stringify(a),
      ]);
    }
    stmtAl.free();

    // 15. Periodos cerrados
    const stmtCp = db.prepare(
      'INSERT INTO closed_periods (id, label, closed_at, payload_json) VALUES (?, ?, ?, ?)'
    );
    for (const c of state.closedPeriods || []) {
      stmtCp.run([
        String(c.id),
        c.label ?? '',
        c.closedAt ?? '',
        JSON.stringify(c),
      ]);
    }
    stmtCp.free();

    db.run('COMMIT');
  } catch (err) {
    try {
      db.run('ROLLBACK');
    } catch {
      // Ignore rollback error
    }
    throw err;
  }
}

/* =========================================================
   LEER ESTADO COMPLETO DESDE SQLITE
   ========================================================= */
export function readStateFromDatabase(db) {
  const settingsRows = queryRows(db, 'SELECT key, value_json FROM app_settings');
  const settingsMap = {};
  for (const row of settingsRows) {
    settingsMap[row.key] = parseJsonSafe(row.value_json, null);
  }

  const accounts = queryRows(db, 'SELECT * FROM accounts').map((r) => ({
    ...(parseJsonSafe(r.extra_json, {}) || {}),
    id: r.id,
    code: r.code,
    name: r.name,
    type: r.type,
    icon: r.icon,
    builtin: Boolean(r.builtin),
  }));

  const linesByTx = new Map();
  for (const l of queryRows(db, 'SELECT * FROM transaction_lines ORDER BY tx_id, line_index')) {
    if (!linesByTx.has(l.tx_id)) linesByTx.set(l.tx_id, []);
    linesByTx.get(l.tx_id).push({
      accountId: l.account_id,
      side: l.side,
      amount: Number(l.amount) || 0,
    });
  }

  const transactions = queryRows(db, 'SELECT * FROM transactions').map((r) => {
    const extra = parseJsonSafe(r.extra_json, {}) || {};
    const lines = linesByTx.get(r.id) || [];
    const tx = {
      ...extra,
      id: r.id,
      kind: r.kind,
      date: r.date,
      amount: Number(r.amount) || 0,
      concept: r.concept ?? '',
      debitAccountId: r.debit_account_id ?? undefined,
      creditAccountId: r.credit_account_id ?? undefined,
      reviewStatus: r.review_status || 'pending',
      notes: r.notes ?? '',
      createdAt: r.created_at ?? undefined,
    };
    // Siempre que el asiento tenga sus líneas guardadas se restauran: Inversiones las usa para
    // encontrar y corregir el asiento original al editar o borrar una compra.
    if (lines.length >= 2) {
      tx.lines = lines;
    }
    return tx;
  });

  const tasks = queryRows(db, 'SELECT * FROM tasks').map((r) => ({
    ...(parseJsonSafe(r.extra_json, {}) || {}),
    id: r.id,
    title: r.title,
    category: r.category,
    priority: r.priority,
    dueDate: r.due_date ?? '',
    notes: r.notes ?? '',
    completed: Boolean(r.completed),
    createdAt: r.created_at ?? undefined,
  }));

  const investments = queryRows(db, 'SELECT * FROM investments').map((r) => ({
    ...(parseJsonSafe(r.extra_json, {}) || {}),
    id: r.id,
    ticker: r.ticker,
    name: r.name ?? '',
    assetType: r.asset_type ?? 'accion',
    currency: r.currency ?? 'MXN',
    quantity: Number(r.quantity) || 0,
    buyPrice: Number(r.buy_price) || 0,
    totalInvested: Number(r.total_invested) || 0,
    ...(r.current_price != null ? { currentPrice: Number(r.current_price) } : {}),
    ...(r.annual_rate != null ? { annualRate: Number(r.annual_rate) } : {}),
    date: r.date ?? '',
    notes: r.notes ?? '',
    createdAt: r.created_at ?? undefined,
  }));

  const investmentSales = queryRows(db, 'SELECT * FROM investment_sales').map((r) => ({
    ...(parseJsonSafe(r.extra_json, {}) || {}),
    id: r.id,
    ticker: r.ticker,
    name: r.name ?? '',
    assetType: r.asset_type ?? 'accion',
    currency: r.currency ?? 'MXN',
    quantitySold: Number(r.quantity_sold) || 0,
    costBasisMXN: Number(r.cost_basis_mxn) || 0,
    grossProceedsMXN: Number(r.gross_proceeds_mxn) || 0,
    commissionMXN: Number(r.commission_mxn) || 0,
    taxMXN: Number(r.tax_mxn) || 0,
    netProceedsMXN: Number(r.net_proceeds_mxn) || 0,
    grossGainLossMXN: Number(r.gross_gain_loss_mxn) || 0,
    netGainLossMXN: Number(r.net_gain_loss_mxn) || 0,
    returnPct: Number(r.return_pct) || 0,
    destinationAccountId: r.destination_account_id ?? 'acc_gbm_cash',
    date: r.date ?? '',
    notes: r.notes ?? '',
    txId: r.tx_id ?? null,
    createdAt: r.created_at ?? undefined,
  }));

  const priceAlerts = queryRows(db, 'SELECT * FROM price_alerts').map((r) => ({
    ...(parseJsonSafe(r.extra_json, {}) || {}),
    id: r.id,
    ticker: r.ticker,
    condition: r.condition,
    targetValue: Number(r.target_value) || 0,
    currency: r.currency ?? 'MXN',
    enabled: Boolean(r.enabled),
    dismissed: Boolean(r.dismissed),
    lastTriggeredAt: r.last_triggered_at ?? null,
    notes: r.notes ?? '',
    createdAt: r.created_at ?? undefined,
  }));

  const cashflowItems = queryRows(db, 'SELECT * FROM cashflow_items').map((r) => ({
    ...(parseJsonSafe(r.extra_json, {}) || {}),
    id: r.id,
    title: r.title ?? '',
    kind: r.kind ?? 'gasto',
    amount: Number(r.amount) || 0,
    date: r.date ?? '',
    accountId: r.account_id ?? undefined,
    completed: Boolean(r.completed),
    notes: r.notes ?? '',
    createdAt: r.created_at ?? undefined,
  }));

  const marketQuotes = {};
  for (const r of queryRows(db, 'SELECT * FROM market_quotes')) {
    marketQuotes[r.ticker] = {
      ...(parseJsonSafe(r.extra_json, {}) || {}),
      price: Number(r.price) || 0,
      changePct: r.change_pct != null ? Number(r.change_pct) : null,
      currency: r.currency ?? undefined,
      source: r.source ?? undefined,
      provider: r.provider ?? undefined,
      updatedAt: r.updated_at ?? undefined,
    };
  }

  const portfolioHistory = queryRows(db, 'SELECT * FROM portfolio_history ORDER BY date ASC').map((r) => ({
    ...(parseJsonSafe(r.extra_json, {}) || {}),
    date: r.date,
    totalValueMXN: Number(r.total_value_mxn) || 0,
    totalInvestedMXN: Number(r.total_invested_mxn) || 0,
    usdMxn: Number(r.usd_mxn) || 20,
    timestamp: r.timestamp ?? undefined,
  }));

  const marketHistory = {};
  for (const r of queryRows(db, 'SELECT * FROM market_history')) {
    marketHistory[r.ticker] = {
      currency: r.currency ?? 'USD',
      provider: r.provider ?? '',
      updatedAt: r.updated_at ?? null,
      closes: parseJsonSafe(r.closes_json, {}) || {},
    };
  }

  const presets = queryRows(db, 'SELECT * FROM presets').map((r) => ({
    ...(parseJsonSafe(r.extra_json, {}) || {}),
    id: r.id,
    name: r.name,
    concept: r.concept ?? '',
    lines: parseJsonSafe(r.lines_json, []) || [],
  }));

  const recurringRules = queryRows(db, 'SELECT payload_json FROM recurring_rules')
    .map((r) => parseJsonSafe(r.payload_json, null))
    .filter(Boolean);

  const recurringExecutions = {};
  for (const r of queryRows(db, 'SELECT exec_key, value_json FROM recurring_executions')) {
    recurringExecutions[r.exec_key] = parseJsonSafe(r.value_json, true);
  }

  const budgets = queryRows(db, 'SELECT payload_json FROM budgets')
    .map((r) => parseJsonSafe(r.payload_json, null))
    .filter(Boolean);

  const amortizationPlans = queryRows(db, 'SELECT payload_json FROM amortization_plans')
    .map((r) => parseJsonSafe(r.payload_json, null))
    .filter(Boolean);

  const alerts = queryRows(db, 'SELECT payload_json FROM alerts')
    .map((r) => parseJsonSafe(r.payload_json, null))
    .filter(Boolean);

  const closedPeriods = queryRows(db, 'SELECT payload_json FROM closed_periods')
    .map((r) => parseJsonSafe(r.payload_json, null))
    .filter(Boolean);

  return {
    version: settingsMap.version ?? 3,
    theme: settingsMap.theme || 'auto',
    simpleMode: settingsMap.simpleMode === true,
    yieldOffers: Array.isArray(settingsMap.yieldOffers) ? settingsMap.yieldOffers : [],
    security: settingsMap.security || null,
    savingsGoals: Array.isArray(settingsMap.savingsGoals) ? settingsMap.savingsGoals : [],
    financialAnalyses: Array.isArray(settingsMap.financialAnalyses) ? settingsMap.financialAnalyses : [],
    yieldTax: settingsMap.yieldTax || null,
    marketSettings: settingsMap.marketSettings || {},
    accounts,
    transactions,
    tasks,
    investments,
    investmentSales,
    priceAlerts,
    cashflowItems,
    marketQuotes,
    portfolioHistory,
    marketHistory,
    presets,
    recurringRules,
    recurringExecutions,
    budgets,
    amortizationPlans,
    alerts,
    closedPeriods,
  };
}

/* =========================================================
   API DE ALTO NIVEL PARA LA APP
   ========================================================= */
export async function initSQLiteEngine() {
  const SQL = await getSqlModule();
  const existingBytes = await readBytesFromIdb();

  if (existingBytes && existingBytes.byteLength > 0) {
    activeDb = new SQL.Database(existingBytes);
    ensureSQLiteSchema(activeDb);
    lastSavedByteLength = existingBytes.byteLength;
    return {
      hasStoredDb: true,
      rawState: readStateFromDatabase(activeDb),
      byteLength: lastSavedByteLength,
    };
  }

  activeDb = new SQL.Database();
  ensureSQLiteSchema(activeDb);
  return {
    hasStoredDb: false,
    rawState: null,
    byteLength: 0,
  };
}

export function isSQLiteReady() {
  return Boolean(activeDb);
}

export function persistStateToSQLite(state) {
  if (!activeDb) return Promise.resolve(false);
  writeStateToDatabase(activeDb, state);
  const bytes = activeDb.export();
  return enqueueIdbWrite(bytes);
}

export function exportActiveSQLiteBytes(state = null) {
  if (!activeDb) {
    throw new Error('La base de datos SQLite aún no está inicializada.');
  }
  if (state) {
    writeStateToDatabase(activeDb, state);
  }
  return activeDb.export();
}

/**
 * Quita de una copia de la base lo que no debe salir del teléfono en un respaldo sin cifrar:
 * la configuración de seguridad (PIN, intentos) y tus claves de API (Finnhub, Twelve Data).
 */
export function scrubBackupDatabase(db) {
  db.run("DELETE FROM app_settings WHERE key = 'security'");
  const res = db.exec("SELECT value_json FROM app_settings WHERE key = 'marketSettings'");
  const raw = res[0]?.values?.[0]?.[0];
  if (!raw) return;
  let settings = null;
  try {
    settings = JSON.parse(raw);
  } catch {
    return;
  }
  if (!settings || typeof settings !== 'object') return;
  db.run("UPDATE app_settings SET value_json = ? WHERE key = 'marketSettings'", [
    JSON.stringify({ ...settings, finnhubKey: '', twelveDataKey: '' }),
  ]);
}

/**
 * Copia de la base para respaldo, sin seguridad ni claves (ver scrubBackupDatabase).
 * Se hace sobre una copia temporal para no tocar la base activa.
 */
export async function exportBackupSQLiteBytes(state) {
  const bytes = exportActiveSQLiteBytes(state);
  const SQL = await getSqlModule();
  const copy = new SQL.Database(bytes);
  try {
    scrubBackupDatabase(copy);
    return copy.export();
  } finally {
    copy.close();
  }
}

export async function parseSQLiteBackupBytes(uint8Array) {
  if (!(uint8Array instanceof Uint8Array) || uint8Array.byteLength < 16) {
    throw new Error('El archivo no parece ser una base de datos SQLite válida.');
  }
  const header = new TextDecoder().decode(uint8Array.slice(0, 15));
  if (header !== 'SQLite format 3') {
    throw new Error('Encabezado inválido: el archivo no es un formato SQLite 3 (.sqlite / .db).');
  }

  const SQL = await getSqlModule();
  const tempDb = new SQL.Database(uint8Array);
  try {
    const tables = queryRows(tempDb, "SELECT name FROM sqlite_master WHERE type='table'").map((r) => r.name);
    if (!tables.includes('accounts') && !tables.includes('transactions')) {
      throw new Error('Esta base SQLite no corresponde a BalanceT (faltan tablas accounts/transactions).');
    }
    ensureSQLiteSchema(tempDb);
    return readStateFromDatabase(tempDb);
  } finally {
    tempDb.close();
  }
}

export function getSQLiteDiagnostics() {
  if (!activeDb) {
    return { ready: false, sizeBytes: 0, counts: null };
  }
  const countTable = (name) => {
    try {
      const rows = queryRows(activeDb, `SELECT COUNT(*) AS c FROM ${name}`);
      return Number(rows[0]?.c) || 0;
    } catch {
      return 0;
    }
  };
  return {
    ready: true,
    sizeBytes: lastSavedByteLength,
    counts: {
      accounts: countTable('accounts'),
      transactions: countTable('transactions'),
      lines: countTable('transaction_lines'),
      investments: countTable('investments'),
      tasks: countTable('tasks'),
    },
  };
}
