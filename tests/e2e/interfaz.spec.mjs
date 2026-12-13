import { test, expect, openApp, goTab, openSettings } from './helpers.mjs';

/**
 * Tanda 3 del QA de diciembre 2026: interfaz, accesibilidad y seguridad en pantalla.
 */

const activeInModal = (page) => page.evaluate(() => document.getElementById('modal-sheet').contains(document.activeElement));

test('el foco entra al modal, Tab no se sale y al cerrar regresa al botón', async ({ page }) => {
  await openApp(page);
  await page.focus('#btn-settings');
  await page.keyboard.press('Enter');
  await expect(page.locator('#modal-sheet')).toContainText('Seguridad y respaldos', { ignoreCase: true });
  await expect.poll(() => activeInModal(page)).toBe(true);
  // El modal se anuncia con su título
  await expect(page.locator('#modal-backdrop')).toHaveAttribute('aria-labelledby', /.+/);

  for (let i = 0; i < 25; i += 1) {
    await page.keyboard.press('Tab');
    expect(await activeInModal(page)).toBe(true);
  }
  for (let i = 0; i < 5; i += 1) {
    await page.keyboard.press('Shift+Tab');
    expect(await activeInModal(page)).toBe(true);
  }

  await page.keyboard.press('Escape');
  await expect(page.locator('#modal-backdrop')).toBeHidden();
  await expect.poll(() => page.evaluate(() => document.activeElement?.id)).toBe('btn-settings');
});

test('con la app bloqueada, el modal de atrás queda inerte y Escape no lo cierra', async ({ page }) => {
  await openApp(page);
  await openSettings(page);
  await page.click('#sec-pin-set');
  await page.fill('#pin-new', '2580');
  await page.fill('#pin-new2', '2580');
  await page.locator('#pin-form [type=submit]').click();
  await expect(page.locator('.toast')).toContainText('PIN guardado');
  if (await page.locator('#modal-backdrop.hidden').count()) await openSettings(page);

  // Salir de la app (Safari: pagehide) tapa la pantalla
  await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
  await expect(page.locator('#lock-screen')).toBeVisible();
  expect(await page.evaluate(() => document.getElementById('modal-backdrop').inert)).toBe(true);
  expect(await page.evaluate(() => document.getElementById('drawer-backdrop').inert)).toBe(true);
  await expect(page.locator('#modal-backdrop')).toBeHidden(); // visibility: hidden

  await page.keyboard.press('Escape');
  // Desbloquear: al volver pide el PIN (o quita la cubierta si aún no toca)
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  if (await page.locator('#lock-screen [data-k="ok"]').count()) {
    for (const d of '2580') await page.click(`#lock-screen [data-k="${d}"]`);
    await page.click('#lock-screen [data-k="ok"]');
  }
  await expect(page.locator('#lock-screen')).toBeHidden();
  // El modal sigue abierto (Escape no hizo nada) y ya se puede usar
  await expect(page.locator('#modal-backdrop')).toBeVisible();
  expect(await page.evaluate(() => document.getElementById('modal-backdrop').inert)).toBe(false);
});

test('sin movimientos, el Resumen no muestra "+$0.00" ni "-$0.00"', async ({ page }) => {
  await openApp(page);
  const text = await page.locator('main').innerText();
  expect(text).not.toContain('+$0.00');
  expect(text).not.toContain('-$0.00');
});

test('las Cuentas T caben en un teléfono de 320 px', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await openApp(page);
  await page.click('#btn-load-demo');
  await expect(page.locator('.toast')).toContainText('ejemplo');
  await goTab(page, 'contabilidad');
  await page.click('[data-contasub="cuentas-t"]');
  await page.click('[data-tview="cards"]');
  await page.click('[data-ttype="all"]');
  await page.click('[data-tact="all"]');
  await expect(page.locator('.t-card').first()).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  // Los botones de cada tarjeta quedan dentro de la pantalla
  const right = await page.locator('.t-card').first().evaluate((el) => el.getBoundingClientRect().right);
  expect(right).toBeLessThanOrEqual(320);
});

test('un respaldo con HTML en el ícono o el nombre no ejecuta nada', async ({ page }, testInfo) => {
  await openApp(page);
  const backup = {
    app: 'BalanceT-ContaFlash',
    version: 3,
    data: {
      accounts: [
        {
          id: 'acc_trampa',
          code: '109',
          type: 'activo',
          name: 'Trampa <img src=x onerror="window.__xss=1">',
          icon: '<img src=x onerror="window.__xss=2">',
        },
      ],
      transactions: [],
    },
  };
  const { writeFile } = await import('node:fs/promises');
  const file = testInfo.outputPath('respaldo-trampa.json');
  await writeFile(file, JSON.stringify(backup));
  await page.setInputFiles('#backup-file-input', file);
  await page.click('#btn-confirm-restore');
  await expect(page.locator('#modal-backdrop')).toBeHidden();

  // Lugares que pintaban el ícono o el nombre sin escapar
  await goTab(page, 'contabilidad');
  await page.click('[data-contasub="cuentas-t"]');
  await page.click('[data-tview="cards"]');
  await page.click('[data-ttype="all"]');
  await page.click('[data-tact="all"]');
  await expect(page.locator('main')).toContainText('Trampa');
  await goTab(page, 'rendimientos');
  await page.click('#btn-new-yield');
  await page.click('[data-ymode="convertir"]');
  await expect(page.locator('#y-existing')).toContainText('Trampa');

  expect(await page.evaluate(() => window.__xss)).toBeUndefined();
  expect(await page.locator('img[src="x"]').count()).toBe(0);
});
