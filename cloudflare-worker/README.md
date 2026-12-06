# Proxy gratuito SIC México / BMV para BalanceT ($0 / mes)

Este Worker de Cloudflare te permite obtener **precios reales en MXN de la Bolsa Mexicana (BMV / SIC)** exactamente como en **GBM+ Trading México** (`VOO.MX`, `NVDA.MX`, `AAPL.MX`, `IVVPESOISHRS.MX`, `FMTY14.MX`, `WALMEX.MX`, etc.), además del **histórico de 1 año en pesos** para tu gráfica interactiva — **sin API keys** y **sin guardar datos de ningún usuario**.

## Cómo desplegarlo gratis en 2 minutos
1. Crea una cuenta gratis en [dash.cloudflare.com](https://dash.cloudflare.com).
2. En el menú izquierdo entra a **Workers & Pages** → **Create** → **Create Worker**.
3. Ponle un nombre (ej. `balancet-sic`) y dale **Deploy**.
4. Haz clic en **Edit code**, borra el código de ejemplo, pega el contenido completo de `sic-proxy.js` y presiona **Deploy**.
5. Copia tu URL (ej. `https://balancet-sic.tu-usuario.workers.dev`).
6. En BalanceT ve a **Inversiones → ⚡ API**, pega esa URL en **Proxy SIC México / BMV** y guarda.

## Pruebas rápidas en el navegador
- `https://tu-worker.workers.dev/quote?symbol=VOO.MX`
- `https://tu-worker.workers.dev/quote?symbol=NVDA.MX`
- `https://tu-worker.workers.dev/history?symbol=VOO.MX`
- `https://tu-worker.workers.dev/fx`
