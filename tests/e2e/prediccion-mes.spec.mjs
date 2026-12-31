import { test, expect, openApp, capture, goTab } from './helpers.mjs';

test('sin gastos no hay predicción; con gastos aparece "Vas para…" con su explicación', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-10T12:00:00'));
  await openApp(page);
  await expect(page.locator('#spend-forecast')).toHaveCount(0);

  await capture(page, 'gasto', { concept: 'Tacos', amount: 310, secondary: 'acc_banco' });
  await goTab(page, 'resumen');
  const card = page.locator('#spend-forecast');
  // Sin historial: solo el ritmo → $310 en 10 días × 31 días
  await expect(card).toContainText('Vas para $961.00');
  await expect(card).toContainText('llevas $310.00 (día 10 de 31)');
  await expect(card).toContainText('Con tu ritmo de este mes');
});
