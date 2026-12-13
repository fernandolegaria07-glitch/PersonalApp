/**
 * Cloudflare Worker gratuito ($0/mes, 100,000 consultas/día) para cotizaciones reales
 * de la Bolsa Mexicana de Valores (BMV) y SIC México en MXN vía Yahoo Finance.
 *
 * No guarda datos de usuarios ni requiere API keys.
 *
 * Endpoints:
 *   GET /quote?symbol=VOO.MX       -> Precio actual e intradía en MXN
 *   GET /history?symbol=VOO.MX     -> Cierres diarios del último año en MXN
 *   GET /fx                        -> Tipo de cambio spot USD/MXN (MXN=X)
 *
 * Solo responde a páginas de los orígenes permitidos, para que otro sitio no gaste tu cuota gratuita.
 * Para usar otro dominio (p. ej. Vercel), define la variable ALLOWED_ORIGINS en Cloudflare
 * con los orígenes separados por comas: https://mi-app.vercel.app,https://otro.dominio
 */

const DEFAULT_ALLOWED_ORIGINS = ['https://fernandolegaria07-glitch.github.io'];
// Pruebas locales en cualquier puerto
const LOCAL_ORIGIN = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;
const HISTORY_RANGES = new Set(['1mo', '3mo', '6mo', 'ytd', '1y', '2y', '5y']);

function allowedOrigins(env) {
  const custom = String(env?.ALLOWED_ORIGINS || '')
    .split(',')
    .map((o) => o.trim().replace(/\/+$/, ''))
    .filter(Boolean);
  return custom.length > 0 ? custom : DEFAULT_ALLOWED_ORIGINS;
}

/** null = sin encabezado Origin (curl, navegador directo): se permite, no es una página ajena. */
function isOriginAllowed(origin, env) {
  if (!origin) return true;
  return LOCAL_ORIGIN.test(origin) || allowedOrigins(env).includes(origin);
}

function corsHeaders(origin) {
  return {
    ...(origin ? { 'Access-Control-Allow-Origin': origin, Vary: 'Origin' } : {}),
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Content-Type': 'application/json; charset=utf-8',
  };
}

function jsonResponse(payload, status = 200, cacheSeconds = 60, origin = null) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      ...corsHeaders(origin),
      'Cache-Control': `public, max-age=${cacheSeconds}`,
    },
  });
}

async function fetchYahooChart(symbol, range = '5d', interval = '1d') {
  const clean = String(symbol || '').trim().toUpperCase();
  if (!clean || !/^[A-Z0-9.\-=^]{1,24}$/.test(clean)) {
    throw new Error('Símbolo inválido');
  }
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(clean)}?range=${encodeURIComponent(range)}&interval=${encodeURIComponent(interval)}`;
  const res = await fetch(url, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (compatible; BalanceTSICProxy/1.0)',
      'Accept': 'application/json',
    },
    cf: { cacheTtl: range === '1y' ? 3600 : 60, cacheEverything: true },
  });
  if (!res.ok) {
    throw new Error(`Yahoo HTTP ${res.status}`);
  }
  const data = await res.json();
  const result = data?.chart?.result?.[0];
  if (!result?.meta) {
    throw new Error('Ticker no encontrado en Yahoo Finance');
  }
  return result;
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin');
    if (!isOriginAllowed(origin, env)) {
      return new Response(JSON.stringify({ error: 'Origen no permitido' }), {
        status: 403,
        headers: { 'Content-Type': 'application/json; charset=utf-8', Vary: 'Origin' },
      });
    }
    const send = (payload, status, cacheSeconds) => jsonResponse(payload, status, cacheSeconds, origin);

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders(origin) });
    }

    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';

    try {
      if (path === '/' || path === '/health') {
        return send({ ok: true, service: 'BalanceT SIC México Proxy (BMV)' }, 200, 300);
      }

      if (path === '/fx') {
        const result = await fetchYahooChart('MXN=X', '5d', '1d');
        const price = Number(result.meta?.regularMarketPrice);
        if (!(price > 0)) return send({ error: 'Sin tipo de cambio' }, 502, 10);
        return send({
          symbol: 'MXN=X',
          rate: Math.round(price * 10000) / 10000,
          updatedAt: Date.now(),
        }, 200, 60);
      }

      if (path === '/quote') {
        const symbol = url.searchParams.get('symbol') || '';
        const result = await fetchYahooChart(symbol, '5d', '1d');
        const meta = result.meta;
        const price = Number(meta.regularMarketPrice);
        if (!(price > 0)) return send({ error: 'Sin precio disponible' }, 404, 30);

        let changePct = Number(meta.regularMarketChangePercent);
        if (!Number.isFinite(changePct)) {
          const prevClose = Number(meta.chartPreviousClose || meta.previousClose);
          changePct = prevClose > 0 ? ((price - prevClose) / prevClose) * 100 : null;
        }

        return send({
          symbol: meta.symbol,
          exchange: meta.exchangeName || 'MEX',
          currency: String(meta.currency || 'MXN').toUpperCase(),
          price,
          changePct: Number.isFinite(changePct) ? Math.round(changePct * 100) / 100 : null,
          marketTime: meta.regularMarketTime ? meta.regularMarketTime * 1000 : Date.now(),
        }, 200, 60);
      }

      if (path === '/history') {
        const symbol = url.searchParams.get('symbol') || '';
        const range = url.searchParams.get('range') || '1y';
        if (!HISTORY_RANGES.has(range)) {
          return send({ error: `range inválido. Usa: ${[...HISTORY_RANGES].join(', ')}` }, 400, 300);
        }
        const result = await fetchYahooChart(symbol, range, '1d');
        const timestamps = result.timestamp || [];
        const quoteCloses = result.indicators?.quote?.[0]?.close || [];
        const closes = {};

        for (let i = 0; i < timestamps.length; i += 1) {
          const ts = Number(timestamps[i]);
          const val = Number(quoteCloses[i]);
          if (ts > 0 && val > 0) {
            const dt = new Date(ts * 1000);
            const iso = `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
            closes[iso] = Math.round(val * 10000) / 10000;
          }
        }

        return send({
          symbol: result.meta?.symbol,
          currency: String(result.meta?.currency || 'MXN').toUpperCase(),
          provider: 'BMV / SIC',
          closes,
        }, 200, 3600);
      }

      return send({ error: 'Ruta no encontrada. Usa /quote, /history o /fx' }, 404, 60);
    } catch (err) {
      return send({ error: err?.message || 'Error consultando mercado' }, 502, 10);
    }
  },
};
