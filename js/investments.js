/**
 * Motor de Inversiones, Cotizaciones en Vivo y Reporte Mensual
 * Soporta: Acciones, ETFs, FIBRAs, Criptomonedas y Renta Fija (CETES / SOFIPOs).
 */
import {
  round2,
  formatCurrency,
  getTodayISO,
  getCurrentMonthISO,
  parseLocalDate,
  formatLocalDateISO,
  addDaysISO,
  buildTAccounts,
  getTransactionLines,
} from './accounting.js';
import { memoDerived } from './derived-cache.js';

export const PORTFOLIO_CHART_RANGES = [
  { key: '1S', label: '1S', fullLabel: 'Última semana', days: 7 },
  { key: '1M', label: '1M', fullLabel: 'Último mes', days: 30 },
  { key: '3M', label: '3M', fullLabel: 'Últimos 3 meses', days: 90 },
  { key: '1A', label: '1A', fullLabel: 'Último año', days: 365 },
  { key: 'todo', label: 'Todo', fullLabel: 'Todo el historial', days: null },
];

export const ASSET_TYPES = {
  accion: { label: 'Acción', plural: 'Acciones', icon: '🏢', color: '#0a84ff', badgeBg: 'rgba(10, 132, 255, 0.14)' },
  etf: { label: 'ETF', plural: 'ETFs', icon: '🧺', color: '#7c3aed', badgeBg: 'rgba(124, 58, 237, 0.15)' },
  fibra: { label: 'FIBRA', plural: 'FIBRAs', icon: '🏗️', color: '#d97706', badgeBg: 'rgba(217, 119, 6, 0.15)' },
  cripto: { label: 'Cripto', plural: 'Cripto', icon: '₿', color: '#f59e0b', badgeBg: 'rgba(245, 158, 11, 0.16)' },
  renta_fija: { label: 'Renta Fija', plural: 'Renta Fija', icon: '🏛️', color: '#16a34a', badgeBg: 'rgba(22, 163, 74, 0.14)' },
};

export const POPULAR_ASSETS = [
  { ticker: 'VOO', name: 'Vanguard S&P 500 ETF', assetType: 'etf', currency: 'USD' },
  { ticker: 'AAPL', name: 'Apple Inc.', assetType: 'accion', currency: 'USD' },
  { ticker: 'NVDA', name: 'NVIDIA Corp.', assetType: 'accion', currency: 'USD' },
  { ticker: 'MSFT', name: 'Microsoft Corp.', assetType: 'accion', currency: 'USD' },
  { ticker: 'AMZN', name: 'Amazon.com', assetType: 'accion', currency: 'USD' },
  { ticker: 'TSLA', name: 'Tesla Inc.', assetType: 'accion', currency: 'USD' },
  { ticker: 'QQQ', name: 'Invesco QQQ (Nasdaq 100)', assetType: 'etf', currency: 'USD' },
  { ticker: 'SPY', name: 'SPDR S&P 500 ETF', assetType: 'etf', currency: 'USD' },
  { ticker: 'IVVPESO', name: 'iShares S&P 500 Peso', assetType: 'etf', currency: 'MXN' },
  { ticker: 'WALMEX', name: 'Walmart de México', assetType: 'accion', currency: 'MXN' },
  { ticker: 'FMTY14', name: 'Fibra Mty', assetType: 'fibra', currency: 'MXN' },
  { ticker: 'CETES', name: 'CETES 28 días', assetType: 'renta_fija', currency: 'MXN', annualRate: 10.0 },
  { ticker: 'NU', name: 'Cajita Nu / SOFIPO', assetType: 'renta_fija', currency: 'MXN', annualRate: 12.0 },
  { ticker: 'BTC', name: 'Bitcoin', assetType: 'cripto', currency: 'USD' },
  { ticker: 'ETH', name: 'Ethereum', assetType: 'cripto', currency: 'USD' },
  { ticker: 'SOL', name: 'Solana', assetType: 'cripto', currency: 'USD' },
];

const CRYPTO_COINGECKO_IDS = {
  BTC: 'bitcoin',
  ETH: 'ethereum',
  SOL: 'solana',
  XRP: 'ripple',
  BNB: 'binancecoin',
  ADA: 'cardano',
  DOGE: 'dogecoin',
  LTC: 'litecoin',
  MATIC: 'matic-network',
  POL: 'matic-network',
  AVAX: 'avalanche-2',
  DOT: 'polkadot',
  LINK: 'chainlink',
  USDT: 'tether',
  USDC: 'usd-coin',
};

// Mapeo de claves comunes en GBM+ Trading México (BMV / SIC) hacia su símbolo exacto en Yahoo Finance (.MX)
const BMV_SIC_SYMBOL_ALIASES = {
  IVVPESO: 'IVVPESOISHRS.MX',
  NAFTRAC: 'NAFTRACISHRS.MX',
  MEXTRAC: 'MEXTRAC09.MX',
  VMEX: 'VMEX19.MX',
  WALMEX: 'WALMEX.MX',
  AMX: 'AMXB.MX',
  AMXL: 'AMXB.MX',
  BIMBO: 'BIMBOA.MX',
  FEMSA: 'FEMSAUBD.MX',
  GMEXICO: 'GMEXICOB.MX',
  BANORTE: 'GFNORTEO.MX',
  GFNORTE: 'GFNORTEO.MX',
  CEMEX: 'CEMEXCPO.MX',
  FMTY14: 'FMTY14.MX',
  FUNO11: 'FUNO11.MX',
  FIBRAMQ12: 'FIBRAMQ12.MX',
  GENIUS21: 'GENIUS21.MX',
  SPLG: 'SPLG.MX',
};

export function normalizeProxyBaseUrl(raw) {
  return String(raw || '').trim().replace(/\/+$/, '');
}

export function resolveSicYahooSymbols(ticker, currency = 'MXN') {
  const clean = normalizeTicker(ticker).replace(/\*+$/g, '').replace(/:BMV$/i, '.MX');
  if (!clean) return [];
  if (currency !== 'MXN') return [clean];
  if (clean.endsWith('.MX')) return [clean];
  const alias = BMV_SIC_SYMBOL_ALIASES[clean];
  if (alias) return [...new Set([alias, `${clean}.MX`, clean])];
  return [`${clean}.MX`, clean];
}

export function normalizeTicker(raw) {
  return String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '');
}

/**
 * Redondeo para CANTIDADES (títulos, fracciones de acción, cripto): 8 decimales.
 * Nunca usar round2 en cantidades: 0.0035 BTC se volvería 0.
 */
export function roundQty(n) {
  return Math.round((Number(n) || 0) * 1e8) / 1e8;
}

/** Clave única de una posición (ticker + moneda + tipo de activo). */
export function holdingKeyOf(lot) {
  return `${normalizeTicker(lot?.ticker)}__${lot?.currency === 'USD' ? 'USD' : 'MXN'}__${lot?.assetType || 'accion'}`;
}

/**
 * Tipo de cambio (MXN por 1 USD) con el que se PAGÓ el lote.
 * Lotes en MXN → 1. Lotes antiguos en USD sin tipo de cambio guardado → usa el actual (marcado como faltante).
 */
export function getLotBuyFx(lot, currentUsdMxn) {
  if (lot?.currency !== 'USD') return 1;
  const fx = Number(lot?.fxRate);
  return fx > 0 ? fx : currentUsdMxn;
}

/** Costo total en MXN del lote: monto pagado × tipo de cambio de compra + comisión de compra. */
export function getLotCostMXN(lot, currentUsdMxn) {
  const qty = Math.max(0, Number(lot?.quantity) || 0);
  const investedNative = Number(lot?.totalInvested) || qty * (Number(lot?.buyPrice) || 0);
  const comm = Math.max(0, Number(lot?.buyCommissionMXN) || 0);
  return round2(investedNative * getLotBuyFx(lot, currentUsdMxn) + comm);
}

/**
 * Migración idempotente de lotes antiguos:
 *  - Cantidades limpias a 8 decimales.
 *  - Lotes en USD sin `fxRate`: se recupera el tipo de cambio real del asiento contable de compra
 *    ("Compra TICKER" con cargo a 104 Inversiones en la misma fecha). Si no existe, queda sin fxRate
 *    y la interfaz pide capturarlo.
 */
export function migrateInvestmentLots(state) {
  if (!state || !Array.isArray(state.investments)) return 0;
  const usedTxIds = new Set(state.investments.map((l) => l.ledgerTxId).filter(Boolean));
  let migrated = 0;

  for (const lot of state.investments) {
    if (lot.quantity != null) lot.quantity = roundQty(lot.quantity);
    if (lot.ledgerTxId) continue;

    const ticker = normalizeTicker(lot.ticker);
    const invested = Number(lot.totalInvested) || 0;
    if (invested <= 0) continue;
    const isUsd = lot.currency === 'USD';
    const hasFx = Number(lot.fxRate) > 0;

    const tx = (state.transactions || []).find((t) => {
      if (usedTxIds.has(t.id) || t.date !== lot.date) return false;
      if (!String(t.concept || '').startsWith(`Compra ${ticker} `)) return false;
      const invLine = getInvDebitLine(t);
      if (!invLine) return false;
      // USD sin TC: cualquier monto sirve (de ahí se deduce el TC). Si ya conocemos el costo, debe coincidir.
      if (isUsd && !hasFx) return true;
      return Math.abs(Number(invLine.amount) - getLotCostMXN(lot, 0)) < 0.01;
    });
    if (!tx) continue;

    if (isUsd && !hasFx) {
      const fx = Number(getInvDebitLine(tx).amount) / invested;
      if (!(fx > 1 && fx < 100)) continue;
      lot.fxRate = Math.round(fx * 10000) / 10000;
    }
    lot.ledgerTxId = tx.id;
    lot.ledgerSourceAccountId = getCreditSourceId(tx);
    usedTxIds.add(tx.id);
    migrated += 1;
  }
  return migrated;
}

/* =========================================================
   SINCRONÍA COMPRA ↔ ASIENTO CONTABLE (editar / borrar compras)
   ========================================================= */

/**
 * Asegura que el asiento tenga sus líneas explícitas (tx.lines). Los asientos simples guardados
 * antes solo traían cargo/abono; sin líneas, editar o borrar la compra no encontraba el asiento
 * original y terminaba creando ajustes o reversas de más.
 */
function ensureTxLines(tx) {
  if (!tx) return tx;
  if (!Array.isArray(tx.lines) || tx.lines.length < 2) {
    const lines = getTransactionLines(tx);
    if (lines.length >= 2) tx.lines = lines;
  }
  return tx;
}

const getInvDebitLine = (tx) =>
  (ensureTxLines(tx)?.lines || []).find((l) => l.accountId === 'acc_inversiones' && l.side === 'debit') || null;

const getCreditSourceId = (tx) =>
  (ensureTxLines(tx)?.lines || []).find((l) => l.side === 'credit')?.accountId || null;

/** ¿El asiento quedó guardado en un periodo cerrado? (si no está vivo ni archivado, alguien lo borró) */
function isTxArchived(state, txId) {
  return (state.closedPeriods || []).some((p) =>
    (p?.archivedTransactions || []).some((t) => t?.id === txId)
  );
}

/** Asiento de compra vinculado al lote que sigue vivo en el periodo actual (no archivado por un cierre). */
export function findLotLedgerTx(state, lot) {
  if (!lot?.ledgerTxId) return null;
  return (state.transactions || []).find((t) => t.id === lot.ledgerTxId) || null;
}

function recalcTxAmount(tx) {
  tx.amount = round2(tx.lines.filter((l) => l.side === 'debit').reduce((s, l) => s + (Number(l.amount) || 0), 0));
}

