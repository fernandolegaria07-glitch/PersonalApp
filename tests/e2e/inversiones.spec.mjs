import { test, expect, openApp, goTab, closeModal, expectLedgerBalanced } from './helpers.mjs';

/**
 * Recorrido completo de Inversiones. Sin internet el dólar queda en $20.00 (valor por defecto),
 * así que las cifras son siempre las mismas.
 */
test('GBM+, compras en pesos y dólares, precios manuales y venta con ISR', async ({ page }) => {
  await openApp(page);
  await goTab(page, 'inversiones');
  const main = page.locator('main');
  await expect(main).toContainText('USD/MXN: $20.00');

  // Saldo inicial en GBM+
  await page.click('#btn-gbm-fund');
  await page.click('[data-gbmmode="inicial"]');
  await page.fill('#gbm-amt', '50000');
  await page.fill('#gbm-date', '2026-02-01');
  await page.locator('#gbm-cash-form [type=submit]').click();
  await expect(main).toContainText('$50,000.00');

  // Compra en pesos con comisión
  await page.click('#btn-inv-add');
  await page.selectOption('#inv-type', 'accion');
  await page.selectOption('#inv-currency', 'MXN');
  await page.fill('#inv-ticker', 'WALMEX');
  await page.fill('#inv-name', 'Walmart de México');
  await page.fill('#inv-qty', '100');
  await page.fill('#inv-buy-price', '60');
  await page.fill('#inv-date', '2026-03-01');
  await page.selectOption('#inv-source-acc', 'acc_gbm_cash');
  await page.fill('#inv-buy-comm', '10');
  await page.locator('#inv-form [type=submit]').click();
  await expect(main).toContainText('Invertido: $6,010.00');

  // Compra en dólares con su tipo de cambio
  await page.click('#btn-inv-add');
  await page.selectOption('#inv-type', 'etf');
  await page.selectOption('#inv-currency', 'USD');
  await page.fill('#inv-ticker', 'VOO');
  await page.fill('#inv-name', 'Vanguard S&P 500');
  await page.fill('#inv-qty', '2');
  await page.fill('#inv-buy-price', '500');
  await page.fill('#inv-date', '2026-05-10');
  await page.fill('#inv-fx', '17.5');
  await page.selectOption('#inv-source-acc', 'acc_gbm_cash');
  await page.fill('#inv-buy-comm', '0');
  await page.locator('#inv-form [type=submit]').click();
  await expect(main).toContainText('USD @ $17.50');
  await expect(main).toContainText('$23,510.00'); // total invertido
  await expect(main).toContainText('$26,490.00'); // disponible en GBM+

  // Precios manuales
  for (const [ticker, price] of [['WALMEX', '70'], ['VOO', '550']]) {
    await page.locator(`[data-quick-price*="${ticker}"]`).first().click();
    await page.fill('#qp-value', price);
    await page.locator('#qp-value').press('Enter');
  }
  await expect(main).toContainText('+$5,490.00'); // ganancia total

  // Ventanas que solo se abren
  await page.locator('[data-buy-more*="VOO"]').first().click();
  await expect(page.locator('#inv-form')).toBeVisible();
  await closeModal(page);
  await page.click('#btn-new-palert');
  await expect(page.locator('#modal-sheet')).toContainText('alerta', { ignoreCase: true });
  await closeModal(page);

  // Venta parcial con ISR y comisión
  await page.locator('[data-sell-holding*="WALMEX"]').first().click();
  await page.fill('#sell-qty', '40');
  await page.fill('#sell-date', '2026-11-15');
  await page.fill('#sell-gross', '2900');
  await page.fill('#sell-comm', '5');
  await page.locator('#sell-inv-form [type=submit]').click();
  await expect(main).toContainText('Ventas realizadas (1)');
  await expect(main).toContainText('+$5,094.00'); // ganancia total
  await expect(main).toContainText('$29,286.00'); // disponible en GBM+
  await expect(main).toContainText('Entró: $2,796.00');

  // Reporte mensual
  await page.click('[data-invview="reporte_mensual"]');
  await expect(main).not.toContainText('No se pudo');
  await page.click('#inv-month-prev');

  await expectLedgerBalanced(page, '$76,410.00');
});
