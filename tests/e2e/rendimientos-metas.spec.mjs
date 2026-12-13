import { test, expect, openApp, goTab, expectLedgerBalanced } from './helpers.mjs';

function isoInDays(days) {
  const d = new Date(Date.now() + days * 86400000);
  return d.toISOString().slice(0, 10);
}

test('cuenta que rinde, pestaña ISR y metas de ahorro ligadas a la cuenta', async ({ page }) => {
  await openApp(page);
  const main = page.locator('main');

  // Cuenta que rinde con dinero que ya tenía
  await goTab(page, 'rendimientos');
  await page.click('#btn-first-yield');
  await page.selectOption('#y-provider', 'DiDi');
  await page.fill('#y-rate', '12');
  await page.fill('#y-initial', '300000');
  await page.selectOption('#y-from', '__inicial');
  await page.locator('#yield-form [type=submit]').click();
  await expect(main).toContainText('DiDi');
  await expect(main).toContainText('$300,000.00');

  // Comparador e ISR
  await page.click('[data-ytab="comparar"]');
  await expect(main).not.toContainText('No se pudo');
  await page.click('[data-ytab="isr"]');
  await expect(main).toContainText('ISR que te retienen', { ignoreCase: true });
  await expect(main).toContainText('¿De dónde sale?');
  await expect(main).toContainText('$213,973.20'); // 5 UMA 2026
  await page.locator('[data-taxmode]').first().selectOption('total');
  await expect(page.locator('.toast')).toContainText('retiene sobre todo el saldo');

  // Metas: una ya cumplida con el saldo de DiDi y otra en curso
  await goTab(page, 'metas');
  await page.click('#btn-first-goal');
  await page.fill('#gl-name', 'Moto');
  await page.click('[data-goal-icon="🏍️"]');
  await page.fill('#gl-target', '30000');
  await page.locator('#goal-form [type=submit]').click();
  await expect(main).toContainText('¡Meta cumplida!');

  await page.click('#btn-new-goal');
  await page.fill('#gl-name', 'Casa');
  await page.fill('#gl-target', '1000000');
  await page.fill('#gl-date', isoInDays(730));
  await page.locator('#goal-form [type=submit]').click();
  await expect(main).toContainText('Casa');
  await expect(main).toContainText('al mes para llegar');
  await expect(main).toContainText('prioridad #2'); // las dos comparten la cuenta de DiDi

  // Tarjeta de metas en el Resumen
  await goTab(page, 'resumen');
  await expect(main).toContainText('Metas de ahorro');
  await expect(main).toContainText('Casa');

  await expectLedgerBalanced(page);
});