function pushAdjustmentTx(state, { concept, date, amount, sourceAccountId, increaseInvestment, notes }) {
  const amt = round2(Math.abs(amount));
  if (amt < 0.01) return null;
  const inv = { accountId: 'acc_inversiones', side: increaseInvestment ? 'debit' : 'credit', amount: amt };
  const src = { accountId: sourceAccountId, side: increaseInvestment ? 'credit' : 'debit', amount: amt };
  const tx = {
    id: `tx_invadj_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    kind: 'transferencia',
    date,
    amount: amt,
    concept,
    primaryAccountId: increaseInvestment ? sourceAccountId : 'acc_inversiones',
    secondaryAccountId: increaseInvestment ? 'acc_inversiones' : sourceAccountId,
    debitAccountId: increaseInvestment ? 'acc_inversiones' : sourceAccountId,
    creditAccountId: increaseInvestment ? sourceAccountId : 'acc_inversiones',
    lines: increaseInvestment ? [inv, src] : [src, inv],
    reviewStatus: 'pending',
    notes,
    createdAt: Date.now(),
  };
  state.transactions.push(tx);
  return tx;
}

/**
 * Al editar una compra, ajusta su asiento contable por la DIFERENCIA de costo (nuevo − anterior).
 * - Asiento vivo: modifica las líneas de 104 Inversiones y de la cuenta origen; conserva el resto
 *   (p. ej. la línea de comisión de asientos antiguos) y sincroniza fecha y concepto.
 * - Asiento archivado por un cierre de periodo: crea un asiento de ajuste con la fecha de hoy.
 * - Compra sin asiento vinculado: no toca Cuentas T.
 * @returns {{ action: 'updated'|'adjusted'|'none', deltaMXN: number, txId?: string }}
 */
export function syncLotLedgerOnEdit(state, oldLot, newLot, currentUsdMxn) {
  if (!oldLot?.ledgerTxId) return { action: 'none', deltaMXN: 0 };
  const deltaMXN = round2(getLotCostMXN(newLot, currentUsdMxn) - getLotCostMXN(oldLot, currentUsdMxn));
  const ticker = normalizeTicker(newLot.ticker);
  const tx = findLotLedgerTx(state, oldLot);
  // El asiento de la compra se borró a mano en Contabilidad: no hay nada que ajustar
  if (!tx && !isTxArchived(state, oldLot.ledgerTxId)) return { action: 'none', deltaMXN: 0 };

  if (tx) {
    const invLine = getInvDebitLine(tx);
    const srcLine = (ensureTxLines(tx).lines || []).find((l) => l.side === 'credit');
    if (invLine && srcLine) {
      const newInv = round2(Number(invLine.amount) + deltaMXN);
      const newSrc = round2(Number(srcLine.amount) + deltaMXN);
      if (newInv > 0 && newSrc > 0) {
        invLine.amount = newInv;
        srcLine.amount = newSrc;
        tx.date = newLot.date || tx.date;
        tx.concept = `Compra ${ticker} (${newLot.name || ticker})`;
        tx.reviewStatus = 'pending';
        recalcTxAmount(tx);
        return { action: 'updated', deltaMXN, txId: tx.id };
      }
    }
  }

  if (Math.abs(deltaMXN) < 0.01) return { action: 'none', deltaMXN: 0 };
  const adj = pushAdjustmentTx(state, {
    concept: `Ajuste compra ${ticker}`,
    date: getTodayISO(),
    amount: deltaMXN,
    sourceAccountId: getCreditSourceId(tx) || newLot.ledgerSourceAccountId || 'acc_gbm_cash',
    increaseInvestment: deltaMXN > 0,
    notes: 'Corrección por edición de una compra cuyo asiento original ya no es editable.',
  });
  return { action: 'adjusted', deltaMXN, txId: adj?.id };
}

/**
 * Al borrar una compra, quita su efecto en Cuentas T:
 * - Asiento vivo e intacto (el lote no se ha vendido parcialmente): se elimina el asiento.
 * - Asiento archivado o lote parcialmente vendido: asiento de reversa por el costo restante,
 *   devolviendo el dinero a la cuenta origen.
 * @returns {{ action: 'deleted'|'reversed'|'none', amountMXN: number, accountId?: string }}
 */
export function removeLotFromLedger(state, lot, currentUsdMxn) {
  if (!lot?.ledgerTxId) return { action: 'none', amountMXN: 0 };
  const costMXN = getLotCostMXN(lot, currentUsdMxn);
  const tx = findLotLedgerTx(state, lot);
  // Si el asiento ya no existe ni está archivado (se borró en Contabilidad), su efecto ya se quitó:
  // registrar una reversa crearía dinero que nunca salió.
  if (!tx && !isTxArchived(state, lot.ledgerTxId)) return { action: 'none', amountMXN: 0 };
  const sourceAccountId = getCreditSourceId(tx) || lot.ledgerSourceAccountId || 'acc_gbm_cash';

  const invLine = getInvDebitLine(tx);
  if (tx && invLine && Math.abs(Number(invLine.amount) - costMXN) < 0.01) {
    state.transactions = state.transactions.filter((t) => t.id !== tx.id);
    return { action: 'deleted', amountMXN: round2(Number(invLine.amount)), accountId: sourceAccountId };
  }

  const rev = pushAdjustmentTx(state, {
    concept: `Reversa compra ${normalizeTicker(lot.ticker)}`,
    date: getTodayISO(),
    amount: costMXN,
    sourceAccountId,
    increaseInvestment: false,
    notes: 'Compra eliminada del portafolio: se devuelve su costo restante a la cuenta origen.',
  });
  return rev ? { action: 'reversed', amountMXN: costMXN, accountId: sourceAccountId } : { action: 'none', amountMXN: 0 };
}

/**
 * Consume lotes FIFO (más antiguo primero) para vender `quantityToSell` de una posición.
 * Devuelve el costo base exacto en MXN (con TC de compra y comisión prorrateada) y los lotes resultantes.
 *
 * El costo vendido de un lote parcial es (costo del lote antes − costo del lote que queda), calculados
 * con la misma función: así 104 Inversiones y el costo del portafolio no se separan ni un centavo
 * (antes, en USD, el redondeo del monto restante dejaba centavos huérfanos en 104).
 * `consumed` guarda cada lote tocado antes y después, para poder deshacer la venta.
 */
export function consumeLotsFIFO(investments = [], holdingKey, quantityToSell, currentUsdMxn) {
  const matching = investments
    .filter((l) => holdingKeyOf(l) === holdingKey)
    .sort((a, b) => (a.date || '').localeCompare(b.date || '') || (a.createdAt || 0) - (b.createdAt || 0));
  const totalAvailQty = roundQty(matching.reduce((s, l) => s + (Number(l.quantity) || 0), 0));
  const soldQtyByLot = new Map();

  let remaining = roundQty(quantityToSell);
  for (const lot of matching) {
    if (remaining <= 0) break;
    const lotQty = Number(lot.quantity) || 0;
    const take = Math.min(lotQty, remaining);
    soldQtyByLot.set(lot, take);
    remaining = roundQty(remaining - take);
  }

  let costBasisMXN = 0;
  const consumed = [];
  const updatedLots = [];
  for (const lot of investments) {
    if (!soldQtyByLot.has(lot)) {
      updatedLots.push(lot);
      continue;
    }
    const lotQty = Number(lot.quantity) || 0;
    const soldQty = soldQtyByLot.get(lot);
    const leftQty = roundQty(lotQty - soldQty);
    const costBefore = getLotCostMXN(lot, currentUsdMxn);
    if (leftQty <= 0) {
      // lote vendido por completo
      costBasisMXN += costBefore;
      consumed.push({ lotId: lot.id || null, soldQty, before: { ...lot }, after: null });
      continue;
    }
    const keepRatio = leftQty / lotQty;
    const investedNative = Number(lot.totalInvested) || lotQty * (Number(lot.buyPrice) || 0);
    // En USD se guardan más decimales: 2 decimales en dólares × TC ya son varios centavos en pesos
    const keptInvested = lot.currency === 'USD'
      ? Math.round(investedNative * keepRatio * 1e6) / 1e6
      : round2(investedNative * keepRatio);
    const kept = {
      ...lot,
      quantity: leftQty,
      totalInvested: keptInvested,
      buyCommissionMXN: round2((Number(lot.buyCommissionMXN) || 0) * keepRatio),
    };
    costBasisMXN += costBefore - getLotCostMXN(kept, currentUsdMxn);
    consumed.push({ lotId: lot.id || null, soldQty, before: { ...lot }, after: { ...kept } });
    updatedLots.push(kept);
  }

  return { costBasisMXN: round2(costBasisMXN), updatedLots, totalAvailQty, matchingLots: matching, consumed };
}

export function formatMoneyByCurrency(amount, currency = 'MXN') {
  const val = Number(amount) || 0;
  if (currency === 'USD') {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: 'USD',
      minimumFractionDigits: 2,
      maximumFractionDigits: val > 0 && val < 1 ? 4 : 2,
    }).format(val);
  }
  return formatCurrency(val);
}

/**
 * Calcula valor actual de un lote individual (incluyendo rendimiento compuesto para Renta Fija).
 */
export function evaluateLot(lot, marketQuotes = {}, marketSettings = {}) {
  const usdMxn = Number(marketSettings?.usdMxn) > 0 ? Number(marketSettings.usdMxn) : 20;
  const ticker = normalizeTicker(lot.ticker);
  const currency = lot.currency === 'USD' ? 'USD' : 'MXN';
  const fx = currency === 'USD' ? usdMxn : 1; // tipo de cambio de HOY (para valor actual)
  const buyFx = getLotBuyFx({ ...lot, currency }, usdMxn); // tipo de cambio de la COMPRA (para costo)
  const missingBuyFx = currency === 'USD' && !(Number(lot.fxRate) > 0);
  const buyCommissionMXN = Math.max(0, Number(lot.buyCommissionMXN) || 0);
  const qty = Math.max(0, Number(lot.quantity) || 0);
  const buyPrice = Math.max(0, Number(lot.buyPrice) || 0);
  const investedNative = round2(Number(lot.totalInvested) || qty * buyPrice);
  const investedMXN = round2(investedNative * buyFx + buyCommissionMXN);

  // Desglose de la ganancia: por precio del activo, por tipo de cambio y comisiones de compra.
  const splitGain = (currentValueNative) => ({
    priceGainMXN: round2((currentValueNative - investedNative) * buyFx),
    fxGainMXN: round2(currentValueNative * (fx - buyFx)),
    buyCommissionMXN: round2(buyCommissionMXN),
    buyFx,
    missingBuyFx,
  });

  if (lot.assetType === 'renta_fija') {
    const annualRate = Math.max(0, Number(lot.annualRate) || 0);
    const buyDate = parseLocalDate(lot.date || getTodayISO());
    const todayDate = parseLocalDate(getTodayISO());
    const daysElapsed = Math.max(0, Math.floor((todayDate - buyDate) / 86400000));
    const factor = Math.pow(1 + annualRate / 100 / 365, daysElapsed);
    const currentValueNative = round2(investedNative * factor);
    const currentValueMXN = round2(currentValueNative * fx);
    const gainMXN = round2(currentValueMXN - investedMXN);
    const returnPct = investedMXN > 0 ? round2((gainMXN / investedMXN) * 100) : 0;

    return {
      ...lot,
      ticker,
      currency,
      investedNative,
      investedMXN,
      currentPriceNative: buyPrice > 0 ? round2(buyPrice * factor) : currentValueNative,
      currentValueNative,
      currentValueMXN,
      gainMXN,
      returnPct,
      dayChangePct: null,
      priceSource: 'tasa_anual',
      daysElapsed,
      ...splitGain(currentValueNative),
    };
  }

  const quote = marketQuotes?.[ticker];
  const hasQuote = quote && Number(quote.price) > 0;
  const manualPrice = Number(lot.currentPrice) > 0 ? Number(lot.currentPrice) : null;

  // Detectar moneda real de la cotización (corrige también cachés previos de Finnhub/Cripto)
  let quoteCurrency = currency;
  if (hasQuote) {
    const prov = String(quote.provider || '');
    if ((prov === 'Finnhub' && !ticker.endsWith('.MX')) || prov === 'Binance' || prov === 'CoinGecko') {
      quoteCurrency = 'USD';
    } else if (quote.currency === 'USD' || quote.currency === 'MXN') {
      quoteCurrency = quote.currency;
    }
  }

  let currentPriceNative;
  if (hasQuote) {
    const rawPrice = Number(quote.price);
    if (quoteCurrency === 'USD' && currency === 'MXN') {
      currentPriceNative = round2(rawPrice * usdMxn);
    } else if (quoteCurrency === 'MXN' && currency === 'USD') {
      currentPriceNative = round2(rawPrice / usdMxn);
    } else {
      currentPriceNative = rawPrice;
    }
  } else {
    currentPriceNative = manualPrice ?? buyPrice;
  }

  const priceSource = hasQuote
    ? (quote.source || 'live')
    : (manualPrice !== null ? 'manual' : 'compra');

  const currentValueNative = round2(qty * currentPriceNative);
  const currentValueMXN = round2(currentValueNative * fx);
  const gainMXN = round2(currentValueMXN - investedMXN);
  const returnPct = investedMXN > 0 ? round2((gainMXN / investedMXN) * 100) : 0;

  return {
    ...lot,
    ticker,
    currency,
    investedNative,
    investedMXN,
    currentPriceNative,
    quoteOriginalPrice: hasQuote ? Number(quote.price) : null,
    quoteOriginalCurrency: hasQuote ? quoteCurrency : null,
    currentValueNative,
    currentValueMXN,
    gainMXN,
    returnPct,
    dayChangePct: hasQuote && typeof quote.changePct === 'number' ? round2(quote.changePct) : null,
    priceSource,
    quoteUpdatedAt: hasQuote ? quote.updatedAt : null,
    ...splitGain(currentValueNative),
  };
}

/**
 * Porcentajes enteros que suman exactamente 100 (método del mayor residuo).
 * Con Math.round simple, tres activos de 33.3% daban 99% en total.
 */
export function percentagesSumming100(values = []) {
  const nums = values.map((v) => Math.max(0, Number(v) || 0));
  const total = nums.reduce((s, v) => s + v, 0);
  if (total <= 0) return nums.map(() => 0);
  const raw = nums.map((v) => (v / total) * 100);
  const floors = raw.map(Math.floor);
  let remaining = 100 - floors.reduce((s, v) => s + v, 0);
  const order = raw
    .map((v, i) => ({ i, frac: v - Math.floor(v) }))
    .sort((a, b) => b.frac - a.frac);
  for (const { i } of order) {
    if (remaining <= 0) break;
    floors[i] += 1;
    remaining -= 1;
  }
  return floors;
}

/**
 * Consolida el portafolio agrupando compras por ticker/activo.
 */
export function computePortfolioSummary(investments = [], marketQuotes = {}, marketSettings = {}) {
  // Se reutiliza dentro de un mismo dibujado de pantalla (ver derived-cache.js)
  return memoDerived(
    'computePortfolioSummary',
    [investments, marketQuotes, marketSettings, investments?.length, marketSettings?.usdMxn],
    () => computePortfolioSummaryUncached(investments, marketQuotes, marketSettings)
  );
}

function computePortfolioSummaryUncached(investments, marketQuotes, marketSettings) {
  const usdMxn = Number(marketSettings?.usdMxn) > 0 ? Number(marketSettings.usdMxn) : 20;
  const evaluatedLots = [...investments]
    .map((lot) => evaluateLot(lot, marketQuotes, marketSettings))
    .sort((a, b) => (b.date || '').localeCompare(a.date || '') || (b.createdAt || 0) - (a.createdAt || 0));

  const holdingsMap = new Map();

  for (const lot of evaluatedLots) {
    const key = `${lot.ticker}__${lot.currency}__${lot.assetType}`;
    const existing = holdingsMap.get(key) || {
      key,
      ticker: lot.ticker,
      name: lot.name || lot.ticker,
      assetType: lot.assetType || 'accion',
      currency: lot.currency,
      totalQuantity: 0,
      totalInvestedNative: 0,
      totalInvestedMXN: 0,
      currentValueNative: 0,
      currentValueMXN: 0,
      currentPriceNative: lot.currentPriceNative,
      quoteOriginalPrice: lot.quoteOriginalPrice ?? null,
      quoteOriginalCurrency: lot.quoteOriginalCurrency ?? null,
      dayChangePct: lot.dayChangePct,
      priceSource: lot.priceSource,
      quoteUpdatedAt: lot.quoteUpdatedAt,
      annualRate: lot.annualRate || 0,
      priceGainMXN: 0,
      fxGainMXN: 0,
      buyCommissionMXN: 0,
      missingFxLots: 0,
      lots: [],
    };

    existing.totalQuantity = roundQty(existing.totalQuantity + (Number(lot.quantity) || 0));
    existing.totalInvestedNative = round2(existing.totalInvestedNative + lot.investedNative);
    existing.totalInvestedMXN = round2(existing.totalInvestedMXN + lot.investedMXN);
    existing.currentValueNative = round2(existing.currentValueNative + lot.currentValueNative);
    existing.currentValueMXN = round2(existing.currentValueMXN + lot.currentValueMXN);
    existing.priceGainMXN = round2(existing.priceGainMXN + lot.priceGainMXN);
    existing.fxGainMXN = round2(existing.fxGainMXN + lot.fxGainMXN);
    existing.buyCommissionMXN = round2(existing.buyCommissionMXN + lot.buyCommissionMXN);
    if (lot.missingBuyFx) existing.missingFxLots += 1;
    existing.lots.push(lot);

    if (lot.priceSource === 'live' || lot.priceSource === 'manual') {
      existing.currentPriceNative = lot.currentPriceNative;
      existing.quoteOriginalPrice = lot.quoteOriginalPrice ?? null;
      existing.quoteOriginalCurrency = lot.quoteOriginalCurrency ?? null;
      existing.priceSource = lot.priceSource;
      existing.dayChangePct = lot.dayChangePct;
      existing.quoteUpdatedAt = lot.quoteUpdatedAt;
    }

    holdingsMap.set(key, existing);
  }

  let totalInvestedMXN = 0;
  let totalCurrentValueMXN = 0;

  const holdings = [...holdingsMap.values()].map((h) => {
    // Precio promedio sin redondear a 2 decimales (cripto / precios < $1 necesitan más precisión)
    const avgBuyPriceNative = h.totalQuantity > 0
      ? Number((h.totalInvestedNative / h.totalQuantity).toFixed(6))
      : h.totalInvestedNative;
    const gainMXN = round2(h.currentValueMXN - h.totalInvestedMXN);
    const returnPct = h.totalInvestedMXN > 0 ? round2((gainMXN / h.totalInvestedMXN) * 100) : 0;

    totalInvestedMXN = round2(totalInvestedMXN + h.totalInvestedMXN);
    totalCurrentValueMXN = round2(totalCurrentValueMXN + h.currentValueMXN);

    return {
      ...h,
      avgBuyPriceNative,
      gainMXN,
      returnPct,
    };
  }).sort((a, b) => b.currentValueMXN - a.currentValueMXN);

  const weights = percentagesSumming100(holdings.map((h) => h.currentValueMXN));
  const holdingsWithWeight = holdings.map((h, i) => ({
    ...h,
    weightPct: weights[i],
  }));

  const totalGainMXN = round2(totalCurrentValueMXN - totalInvestedMXN);
  const totalReturnPct = totalInvestedMXN > 0 ? round2((totalGainMXN / totalInvestedMXN) * 100) : 0;
  const totalPriceGainMXN = round2(holdings.reduce((s, h) => s + h.priceGainMXN, 0));
  const totalFxGainMXN = round2(holdings.reduce((s, h) => s + h.fxGainMXN, 0));
  const totalBuyCommissionMXN = round2(holdings.reduce((s, h) => s + h.buyCommissionMXN, 0));
  const missingFxLots = holdings.reduce((s, h) => s + h.missingFxLots, 0);

  // Distribución por tipo de activo
  const byTypeMap = new Map();
  for (const h of holdingsWithWeight) {
    const meta = ASSET_TYPES[h.assetType] || ASSET_TYPES.accion;
    const item = byTypeMap.get(h.assetType) || {
      type: h.assetType,
      meta,
      investedMXN: 0,
      currentValueMXN: 0,
      gainMXN: 0,
      count: 0,
    };
    item.investedMXN = round2(item.investedMXN + h.totalInvestedMXN);
    item.currentValueMXN = round2(item.currentValueMXN + h.currentValueMXN);
    item.gainMXN = round2(item.gainMXN + h.gainMXN);
    item.count += 1;
    byTypeMap.set(h.assetType, item);
  }

  const sortedTypes = [...byTypeMap.values()].sort((a, b) => b.currentValueMXN - a.currentValueMXN);
  const typePcts = percentagesSumming100(sortedTypes.map((t) => t.currentValueMXN));
  const allocationByType = sortedTypes
    .map((item, i) => ({
      ...item,
      pct: typePcts[i],
      returnPct: item.investedMXN > 0 ? round2((item.gainMXN / item.investedMXN) * 100) : 0,
    }));

  const bestHolding = holdingsWithWeight.length > 0
    ? [...holdingsWithWeight].sort((a, b) => b.returnPct - a.returnPct)[0]
    : null;
  const worstHolding = holdingsWithWeight.length > 0
    ? [...holdingsWithWeight].sort((a, b) => a.returnPct - b.returnPct)[0]
    : null;

  return {
    usdMxn,
    totalInvestedMXN,
    totalCurrentValueMXN,
    totalGainMXN,
    totalReturnPct,
    totalPriceGainMXN,
    totalFxGainMXN,
    totalBuyCommissionMXN,
    missingFxLots,
    holdings: holdingsWithWeight,
    allocationByType,
    bestHolding,
    worstHolding,
    lots: evaluatedLots,
  };
}

/**
 * Genera el Reporte Mensual de Inversiones con evolución de 6 meses y análisis automático.
 */
export function computeMonthlyInvestmentReport(
  investments = [],
  marketQuotes = {},
  marketSettings = {},
  monthISO = getCurrentMonthISO(),
  investmentSales = []
) {
  const portfolio = computePortfolioSummary(investments, marketQuotes, marketSettings);

  const monthSales = (investmentSales || [])
    .filter((s) => (s.date || '').startsWith(monthISO))
    .sort((a, b) => (b.date || '').localeCompare(a.date || '') || (b.createdAt || 0) - (a.createdAt || 0));
  const monthRealizedProceedsMXN = round2(monthSales.reduce((sum, s) => sum + (Number(s.netProceedsMXN) || 0), 0));
  const monthRealizedGainMXN = round2(monthSales.reduce((sum, s) => sum + (Number(s.netGainLossMXN) || 0), 0));
  const monthTaxesAndFeesMXN = round2(monthSales.reduce((sum, s) => sum + (Number(s.taxMXN) || 0) + (Number(s.commissionMXN) || 0), 0));
  const totalRealizedGainMXN = round2((investmentSales || []).reduce((sum, s) => sum + (Number(s.netGainLossMXN) || 0), 0));
  const totalTaxesAndFeesMXN = round2((investmentSales || []).reduce((sum, s) => sum + (Number(s.taxMXN) || 0) + (Number(s.commissionMXN) || 0), 0));

  // Mes anterior (YYYY-MM)
  const [y, m] = monthISO.split('-').map(Number);
  const prevDate = new Date(y, m - 2, 1);
  const prevMonthISO = `${prevDate.getFullYear()}-${String(prevDate.getMonth() + 1).padStart(2, '0')}`;

  const monthLots = portfolio.lots.filter((l) => (l.date || '').startsWith(monthISO));
  const prevMonthLots = portfolio.lots.filter((l) => (l.date || '').startsWith(prevMonthISO));

  const monthInvestedMXN = round2(monthLots.reduce((s, l) => s + l.investedMXN, 0));
  const monthCurrentValueMXN = round2(monthLots.reduce((s, l) => s + l.currentValueMXN, 0));
  const monthGainMXN = round2(monthCurrentValueMXN - monthInvestedMXN);
  const monthReturnPct = monthInvestedMXN > 0 ? round2((monthGainMXN / monthInvestedMXN) * 100) : 0;

  const prevMonthInvestedMXN = round2(prevMonthLots.reduce((s, l) => s + l.investedMXN, 0));
  const investedDeltaMXN = round2(monthInvestedMXN - prevMonthInvestedMXN);
  const investedDeltaPct = prevMonthInvestedMXN > 0
    ? Math.round(((monthInvestedMXN - prevMonthInvestedMXN) / prevMonthInvestedMXN) * 100)
    : (monthInvestedMXN > 0 ? null : 0);

  // Agrupado por activo en ese mes
  const monthByAssetMap = new Map();
  for (const l of monthLots) {
    const key = `${l.ticker}__${l.currency}`;
    const item = monthByAssetMap.get(key) || {
      ticker: l.ticker,
      name: l.name,
      assetType: l.assetType,
      currency: l.currency,
      investedMXN: 0,
      currentValueMXN: 0,
      gainMXN: 0,
      count: 0,
      dayChangePct: l.dayChangePct,
      annualRate: l.annualRate || 0,
    };
    item.investedMXN = round2(item.investedMXN + l.investedMXN);
    item.currentValueMXN = round2(item.currentValueMXN + l.currentValueMXN);
    item.gainMXN = round2(item.gainMXN + l.gainMXN);
    item.count += 1;
    monthByAssetMap.set(key, item);
  }

  const monthAssets = [...monthByAssetMap.values()]
    .sort((a, b) => b.investedMXN - a.investedMXN)
    .map((a) => ({
      ...a,
      pctOfMonth: monthInvestedMXN > 0 ? Math.round((a.investedMXN / monthInvestedMXN) * 100) : 0,
      returnPct: a.investedMXN > 0 ? round2((a.gainMXN / a.investedMXN) * 100) : 0,
    }));

  // Historial últimos 6 meses hasta monthISO
  const monthShortNames = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
  const last6Months = [];
  for (let i = 5; i >= 0; i -= 1) {
    const dt = new Date(y, m - 1 - i, 1);
    const iso = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}`;
    const sum = round2(
      portfolio.lots
        .filter((l) => (l.date || '').startsWith(iso))
        .reduce((s, l) => s + l.investedMXN, 0)
    );
    last6Months.push({
      monthISO: iso,
      label: monthShortNames[dt.getMonth()],
      investedMXN: sum,
      isSelected: iso === monthISO,
    });
  }
  const max6MonthValue = Math.max(...last6Months.map((x) => x.investedMXN), 0);

  // Insights automáticos del reporte mensual
  const insights = [];

  if (portfolio.holdings.length === 0) {
    insights.push({
      tone: 'info',
      icon: '📈',
      title: 'Aún no registras inversiones',
      text: 'Agrega tu primera acción, ETF, FIBRA, cripto o CETES para empezar a calcular tus rendimientos mensuales y ganancias/pérdidas.',
    });
  } else {
    // 1. Aportación del mes
    if (monthInvestedMXN > 0) {
      if (prevMonthInvestedMXN > 0) {
        insights.push({
          tone: investedDeltaMXN >= 0 ? 'good' : 'info',
          icon: investedDeltaMXN >= 0 ? '🚀' : '📊',
          title: investedDeltaMXN >= 0
            ? `Invertiste ${investedDeltaPct}% más que el mes pasado`
            : `Invertiste ${Math.abs(investedDeltaPct)}% menos que el mes pasado`,
          text: `Este mes aportaste ${formatCurrency(monthInvestedMXN)} en ${monthLots.length} ${monthLots.length === 1 ? 'operación' : 'operaciones'} (mes anterior: ${formatCurrency(prevMonthInvestedMXN)}).`,
        });
      } else {
        insights.push({
          tone: 'good',
          icon: '🌱',
          title: `Aportaste ${formatCurrency(monthInvestedMXN)} este mes`,
          text: `Registraste ${monthLots.length} ${monthLots.length === 1 ? 'compra' : 'compras'} distribuidas en ${monthAssets.length} ${monthAssets.length === 1 ? 'activo' : 'activos'}.`,
        });
      }
    } else {
      insights.push({
        tone: 'tip',
        icon: '🗓️',
        title: 'Sin nuevas compras en este mes',
        text: `No registraste aportaciones en este mes, pero tu portafolio acumulado sigue activo con ${formatCurrency(portfolio.totalCurrentValueMXN)}.`,
      });
    }

    // 2. Resultado global de ganancias / pérdidas
    insights.push({
      tone: portfolio.totalGainMXN >= 0 ? 'good' : 'warn',
      icon: portfolio.totalGainMXN >= 0 ? '💹' : '📉',
      title: portfolio.totalGainMXN >= 0
        ? `Ganancia acumulada: +${formatCurrency(portfolio.totalGainMXN)} (+${portfolio.totalReturnPct}%)`
        : `Minusvalía acumulada: ${formatCurrency(portfolio.totalGainMXN)} (${portfolio.totalReturnPct}%)`,
      text: `Has invertido ${formatCurrency(portfolio.totalInvestedMXN)} en total y hoy tu portafolio vale ${formatCurrency(portfolio.totalCurrentValueMXN)} (con USD/MXN a $${portfolio.usdMxn.toFixed(2)}).`,
    });

    // 3. Mejor y peor posición
    if (portfolio.bestHolding && portfolio.bestHolding.gainMXN > 0) {
      const b = portfolio.bestHolding;
      insights.push({
        tone: 'good',
        icon: '🏆',
        title: `Mejor desempeño: ${b.ticker} (+${b.returnPct}%)`,
        text: `${b.name} te ha generado +${formatCurrency(b.gainMXN)} sobre los ${formatCurrency(b.totalInvestedMXN)} invertidos.`,
      });
    }

    if (portfolio.worstHolding && portfolio.worstHolding.gainMXN < 0) {
      const w = portfolio.worstHolding;
      insights.push({
        tone: 'warn',
        icon: '🔎',
        title: `Mayor caída: ${w.ticker} (${w.returnPct}%)`,
        text: `${w.name} presenta una baja de ${formatCurrency(w.gainMXN)}. Recuerda revisar si es volatilidad normal de corto plazo.`,
      });
    }

    // 4. Concentración / diversificación
    if (portfolio.holdings.length >= 2 && portfolio.holdings[0].weightPct >= 65) {
      const top = portfolio.holdings[0];
      insights.push({
        tone: 'tip',
        icon: '⚖️',
        title: `Alta concentración en ${top.ticker} (${top.weightPct}%)`,
        text: `Más del 65% de tu portafolio está en un solo activo. Si buscas menos riesgo, considera diversificar en ETFs o renta fija.`,
      });
    }
  }

  return {
    monthISO,
    prevMonthISO,
    monthInvestedMXN,
    monthCurrentValueMXN,
    monthGainMXN,
    monthReturnPct,
    prevMonthInvestedMXN,
    investedDeltaMXN,
    investedDeltaPct,
    monthLots,
    monthAssets,
    monthSales,
    monthRealizedProceedsMXN,
    monthRealizedGainMXN,
    monthTaxesAndFeesMXN,
    totalRealizedGainMXN,
    totalTaxesAndFeesMXN,
    last6Months,
    max6MonthValue,
    portfolio,
    insights,
  };
}

