import { test, expect, openApp, goTab, closeIfOpen } from './helpers.mjs';

/**
 * Alertas de precio con la actualización automática cada minuto:
 * la notificación dice el mensaje real, suena una vez (no cada hora) y vuelve a sonar
 * cuando el precio cruza otra vez. Binance simulado y reloj falso.
 *
 * Nota: el reloj falso también adelanta el tiempo límite de cada consulta; por eso se avanza
 * de minuto en minuto esperando a que termine cada descarga, y las horas se saltan con
 * setSystemTime (que mueve la hora sin disparar temporizadores).
 */
test('alerta de precio: mensaje correcto, sin repetirse, y de nuevo al volver a cruzar', async ({ page }) => {
  const start = new Date('2026-12-14T16:00:00Z').getTime();
  await page.clock.install({ time: start });
  await page.addInitScript(() => {
    window.__notifs = [];
    window.Notification = class {
      static permission = 'granted';
      static requestPermission() {
        return Promise.resolve('granted');
      }
      constructor(title, opts) {
        window.__notifs.push({ title, body: opts?.body || '' });
      }
    };
  });

  let btcPrice = 100000;
  let calls = 0;
  await page.route('https://api.binance.com/api/v3/ticker/24hr**', (route) => {
    calls += 1;
    return route.fulfill({
      headers: { 'Access-Control-Allow-Origin': '*' },
      json: { lastPrice: String(btcPrice), priceChangePercent: '0.5' },
    });
  });

  /** Avanza un minuto y espera a que la descarga automática termine de dibujarse. */
  const nextRefresh = async () => {
    const before = calls;
    await page.clock.runFor(61_000);
    await expect.poll(() => calls).toBeGreaterThan(before);
    await expect(page.locator('main')).toContainText(`$${btcPrice.toLocaleString('en-US')}.00`);
  };
  const notifs = () => page.evaluate(() => window.__notifs);

  await openApp(page);
  await goTab(page, 'inversiones');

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
  await closeIfOpen(page);

  await page.click('#btn-new-palert');
  await page.fill('#pa-ticker', 'BTC');
  await page.selectOption('#pa-condition', 'above');
  if (await page.locator('#pa-currency').count()) await page.selectOption('#pa-currency', 'USD');
  await page.fill('#pa-target', '95000');
  await page.locator('#price-alert-form [type=submit]').click();
  await closeIfOpen(page);

  // Primer precio: la alerta suena con su mensaje real (antes decía "Prueba de notificación… Pasivo")
  await nextRefresh();
  await expect.poll(async () => (await notifs()).length).toBe(1);
  const [first] = await notifs();
  expect(first.title).toContain('Alerta de precio');
  expect(first.body).toContain('BTC subió');
  expect(first.body).not.toContain('Pasivo');

  // Dos horas después, la condición sigue cumpliéndose: no se repite (antes sonaba cada hora)
  await page.clock.setSystemTime(start + 2 * 60 * 60_000);
  await nextRefresh();
  await nextRefresh();
  expect((await notifs()).length).toBe(1);

  // Baja de la meta y luego vuelve a cruzarla: suena otra vez
  btcPrice = 90000;
  await nextRefresh();
  btcPrice = 99000;
  await nextRefresh();
  await expect.poll(async () => (await notifs()).length).toBe(2);
  expect((await notifs())[1].body).toContain('BTC subió');
});
