import { test, expect, openApp, capture, goTab } from './helpers.mjs';

test('avisa de un cobro doble, lo explica y "Está bien" lo quita', async ({ page }) => {
  await openApp(page);
  await capture(page, 'gasto', { concept: 'Spotify', amount: 129, secondary: 'acc_banco' });

  // El segundo cobro igual: aviso inmediato
  await goTab(page, 'resumen');
  await page.click('[data-quick="gasto"]');
  await page.fill('#tx-concept', 'Spotify');
  await page.fill('#tx-amount', '129');
  await page.locator('#tx-form [type=submit]').click();
  await expect(page.locator('#toast')).toContainText('Posible cobro doble');

  // En el Resumen queda el aviso con su explicación
  const banner = page.locator('#go-anomalies-banner');
  await expect(banner).toContainText('1 gasto raro para revisar');
  await expect(banner).toContainText('¿Se cobró dos veces?');

  await banner.click();
  await expect(page.locator('#modal-sheet')).toContainText('Posible cobro doble');
  await page.locator('[data-anomaly-ok]').click();
  await expect(page.locator('#modal-backdrop')).toBeHidden();
  await expect(page.locator('#go-anomalies-banner')).toHaveCount(0);

  // Sigue quitado después de recargar (se guarda en el gasto)
  await page.reload();
  await expect(page.locator('main')).toContainText('Patrimonio total', { ignoreCase: true });
  await expect(page.locator('#go-anomalies-banner')).toHaveCount(0);
});

test('un gasto normal no genera aviso', async ({ page }) => {
  await openApp(page);
  await capture(page, 'gasto', { concept: 'Tacos', amount: 120, secondary: 'acc_banco' });
  await goTab(page, 'resumen');
  await expect(page.locator('#go-anomalies-banner')).toHaveCount(0);
});