/**
 * Obtiene el saldo disponible actual de la cuenta [106] GBM+ (Disponible) directamente desde Cuentas T.
 */
export function getGbmAvailableBalance(transactions = [], accounts = []) {
  const { tAccounts } = buildTAccounts(transactions, accounts, 'all');
  const total = tAccounts
    .filter((t) =>
      t.account.type === 'activo' &&
      t.account.id !== 'acc_inversiones' &&
      (t.account.id === 'acc_gbm_cash' || String(t.account.name || '').toLowerCase().includes('gbm'))
    )
    .reduce((sum, t) => sum + t.balanceSigned, 0);
  return round2(total);
}

/**
 * Obtiene el saldo actual de cualquier cuenta desde Cuentas T.
 */
export function getAccountBalanceFromLedger(accountId, transactions = [], accounts = []) {
  const { tAccounts } = buildTAccounts(transactions, accounts, 'all');
  const found = tAccounts.find((t) => t.account.id === accountId);
  return round2(found ? found.balanceSigned : 0);
}

/**
 * Ejecuta la venta (parcial o total) de una posición en portafolio usando método FIFO,
 * resta impuestos (ISR) y comisiones, y genera el asiento automático en partida doble
 * sumando el monto neto al Patrimonio Neto (en GBM+ o directo en Banco/Débito).
 */
