/**
 * Análisis financiero: cargar un PDF, limpiar, analizar y corregir datos.
 * Los PDF de prueba (tests/fixtures) son estados financieros inventados, uno en español y otro en inglés.
 */
import { fileURLToPath } from 'node:url';
import { test, expect, openApp, goTab } from './helpers.mjs';

const ES_PDF = fileURLToPath(new URL('../fixtures/estado-financiero-es.pdf', import.meta.url));
const EN_PDF = fileURLToPath(new URL('../fixtures/financial-statements-en.pdf', import.meta.url));

async function loadPdf(page, path) {
  await page.setInputFiles('#fa-file-input', path);
  await expect(page.locator('.fa-file-name')).toBeVisible();
}

async function analyze(page) {
  await page.click('#fa-start');
  await expect(page.locator('.fa-summary')).toBeVisible({ timeout: 30_000 });
}

const card = (page, id) => page.locator(`.fa-ratio[data-ratio="${id}"]`);

test('el apartado está en el menú lateral, sin botón + y con la zona para cargar', async ({ page }) => {
  await openApp(page);
  await goTab(page, 'analisis');
  await expect(page.locator('#header-title')).toHaveText('Análisis financiero');
  await expect(page.locator('#fa-dropzone')).toContainText('Cargar documento');
  await expect(page.locator('#fa-dropzone')).toContainText('arrastra tu documento');
  await expect(page.locator('#fab-add')).toBeHidden();
  // Sin documento todavía no hay botones de Limpiar / Comenzar
  await expect(page.locator('#fa-start')).toHaveCount(0);
  await goTab(page, 'resumen');
  await expect(page.locator('#fab-add')).toBeVisible();
});

test('cargar, limpiar y volver a cargar', async ({ page }) => {
  await openApp(page);
  await goTab(page, 'analisis');
  await loadPdf(page, ES_PDF);
  await expect(page.locator('.fa-file-name')).toHaveText('estado-financiero-es.pdf');
  await expect(page.locator('#fa-clear')).toBeVisible();
  await expect(page.locator('#fa-start')).toHaveText(/Comenzar análisis/);
  await page.click('#fa-clear');
  await expect(page.locator('#fa-dropzone')).toBeVisible();
  await expect(page.locator('#fa-start')).toHaveCount(0);
});

test('rechaza un archivo que no es PDF', async ({ page }) => {
  await openApp(page);
  await goTab(page, 'analisis');
  await page.setInputFiles('#fa-file-input', { name: 'notas.txt', mimeType: 'text/plain', buffer: Buffer.from('hola') });
  await expect(page.locator('.fa-alert.is-error')).toContainText('no es un PDF');
  await page.setInputFiles('#fa-file-input', { name: 'falso.pdf', mimeType: 'application/pdf', buffer: Buffer.from('no soy pdf') });
  await expect(page.locator('.fa-alert.is-error')).toContainText('no lo es');
});

test('arrastrar y soltar el PDF también lo carga', async ({ page }) => {
  await openApp(page);
  await goTab(page, 'analisis');
  const bytes = [...(await import('node:fs')).readFileSync(ES_PDF)];
  await page.evaluate((arr) => {
    const dt = new DataTransfer();
    dt.items.add(new File([new Uint8Array(arr)], 'arrastrado.pdf', { type: 'application/pdf' }));
    const zone = document.getElementById('fa-dropzone');
    zone.dispatchEvent(new DragEvent('dragenter', { dataTransfer: dt, bubbles: true }));
    zone.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true }));
  }, bytes);
  await expect(page.locator('.fa-file-name')).toHaveText('arrastrado.pdf');
});

