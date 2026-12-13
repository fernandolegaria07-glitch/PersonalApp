import { test, expect, openApp, capture, expectLedgerBalanced, goTab } from './helpers.mjs';

test('ingreso y gastos cuadran en partida doble y se reflejan en el Resumen', async ({ page }) => {
  await openApp(page);
  await capture(page, 'ingreso', { concept: 'Sueldo', amount: 10000, secondary: 'acc_banco' });
  await capture(page, 'gasto', { concept: 'Súper', amount: 1500, secondary: 'acc_banco' });
  await capture(page, 'gasto', { concept: 'Cena con tarjeta', amount: 300, secondary: 'acc_tdc', liability: true });

  await goTab(page, 'resumen');
  const main = page.locator('main');
  await expect(main).toContainText('$8,200.00'); // patrimonio: 8,500 en banco − 300 de tarjeta
  await expect(main).toContainText('$8,500.00'); // efectivo y bancos
  await expect(main).toContainText('$300.00'); // deudas

  await expectLedgerBalanced(page, '$11,800.00');
  await expect(page.locator('main')).toContainText('Libro Diario (3)');
});

test('los datos siguen ahí después de cerrar y volver a abrir la app', async ({ page }) => {
  await openApp(page);
  await capture(page, 'ingreso', { concept: 'Beca', amount: 2500, secondary: 'acc_efectivo' });
  await page.reload();
  await expect(page.locator('main')).toContainText('$2,500.00');
  await expectLedgerBalanced(page, '$2,500.00');
});