export function executeInvestmentSale(state, {
  holdingKey,
  quantityToSell,
  grossProceedsMXN,
  commissionMXN = 0,
  taxMXN = 0,
  destinationAccountId = 'acc_gbm_cash',
  date = getTodayISO(),
  notes = '',
  recordInLedger = true,
}) {
  const usdMxn = Number(state.marketSettings?.usdMxn) > 0 ? Number(state.marketSettings.usdMxn) : 20;
  const investments = state.investments || [];
  const matchingLots = investments.filter((l) => holdingKeyOf(l) === holdingKey);

  if (matchingLots.length === 0) {
    throw new Error('No se encontraron compras activas para este activo.');
  }

  const totalAvailQty = roundQty(matchingLots.reduce((s, l) => s + (Number(l.quantity) || 0), 0));
  let qtySell = roundQty(quantityToSell);
  if (qtySell <= 0 || qtySell > totalAvailQty + 1e-8) {
    throw new Error(`Cantidad a vender inválida (disponible: ${totalAvailQty}).`);
  }
  qtySell = Math.min(qtySell, totalAvailQty);

  const grossMXN = round2(Number(grossProceedsMXN) || 0);
  const commMXN = round2(Math.max(0, Number(commissionMXN) || 0));
  const taxAmtMXN = round2(Math.max(0, Number(taxMXN) || 0));
  const deductionsMXN = round2(commMXN + taxAmtMXN);
  const netProceedsMXN = round2(grossMXN - deductionsMXN);

  if (grossMXN <= 0 || netProceedsMXN < 0) {
    throw new Error('El monto neto después de impuestos y comisiones no puede ser negativo.');
  }

  // Reducir lotes FIFO: costo base = monto pagado × TC de compra de cada lote + comisión de compra prorrateada
  const sampleLot = matchingLots[0];
  const lotCurrency = sampleLot.currency === 'USD' ? 'USD' : 'MXN';
  const { costBasisMXN, updatedLots, consumed } = consumeLotsFIFO(investments, holdingKey, qtySell, usdMxn);

  const grossGainLossMXN = round2(grossMXN - costBasisMXN);
  const netGainLossMXN = round2(netProceedsMXN - costBasisMXN);
  const returnPct = costBasisMXN > 0 ? round2((netGainLossMXN / costBasisMXN) * 100) : 0;

  let createdTx = null;
  if (recordInLedger) {
    const invBalance = getAccountBalanceFromLedger('acc_inversiones', state.transactions, state.accounts);
    const creditInv = round2(Math.min(costBasisMXN, Math.max(0, invBalance)));
    const creditCap = round2(Math.max(0, costBasisMXN - creditInv));

    const lines = [];
    // Cargos (Debe)
    if (netProceedsMXN > 0) {
      lines.push({ accountId: destinationAccountId, side: 'debit', amount: netProceedsMXN });
    }
    if (deductionsMXN > 0) {
      lines.push({ accountId: 'acc_impuestos_inv', side: 'debit', amount: deductionsMXN });
    }
    if (grossGainLossMXN < -0.005) {
      lines.push({ accountId: 'acc_perdida_inv', side: 'debit', amount: Math.abs(grossGainLossMXN) });
    }

    // Abonos (Haber)
    if (creditInv > 0.005) {
      lines.push({ accountId: 'acc_inversiones', side: 'credit', amount: creditInv });
    }
    if (creditCap > 0.005) {
      lines.push({ accountId: 'acc_capital', side: 'credit', amount: creditCap });
    }
    if (grossGainLossMXN > 0.005) {
      lines.push({ accountId: 'acc_ganancia_inv', side: 'credit', amount: grossGainLossMXN });
    }

    const totalDebit = round2(lines.filter((l) => l.side === 'debit').reduce((s, l) => s + l.amount, 0));
    const totalCredit = round2(lines.filter((l) => l.side === 'credit').reduce((s, l) => s + l.amount, 0));
    // Ajuste fino de centavo si existiera por redondeo
    const diff = round2(totalDebit - totalCredit);
    if (Math.abs(diff) >= 0.01 && Math.abs(diff) <= 0.05 && lines.length > 0) {
      const targetCredit = lines.find((l) => l.side === 'credit');
      if (targetCredit) targetCredit.amount = round2(targetCredit.amount + diff);
    }

    const txAmount = round2(lines.filter((l) => l.side === 'debit').reduce((s, l) => s + l.amount, 0));
    createdTx = {
      id: `tx_sale_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      kind: 'poliza',
      date,
      amount: txAmount,
      concept: `Venta ${normalizeTicker(sampleLot.ticker)} (${qtySell} ${sampleLot.assetType === 'renta_fija' ? 'retiro' : 'tít.'})`,
      debitAccountId: destinationAccountId,
      creditAccountId: creditInv > 0 ? 'acc_inversiones' : 'acc_capital',
      lines,
      reviewStatus: 'pending',
      notes: [
        `Bruto: ${formatCurrency(grossMXN)}`,
        taxAmtMXN > 0 ? `ISR/Imp: ${formatCurrency(taxAmtMXN)}` : '',
        commMXN > 0 ? `Comisión: ${formatCurrency(commMXN)}` : '',
        `Neto: ${formatCurrency(netProceedsMXN)} (${netGainLossMXN >= 0 ? '+' : ''}${formatCurrency(netGainLossMXN)})`,
        notes,
      ].filter(Boolean).join(' · '),
      createdAt: Date.now(),
    };
  }

  const saleRecord = {
    id: `sale_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    ticker: normalizeTicker(sampleLot.ticker),
    name: sampleLot.name || sampleLot.ticker,
    assetType: sampleLot.assetType || 'accion',
    currency: lotCurrency,
    quantitySold: qtySell,
    costBasisMXN,
    grossProceedsMXN: grossMXN,
    commissionMXN: commMXN,
    taxMXN: taxAmtMXN,
    netProceedsMXN,
    grossGainLossMXN,
    netGainLossMXN,
    returnPct,
    destinationAccountId,
    date,
    notes,
    txId: createdTx?.id || null,
    holdingKey,
    // Lotes tocados (antes y después) para poder deshacer la venta
    consumedLots: consumed,
    createdAt: Date.now(),
  };

  state.investments = updatedLots;
  if (!Array.isArray(state.investmentSales)) state.investmentSales = [];
  state.investmentSales.unshift(saleRecord);
  if (createdTx) {
    state.transactions.push(createdTx);
  }

  return { saleRecord, createdTx };
}

/** ¿Se puede deshacer esta venta? Solo la más reciente de cada activo (las posteriores usaron sus lotes). */
export function canUndoInvestmentSale(state, saleId) {
  const sales = state.investmentSales || [];
  const idx = sales.findIndex((s) => s.id === saleId);
  if (idx < 0) return { ok: false, reason: 'La venta ya no existe.' };
  const sale = sales[idx];
  const key = sale.holdingKey || `${normalizeTicker(sale.ticker)}__${sale.currency === 'USD' ? 'USD' : 'MXN'}__${sale.assetType || 'accion'}`;
  const later = sales.some((s, i) => i !== idx && (s.createdAt || 0) > (sale.createdAt || 0) &&
    (s.holdingKey || `${normalizeTicker(s.ticker)}__${s.currency === 'USD' ? 'USD' : 'MXN'}__${s.assetType || 'accion'}`) === key);
  if (later) return { ok: false, reason: `Primero deshaz la venta más reciente de ${sale.ticker}.` };

  const liveTx = sale.txId ? (state.transactions || []).find((t) => t.id === sale.txId) : null;
  if (liveTx) {
    const dest = (state.accounts || []).find((a) => a.id === sale.destinationAccountId);
    if (dest?.type === 'activo') {
      const bal = getAccountBalanceFromLedger(dest.id, state.transactions, state.accounts);
      const net = Number(sale.netProceedsMXN) || 0;
      if (bal + 0.005 < net) {
        return { ok: false, reason: `En ${dest.name} quedan ${formatCurrency(bal)} y la venta dejó ${formatCurrency(net)}: ya usaste ese dinero. Regrésalo primero o registra la recompra como una compra nueva.` };
      }
    }
  }
  return { ok: true, sale, key, liveTx };
}

/**
 * Deshace una venta: regresa los títulos a sus lotes (mismo costo y TC de compra) y quita el asiento.
 * Si el asiento ya quedó archivado en un cierre de periodo, registra uno inverso con fecha de hoy.
 */
export function undoInvestmentSale(state, saleId, todayISO = getTodayISO()) {
  const check = canUndoInvestmentSale(state, saleId);
  if (!check.ok) throw new Error(check.reason);
  const { sale, liveTx } = check;
  const lots = [...(state.investments || [])];

  if (Array.isArray(sale.consumedLots) && sale.consumedLots.length > 0) {
    for (const c of sale.consumedLots) {
      const idx = c.lotId ? lots.findIndex((l) => l.id === c.lotId) : -1;
      if (idx < 0) {
        // El lote se vendió completo (o se borró después): vuelve tal como estaba
        lots.push({ ...c.before });
        continue;
      }
      // El lote sigue (quizá editado después): se le suma lo que la venta le quitó
      const cur = lots[idx];
      const after = c.after || { quantity: 0, totalInvested: 0, buyCommissionMXN: 0 };
      const soldInvested = (Number(c.before.totalInvested) || 0) - (Number(after.totalInvested) || 0);
      const soldComm = (Number(c.before.buyCommissionMXN) || 0) - (Number(after.buyCommissionMXN) || 0);
      const invested = (Number(cur.totalInvested) || 0) + soldInvested;
      lots[idx] = {
        ...cur,
        quantity: roundQty((Number(cur.quantity) || 0) + (Number(c.soldQty) || 0)),
        totalInvested: cur.currency === 'USD' ? Math.round(invested * 1e6) / 1e6 : round2(invested),
        buyCommissionMXN: round2((Number(cur.buyCommissionMXN) || 0) + soldComm),
      };
    }
  } else {
    // Venta de antes de esta versión: sin detalle de lotes, se rehace uno con el mismo costo total
    const qty = Number(sale.quantitySold) || 0;
    const cost = Number(sale.costBasisMXN) || 0;
    const usd = sale.currency === 'USD';
    const fx = usd ? (Number(state.marketSettings?.usdMxn) > 0 ? Number(state.marketSettings.usdMxn) : 20) : 1;
    const invested = usd ? Math.round((cost / fx) * 1e6) / 1e6 : round2(cost);
    lots.push({
      id: `inv_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      ticker: sale.ticker,
      name: sale.name || sale.ticker,
      assetType: sale.assetType || 'accion',
      currency: usd ? 'USD' : 'MXN',
      quantity: roundQty(qty),
      totalInvested: invested,
      buyPrice: qty > 0 ? invested / qty : 0,
      ...(usd ? { fxRate: fx } : {}),
      buyCommissionMXN: 0,
      date: sale.date,
      notes: 'Recuperado al deshacer una venta',
      createdAt: Date.now(),
    });
  }

  let ledger = 'none';
  if (liveTx) {
    state.transactions = state.transactions.filter((t) => t.id !== liveTx.id);
    ledger = 'deleted';
  } else if (sale.txId) {
    // Archivado en un cierre de periodo: no se toca lo cerrado, se registra el inverso hoy
    const archived = (state.closedPeriods || []).flatMap((p) => p?.archivedTransactions || []).find((t) => t.id === sale.txId);
    if (archived) {
      const lines = getTransactionLines(archived).map((l) => ({ ...l, side: l.side === 'debit' ? 'credit' : 'debit' }));
      state.transactions.push({
        id: `tx_saleundo_${Date.now()}`,
        kind: 'poliza',
        date: todayISO,
        amount: archived.amount,
        concept: `Venta deshecha ${sale.ticker}`,
        debitAccountId: archived.creditAccountId,
        creditAccountId: archived.debitAccountId,
        lines,
        reviewStatus: 'pending',
        notes: `Reversa de "${archived.concept}" (${archived.date}), que está en un periodo cerrado`,
        createdAt: Date.now(),
      });
      ledger = 'reversed';
    }
  }

  state.investments = lots;
  state.investmentSales = (state.investmentSales || []).filter((s) => s.id !== sale.id);
  return { sale, ledger };
}

/**
 * Obtiene tipo de cambio USD/MXN en vivo (Yahoo MXN=X vía proxy SIC si existe, o interbancario ER-API).
 */
export async function fetchUsdMxnRate(marketSettings = {}, { publicFallback = true } = {}) {
  const proxyBase = normalizeProxyBaseUrl(marketSettings?.sicProxyUrl);

  // 0. Proxy SIC / Yahoo MXN=X (interbancario spot exacto)
  if (proxyBase) {
    try {
      const res = await fetch(`${proxyBase}/fx`, {
        signal: AbortSignal.timeout(6500),
      });
      if (res.ok) {
        const data = await res.json();
        const rate = Number(data?.rate);
        if (rate > 0) return { rate: Math.round(rate * 10000) / 10000, source: 'Spot Interbancario (MXN=X)' };
      }
    } catch {
      // Fallback below
    }
  }

  // Los servicios públicos piden no consultarse cada minuto (open.er-api: cada hora o menos)
  if (!publicFallback) return null;

  // 1. ExchangeRate-API (interbancario global preciso, CORS *)
  try {
    const res = await fetch('https://open.er-api.com/v6/latest/USD', {
      signal: AbortSignal.timeout(7000),
    });
    if (res.ok) {
      const data = await res.json();
      const rate = Number(data?.rates?.MXN);
      if (rate > 0) return { rate: Math.round(rate * 10000) / 10000, source: 'Interbancario (ER-API)' };
    }
  } catch {
    // Fallback below
  }

  // 2. CurrencyAPI CDN (respaldo interbancario rápido, CORS *)
  try {
    const res = await fetch('https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/usd.json', {
      signal: AbortSignal.timeout(7000),
    });
    if (res.ok) {
      const data = await res.json();
      const rate = Number(data?.usd?.mxn);
      if (rate > 0) return { rate: Math.round(rate * 10000) / 10000, source: 'Interbancario (CDN)' };
    }
  } catch {
    // Fallback below
  }

  // 3. Frankfurter BCE (respaldo interbancario oficial)
  try {
    // api.frankfurter.app redirige a .dev sin permiso CORS: el navegador bloqueaba la respuesta
    const res = await fetch('https://api.frankfurter.dev/v1/latest?base=USD&symbols=MXN', {
      signal: AbortSignal.timeout(7000),
    });
    if (res.ok) {
      const data = await res.json();
      const rate = Number(data?.rates?.MXN);
      if (rate > 0) return { rate: Math.round(rate * 10000) / 10000, source: 'Frankfurter (BCE)' };
    }
  } catch {
    // Fallback below
  }

  // 4. Binance USDTMXN (último respaldo 24/7)
  try {
    const res = await fetch('https://api.binance.com/api/v3/ticker/price?symbol=USDTMXN', {
      signal: AbortSignal.timeout(6000),
    });
    if (res.ok) {
      const data = await res.json();
      const rate = Number(data?.price);
      if (rate > 0) return { rate: Math.round(rate * 10000) / 10000, source: 'Spot 24/7 (Binance)' };
    }
  } catch {
    // Offline
  }

  return null;
}

/**
 * Obtiene precio real de una criptomoneda (Binance + CoinGecko, sin API key, CORS habilitado).
 */
/** BTC-USD, BTCUSDT → BTC. "USDT" se queda como USDT (antes quedaba vacío y nunca tenía precio). */
function cryptoBaseSymbol(ticker) {
  const raw = normalizeTicker(ticker);
  const base = raw.replace(/-USD$|USDT$|USD$/, '');
  return base || raw;
}

const STABLECOINS = new Set(['USDT', 'USDC']);

async function fetchCryptoQuote(ticker) {
  const clean = cryptoBaseSymbol(ticker);
  if (STABLECOINS.has(clean)) {
    return { price: 1, changePct: 0, currency: 'USD', source: 'live', provider: 'Estable' };
  }

  try {
    const res = await fetch(`https://api.binance.com/api/v3/ticker/24hr?symbol=${encodeURIComponent(clean)}USDT`, {
      signal: AbortSignal.timeout(6000),
    });
    if (res.ok) {
      const data = await res.json();
      const price = Number(data?.lastPrice);
      const changePct = Number(data?.priceChangePercent);
      if (price > 0) {
        return {
          price,
          changePct: Number.isFinite(changePct) ? round2(changePct) : null,
          currency: 'USD',
          source: 'live',
          provider: 'Binance',
        };
      }
    }
  } catch {
    // Fallback to CoinGecko
  }

  const cgId = CRYPTO_COINGECKO_IDS[clean];
  if (cgId) {
    try {
      const res = await fetch(
        `https://api.coingecko.com/api/v3/simple/price?ids=${encodeURIComponent(cgId)}&vs_currencies=usd&include_24hr_change=true`,
        { signal: AbortSignal.timeout(6000) }
      );
      if (res.ok) {
        const data = await res.json();
        const entry = data?.[cgId];
        if (entry && Number(entry.usd) > 0) {
          return {
            price: Number(entry.usd),
            changePct: typeof entry.usd_24h_change === 'number' ? round2(entry.usd_24h_change) : null,
            currency: 'USD',
            source: 'live',
            provider: 'CoinGecko',
          };
        }
      }
    } catch {
      // Offline
    }
  }

  return null;
}

/**
 * Obtiene precio real de Acciones, ETFs y FIBRAs:
 * 1. Proxy SIC México / BMV (Yahoo Finance .MX en MXN directo, igual que GBM+ Trading México)
 * 2. Twelve Data (EE. UU. y BMV en planes superiores)
 * 3. Finnhub (EE. UU. en USD convertido a MXN)
 */
export async function fetchEquityQuote(ticker, currency, marketSettings = {}) {
  const clean = normalizeTicker(ticker);
  const proxyBase = normalizeProxyBaseUrl(marketSettings?.sicProxyUrl);
  const finnhubKey = String(marketSettings?.finnhubKey || '').trim();
  const twelveDataKey = String(marketSettings?.twelveDataKey || '').trim();

  // 1. Proxy SIC México / BMV (precio directo de la Bolsa Mexicana en pesos, sin API key)
  if (proxyBase) {
    const candidates = resolveSicYahooSymbols(clean, currency);
    for (const sym of candidates) {
      try {
        const res = await fetch(
          `${proxyBase}/quote?symbol=${encodeURIComponent(sym)}`,
          { signal: AbortSignal.timeout(7000) }
        );
        if (res.ok) {
          const data = await res.json();
          const price = Number(data?.price);
          const changePct = Number(data?.changePct);
          if (price > 0) {
            const apiCurrency = String(data?.currency || '').toUpperCase();
            const isMexico = apiCurrency === 'MXN' || sym.endsWith('.MX');
            return {
              price,
              changePct: Number.isFinite(changePct) ? round2(changePct) : null,
              currency: isMexico ? 'MXN' : 'USD',
              source: 'live',
              provider: isMexico ? 'BMV / SIC' : 'Yahoo (EE. UU.)',
              resolvedSymbol: data?.symbol || sym,
            };
          }
        }
      } catch {
        // Try next candidate
      }
    }
  }

  // 2. Twelve Data (EE. UU. y BMV)
  if (twelveDataKey) {
    const candidates = currency === 'MXN' && !clean.includes(':') && !clean.includes('.')
      ? [`${clean}:BMV`, clean]
      : [clean.replace(/\.MX$/i, ':BMV')];

    for (const tdSymbol of candidates) {
      try {
        const res = await fetch(
          `https://api.twelvedata.com/quote?symbol=${encodeURIComponent(tdSymbol)}&apikey=${encodeURIComponent(twelveDataKey)}`,
          { signal: AbortSignal.timeout(7000) }
        );
        if (res.ok) {
          const data = await res.json();
          const price = Number(data?.price || data?.close);
          const changePct = Number(data?.percent_change);
          if (price > 0) {
            const apiCurrency = String(data?.currency || '').toUpperCase();
            return {
              price,
              changePct: Number.isFinite(changePct) ? round2(changePct) : null,
              currency: apiCurrency === 'MXN' ? 'MXN' : 'USD',
              source: 'live',
              provider: 'Twelve Data',
            };
          }
        }
      } catch {
        // Try next candidate
      }
    }
  }

  // 3. Finnhub (60 consultas/min gratis para acciones y ETFs de EE. UU. — cotiza en USD)
  if (finnhubKey) {
    try {
      const res = await fetch(
        `https://finnhub.io/api/v1/quote?symbol=${encodeURIComponent(clean)}&token=${encodeURIComponent(finnhubKey)}`,
        { signal: AbortSignal.timeout(7000) }
      );
      if (res.ok) {
        const data = await res.json();
        const price = Number(data?.c);
        const changePct = Number(data?.dp);
        if (price > 0) {
          return {
            price,
            changePct: Number.isFinite(changePct) ? round2(changePct) : null,
            currency: clean.endsWith('.MX') ? 'MXN' : 'USD',
            source: 'live',
            provider: 'Finnhub',
          };
        }
      }
    } catch {
      // Offline
    }
  }

  return null;
}

/**
 * Actualiza tipo de cambio USD/MXN y cotizaciones en vivo de todo el portafolio.
 */
/** Un precio descargado hace menos de esto se muestra como "En vivo". */
export const LIVE_QUOTE_FRESH_MS = 5 * 60 * 1000;

/**
 * Describe qué tan viejo es un precio: "hace 2 min", "hace 3 h", "hace 2 días".
 * fresh = true si es lo bastante reciente para llamarlo "En vivo".
 */
export function describeQuoteAge(updatedAt, now = Date.now()) {
  const ts = Number(updatedAt);
  if (!Number.isFinite(ts) || ts <= 0) return { text: '', fresh: false };
  const diff = Math.max(0, now - ts);
  const mins = Math.floor(diff / 60000);
  const hours = Math.floor(mins / 60);
  const days = Math.floor(hours / 24);
  let text;
  if (mins < 1) text = 'hace un momento';
  else if (mins < 60) text = `hace ${mins} min`;
  else if (hours < 24) text = `hace ${hours} h`;
  else text = days === 1 ? 'hace 1 día' : `hace ${days} días`;
  return { text, fresh: diff < LIVE_QUOTE_FRESH_MS };
}

/** Horario de cada mercado (hora local de la bolsa, lunes a viernes). No contempla días festivos. */
const MARKET_HOURS = {
  NY: { timeZone: 'America/New_York', open: 9 * 60 + 30, close: 16 * 60, label: 'Bolsa de NY' },
  BMV: { timeZone: 'America/Mexico_City', open: 8 * 60 + 30, close: 15 * 60, label: 'BMV' },
};

function zonedWeekdayMinutes(now, timeZone) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(now));
  const get = (t) => parts.find((p) => p.type === t)?.value;
  return { weekday: get('weekday'), minutes: (Number(get('hour')) % 24) * 60 + Number(get('minute')) };
}

