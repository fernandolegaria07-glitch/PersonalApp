import { test, expect, openApp, goTab, capture, closeIfOpen } from './helpers.mjs';

/**
 * Que la información no se pierda ni se descuadre (errores encontrados en el QA de diciembre 2026).
 */

/** Acepta los confirm()/alert() y guarda su texto. */
function collectDialogs(page) {
  const seen = [];
  page.on('dialog', (d) => {
    seen.push(d.message());
    d.accept();
  });
  return seen;
}

async function openDiarioRow(page, text) {
  await goTab(page, 'contabilidad');
  await page.click('[data-contasub="diario"]');
  await page.locator('[data-tx-id]', { hasText: text }).first().click();
  await expect(page.locator('#tx-form')).toBeVisible();
}

async function buyAmxbFromGbm(page, gbmAmount = '20000') {
  await goTab(page, 'inversiones');
  await page.click('#btn-gbm-fund');
  await page.click('[data-gbmmode="inicial"]');
  await page.fill('#gbm-amt', gbmAmount);
  await page.fill('#gbm-date', '2026-02-01');
  await page.locator('#gbm-cash-form [type=submit]').click();
  await page.click('#btn-inv-add');
  await page.selectOption('#inv-currency', 'MXN');
  await page.fill('#inv-ticker', 'AMXB');
  await page.fill('#inv-name', 'América Móvil');
  await page.fill('#inv-qty', '100');
  await page.fill('#inv-buy-price', '15');
  await page.fill('#inv-date', '2026-03-01');
  await page.selectOption('#inv-source-acc', 'acc_gbm_cash');
  await page.locator('#inv-form [type=submit]').click();
  await closeIfOpen(page);
}

test('el asiento de una compra no se borra desde Contabilidad (antes creaba dinero)', async ({ page }) => {
  const dialogs = collectDialogs(page);
  await openApp(page);
  await buyAmxbFromGbm(page);

  await openDiarioRow(page, 'Compra AMXB');
  await page.click('#tx-delete');
  await expect.poll(() => dialogs.join(' ')).toContain('elimina la compra desde Inversiones');
  await closeIfOpen(page);
  await expect(page.locator('main')).toContainText('Compra AMXB');

  // Borrar la compra desde Inversiones sí funciona y deja GBM+ como estaba
  await goTab(page, 'inversiones');
  await page.locator('[data-lot-id]').first().click();
  await page.click('#inv-delete');
  await expect(page.locator('main')).toContainText('$20,000.00');
  await expect(page.locator('main')).not.toContainText('$21,500.00');
});

test('no se puede retirar ni comprar en GBM+ sin saldo', async ({ page }) => {
  await openApp(page);
  await goTab(page, 'inversiones');

  await page.click('#btn-gbm-fund');
  await page.click('[data-gbmmode="retirar"]');
  await page.fill('#gbm-amt', '5000');
  await page.locator('#gbm-cash-form [type=submit]').click();
  await expect(page.locator('.toast')).toContainText('Saldo insuficiente');
  await closeIfOpen(page);

  await page.click('#btn-inv-add');
  await page.selectOption('#inv-currency', 'MXN');
  await page.fill('#inv-ticker', 'QQQ');
  await page.fill('#inv-name', 'Nasdaq');
  await page.fill('#inv-qty', '1');
  await page.fill('#inv-buy-price', '8000');
  await page.selectOption('#inv-source-acc', 'acc_gbm_cash');
  await page.locator('#inv-form [type=submit]').click();
  await expect(page.locator('.toast')).toContainText('Saldo insuficiente');
  await closeIfOpen(page);
  await expect(page.locator('main')).not.toContainText('-$');
});

test('después de recargar, borrar una compra quita su asiento (sin reversa extra)', async ({ page }) => {
  collectDialogs(page);
  await openApp(page);
  await buyAmxbFromGbm(page);
  await page.reload();
  await expect(page.locator('main')).toContainText('Patrimonio total', { ignoreCase: true });

  await goTab(page, 'inversiones');
  await page.locator('[data-lot-id]').first().click();
  await page.click('#inv-delete');
  await expect(page.locator('.toast')).not.toContainText('reversa');

  await goTab(page, 'contabilidad');
  await page.click('[data-contasub="diario"]');
  await expect(page.locator('main')).not.toContainText('Reversa compra');
  await expect(page.locator('main')).not.toContainText('Compra AMXB');
});

