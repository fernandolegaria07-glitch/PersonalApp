/**
 * Ayudas comunes para las pruebas de pantallas.
 * - Bloquea internet (todo lo que no sea la app local) para que las pruebas den siempre lo mismo.
 * - Falla la prueba si aparece cualquier error de JavaScript en la consola.
 */
import { test as base, expect } from '@playwright/test';

const LOCAL = 'http://127.0.0.1:4173';

/** Bloquea internet, quita la hoja de Compartir y junta los errores de JavaScript de una página. */
export async function preparePage(page, errors) {
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const from = m.location()?.url || '';
    // Los intentos de bajar precios/tipo de cambio fallan a propósito (sin internet)
    if (from && !from.startsWith(LOCAL)) return;
    if (/Failed to load resource/.test(m.text()) && !from.startsWith(LOCAL)) return;
    // Fallas provocadas a propósito por una prueba (disco lleno, base que no abre)
    if (/Prueba: /.test(m.text())) return;
    errors.push(`console: ${m.text()}`);
  });
  await page.route((url) => !url.href.startsWith(LOCAL), (route) => route.abort());
  await page.addInitScript(() => {
    // Sin hoja de "Compartir": los respaldos se descargan como archivo
    try {
      Object.defineProperty(Navigator.prototype, 'share', { value: undefined, configurable: true });
      Object.defineProperty(Navigator.prototype, 'canShare', { value: undefined, configurable: true });
    } catch {}
  });
  await page.addInitScript(watchUtilityClasses);
}

/**
 * Vigila las clases de css/utilidades.css: cada elemento que las use debe verse EXACTAMENTE
 * igual que si llevara esas mismas reglas escritas en style="...". Si otra regla de styles.css
 * le gana a una utilidad (por ser más específica), se reporta como error en la consola.
 */
function watchUtilityClasses() {
  let rules = null;
  const reported = new Set();
  const queue = new Set();
  let scheduled = false;

  function loadRules() {
    const map = new Map();
    for (const sheet of document.styleSheets) {
      if (!sheet.href || !sheet.href.includes('/css/utilidades.css')) continue;
      for (const r of sheet.cssRules) {
        if (r.selectorText && /^\.[\w-]+$/.test(r.selectorText)) map.set(r.selectorText.slice(1), r.style.cssText);
      }
    }
    return map.size ? map : null;
  }

  function check(el) {
    if (!el.isConnected || !el.classList) return;
    const decls = [...el.classList].filter((c) => rules.has(c)).map((c) => rules.get(c));
    if (!decls.length) return;
    const probe = document.createElement('div').style;
    probe.cssText = decls.join(' ');
    const props = [...probe];
    const css = getComputedStyle(el);
    const withClass = props.map((p) => css.getPropertyValue(p));
    const prev = el.getAttribute('style');
    el.setAttribute('style', decls.join(' ') + (prev ? ' ' + prev : ''));
    const inline = props.map((p) => getComputedStyle(el).getPropertyValue(p));
    if (prev === null) el.removeAttribute('style');
    else el.setAttribute('style', prev);
    props.forEach((p, i) => {
      if (withClass[i] === inline[i]) return;
      const key = `${el.className}|${p}`;
      if (reported.has(key)) return;
      reported.add(key);
      console.error(`UTILIDAD distinta: <${el.tagName.toLowerCase()} class="${el.className}"> ${p}: ${withClass[i]} (debería ser ${inline[i]})`);
    });
  }

  function flush() {
    scheduled = false;
    rules = rules || loadRules();
    if (!rules) { schedule(); return; }
    const items = [...queue];
    queue.clear();
    for (const root of items) {
      if (root.nodeType !== 1) continue;
      check(root);
      root.querySelectorAll('[class]').forEach(check);
    }
  }
  function schedule() {
    if (scheduled) return;
    scheduled = true;
    setTimeout(flush, 30);
  }
  new MutationObserver((muts) => {
    for (const m of muts) {
      if (m.type === 'childList') m.addedNodes.forEach((n) => queue.add(n));
      else if (m.attributeName === 'class') queue.add(m.target);
    }
    schedule();
  }).observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
}

export const test = base.extend({
  page: async ({ page }, use) => {
    const errors = [];
    await preparePage(page, errors);
    await use(page);
    expect(errors, 'No debe haber errores de JavaScript').toEqual([]);
  },
  /** Abre un "teléfono nuevo" (datos vacíos) con las mismas reglas. */
  freshPhone: async ({ browser }, use, testInfo) => {
    const opened = [];
    const errors = [];
    await use(async () => {
      const { defaultBrowserType, ...options } = testInfo.project.use;
      const context = await browser.newContext({ ...options, baseURL: 'http://127.0.0.1:4173', serviceWorkers: 'block', acceptDownloads: true });
      opened.push(context);
      const page = await context.newPage();
      await preparePage(page, errors);
      return page;
    });
    for (const c of opened) await c.close();
    expect(errors, 'No debe haber errores de JavaScript (teléfono nuevo)').toEqual([]);
  },
});
export { expect };