/**
 * ¿Está abierto el mercado de este activo? Cripto opera 24/7; en USD se usa el horario de Nueva York
 * y en MXN el de la BMV. Sirve para no decir "En vivo" de un precio que es el cierre de ayer.
 */
export function getMarketSession(assetType, currency, now = Date.now()) {
  if (assetType === 'cripto') return { open: true, market: 'Cripto 24/7' };
  if (assetType === 'renta_fija') return { open: false, market: null };
  const m = currency === 'USD' ? MARKET_HOURS.NY : MARKET_HOURS.BMV;
  const { weekday, minutes } = zonedWeekdayMinutes(now, m.timeZone);
  const weekend = weekday === 'Sat' || weekday === 'Sun';
  return { open: !weekend && minutes >= m.open && minutes < m.close, market: m.label };
}

/**
 * Cada cuánto pedir precios solos mientras la pestaña Inversiones está abierta.
 * Twelve Data gratis permite solo 800 consultas al día: si es la fuente principal
 * de acciones (sin proxy SIC), se espacia a 5 minutos para no agotar la cuota.
 */
export function getAutoRefreshIntervalMs(marketSettings = {}) {
  const hasProxy = Boolean(normalizeProxyBaseUrl(marketSettings?.sicProxyUrl));
  const hasTwelveData = Boolean(String(marketSettings?.twelveDataKey || '').trim());
  return !hasProxy && hasTwelveData ? 5 * 60 * 1000 : 60 * 1000;
}

