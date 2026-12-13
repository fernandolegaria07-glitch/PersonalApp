import { test, expect, openApp, goTab, closeModal, closeIfOpen, fillSampleData } from './helpers.mjs';

/**
 * Recorrido amplio: llena la app con datos de todo tipo y abre cada sección, sub-pestaña y
 * ventana, en modo claro y oscuro. Sirve sobre todo para que el vigilante de estilos
 * (helpers.mjs → watchUtilityClasses) revise cada pantalla, y para atrapar errores de JavaScript.
 */
test.setTimeout(180_000);

const TABS = ['resumen', 'registro', 'contabilidad', 'presupuestos', 'amortizacion', 'proyeccion', 'informes', 'inversiones', 'rendimientos', 'metas', 'tareas'];

// Sub-pestañas y botones que solo cambian la vista o abren una ventana (nada que borre o exporte)
const SUBTABS = ['[data-regsub]', '[data-contasub]', '[data-tview]', '[data-amtab]', '[data-ytab]', '[data-invview]', '[data-taskcat]', '[data-cfkind]'];
const OPENERS = [
  '#btn-new-account-t', '#btn-new-budget', '#btn-new-plan', '#btn-new-rec', '#btn-new-alert', '#btn-new-yield', '#btn-new-offer',
  '#btn-new-goal', '#btn-new-palert', '#btn-manage-presets', '#btn-gbm-fund', '#btn-gbm-withdraw', '#btn-inv-add', '#btn-inv-api',
  '[data-edit-acc]', '[data-edit-budget]', '[data-edit-plan]', '[data-view-plan]', '[data-edit-rec]', '[data-edit-task]',
  '[data-edit-alert]', '[data-edit-offer]', '[data-edit-palert]', '[data-tx-id]', '[data-t-tx]',
  '[data-yield-edit]', '[data-yield-deposit]', '[data-yield-withdraw]', '[data-yield-adjust]', '[data-yield-rates]',
  '[data-quick-price]', '[data-sell-holding]', '[data-buy-more]', '[data-edit-goal]', '[data-goal-contrib]', '#fab-add',
];

async function clickFirstVisible(page, selector) {
  const el = page.locator(`main ${selector}, #fab-add${selector === '#fab-add' ? '' : ':not(*)'}`).filter({ visible: true }).first();
  if (!(await el.count())) return false;
  await el.click();
  await page.waitForTimeout(120);
  return true;
}

async function tour(page) {
  for (const tab of TABS) {
    await goTab(page, tab);
    for (const sub of [null, ...SUBTABS]) {
      if (sub) {
        const tabs = page.locator(`main ${sub}`).filter({ visible: true });
        const n = await tabs.count();
        if (!n) continue;
        for (let i = 0; i < n; i++) {
          await page.locator(`main ${sub}`).filter({ visible: true }).nth(i).click();
          await page.waitForTimeout(100);
          await closeIfOpen(page);
        }
        continue;
      }
      for (const opener of OPENERS) {
        if (await clickFirstVisible(page, opener)) await closeIfOpen(page);
      }
    }
  }
  // Ventana de captura: cada tipo de asiento
  await goTab(page, 'resumen');
  await page.click('[data-quick="gasto"]');
  for (const k of await page.locator('#modal-sheet [data-txkind]').all()) {
    await k.click();
    await page.waitForTimeout(80);
  }
  await page.click('#btn-modal-multi').catch(() => {});
  await closeIfOpen(page);
  // Ajustes
  await page.click('#btn-settings');
  await page.waitForTimeout(150);
  await closeIfOpen(page);
}

for (const theme of ['light', 'dark']) {
  test(`recorrido completo con datos (modo ${theme === 'light' ? 'claro' : 'oscuro'})`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: theme });
    await openApp(page);
    await fillSampleData(page);
    await tour(page);
    await expect(page.locator('main')).not.toContainText('No se pudo abrir');
  });
}
