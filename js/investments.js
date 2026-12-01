/**
 * Motor de Inversiones, Cotizaciones en Vivo y Reporte Mensual
 * Soporta: Acciones, ETFs, FIBRAs, Criptomonedas y Renta Fija (CETES / SOFIPOs).
 */
import { round2, formatCurrency, getTodayISO, getCurrentMonthISO, parseLocalDate } from './accounting.js';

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

export function normalizeTicker(raw) {
  return String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '');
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
  const fx = currency === 'USD' ? usdMxn : 1;
  const qty = Math.max(0, Number(lot.quantity) || 0);
  const buyPrice = Math.max(0, Number(lot.buyPrice) || 0);
  const investedNative = round2(Number(lot.totalInvested) || qty * buyPrice);
  const investedMXN = round2(investedNative * fx);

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
  };
}

/**
 * Consolida el portafolio agrupando compras por ticker/activo.
 */
export function computePortfolioSummary(investments = [], marketQuotes = {}, marketSettings = {}) {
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
      lots: [],
    };

    existing.totalQuantity = round2(existing.totalQuantity + (Number(lot.quantity) || 0));
    existing.totalInvestedNative = round2(existing.totalInvestedNative + lot.investedNative);
    existing.totalInvestedMXN = round2(existing.totalInvestedMXN + lot.investedMXN);
    existing.currentValueNative = round2(existing.currentValueNative + lot.currentValueNative);
    existing.currentValueMXN = round2(existing.currentValueMXN + lot.currentValueMXN);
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
    const avgBuyPriceNative = h.totalQuantity > 0
      ? round2(h.totalInvestedNative / h.totalQuantity)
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

  const holdingsWithWeight = holdings.map((h) => ({
    ...h,
    weightPct: totalCurrentValueMXN > 0 ? Math.round((h.currentValueMXN / totalCurrentValueMXN) * 100) : 0,
  }));

  const totalGainMXN = round2(totalCurrentValueMXN - totalInvestedMXN);
  const totalReturnPct = totalInvestedMXN > 0 ? round2((totalGainMXN / totalInvestedMXN) * 100) : 0;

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

  const allocationByType = [...byTypeMap.values()]
    .sort((a, b) => b.currentValueMXN - a.currentValueMXN)
    .map((item) => ({
      ...item,
      pct: totalCurrentValueMXN > 0 ? Math.round((item.currentValueMXN / totalCurrentValueMXN) * 100) : 0,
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
  monthISO = getCurrentMonthISO()
) {
  const portfolio = computePortfolioSummary(investments, marketQuotes, marketSettings);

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
    last6Months,
    max6MonthValue,
    portfolio,
    insights,
  };
}

/**
 * Obtiene tipo de cambio USD/MXN en vivo (sin API key, CORS habilitado).
 */
export async function fetchUsdMxnRate() {
  try {
    const res = await fetch('https://api.frankfurter.app/latest?from=USD&to=MXN', {
      signal: AbortSignal.timeout(7000),
    });
    if (res.ok) {
      const data = await res.json();
      const rate = Number(data?.rates?.MXN);
      if (rate > 0) return { rate: round2(rate), source: 'Frankfurter (BCE)' };
    }
  } catch {
    // Fallback below
  }

  try {
    const res = await fetch('https://open.er-api.com/v6/latest/USD', {
      signal: AbortSignal.timeout(7000),
    });
    if (res.ok) {
      const data = await res.json();
      const rate = Number(data?.rates?.MXN);
      if (rate > 0) return { rate: round2(rate), source: 'ExchangeRate-API' };
    }
  } catch {
    // Offline
  }

  return null;
}

/**
 * Obtiene precio real de una criptomoneda (Binance + CoinGecko, sin API key, CORS habilitado).
 */
async function fetchCryptoQuote(ticker) {
  const clean = normalizeTicker(ticker).replace(/-USD$|USDT$|USD$/, '');
  if (clean === 'USDT' || clean === 'USDC') {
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
 * Obtiene precio real de Acciones, ETFs y FIBRAs usando Finnhub o Twelve Data (CORS *).
 */
async function fetchEquityQuote(ticker, currency, marketSettings = {}) {
  const clean = normalizeTicker(ticker);
  const finnhubKey = String(marketSettings?.finnhubKey || '').trim();
  const twelveDataKey = String(marketSettings?.twelveDataKey || '').trim();

  // 1. Twelve Data (excelente para EE. UU. y Bolsa Mexicana BMV)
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
          const price = Number(data?.close || data?.price);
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

  // 2. Finnhub (60 consultas/min gratis para acciones y ETFs de EE. UU. — cotiza en USD)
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
export async function refreshAllMarketData(investments = [], marketQuotes = {}, marketSettings = {}) {
  const updatedQuotes = { ...marketQuotes };
  const updatedSettings = { ...marketSettings };
  let fxUpdated = false;
  let updatedCount = 0;
  let skippedEquitiesNeedKey = 0;
  const failedTickers = [];

  // 1. Tipo de cambio USD/MXN
  const fx = await fetchUsdMxnRate();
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

  const hasEquityKey = Boolean(
    String(updatedSettings.finnhubKey || '').trim() ||
    String(updatedSettings.twelveDataKey || '').trim()
  );

  await Promise.all(
    [...uniqueMap.values()].map(async (item) => {
      if (item.assetType === 'cripto') {
        const q = await fetchCryptoQuote(item.ticker);
        if (q) {
          updatedQuotes[item.ticker] = { ...q, updatedAt: Date.now() };
          updatedCount += 1;
        } else {
          failedTickers.push(item.ticker);
        }
      } else {
        if (!hasEquityKey) {
          skippedEquitiesNeedKey += 1;
          return;
        }
        const q = await fetchEquityQuote(item.ticker, item.currency, updatedSettings);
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
    failedTickers,
  };
}