/**
 * Aplica una descarga de precios SOBRE el estado actual, sin reemplazarlo completo.
 * `before` son las referencias de marketQuotes/marketHistory al empezar la descarga: solo se copian
 * los tickers que la descarga cambió. Así no se pierde nada que el usuario guardara mientras tanto
 * (claves de API, URL del proxy, un precio manual, un respaldo restaurado).
 */
export function applyMarketRefresh(state, before, result, histRes) {
  if (result) {
    if (!state.marketQuotes || typeof state.marketQuotes !== 'object') state.marketQuotes = {};
    for (const [ticker, quote] of Object.entries(result.marketQuotes || {})) {
      if (quote !== before?.quotes?.[ticker]) state.marketQuotes[ticker] = quote;
    }
    if (result.fxUpdated && result.marketSettings) {
      const s = result.marketSettings;
      state.marketSettings = {
        ...(state.marketSettings || {}),
        usdMxn: s.usdMxn,
        usdMxnUpdatedAt: s.usdMxnUpdatedAt,
        usdMxnSource: s.usdMxnSource,
      };
    }
  }
  if (histRes) {
    if (!state.marketHistory || typeof state.marketHistory !== 'object') state.marketHistory = {};
    for (const [ticker, hist] of Object.entries(histRes.marketHistory || {})) {
      if (hist !== before?.history?.[ticker]) state.marketHistory[ticker] = hist;
    }
  }
}

/*
 * Límites de consultas: con la actualización cada minuto, un ticker que falla (inexistente,
 * sin datos en el proveedor) se volvía a pedir cada minuto y gastaba cuotas gratuitas
 * (Twelve Data: 800 al día). Se reintenta después de un rato; el botón 🔄 sí fuerza.
 */
const QUOTE_RETRY_AFTER_FAIL_MS = 5 * 60 * 1000;
const FX_PUBLIC_MIN_GAP_MS = 30 * 60 * 1000;
const quoteFailedAt = new Map(); // ticker → última falla

export async function refreshAllMarketData(investments = [], marketQuotes = {}, marketSettings = {}, { force = false } = {}) {
  const now = Date.now();
  const updatedQuotes = { ...marketQuotes };
  const updatedSettings = { ...marketSettings };
  let fxUpdated = false;
  let updatedCount = 0;
  let skippedEquitiesNeedKey = 0;
  const failedTickers = [];

  // 1. Tipo de cambio USD/MXN
  // El proxy propio se consulta siempre; los servicios públicos a lo más cada 30 min (o si se fuerza)
  const fxIsStale = now - (Number(updatedSettings.usdMxnUpdatedAt) || 0) > FX_PUBLIC_MIN_GAP_MS;
  const fx = await fetchUsdMxnRate(updatedSettings, { publicFallback: force || fxIsStale });
  if (fx && fx.rate > 0) {
    updatedSettings.usdMxn = fx.rate;
    updatedSettings.usdMxnUpdatedAt = Date.now();
    updatedSettings.usdMxnSource = fx.source;
    fxUpdated = true;
  }

  // 2. Tickers únicos (excluyendo renta fija que usa tasa anual)
  const uniqueMap = new Map();
  for (const lot of investments) {
    if (lot.assetType === 'renta_fija') continue;
    const t = normalizeTicker(lot.ticker);
    if (!t) continue;
    if (!uniqueMap.has(t)) {
      uniqueMap.set(t, { ticker: t, assetType: lot.assetType, currency: lot.currency || 'MXN' });
    }
  }

  const hasEquitySource = Boolean(
    normalizeProxyBaseUrl(updatedSettings.sicProxyUrl) ||
    String(updatedSettings.finnhubKey || '').trim() ||
    String(updatedSettings.twelveDataKey || '').trim()
  );

  const recentlyFailed = (ticker) => !force && now - (quoteFailedAt.get(ticker) || 0) < QUOTE_RETRY_AFTER_FAIL_MS;
  const markResult = (ticker, ok) => {
    if (ok) quoteFailedAt.delete(ticker);
    else quoteFailedAt.set(ticker, Date.now());
  };
  let skippedRecentFailures = 0;

  await Promise.all(
    [...uniqueMap.values()].map(async (item) => {
      if (recentlyFailed(item.ticker)) {
        skippedRecentFailures += 1;
        failedTickers.push(item.ticker);
        return;
      }
      if (item.assetType === 'cripto') {
        const q = await fetchCryptoQuote(item.ticker);
        markResult(item.ticker, Boolean(q));
        if (q) {
          updatedQuotes[item.ticker] = { ...q, updatedAt: Date.now() };
          updatedCount += 1;
        } else {
          failedTickers.push(item.ticker);
        }
      } else {
        if (!hasEquitySource) {
          skippedEquitiesNeedKey += 1;
          return;
        }
        const q = await fetchEquityQuote(item.ticker, item.currency, updatedSettings);
        markResult(item.ticker, Boolean(q));
        if (q) {
          updatedQuotes[item.ticker] = { ...q, updatedAt: Date.now() };
          updatedCount += 1;
        } else {
          failedTickers.push(item.ticker);
        }
      }
    })
  );

  return {
    marketQuotes: updatedQuotes,
    marketSettings: updatedSettings,
    fxUpdated,
    updatedCount,
    skippedEquitiesNeedKey,
    skippedRecentFailures,
    failedTickers,
  };
}

