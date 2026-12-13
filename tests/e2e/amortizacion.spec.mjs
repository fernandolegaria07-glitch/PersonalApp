import { test, expect, openApp, goTab, capture, closeIfOpen } from './helpers.mjs';

/**
 * Pagar una cuota de amortización registra el asiento en Contabilidad (QA diciembre 2026).
 */

test('pagar una cuota crea su asiento y desmarcarla lo quita', async ({ page }) => {
  const dialogs = [];
  page.on('dialog', (d) => {
    dialogs.push(d.message());
    d.accept();
  });
  await openApp(page);
  await capture(page, 'ingreso', { concept: 'Sueldo', amount: 30000, secondary: 'acc_banco' });

  await goTab(page, 'amortizacion');
  await page.locator('#btn-new-plan').first().click();
  await page.fill('#pl-name', 'Laptop');
  await page.fill('#pl-principal', '12000');
  await page.fill('#pl-months', '6');
  await page.fill('#pl-rate', '24');
  await page.fill('#pl-start', '2026-06-10');
  await page.locator('#plan-form [type=submit]').click();
  await closeIfOpen(page);

  const firstQuota = page.locator('[data-toggle-quota$="::1"]');
  await firstQuota.click();
  const sheet = page.locator('#modal-sheet');
  await expect(sheet).toContainText('Pagar cuota 1/6');
  await expect(sheet).toContainText('Intereses');
  await page.selectOption('#qp-from', 'acc_banco');
  await page.fill('#qp-date', '2026-06-10');
  await page.locator('#quota-pay-form [type=submit]').click();
  await expect(page.locator('.toast')).toContainText('Cuota #1 pagada');
  await expect(firstQuota).toHaveClass(/checked/);

  // El pago está en el Libro Diario y la partida doble sigue cuadrada
  await goTab(page, 'contabilidad');
  await page.click('[data-contasub="diario"]');
  await expect(page.locator('main')).toContainText('Laptop · Cuota 1/6');
  await page.click('[data-contasub="cuentas-t"]');
  await expect(page.locator('main')).toContainText('Partida doble cuadrada');
  await expect(page.locator('main')).toContainText('Intereses de deudas');

  // Desmarcar: avisa y quita el asiento
  await goTab(page, 'amortizacion');
  await page.locator('[data-toggle-quota$="::1"]').click();
  await expect.poll(() => dialogs.at(-1) || '').toContain('Se quitará también el asiento');
  await expect(page.locator('[data-toggle-quota$="::1"]')).not.toHaveClass(/checked/);
  await goTab(page, 'contabilidad');
  await page.click('[data-contasub="diario"]');
  await expect(page.locator('main')).not.toContainText('Laptop · Cuota 1/6');
});

test('"Solo marcarla" no crea asiento (para quien ya registró el pago a mano)', async ({ page }) => {
  await openApp(page);
  await goTab(page, 'amortizacion');
  await page.locator('#btn-new-plan').first().click();
  await page.fill('#pl-name', 'Celular');
  await page.fill('#pl-principal', '6000');
  await page.fill('#pl-start', '2026-06-10');
  await page.locator('#plan-form [type=submit]').click();
  await closeIfOpen(page);

  await page.locator('[data-toggle-quota$="::1"]').click();
  await page.click('#qp-only-mark');
  await expect(page.locator('.toast')).toContainText('sin asiento');
  await expect(page.locator('[data-toggle-quota$="::1"]')).toHaveClass(/checked/);
  await goTab(page, 'contabilidad');
  await page.click('[data-contasub="diario"]');
  await expect(page.locator('main')).not.toContainText('Celular · Cuota');
});
