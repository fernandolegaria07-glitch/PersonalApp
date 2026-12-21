import { test, expect, openApp, goTab } from './helpers.mjs';

const SECTIONS = [
  ['registro', 'Registro', 'Capturar'],
  ['contabilidad', 'Contabilidad', 'Cuentas T'],
  ['presupuestos', 'Presupuestos', 'Límite mensual'],
  ['amortizacion', 'Amortización', 'Planes'],
  ['proyeccion', 'Proyección', 'Saldo'],
  ['informes', 'Informes', 'Balance General'],
  ['inversiones', 'Inversiones', 'Mi Portafolio'],
  ['rendimientos', 'Cuentas que rinden', 'Cuenta que rinde'],
  ['metas', 'Metas de ahorro', 'Nueva meta'],
  ['tareas', 'Tareas', 'tareas'],
  ['analisis', 'Análisis financiero', 'Cargar documento'],
  ['resumen', 'Resumen', 'PATRIMONIO TOTAL'],
];

test('la app abre en el Resumen', async ({ page }) => {
  await openApp(page);
  await expect(page.locator('#header-title')).toHaveText('Resumen');
  await expect(page.locator('#backup-reminder')).toHaveCount(0); // sin datos no hay aviso de respaldo
});

test('todas las secciones del menú abren con su contenido', async ({ page }) => {
  await openApp(page);
  for (const [tab, title, text] of SECTIONS) {
    await goTab(page, tab);
    await expect(page.locator('#header-title'), tab).toHaveText(title);
    await expect(page.locator('main'), tab).toContainText(text, { ignoreCase: true });
    await expect(page.locator('main'), tab).not.toContainText('No se pudo abrir');
  }
});