/**
 * Evalúa las alertas de precio de acciones / ETFs / cripto contra precios actuales.
 * Condiciones soportadas:
 *  - 'above': precio actual >= targetValue (en currency de la alerta)
 *  - 'below': precio actual <= targetValue (en currency de la alerta)
 *  - 'pct_move': |cambio del día (%)| >= targetValue (sube o baja fuerte hoy)
 */
export function evaluatePriceAlerts(priceAlerts = [], investments = [], marketQuotes = {}, marketSettings = {}) {
  const usdMxn = Number(marketSettings?.usdMxn) > 0 ? Number(marketSettings.usdMxn) : 20;
  const portfolio = computePortfolioSummary(investments, marketQuotes, marketSettings);

  const getCurrentPriceInCurrency = (ticker, targetCurrency) => {
    const clean = normalizeTicker(ticker);
    const quote = marketQuotes?.[clean];
    if (quote && Number(quote.price) > 0) {
      const prov = String(quote.provider || '');
      let qCurr = quote.currency === 'USD' ? 'USD' : 'MXN';
      if ((prov === 'Finnhub' && !clean.endsWith('.MX')) || prov === 'Binance' || prov === 'CoinGecko') {
        qCurr = 'USD';
      }
      const raw = Number(quote.price);
      let price = raw;
      if (qCurr === 'USD' && targetCurrency === 'MXN') price = round2(raw * usdMxn);
      else if (qCurr === 'MXN' && targetCurrency === 'USD') price = round2(raw / usdMxn);
      return {
        price,
        dayChangePct: typeof quote.changePct === 'number' ? round2(quote.changePct) : null,
      };
    }

    const holding = portfolio.holdings.find((h) => h.ticker === clean);
    if (holding && holding.currentPriceNative > 0) {
      let price = holding.currentPriceNative;
      if (holding.currency === 'USD' && targetCurrency === 'MXN') price = round2(price * usdMxn);
      else if (holding.currency === 'MXN' && targetCurrency === 'USD') price = round2(price / usdMxn);
      return { price, dayChangePct: holding.dayChangePct };
    }
    return { price: null, dayChangePct: null };
  };

  const evaluated = [];
  const triggeredActive = [];

  for (const alert of priceAlerts || []) {
    const clean = normalizeTicker(alert.ticker);
    const currency = alert.currency === 'USD' ? 'USD' : 'MXN';
    const target = Number(alert.targetValue) || 0;
    const { price, dayChangePct } = getCurrentPriceInCurrency(clean, currency);

    let isHit = false;
    let message = '';

    if (alert.enabled !== false && target > 0) {
      if (alert.condition === 'above' && price !== null && price >= target) {
        isHit = true;
        message = `📈 ${clean} subió a ${formatMoneyByCurrency(price, currency)} (meta ≥ ${formatMoneyByCurrency(target, currency)})`;
      } else if (alert.condition === 'below' && price !== null && price <= target) {
        isHit = true;
        message = `📉 ${clean} bajó a ${formatMoneyByCurrency(price, currency)} (meta ≤ ${formatMoneyByCurrency(target, currency)})`;
      } else if (alert.condition === 'pct_move' && dayChangePct !== null && Math.abs(dayChangePct) >= target) {
        isHit = true;
        const dir = dayChangePct >= 0 ? 'subió' : 'bajó';
        message = `${dayChangePct >= 0 ? '🚀' : '⚠️'} ${clean} ${dir} ${dayChangePct >= 0 ? '+' : ''}${dayChangePct}% hoy (alerta ±${target}%)`;
      }
    }

    const item = {
      ...alert,
      ticker: clean,
      currency,
      currentPrice: price,
      dayChangePct,
      isHit,
      message,
    };
    evaluated.push(item);
    if (isHit && !alert.dismissed) {
      triggeredActive.push(item);
    }
  }

  return { evaluated, triggeredActive };
}

/* =========================================================
   HISTORIAL DE PORTAFOLIO Y PRECIOS PARA GRÁFICA INTERACTIVA
   ========================================================= */

/**
 * Registra o actualiza el snapshot diario del valor actual del portafolio.
 * Permite construir historial real día a día en SQLite conforme suben/bajan los precios.
 */
export function recordPortfolioSnapshot(state) {
  if (!state) return false;
  if (!Array.isArray(state.portfolioHistory)) state.portfolioHistory = [];

  const portfolio = computePortfolioSummary(
    state.investments || [],
    state.marketQuotes || {},
    state.marketSettings || {}
  );

  if (portfolio.holdings.length === 0 && state.portfolioHistory.length === 0) {
    return false;
  }

  const today = getTodayISO();
  const nextSnap = {
    date: today,
    totalValueMXN: portfolio.totalCurrentValueMXN,
    totalInvestedMXN: portfolio.totalInvestedMXN,
    usdMxn: portfolio.usdMxn,
    timestamp: Date.now(),
  };

  const idx = state.portfolioHistory.findIndex((s) => s.date === today);
  if (idx >= 0) {
    const prev = state.portfolioHistory[idx];
    const unchanged =
      Math.abs((Number(prev.totalValueMXN) || 0) - nextSnap.totalValueMXN) < 0.01 &&
      Math.abs((Number(prev.totalInvestedMXN) || 0) - nextSnap.totalInvestedMXN) < 0.01 &&
      Math.abs((Number(prev.usdMxn) || 0) - nextSnap.usdMxn) < 0.01;
    if (unchanged) return false;
    state.portfolioHistory[idx] = nextSnap;
  } else {
    state.portfolioHistory.push(nextSnap);
  }

  state.portfolioHistory.sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')));
  if (state.portfolioHistory.length > 1825) {
    state.portfolioHistory = state.portfolioHistory.slice(-1825);
  }
  return true;
}

/**
 * Obtiene cierres diarios históricos reales (hasta 1 año) para cripto (Binance sin API key)
 * o acciones/ETFs/FIBRAs (Twelve Data si hay clave configurada).
 */
