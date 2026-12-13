import { test, expect, openApp, capture, openSettings, typePin, expectLedgerBalanced } from './helpers.mjs';

test('PIN: rechaza uno fácil, bloquea al abrir, avisa del PIN incorrecto y abre con el correcto', async ({ page }) => {
  await openApp(page);
  await openSettings(page);
  await page.click('#sec-pin-set');
  await page.fill('#pin-new', '1234');
  await page.fill('#pin-new2', '1234');
  await page.locator('#pin-form [type=submit]').click();
  await expect(page.locator('#pin-error')).toContainText('consecutivo');
  await page.fill('#pin-new', '2580');
  await page.fill('#pin-new2', '2580');
  await page.locator('#pin-form [type=submit]').click();
  await expect(page.locator('.toast')).toContainText('PIN guardado');

  await page.reload();
  const lock = page.locator('#lock-screen');
  await expect(lock).toBeVisible();
  await expect(lock).toContainText('Escribe tu PIN');
  await typePin(page, '1111');
  await expect(lock.locator('.lock-msg')).toContainText('PIN incorrecto');
  await typePin(page, '2580');
  await expect(lock).toBeHidden();
  await expect(page.locator('main')).toContainText('Patrimonio total', { ignoreCase: true });
});

test('respaldo cifrado: se guarda, pide la contraseña y se restaura en un teléfono nuevo', async ({ page, freshPhone }, testInfo) => {
  await openApp(page);
  await capture(page, 'ingreso', { concept: 'Aguinaldo', amount: 4321.5, secondary: 'acc_efectivo' });
  await openSettings(page);
  await page.click('#sec-backup-encrypted');
  await page.fill('#enc-pass', 'clave-segura-1');
  await page.fill('#enc-pass2', 'otra-cosa');
  await page.locator('#enc-form [type=submit]').click();
  await expect(page.locator('#enc-error')).toContainText('no coinciden');
  await page.fill('#enc-pass2', 'clave-segura-1');
  const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#enc-form [type=submit]').click()]);
  const file = testInfo.outputPath('respaldo-cifrado.json');
  await download.saveAs(file);
  const { readFile } = await import('node:fs/promises');
  const text = await readFile(file, 'utf8');
  expect(JSON.parse(text).format).toBe('BalanceT-Cifrado');
  expect(text).not.toContain('Aguinaldo'); // tus datos no se leen dentro del archivo

  const phone = await freshPhone();
  await openApp(phone);
  await expect(phone.locator('main')).not.toContainText('$4,321.50');
  await phone.setInputFiles('#backup-file-input', file);
  await phone.fill('#dec-pass', 'equivocada');
  await phone.locator('#dec-form [type=submit]').click();
  await expect(phone.locator('#dec-error')).toContainText('Contraseña incorrecta');
  await phone.fill('#dec-pass', 'clave-segura-1');
  await phone.locator('#dec-form [type=submit]').click();
  await phone.click('#btn-confirm-restore');
  await expect(phone.locator('main')).toContainText('$4,321.50');
  await expectLedgerBalanced(phone, '$4,321.50');
});

test('respaldo normal (JSON): se descarga y se restaura en un teléfono nuevo', async ({ page, freshPhone }, testInfo) => {
  await openApp(page);
  await capture(page, 'ingreso', { concept: 'Venta', amount: 777, secondary: 'acc_banco' });
  await openSettings(page);
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('#btn-export-json')]);
  const file = testInfo.outputPath('respaldo.json');
  await download.saveAs(file);

  const phone = await freshPhone();
  await openApp(phone);
  await phone.setInputFiles('#backup-file-input', file);
  await phone.click('#btn-confirm-restore');
  await expect(phone.locator('main')).toContainText('$777.00');
});
