/**
 * Ajustes de seguridad (paso 8): recordatorio y respaldos (normal y cifrado), PIN de bloqueo.
 * La lógica vive en security.js; la pantalla de bloqueo en lock-screen.js.
 */
import {
  LOCK_AFTER_OPTIONS,
  BACKUP_EVERY_OPTIONS,
  validatePin,
  hashPin,
  verifyPin,
  validateBackupPassword,
  decryptBackupEnvelope,
  describeLastBackup,
  getBackupReminder,
  normalizeSecurity,
} from './security.js';
import { exportBackupJSON, exportEncryptedBackup } from './storage.js';

const DAY_MS = 86400000;

function sec(appState) {
  appState.security = normalizeSecurity(appState.security);
  return appState.security;
}

/** ¿El usuario tiene datos que valga la pena respaldar? */
export function hasMeaningfulData(appState) {
  return (appState.transactions?.length || 0) + (appState.investments?.length || 0) + (appState.tasks?.length || 0) > 0;
}

/** Marca el respaldo como hecho (después de guardar el archivo). */
export function markBackupDone(appState) {
  appState.security = { ...sec(appState), lastBackupAt: Date.now(), backupSnoozeUntil: 0 };
}

/* =========================================================
   BANNER DEL RESUMEN
   ========================================================= */
export function renderBackupReminderHTML(appState) {
  const r = getBackupReminder(appState.security, hasMeaningfulData(appState));
  if (!r.due) return '';
  return `
    <div id="backup-reminder" class="alert-banner-card" role="region" aria-label="Recordatorio de respaldo">
      <div class="flex-1 minw-0">
        <div class="fw-750 fs-13_5">💾 ${r.never ? 'Aún no tienes ningún respaldo' : `Tu último respaldo fue hace ${r.daysSince} días`}</div>
        <div class="fs-12 c-secondary mt-2">
          Tus datos solo viven en este teléfono. Si lo pierdes o se borra Safari, se pierden.
        </div>
        <div class="d-flex gap-8 mt-8">
          <button id="backup-reminder-now" class="btn btn-primary btn-sm" type="button">Respaldar ahora</button>
          <button id="backup-reminder-later" class="btn btn-secondary btn-sm" type="button">En 3 días</button>
        </div>
      </div>
    </div>
  `;
}

export function bindBackupReminder(ctx) {
  document.getElementById('backup-reminder-now')?.addEventListener('click', () => openBackupChoiceModal(ctx));
  document.getElementById('backup-reminder-later')?.addEventListener('click', () => {
    ctx.appState.security = { ...sec(ctx.appState), backupSnoozeUntil: Date.now() + 3 * DAY_MS };
    ctx.persistAndRender('Te lo recuerdo en 3 días');
  });
}

/* =========================================================
   GRUPO EN AJUSTES
   ========================================================= */
export function renderSecuritySettingsHTML(appState) {
  const s = sec(appState);
  const reminder = getBackupReminder(s, hasMeaningfulData(appState));
  return `
    <div class="settings-group">
      <div class="settings-group-title">🔒 Seguridad y respaldos</div>
      <div class="card bg-surface-2 p-12 mb-10 fs-12_5 lh-1_5">
        <div class="d-flex justify-between gap-8 items-center">
          <strong class="${reminder.due ? 'text-amber' : ''}">${describeLastBackup(s)}</strong>
          <select id="sec-backup-every" class="select maxw-48p p-6-8 fs-12_5" aria-label="Recordarme hacer respaldo">
            ${BACKUP_EVERY_OPTIONS.map((o) => `<option value="${o.days}" ${o.days === s.backupEveryDays ? 'selected' : ''}>${o.label}</option>`).join('')}
          </select>
        </div>
        <div class="c-secondary mt-4">
          Guarda el archivo en iCloud Drive o Archivos. El respaldo no incluye tu PIN.
        </div>
      </div>
      <div class="btn-row">
        <button id="sec-backup-encrypted" class="btn btn-primary btn-sm flex-1" type="button">🔐 Respaldo cifrado</button>
        <button id="sec-backup-plain" class="btn btn-secondary btn-sm flex-1" type="button">⬇ Respaldo normal</button>
      </div>
      <div class="fs-11 c-secondary mt-8 lh-1_45">Tus claves de API (Finnhub, Twelve Data) solo se guardan en el respaldo cifrado.</div>

      <div class="settings-group-title mt-14">PIN de bloqueo</div>
      ${s.pin ? `
        <div class="segmented" role="group" aria-label="Bloquear después de">
          ${LOCK_AFTER_OPTIONS.map((o) => `<button class="seg-btn ${o.minutes === s.lockAfterMinutes ? 'active' : ''}" data-lock-after="${o.minutes}" type="button">${o.label}</button>`).join('')}
        </div>
        <div class="fs-11_5 c-secondary m-6-2-8">Pide el PIN al abrir la app y al volver después de ese tiempo.</div>
        <div class="btn-row">
          <button id="sec-pin-change" class="btn btn-secondary btn-sm flex-1" type="button">Cambiar PIN</button>
          <button id="sec-pin-remove" class="btn btn-secondary btn-sm flex-1" type="button">Quitar PIN</button>
        </div>
      ` : `
        <button id="sec-pin-set" class="btn btn-secondary btn-sm w-full" type="button">🔢 Activar PIN</button>
      `}
      <div class="fs-11 c-secondary mt-8 lh-1_45">
        El PIN evita que alguien vea tus finanzas si agarra tu teléfono desbloqueado. No cifra los datos guardados
        en el teléfono: para eso está el respaldo cifrado.
      </div>
    </div>
  `;
}