async function fetchAssetHistoricalSeries(ticker, assetType, currency, marketSettings = {}) {
  const clean = normalizeTicker(ticker);
  if (!clean || assetType === 'renta_fija') return null;

  if (assetType === 'cripto') {
    const coin = cryptoBaseSymbol(clean);
    if (STABLECOINS.has(coin)) return null; // vale 1 USD: no necesita histórico
    try {
      const res = await fetch(
        `https://api.binance.com/api/v3/klines?symbol=${encodeURIComponent(coin)}USDT&interval=1d&limit=365`,
        { signal: AbortSignal.timeout(7000) }
      );
      if (res.ok) {
        const rows = await res.json();
        if (Array.isArray(rows) && rows.length > 0) {
          const closes = {};
          for (const row of rows) {
            const openMs = Number(row[0]);
            const closePrice = Number(row[4]);
            if (openMs > 0 && closePrice > 0) {
              const dt = new Date(openMs);
              const iso = `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
              closes[iso] = closePrice;
            }
          }
          if (Object.keys(closes).length > 0) {
            return { currency: 'USD', provider: 'Binance', updatedAt: Date.now(), closes };
          }
        }
      }
    } catch {
      // Offline or unsupported pair
    }
    return null;
  }

  // 1. Proxy SIC México / BMV (cierres diarios reales en MXN hasta 1 año, igual que GBM+)
  const proxyBase = normalizeProxyBaseUrl(marketSettings?.sicProxyUrl);
  if (proxyBase) {
    const candidates = resolveSicYahooSymbols(clean, currency);
    for (const sym of candidates) {
      try {
        const res = await fetch(
          `${proxyBase}/history?symbol=${encodeURIComponent(sym)}&range=1y`,
          { signal: AbortSignal.timeout(8000) }
        );
        if (res.ok) {
          const data = await res.json();
          if (data?.closes && Object.keys(data.closes).length > 0) {
            const apiCurr = String(data.currency || '').toUpperCase();
            const isMexico = apiCurr === 'MXN' || sym.endsWith('.MX');
            return {
              currency: isMexico ? 'MXN' : 'USD',
              provider: isMexico ? 'BMV / SIC' : 'Yahoo (EE. UU.)',
              updatedAt: Date.now(),
              closes: data.closes,
            };
          }
        }
      } catch {
        // Try next symbol candidate
      }
    }
  }

  // 2. Acciones / ETFs / FIBRAs con Twelve Data (respaldo)
  const twelveDataKey = String(marketSettings?.twelveDataKey || '').trim();
  if (twelveDataKey) {
    const candidates = currency === 'MXN' && !clean.includes(':') && !clean.includes('.')
      ? [`${clean}:BMV`, clean]
      : [clean.replace(/\.MX$/i, ':BMV')];

    for (const tdSymbol of candidates) {
      try {
        const res = await fetch(
          `https://api.twelvedata.com/time_series?symbol=${encodeURIComponent(tdSymbol)}&interval=1day&outputsize=365&apikey=${encodeURIComponent(twelveDataKey)}`,
          { signal: AbortSignal.timeout(8000) }
        );
        if (res.ok) {
          const data = await res.json();
          if (Array.isArray(data?.values) && data.values.length > 0) {
            const closes = {};
            for (const bar of data.values) {
              const iso = String(bar?.datetime || '').slice(0, 10);
              const closePrice = Number(bar?.close);
              if (iso.length === 10 && closePrice > 0) {
                closes[iso] = closePrice;
              }
            }
            if (Object.keys(closes).length > 0) {
              const apiCurr = String(data?.meta?.currency || '').toUpperCase();
              return {
                currency: apiCurr === 'MXN' ? 'MXN' : 'USD',
                provider: 'Twelve Data',
                updatedAt: Date.now(),
                closes,
              };
            }
          }
        }
      } catch {
        // Try next symbol candidate
      }
    }
  }

  return null;
}

const HISTORY_CONCURRENCY = 4;

/**
 * Ejecuta `worker(item)` para cada elemento con un máximo de `limit` tareas simultáneas.
 * Un error en un elemento no detiene a los demás.
 */
export async function runWithConcurrency(items, limit, worker) {
  const queue = [...items];
  const runners = Array.from({ length: Math.max(1, Math.min(limit, queue.length)) }, async () => {
    while (queue.length > 0) {
      const item = queue.shift();
      try {
        await worker(item);
      } catch {
        // Un activo que falla no bloquea al resto
      }
    }
  });
  await Promise.all(runners);
}

/**
 * Actualiza el caché de precios diarios históricos (máx. 1 vez cada 6 h por ticker).
 */
// Último intento de descargar el histórico de cada ticker (también los que fallan):
// sin esto, un histórico que falla se volvía a pedir en cada actualización (cada minuto).
const historyAttemptAt = new Map();
const HISTORY_RETRY_AFTER_FAIL_MS = 60 * 60 * 1000;

export async function refreshMarketHistory(investments = [], marketHistory = {}, marketSettings = {}, { force = false } = {}) {
  const updated = { ...(marketHistory || {}) };
  const sixHours = 6 * 60 * 60 * 1000;
  const now = Date.now();

  const uniqueMap = new Map();
  for (const lot of investments || []) {
    if (lot.assetType === 'renta_fija') continue;
    const t = normalizeTicker(lot.ticker);
    if (!t || uniqueMap.has(t)) continue;
    uniqueMap.set(t, { ticker: t, assetType: lot.assetType, currency: lot.currency || 'MXN' });
  }

  const hasSicProxy = Boolean(normalizeProxyBaseUrl(marketSettings?.sicProxyUrl));

  const toFetch = [...uniqueMap.values()].filter((item) => {
    const cached = updated[item.ticker];
    const shouldUpgradeToSic =
      hasSicProxy &&
      item.assetType !== 'cripto' &&
      item.currency === 'MXN' &&
      cached?.provider !== 'BMV / SIC';
    const hasFreshCache =
      !shouldUpgradeToSic &&
      cached &&
      cached.updatedAt &&
      now - cached.updatedAt < sixHours &&
      cached.closes &&
      Object.keys(cached.closes).length > 3;
    if (hasFreshCache) return false;
    // Un intento reciente (fallido, o un "cambio a BMV/SIC" que el proxy no pudo dar) no se repite enseguida
    const lastAttempt = historyAttemptAt.get(item.ticker) || 0;
    const retryAfter = shouldUpgradeToSic && cached?.closes ? sixHours : HISTORY_RETRY_AFTER_FAIL_MS;
    if (!force && now - lastAttempt < retryAfter) return false;
    return true;
  });
  toFetch.forEach((item) => historyAttemptAt.set(item.ticker, now));

  // Descarga en paralelo con un máximo de HISTORY_CONCURRENCY a la vez (antes era uno por uno:
  // con 10 activos y respuestas lentas podía tardar más de un minuto).
  let fetchedCount = 0;
  await runWithConcurrency(toFetch, HISTORY_CONCURRENCY, async (item) => {
    const series = await fetchAssetHistoricalSeries(item.ticker, item.assetType, item.currency, marketSettings);
    if (series) {
      updated[item.ticker] = series;
      fetchedCount += 1;
    }
  });

  return { marketHistory: updated, fetchedCount };
}

function lookupCloseOnOrBefore(closesMap, sortedDates, targetISO) {
  if (!closesMap || sortedDates.length === 0) return null;
  if (closesMap[targetISO] > 0) return closesMap[targetISO];
  // Búsqueda binaria de la fecha de mercado más reciente <= targetISO (fines de semana / festivos)
  let lo = 0;
  let hi = sortedDates.length - 1;
  let best = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (sortedDates[mid] <= targetISO) {
      best = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return best >= 0 ? closesMap[sortedDates[best]] : null;
}

/**
 * Construye la serie temporal interactiva del portafolio para los plazos 1S, 1M, 3M, 1A y Todo.
 * Combina cotizaciones en vivo, cierres históricos reales (Binance / Twelve Data),
 * interés compuesto diario en Renta Fija y snapshots diarios guardados en SQLite.
 */
export function buildPortfolioChartSeries(
  investments = [],
  marketQuotes = {},
  marketSettings = {},
  rangeKey = '1M',
  portfolioHistory = [],
  marketHistory = {}
) {
  const rangeMeta = PORTFOLIO_CHART_RANGES.find((r) => r.key === rangeKey) || PORTFOLIO_CHART_RANGES[1];
  const portfolio = computePortfolioSummary(investments, marketQuotes, marketSettings);
  const usdMxn = portfolio.usdMxn;
  const todayISO = getTodayISO();
  const yesterdayISO = addDaysISO(todayISO, -1);

  if (!investments || investments.length === 0) {
    return {
      range: rangeMeta.key,
      rangeLabel: rangeMeta.fullLabel,
      points: [],
      startValue: 0,
      endValue: 0,
      periodDeltaMXN: 0,
      periodDeltaPct: 0,
      minVal: 0,
      maxVal: 0,
      isPositive: true,
      hasRealMarketHistory: false,
      hasSnapshots: false,
      hasEstimatedPoints: false,
    };
  }

  const evaluatedLots = portfolio.lots;
  const earliestLotDate = evaluatedLots.reduce((minD, l) => {
    const d = l.date || todayISO;
    return !minD || d < minD ? d : minD;
  }, '');

  let startDateISO;
  if (rangeMeta.days == null) {
    const earliestSnap = (portfolioHistory || []).reduce((minD, s) => {
      const d = s.date || todayISO;
      return !minD || d < minD ? d : minD;
    }, '');
    const oldest = [earliestLotDate, earliestSnap].filter(Boolean).sort()[0] || todayISO;
    const minWindowStart = addDaysISO(todayISO, -7);
    startDateISO = oldest < minWindowStart ? oldest : minWindowStart;
  } else {
    startDateISO = addDaysISO(todayISO, -rangeMeta.days);
  }

  const startDt = parseLocalDate(startDateISO);
  const todayDt = parseLocalDate(todayISO);
  const totalDays = Math.max(1, Math.round((todayDt - startDt) / 86400000));

  // Elegir resolución óptima (máximo ~65 puntos para fluidez táctil en iPhone)
  const stepDays = totalDays <= 65 ? 1 : Math.ceil(totalDays / 60);
  const dateSet = new Set();
  for (let offset = 0; offset <= totalDays; offset += stepDays) {
    dateSet.add(addDaysISO(startDateISO, offset));
  }
  dateSet.add(startDateISO);
  dateSet.add(yesterdayISO >= startDateISO ? yesterdayISO : startDateISO);
  dateSet.add(todayISO);

  // Incluir fechas exactas de compra y snapshots guardados dentro del rango
  for (const l of evaluatedLots) {
    if (l.date && l.date >= startDateISO && l.date <= todayISO) {
      dateSet.add(l.date);
    }
  }
  const snapshotMap = new Map();
  for (const s of portfolioHistory || []) {
    if (!s?.date) continue;
    snapshotMap.set(s.date, s);
    if (s.date >= startDateISO && s.date <= todayISO) {
      dateSet.add(s.date);
    }
  }

  const sampleDates = [...dateSet].sort();

  // Pre-ordenar índices de fechas para marketHistory
  const historyIndex = new Map();
  for (const [ticker, entry] of Object.entries(marketHistory || {})) {
    if (!entry?.closes) continue;
    const dates = Object.keys(entry.closes).sort();
    if (dates.length > 0) {
      historyIndex.set(normalizeTicker(ticker), {
        currency: entry.currency === 'MXN' ? 'MXN' : 'USD',
        closes: entry.closes,
        dates,
      });
    }
  }

  let hasRealMarketHistory = false;
  let hasSnapshots = false;
  let hasEstimatedPoints = false;

  const points = sampleDates.map((d) => {
    if (d === todayISO) {
      return {
        date: d,
        valueMXN: portfolio.totalCurrentValueMXN,
        investedMXN: portfolio.totalInvestedMXN,
        gainMXN: portfolio.totalGainMXN,
        isToday: true,
      };
    }

    const dDt = parseLocalDate(d);
    let valueMXN = 0;
    let investedMXN = 0;
    let usedMarketHistOnDay = false;
    let usedEstimateOnDay = false; // algún precio de este día se interpoló (sin dato real)

    for (const lot of evaluatedLots) {
      const lotDate = lot.date || todayISO;
      if (lotDate > d) continue;

      const fx = lot.currency === 'USD' ? usdMxn : 1;
      const qty = Math.max(0, Number(lot.quantity) || 0);
      investedMXN = round2(investedMXN + lot.investedMXN);

      if (lot.assetType === 'renta_fija') {
        const annualRate = Math.max(0, Number(lot.annualRate) || 0);
        const daysHeld = Math.max(0, Math.floor((dDt - parseLocalDate(lotDate)) / 86400000));
        const factor = Math.pow(1 + annualRate / 100 / 365, daysHeld);
        valueMXN = round2(valueMXN + lot.investedNative * factor * fx);
        continue;
      }

      const ticker = normalizeTicker(lot.ticker);
      const hist = historyIndex.get(ticker);
      let priceNative = null;

      if (hist) {
        const closeRaw = lookupCloseOnOrBefore(hist.closes, hist.dates, d);
        if (closeRaw && closeRaw > 0) {
          if (hist.currency === 'USD' && lot.currency === 'MXN') {
            priceNative = closeRaw * usdMxn;
          } else if (hist.currency === 'MXN' && lot.currency === 'USD') {
            priceNative = closeRaw / usdMxn;
          } else {
            priceNative = closeRaw;
          }
          usedMarketHistOnDay = true;
          hasRealMarketHistory = true;
        }
      }

      if (priceNative === null) {
        const buyPrice = Math.max(0, Number(lot.buyPrice) || 0);
        const currPrice = Math.max(0, Number(lot.currentPriceNative) || buyPrice);
        const quote = marketQuotes?.[ticker];
        const prevClose =
          quote && typeof quote.changePct === 'number' && quote.changePct > -99
            ? currPrice / (1 + quote.changePct / 100)
            : null;

        if (d === yesterdayISO && prevClose !== null && prevClose > 0) {
          priceNative = prevClose;
        } else {
          usedEstimateOnDay = true;
          const buyDt = parseLocalDate(lotDate);
          const spanTotal = Math.max(1, Math.round((todayDt - buyDt) / 86400000));
          const spanCurr = Math.max(0, Math.round((dDt - buyDt) / 86400000));
          const progress = Math.min(1, spanCurr / spanTotal);
          const endAnchor = prevClose && d < yesterdayISO ? prevClose : currPrice;
          priceNative = buyPrice + (endAnchor - buyPrice) * progress;
        }
      }

      valueMXN = round2(valueMXN + qty * priceNative * fx);
    }

    // Si existe un snapshot real guardado para esa fecha y no había histórico de mercado por ticker,
    // priorizamos el snapshot real capturado ese día (si coincide aproximadamente en invertido).
    const snap = snapshotMap.get(d);
    if (snap && snap.totalValueMXN >= 0) {
      hasSnapshots = true;
      const invCloseEnough = Math.abs((Number(snap.totalInvestedMXN) || 0) - investedMXN) < Math.max(5, investedMXN * 0.05);
      if (!usedMarketHistOnDay && invCloseEnough) {
        valueMXN = round2(Number(snap.totalValueMXN) || 0);
        usedEstimateOnDay = false; // valor real guardado ese día
      }
    }
    if (usedEstimateOnDay) hasEstimatedPoints = true;

    return {
      date: d,
      valueMXN: round2(valueMXN),
      investedMXN: round2(investedMXN),
      gainMXN: round2(valueMXN - investedMXN),
      isToday: false,
      isEstimated: usedEstimateOnDay,
    };
  });

  const endPoint = points[points.length - 1];
  const firstPoint = points[0];
  const startValue = firstPoint ? firstPoint.valueMXN : 0;
  const endValue = endPoint ? endPoint.valueMXN : 0;

  // Rendimiento real del periodo (descuenta nuevas aportaciones para no inflar la ganancia)
  const startGain = firstPoint ? firstPoint.gainMXN : 0;
  const endGain = endPoint ? endPoint.gainMXN : 0;
  const netDeposits = round2((endPoint?.investedMXN || 0) - (firstPoint?.investedMXN || 0));
  const capitalBase = round2(startValue + Math.max(0, netDeposits));
  const periodDeltaMXN = round2(endGain - startGain);
  const periodDeltaPct = capitalBase > 0 ? round2((periodDeltaMXN / capitalBase) * 100) : 0;

  const values = points.map((p) => p.valueMXN);
  const minVal = Math.min(...values);
  const maxVal = Math.max(...values);

  return {
    range: rangeMeta.key,
    rangeLabel: rangeMeta.fullLabel,
    points,
    startValue,
    endValue,
    periodDeltaMXN,
    periodDeltaPct,
    minVal,
    maxVal,
    isPositive: periodDeltaMXN >= 0,
    hasRealMarketHistory,
    hasSnapshots,
    hasEstimatedPoints,
  };
}