test('editar en Contabilidad un asiento de rendimiento no lo saca de Rendimientos', async ({ page }) => {
  await openApp(page);
  await goTab(page, 'rendimientos');
  await page.click('#btn-first-yield');
  await page.selectOption('#y-provider', 'Nu');
  await page.fill('#y-rate', '10');
  await page.fill('#y-start', '2026-09-01');
  await page.fill('#y-initial', '50000');
  await page.selectOption('#y-from', '__inicial');
  await page.locator('#yield-form [type=submit]').click();
  await closeIfOpen(page);

  const main = page.locator('main');
  const totalGanado = async () => {
    await goTab(page, 'rendimientos');
    const txt = await main.innerText();
    return (txt.match(/Total ganado[\s\S]{0,40}?\$[\d,]+\.\d{2}/) || [''])[0];
  };
  const before = await totalGanado();
  expect(before).toMatch(/\$/);

  await openDiarioRow(page, 'Rendimiento');
  await page.fill('#tx-concept', 'Rendimiento (concepto editado)');
  await page.locator('#tx-form [type=submit]').click();
  await closeIfOpen(page);

  expect(await totalGanado()).toBe(before);
});

/* ---------- Avisos de almacenamiento ---------- */

// Simula que sql.js no carga (p. ej. sin memoria en iPhone) cuando la prueba lo pide
async function allowBreakingSqlite(page) {
  await page.addInitScript(() => {
    if (localStorage.getItem('__test_break_sqlite') !== '1') return;
    Object.defineProperty(window, 'initSqlJs', {
      configurable: false,
      get: () => () => Promise.reject(new Error('Prueba: SQLite no cargó')),
      set: () => {},
    });
  });
}

test('si la base no abre, la app avisa; lo capturado entonces se ofrece como respaldo después', async ({ page }) => {
  await allowBreakingSqlite(page);
  await openApp(page);
  await capture(page, 'ingreso', { concept: 'Dato A', amount: 1111 });

  // Sesión en la que SQLite no carga
  await page.evaluate(() => localStorage.setItem('__test_break_sqlite', '1'));
  await page.reload();
  await expect(page.locator('#storage-banner')).toContainText('No se pudo abrir tu base de datos');
  await capture(page, 'ingreso', { concept: 'Dato B', amount: 2222 });

  // Siguiente apertura normal: Dato A está, y Dato B no se pierde en silencio
  await page.evaluate(() => localStorage.removeItem('__test_break_sqlite'));
  await page.reload();
  await expect(page.locator('main')).toContainText('Patrimonio total', { ignoreCase: true });
  await expect(page.locator('#storage-banner')).toContainText('Descárgalos como respaldo');
  const download = page.waitForEvent('download');
  await page.locator('#storage-banner button', { hasText: 'Descargar respaldo' }).click();
  const file = await download;
  const text = await (await file.createReadStream()).toArray().then((chunks) => Buffer.concat(chunks).toString('utf8'));
  expect(text).toContain('Dato B');
  await expect(page.locator('#storage-banner')).toHaveCount(0);
});

test('si un guardado falla, aparece un aviso fijo y se quita al volver a guardar', async ({ page }) => {
  await openApp(page);
  // Simula disco lleno: IndexedDB rechaza las escrituras
  await page.evaluate(() => {
    window.__realPut = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function () {
      throw new DOMException('Prueba: disco lleno', 'QuotaExceededError');
    };
  });
  await capture(page, 'gasto', { concept: 'Café', amount: 45 });
  await expect(page.locator('#storage-banner')).toContainText('No se pudieron guardar');

  await page.evaluate(() => {
    IDBObjectStore.prototype.put = window.__realPut;
  });
  await page.locator('#storage-banner button', { hasText: 'Reintentar guardar' }).click();
  await expect(page.locator('#storage-banner')).toHaveCount(0);

  await page.reload();
  await expect(page.locator('main')).toContainText('Patrimonio total', { ignoreCase: true });
  await goTab(page, 'contabilidad');
  await page.click('[data-contasub="diario"]');
  await expect(page.locator('main')).toContainText('Café');
});