test('analiza un reporte en español: cifras, márgenes y razones con precio', async ({ page }) => {
  await openApp(page);
  await goTab(page, 'analisis');
  await loadPdf(page, ES_PDF);
  await analyze(page);

  // Datos encontrados (en millones de pesos)
  await expect(page.locator('#fa-unit')).toHaveValue('1000000');
  await expect(page.locator('#fa-currency')).toHaveValue('MXN');
  await expect(page.locator('#fa-f-revenue')).toHaveValue('950,000');
  await expect(page.locator('#fa-f-netIncome')).toHaveValue('47,600'); // participación controladora
  await expect(page.locator('#fa-f-equity')).toHaveValue('340,000');
  await expect(page.locator('#fa-f-debt')).toHaveValue('125,000'); // préstamos + deuda + arrendamientos
  await expect(page.locator('#fa-f-eps')).toHaveValue('2.73');

  // Márgenes: 228,000 / 950,000 = 24.0% ...
  await expect(card(page, 'gross').locator('.fa-ratio-value')).toHaveText('24.0%');
  await expect(card(page, 'operating').locator('.fa-ratio-value')).toHaveText('8.0%');
  await expect(card(page, 'pretax').locator('.fa-ratio-value')).toHaveText('7.4%');
  await expect(card(page, 'net').locator('.fa-ratio-value')).toHaveText('5.0%');
  await expect(card(page, 'roe').locator('.fa-ratio-value')).toHaveText('14.0%');
  await expect(card(page, 'de').locator('.fa-ratio-value')).toHaveText('0.37x');
  await expect(card(page, 'de')).toContainText('Bueno');
  // Sin precio, las de valuación dicen qué falta
  await expect(card(page, 'pe')).toContainText('Falta el precio');

  // Con precio y dividendo a mano
  await page.fill('#fa-price', '54.60');
  await page.fill('#fa-dividend', '1.20');
  await expect(card(page, 'pe').locator('.fa-ratio-value')).toHaveText('20.00x');
  await expect(card(page, 'dy').locator('.fa-ratio-value')).toHaveText('2.2%');
  // Valor en libros: 340,000 M / 17,436 M acciones = $19.50 -> 54.60 / 19.50 = 2.80x
  await expect(card(page, 'pbv').locator('.fa-ratio-value')).toHaveText('2.80x');
  for (const id of ['pe', 'pbv', 'de', 'roe', 'dy', 'gross', 'operating', 'pretax', 'net']) {
    await expect(card(page, id).locator('.fa-verdict')).not.toHaveText('Sin dato');
    await expect(card(page, id)).toContainText('Qué es');
    await expect(card(page, id)).toContainText('¿Es bueno para la empresa?');
  }
  await expect(page.locator('.fa-summary-verdict')).not.toHaveText('Faltan datos');

  // Corregir un dato recalcula al instante
  await page.fill('#fa-f-netIncome', '-1,000');
  await expect(card(page, 'net')).toContainText('Malo');
  // El P/U usa la UPA del documento; si la borro, la calcula con utilidad neta ÷ acciones
  await expect(card(page, 'pe').locator('.fa-ratio-value')).toHaveText('20.00x');
  await page.fill('#fa-f-eps', '');
  await expect(card(page, 'pe').locator('.fa-ratio-value')).toHaveText('Negativo');
  await expect(card(page, 'pe')).toContainText('Malo');
});

test('analiza un 10-K en inglés: acciones en miles y precio en dólares', async ({ page }) => {
  await openApp(page);
  await goTab(page, 'analisis');
  await loadPdf(page, EN_PDF);
  await analyze(page);
  await expect(page.locator('#fa-currency')).toHaveValue('USD');
  await expect(page.locator('#fa-f-revenue')).toHaveValue('410,000');
  await expect(page.locator('#fa-f-sharesOutstanding')).toHaveValue('14,890');
  await expect(page.locator('#fa-f-debt')).toHaveValue('101,000');
  await page.fill('#fa-price', '219');
  await expect(page.locator('#fa-price-currency')).toHaveValue('USD');
  await expect(card(page, 'pe').locator('.fa-ratio-value')).toHaveText('30.00x');
  await expect(card(page, 'roe').locator('.fa-ratio-value')).toHaveText('155.3%');
  // Volver a analizar conserva el precio que escribí
  await page.click('#fa-start');
  await expect(page.locator('.fa-summary')).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('#fa-price')).toHaveValue('219');
});

test('sin proxy configurado, "Traer precio" explica qué hacer', async ({ page }) => {
  await openApp(page);
  await goTab(page, 'analisis');
  await loadPdf(page, ES_PDF);
  await analyze(page);
  await page.fill('#fa-ticker', 'WALMEX.MX');
  await page.click('#fa-fetch-price');
  await expect(page.locator('#fa-quote-note')).toContainText(/proxy SIC|No encontré|No pude/);
});

test('un dato que no cuadra sale como "Revisar dato", con aviso, y se corrige en el desplegable', async ({ page }) => {
  await openApp(page);
  await goTab(page, 'analisis');
  await loadPdf(page, EN_PDF);
  await analyze(page);
  const data = page.locator('#fa-data');
  await expect(data).toHaveAttribute('open', '');
  await expect(data.locator('> summary')).toContainText('Datos extraídos del PDF');
  await expect(page.locator('#fa-inconsistent')).toHaveCount(0);
  const goodGross = await page.locator('#fa-f-grossProfit').inputValue();

  // Como en el 10-K de NVIDIA: el % del margen bruto (71.1) leído como si fueran millones
  await page.fill('#fa-f-grossProfit', '71.1');
  await expect(card(page, 'gross').locator('.fa-verdict')).toHaveText('Revisar dato');
  await expect(card(page, 'gross').locator('.fa-ratio-value')).toHaveText('Revisar');
  await expect(page.locator('#fa-inconsistent')).toContainText('utilidad bruta');
  await expect(page.locator('[data-warn="grossProfit"]')).toBeVisible();
  await expect(page.locator('.fa-counts')).toContainText('1 por revisar');

  await page.fill('#fa-f-grossProfit', goodGross);
  await expect(card(page, 'gross').locator('.fa-verdict')).not.toHaveText('Revisar dato');
  await expect(page.locator('#fa-inconsistent')).toHaveCount(0);
  await expect(page.locator('[data-warn="grossProfit"]')).toBeHidden();

  // Sin dividendo: informativo, no "Sin dato"
  await page.fill('#fa-dividend', '0');
  await page.fill('#fa-price', '100');
  await expect(card(page, 'dy').locator('.fa-verdict')).toHaveText('Informativo');

  // Se puede plegar
  await data.locator('> summary').click();
  await expect(page.locator('#fa-f-revenue')).toBeHidden();
});
