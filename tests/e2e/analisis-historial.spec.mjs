/**
 * Historial del Análisis financiero: guardar, seguir ahí al volver a abrir la app,
 * abrir uno guardado, seleccionar, comparar y borrar.
 */
import { fileURLToPath } from 'node:url';
import { test, expect, openApp, goTab } from './helpers.mjs';

const ES_PDF = fileURLToPath(new URL('../fixtures/estado-financiero-es.pdf', import.meta.url));
const EN_PDF = fileURLToPath(new URL('../fixtures/financial-statements-en.pdf', import.meta.url));

async function analyzeAndSave(page, path, { company, price }) {
  await page.setInputFiles('#fa-file-input', path);
  await page.click('#fa-start');
  await expect(page.locator('.fa-summary')).toBeVisible({ timeout: 30_000 });
  await page.fill('#fa-company', company);
  await page.fill('#fa-price', price);
  await page.click('#fa-save');
  await expect(page.locator('#toast')).toContainText('guardado en el historial');
}

const rows = (page) => page.locator('#fa-history .fa-hist-row');

test('guardar dos empresas, volver a abrir la app, comparar y borrar', async ({ page }) => {
  page.on('dialog', (d) => d.accept());
  await openApp(page);
  await goTab(page, 'analisis');
  await expect(page.locator('#fa-history')).toHaveCount(0); // sin nada guardado no aparece

  await analyzeAndSave(page, ES_PDF, { company: 'Grupo Ejemplo', price: '54.60' });
  await expect(page.locator('#fa-save')).toContainText('Guardar cambios');
  await expect(page.locator('#fa-delete-one')).toBeVisible();
  await page.click('#fa-clear');
  await analyzeAndSave(page, EN_PDF, { company: 'Example Tech', price: '219' });
  await page.click('#fa-clear');
  await expect(rows(page)).toHaveCount(2);
  await expect(rows(page).first()).toContainText('Example Tech · 2025'); // el más reciente arriba

  // Cerrar y volver a abrir la app: el historial sigue ahí
  await page.waitForTimeout(600);
  await page.reload();
  await expect(page.locator('main')).toContainText('Patrimonio total', { ignoreCase: true });
  await goTab(page, 'analisis');
  await expect(rows(page)).toHaveCount(2);

  // Abrir uno guardado: muestra su análisis completo sin volver a leer el PDF
  await page.click('[data-hist-open] >> text=Grupo Ejemplo');
  await expect(page.locator('.fa-file-name')).toHaveText('Grupo Ejemplo');
  await expect(page.locator('.fa-file-meta')).toContainText('Del historial');
  await expect(page.locator('#fa-start')).toHaveCount(0);
  await expect(page.locator('#fa-price')).toHaveValue('54.60');
  await expect(page.locator('.fa-ratio[data-ratio="pe"] .fa-ratio-value')).toHaveText('20.00x');
  await expect(page.locator('#fa-f-revenue')).toHaveValue('950,000');
  await expect(page.locator('.fa-source').filter({ hasText: 'Página 3' }).first()).toBeVisible();

  // Cambiar el precio y guardar cambios (no se duplica)
  await page.fill('#fa-price', '60');
  await page.click('#fa-save');
  await expect(page.locator('#toast')).toContainText('Cambios guardados');
  await expect(rows(page)).toHaveCount(2);
  await page.click('#fa-clear');

  // Seleccionar y comparar
  await page.click('#fa-select-toggle');
  await expect(page.locator('#fa-compare')).toBeDisabled();
  await page.locator('[data-hist-check]').nth(0).check();
  await expect(page.locator('#fa-compare')).toBeDisabled(); // con 1 no se puede
  await page.locator('[data-hist-check]').nth(1).check();
  await expect(page.locator('#fa-compare')).toBeEnabled();
  await page.click('#fa-compare');
  const table = page.locator('table.fa-compare');
  await expect(table.locator('thead th')).toHaveText(['Razón', /Grupo Ejemplo/, /Example Tech/]);
  // Grupo Ejemplo va primero: es el último que se guardó
  await expect(table.locator('tr[data-row="pe"] td').nth(0)).toContainText('21.98x'); // 60 / 2.73
  await expect(table.locator('tr[data-row="pe"] td').nth(0)).toHaveClass(/is-best/); // más barata que 30x
  await expect(table.locator('tr[data-row="pe"] td').nth(1)).toContainText('30.00x');
  await expect(table.locator('tr[data-row="roe"] td').nth(1)).toHaveClass(/is-best/); // Example Tech 155%
  await expect(table.locator('tr[data-row="total"] td')).toHaveCount(2);
  await expect(page.locator('.fa-insights')).toContainText('menos endeudada');
  await page.click('#fa-compare-back');

  // Borrar los seleccionados (pide confirmación)
  await expect(page.locator('[data-hist-check]:checked')).toHaveCount(2);
  await page.locator('[data-hist-check]').nth(0).uncheck();
  await page.click('#fa-delete-selected');
  await expect(page.locator('#toast')).toContainText('Análisis borrado');
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page).first()).toContainText('Grupo Ejemplo'); // se borró Example Tech, el que seguía palomeado

  // Borrar el último desde adentro
  await rows(page).first().click();
  await page.click('#fa-delete-one');
  await expect(page.locator('#fa-history')).toHaveCount(0);
  await expect(page.locator('#fa-dropzone')).toBeVisible();
});

test('si cancelo la confirmación no se borra nada', async ({ page }) => {
  await openApp(page);
  await goTab(page, 'analisis');
  await analyzeAndSave(page, ES_PDF, { company: 'Grupo Ejemplo', price: '54.60' });
  page.once('dialog', (d) => d.dismiss());
  await page.click('#fa-delete-one');
  await expect(rows(page)).toHaveCount(1);
});