/** @param ctx { appState, els, saveState, showToast, openModal, closeModal, rerenderSettings } */
export function bindSecuritySettings(ctx) {
  const { appState } = ctx;
  document.getElementById('sec-backup-every')?.addEventListener('change', (e) => {
    appState.security = { ...sec(appState), backupEveryDays: Number(e.target.value), backupSnoozeUntil: 0 };
    ctx.saveState(appState);
    ctx.rerenderSettings();
  });
  document.getElementById('sec-backup-plain')?.addEventListener('click', async () => {
    if (await exportBackupJSON(appState)) {
      markBackupDone(appState);
      ctx.saveState(appState);
      ctx.showToast('Respaldo guardado');
      ctx.rerenderSettings();
    }
  });
  document.getElementById('sec-backup-encrypted')?.addEventListener('click', () => openEncryptedBackupModal(ctx));
  document.querySelectorAll('[data-lock-after]').forEach((b) => {
    b.addEventListener('click', () => {
      appState.security = { ...sec(appState), lockAfterMinutes: Number(b.dataset.lockAfter) };
      ctx.saveState(appState);
      ctx.rerenderSettings();
    });
  });
  document.getElementById('sec-pin-set')?.addEventListener('click', () => openPinModal(ctx, 'set'));
  document.getElementById('sec-pin-change')?.addEventListener('click', () => openPinModal(ctx, 'change'));
  document.getElementById('sec-pin-remove')?.addEventListener('click', () => openPinModal(ctx, 'remove'));
}

/* =========================================================
   VENTANAS
   ========================================================= */
function sheetHeader(title) {
  return `
    <div class="sheet-handle"></div>
    <div class="sheet-header">
      <h2 class="sheet-title">${title}</h2>
      <button class="sheet-close" id="close-modal" type="button" aria-label="Cerrar">✕</button>
    </div>
  `;
}

function pinInput(id, label, autofocus = false) {
  return `
    <div class="form-group">
      <label class="form-label" for="${id}">${label}</label>
      <input id="${id}" class="input num" type="password" inputmode="numeric" pattern="[0-9]*" maxlength="8" autocomplete="off" ${autofocus ? 'autofocus' : ''} />
    </div>
  `;
}

/** Desde el banner: elegir respaldo cifrado o normal. */
export function openBackupChoiceModal(ctx) {
  ctx.openModal();
  ctx.els.modalSheet.innerHTML = `
    ${sheetHeader('💾 Respaldar mis datos')}
    <p class="fs-13 c-secondary m-0-0-12 lh-1_45">
      Se genera un archivo con todos tus datos. En iPhone elige <strong>Guardar en Archivos</strong> → iCloud Drive.
    </p>
    <button id="bc-encrypted" class="btn btn-primary w-full" type="button">🔐 Cifrado con contraseña (recomendado)</button>
    <button id="bc-plain" class="btn btn-secondary w-full mt-8" type="button">⬇ Normal (sin contraseña)</button>
  `;
  document.getElementById('close-modal').addEventListener('click', ctx.closeModal);
  document.getElementById('bc-encrypted').addEventListener('click', () => openEncryptedBackupModal(ctx));
  document.getElementById('bc-plain').addEventListener('click', async () => {
    if (await exportBackupJSON(ctx.appState)) {
      markBackupDone(ctx.appState);
      ctx.closeModal();
      ctx.persistAndRender('Respaldo guardado');
    }
  });
}

