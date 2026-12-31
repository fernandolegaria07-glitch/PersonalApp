import { test, expect, openApp, capture, goTab } from './helpers.mjs';

async function openNewExpense(page) {
  await goTab(page, 'resumen');
  await page.click('[data-quick="gasto"]');
}

test('la IA sugiere la categoría desde el primer día y aprende de tus gastos', async ({ page }) => {
  await openApp(page);

  // Sin historial: los ejemplos de arranque ya reconocen Netflix
  await openNewExpense(page);
  await page.fill('#tx-concept', 'Netflix');
  await expect(page.locator('#tx-primary')).toHaveValue('acc_servicios');
  await expect(page.locator('#tx-ai-hint')).toContainText('Sugerido por tu IA');
  await page.click('#close-modal');

  // Aprende algo propio: para ti "Kiosko" es Escuela
  for (const c of ['Kiosko copias', 'Kiosko engargolado', 'Kiosko impresiones']) {
    await openNewExpense(page);
    await page.fill('#tx-concept', c);
    await page.fill('#tx-amount', '20');
    await page.selectOption('#tx-primary', 'acc_escuela');
    await page.locator('#tx-form [type=submit]').click();
    await expect(page.locator('#modal-backdrop')).toBeHidden();
  }
  await openNewExpense(page);
  await page.fill('#tx-concept', 'kiosko');
  await expect(page.locator('#tx-primary')).toHaveValue('acc_escuela');
});

test('si eliges la categoría a mano, la IA ya no la cambia', async ({ page }) => {
  await openApp(page);
  await openNewExpense(page);
  await page.selectOption('#tx-primary', 'acc_ocio');
  await page.fill('#tx-concept', 'Netflix');
  await page.waitForTimeout(400);
  await expect(page.locator('#tx-primary')).toHaveValue('acc_ocio');
  await expect(page.locator('#tx-ai-hint')).toHaveText('');
});

test('al editar un gasto no aparece la sugerencia', async ({ page }) => {
  await openApp(page);
  await capture(page, 'gasto', { concept: 'Spotify', amount: 99, secondary: 'acc_banco' });
  await goTab(page, 'registro');
  await page.locator('main').getByText('Spotify').first().click();
  await expect(page.locator('#tx-concept')).toHaveValue('Spotify');
  await expect(page.locator('#tx-ai-hint')).toHaveCount(0);
});