export async function openApp(page) {
  await page.goto('/index.html');
  await expect(page.locator('main')).toContainText('Patrimonio total', { ignoreCase: true });
}

export async function goTab(page, tab) {
  await page.click('#btn-menu');
  await page.click(`[data-drawer-tab="${tab}"]`);
  await expect(page.locator('main')).not.toContainText('Cargando…');
}

export async function closeModal(page) {
  await page.click('#close-modal');
}

/** Captura un ingreso o gasto con el botón rápido del Resumen. */
export async function capture(page, kind, { concept, amount, secondary, liability = false }) {
  await goTab(page, 'resumen');
  await page.click(`[data-quick="${kind}"]`);
  await page.fill('#tx-concept', concept);
  await page.fill('#tx-amount', String(amount));
  if (secondary) await page.selectOption('#tx-secondary', secondary);
  await page.locator('#tx-form [type=submit]').click();
  if (liability) {
    // Al mover una deuda (tarjeta, préstamo) la app ofrece programar un recordatorio de pago
    await expect(page.locator('#modal-sheet')).toContainText('recordatorio');
    await page.click('#skip-pa, #btn-skip-alert');
  }
  await expect(page.locator('#modal-backdrop')).toBeHidden();
}

/** Cuentas T: la partida doble debe cuadrar. Devuelve el texto "Debe: $X". */
export async function expectLedgerBalanced(page, debe) {
  await goTab(page, 'contabilidad');
  const main = page.locator('main');
  await expect(main).toContainText('Partida doble cuadrada');
  if (debe) {
    await expect(main).toContainText(`Debe: ${debe}`);
    await expect(main).toContainText(`Haber: ${debe}`);
  }
}

export async function openSettings(page) {
  await page.click('#btn-settings');
  await expect(page.locator('#modal-sheet')).toContainText('Seguridad y respaldos', { ignoreCase: true });
}

/** Escribe un PIN en el teclado de la pantalla de bloqueo. */
export async function typePin(page, pin) {
  for (const d of pin) await page.click(`#lock-screen [data-k="${d}"]`);
  await page.click('#lock-screen [data-k="ok"]');
}

export async function closeIfOpen(page) {
  if (await page.locator('#modal-backdrop:not(.hidden)').count()) await closeModal(page);
  await expect(page.locator('#modal-backdrop')).toBeHidden();
}

/** Llena la app con datos de todo tipo (ejemplo, presupuesto, plan, recurrente, rendimiento, inversión, meta). */
export async function fillSampleData(page) {
  const main = page.locator('main');
  await page.click('#btn-load-demo');
  await expect(page.locator('.toast')).toContainText('ejemplo');

  await goTab(page, 'presupuestos');
  await page.locator('#btn-first-budget, #btn-new-budget').first().click();
  await page.fill('#bg-limit', '2500');
  await page.locator('#budget-form [type=submit]').click();
  await closeIfOpen(page);

  await goTab(page, 'amortizacion');
  await page.locator('#btn-new-plan').first().click();
  await page.fill('#pl-name', 'Laptop');
  await page.fill('#pl-principal', '18000');
  await page.fill('#pl-start', '2026-06-01');
  await page.locator('#plan-form [type=submit]').click();
  await closeIfOpen(page);

  await goTab(page, 'registro');
  await page.click('[data-regsub="recurrentes"]');
  await page.locator('#btn-new-rec').first().click();
  await page.fill('#rec-concept', 'Netflix');
  await page.fill('#rec-amount', '219');
  await page.fill('#rec-start', '2026-01-05');
  await page.locator('#rec-form [type=submit]').click();
  await closeIfOpen(page);

  await goTab(page, 'rendimientos');
  await page.click('#btn-first-yield');
  await page.selectOption('#y-provider', 'Nu');
  await page.fill('#y-rate', '10');
  await page.fill('#y-initial', '50000');
  await page.selectOption('#y-from', '__inicial');
  await page.locator('#yield-form [type=submit]').click();
  await closeIfOpen(page);

  await goTab(page, 'inversiones');
  await page.click('#btn-gbm-fund');
  await page.click('[data-gbmmode="inicial"]');
  await page.fill('#gbm-amt', '20000');
  await page.locator('#gbm-cash-form [type=submit]').click();
  await page.click('#btn-inv-add');
  await page.fill('#inv-ticker', 'AMXB');
  await page.fill('#inv-name', 'América Móvil');
  await page.fill('#inv-qty', '50');
  await page.fill('#inv-buy-price', '17');
  await page.selectOption('#inv-source-acc', 'acc_gbm_cash');
  await page.locator('#inv-form [type=submit]').click();
  await closeIfOpen(page);
  await expect(main).toContainText('AMXB');

  await goTab(page, 'metas');
  await page.click('#btn-first-goal');
  await page.fill('#gl-name', 'Viaje');
  await page.fill('#gl-target', '80000');
  await page.locator('#goal-form [type=submit]').click();
  await closeIfOpen(page);
}