function openEncryptedBackupModal(ctx) {
  ctx.openModal();
  ctx.els.modalSheet.innerHTML = `
    ${sheetHeader('🔐 Respaldo cifrado')}
    <p class="fs-13 c-secondary m-0-0-12 lh-1_45">
      Solo se podrá abrir con esta contraseña. <strong>Si la olvidas, nadie puede recuperar el respaldo</strong>,
      ni siquiera tú. Guárdala en un lugar seguro (por ejemplo, en Contraseñas de iPhone).
    </p>
    <form id="enc-form">
      <div class="form-group">
        <label class="form-label" for="enc-pass">Contraseña (8+ caracteres)</label>
        <input id="enc-pass" class="input" type="password" autocomplete="new-password" required minlength="8" />
      </div>
      <div class="form-group">
        <label class="form-label" for="enc-pass2">Repite la contraseña</label>
        <input id="enc-pass2" class="input" type="password" autocomplete="new-password" required minlength="8" />
      </div>
      <p id="enc-error" class="text-red fs-12_5 m-0-0-8"></p>
      <button id="enc-submit" class="btn btn-primary" type="submit">Cifrar y guardar</button>
    </form>
  `;
  document.getElementById('close-modal').addEventListener('click', ctx.closeModal);
  document.getElementById('enc-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const err = document.getElementById('enc-error');
    const btn = document.getElementById('enc-submit');
    try {
      const pass = validateBackupPassword(document.getElementById('enc-pass').value, document.getElementById('enc-pass2').value);
      btn.disabled = true;
      btn.textContent = 'Cifrando…';
      const saved = await exportEncryptedBackup(ctx.appState, pass);
      if (saved) {
        markBackupDone(ctx.appState);
        ctx.closeModal();
        ctx.persistAndRender('🔐 Respaldo cifrado guardado');
      } else {
        btn.disabled = false;
        btn.textContent = 'Cifrar y guardar';
      }
    } catch (ex) {
      err.textContent = ex.message || 'No se pudo cifrar.';
      btn.disabled = false;
      btn.textContent = 'Cifrar y guardar';
    }
  });
}

/** Al restaurar un archivo cifrado: pide la contraseña y devuelve el contenido descifrado. */
export function openDecryptBackupModal(ctx, envelope, onDecrypted) {
  ctx.openModal();
  ctx.els.modalSheet.innerHTML = `
    ${sheetHeader('🔐 Respaldo cifrado')}
    <p class="fs-13 c-secondary m-0-0-12">Escribe la contraseña con la que lo guardaste.</p>
    <form id="dec-form">
      <div class="form-group">
        <label class="form-label" for="dec-pass">Contraseña</label>
        <input id="dec-pass" class="input" type="password" autocomplete="current-password" required />
      </div>
      <p id="dec-error" class="text-red fs-12_5 m-0-0-8"></p>
      <button id="dec-submit" class="btn btn-primary" type="submit">Abrir respaldo</button>
    </form>
  `;
  document.getElementById('close-modal').addEventListener('click', ctx.closeModal);
  document.getElementById('dec-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = document.getElementById('dec-submit');
    btn.disabled = true;
    btn.textContent = 'Abriendo…';
    try {
      const payload = await decryptBackupEnvelope(envelope, document.getElementById('dec-pass').value);
      onDecrypted(payload);
    } catch (ex) {
      document.getElementById('dec-error').textContent = ex.message || 'No se pudo abrir.';
      btn.disabled = false;
      btn.textContent = 'Abrir respaldo';
    }
  });
}

function openPinModal(ctx, mode) {
  const { appState } = ctx;
  const titles = { set: '🔢 Activar PIN', change: 'Cambiar PIN', remove: 'Quitar PIN' };
  const needsCurrent = mode !== 'set';
  const needsNew = mode !== 'remove';
  const backupWarning = mode === 'set' && !sec(appState).lastBackupAt;
  ctx.openModal();
  ctx.els.modalSheet.innerHTML = `
    ${sheetHeader(titles[mode])}
    ${backupWarning ? `
      <div class="card bg-amber-tint p-10-12 mb-12 fs-12_5 lh-1_45">
        ⚠️ Haz un respaldo antes: si olvidas el PIN, la única forma de entrar es borrar los datos y restaurarlos.
      </div>
    ` : ''}
    <form id="pin-form">
      ${needsCurrent ? pinInput('pin-current', 'PIN actual', true) : ''}
      ${needsNew ? `${pinInput('pin-new', 'Nuevo PIN (4 a 8 números)', !needsCurrent)}${pinInput('pin-new2', 'Repite el nuevo PIN')}` : ''}
      <p id="pin-error" class="text-red fs-12_5 m-0-0-8"></p>
      <button id="pin-submit" class="btn ${mode === 'remove' ? 'btn-danger' : 'btn-primary'}" type="submit">${mode === 'remove' ? 'Quitar PIN' : 'Guardar PIN'}</button>
    </form>
  `;
  document.getElementById('close-modal').addEventListener('click', () => ctx.rerenderSettings());
  document.getElementById('pin-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const err = document.getElementById('pin-error');
    const btn = document.getElementById('pin-submit');
    btn.disabled = true;
    try {
      if (needsCurrent) {
        const ok = await verifyPin(document.getElementById('pin-current').value, sec(appState).pin);
        if (!ok) throw new Error('El PIN actual no es correcto.');
      }
      let pinRecord = null;
      if (needsNew) {
        const pin = validatePin(document.getElementById('pin-new').value, document.getElementById('pin-new2').value);
        pinRecord = await hashPin(pin);
      }
      appState.security = { ...sec(appState), pin: pinRecord, failedAttempts: 0, lockedUntil: 0 };
      ctx.saveState(appState);
      ctx.showToast(mode === 'remove' ? 'PIN quitado' : '🔒 PIN guardado');
      ctx.rerenderSettings();
    } catch (ex) {
      err.textContent = ex.message || 'Revisa el PIN.';
      btn.disabled = false;
    }
  });
}
