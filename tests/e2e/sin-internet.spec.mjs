import { test, expect, openApp, goTab } from './helpers.mjs';

// El service worker guarda la app para usarla sin internet (en el iPhone, Safari hace lo mismo).
test.use({ serviceWorkers: 'allow' });

test('sin internet la app abre y carga secciones que aún no se habían abierto', async ({ page, context, browserName }) => {
  test.skip(browserName === 'webkit', 'El WebKit de Playwright no maneja service workers de forma confiable');
  // Sin reglas de red de Playwright: así el service worker es quien responde (como en el teléfono)
  await page.unrouteAll();
  await openApp(page);
  // Esperar a que el service worker controle la página (la app se recarga sola la primera vez)
  await page.waitForFunction(() => navigator.serviceWorker?.controller, null, { timeout: 20000 });
  await page.waitForLoadState('load');

  await context.setOffline(true);
  const response = await page.reload();
  expect(response?.fromServiceWorker(), 'la página debe venir del service worker').toBe(true);
  await expect(page.locator('main')).toContainText('Patrimonio total', { ignoreCase: true });
  await goTab(page, 'inversiones');
  await expect(page.locator('main')).toContainText('Mi Portafolio');
  const fromSw = await page.evaluate(() =>
    performance.getEntriesByType('resource').filter((e) => /views-investments\.js/.test(e.name)).map((e) => e.workerStart > 0)
  );
  expect(fromSw.length, 'Inversiones se cargó en esta visita').toBeGreaterThan(0);
  await goTab(page, 'informes');
  await expect(page.locator('main')).toContainText('Balance General');
});
