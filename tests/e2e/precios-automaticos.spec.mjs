import { test, expect, openApp, goTab } from './helpers.mjs';

/**
 * Con la pestaña Inversiones abierta, los precios se piden solos cada minuto
 * y cada activo muestra cuándo se actualizó. Binance se simula; el reloj es falso.
 */
test('precios automáticos cada minuto con su antigüedad', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-12-13T18:00:00Z') });

  let btcPrice = 100000;
  let online = true;
  let calls = 0;
  await page.route('https://api.binance.com/api/v3/ticker/24hr**', (route) => {
    if (!online) return route.abort();
    calls += 1;
    return route.fulfill({
      headers: { 'Access-Control-Allow-Origin': '*' },
      json: { lastPrice: String(btcPrice), priceChangePercent: '1.5' },
    });
  });

  await openApp(page);
  await goTab(page, 'inversiones');
  const main = page.locator('main');

  // Compra de BTC sin asiento contable (solo interesa el precio)
  await page.click('#btn-inv-add');
  await page.selectOption('#inv-type', 'cripto');
  await page.selectOption('#inv-currency', 'USD');
  await page.fill('#inv-ticker', 'BTC');
  await page.fill('#inv-name', 'Bitcoin');
  await page.fill('#inv-qty', '0.01');
  await page.fill('#inv-buy-price', '90000');
  await page.fill('#inv-date', '2026-12-01');
  await page.uncheck('#inv-sync-ledger');
  await page.locator('#inv-form [type=submit]').click();
  await expect(main).toContainText('Precio de compra');
  expect(calls).toBe(0);

  // Al minuto llega el primer precio, sin tocar nada
  await page.clock.runFor(61_000);
  await expect(main).toContainText('$100,000.00');
  await expect(main).toContainText('En vivo');
  await expect(main).toContainText('hace un momento');

  // Al siguiente minuto, otro precio
  btcPrice = 105000;
  await page.clock.runFor(60_000);
  await expect(main).toContainText('$105,000.00');
  expect(calls).toBe(2);

  // Sin conexión: el precio se queda, deja de decir "En vivo" y la antigüedad avanza
  online = false;
  await page.clock.runFor(6 * 60_000);
  // (cada ciclo se agenda después de esperar la red, así que el reloj falso puede ir un minuto atrás)
  await expect(main).toContainText(/Último precio · hace [56] min/);
  await expect(main).not.toContainText('En vivo');

  // Fuera de la pestaña ya no se piden precios
  online = true;
  const before = calls;
  await goTab(page, 'tareas');
  await page.clock.runFor(3 * 60_000);
  expect(calls).toBe(before);
});
