import { test, expect, openApp, goTab, closeIfOpen } from './helpers.mjs';

/**
 * Deshacer una venta desde Inversiones (QA diciembre 2026).
 */

test('deshacer una venta regresa los títulos y el dinero, y la contabilidad sigue cuadrada', async ({ page }) => {
  const dialogs = [];
  page.on('dialog', (d) => {
    dialogs.push(d.message());
    d.accept();
  });
  await openApp(page);
  const main = page.locator('main');

  await goTab(page, 'inversiones');
  await page.click('#btn-gbm-fund');
  await page.click('[data-gbmmode="inicial"]');
  await page.fill('#gbm-amt', '20000');
  await page.fill('#gbm-date', '2026-02-01');
  await page.locator('#gbm-cash-form [type=submit]').click();
  await page.click('#btn-inv-add');
  await page.selectOption('#inv-currency', 'MXN');
  await page.fill('#inv-ticker', 'AMXB');
  await page.fill('#inv-name', 'América Móvil');
  await page.fill('#inv-qty', '100');
  await page.fill('#inv-buy-price', '15');
  await page.fill('#inv-date', '2026-03-01');
  await page.selectOption('#inv-source-acc', 'acc_gbm_cash');
  await page.locator('#inv-form [type=submit]').click();
  await closeIfOpen(page);
  await expect(main).toContainText('$18,500.00'); // disponible en GBM+

  await page.locator('[data-sell-holding*="AMXB"]').first().click();
  await page.fill('#sell-qty', '40');
  await page.fill('#sell-date', '2026-11-15');
  await page.fill('#sell-gross', '800');
  await page.locator('#sell-inv-form [type=submit]').click();
  await expect(main).toContainText('Ventas realizadas (1)');
  await expect(main).toContainText('$19,300.00');

  await page.locator('[data-undo-sale]').first().click();
  await expect.poll(() => dialogs.at(-1) || '').toContain('¿Deshacer la venta de 40 AMXB');
  await expect(page.locator('.toast')).toContainText('Venta de AMXB deshecha');
  await expect(main).not.toContainText('Ventas realizadas');
  await expect(main).toContainText('$18,500.00');
  await expect(main).toContainText('100');

  await goTab(page, 'contabilidad');
  await page.click('[data-contasub="cuentas-t"]');
  await expect(main).toContainText('Partida doble cuadrada');
});
