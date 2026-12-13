/**
 * Pantalla de bloqueo con PIN y cubierta de privacidad (paso 8).
 *
 * - Al abrir la app (y al volver después del tiempo elegido) pide el PIN.
 * - Al salir de la app tapa la pantalla de inmediato, para que el selector de apps del iPhone no muestre tus saldos.
 * - Tras varios intentos fallidos obliga a esperar (30 s, 1 min, 5 min, 15 min).
 */
import { verifyPin, getLockoutDelayMs, shouldLockOnResume } from './security.js';

let overlay = null;
let hiddenAt = null;
let unlockedResolver = null;
let opts = null;

function escape(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function ensureOverlay() {
  if (overlay) return overlay;
  overlay = document.createElement('div');
  overlay.id = 'lock-screen';
  overlay.className = 'lock-screen hidden';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-label', 'App bloqueada');
  document.body.appendChild(overlay);
  return overlay;
}

/**
 * Todo lo que está detrás del bloqueo (modales y menú incluidos, que viven fuera de .app-shell)
 * queda inerte: sin foco, sin Tab y fuera del lector de pantalla.
 */
function setBackgroundInert(on) {
  for (const child of document.body.children) {
    if (child === overlay) continue;
    if (on && !child.inert) {
      child.inert = true;
      child.dataset.lockInert = '1';
    } else if (!on && child.dataset.lockInert) {
      child.inert = false;
      delete child.dataset.lockInert;
    }
  }
}

function setLocked() {
  document.body.classList.add('is-locked');
  setBackgroundInert(true);
  if (overlay?.contains(document.activeElement) === false) document.activeElement?.blur?.();
}

/** Tapa la pantalla (sin teclado): se usa al salir de la app. */
function showCover() {
  const el = ensureOverlay();
  if (!el.classList.contains('hidden')) return;
  el.innerHTML = `<div class="lock-brand">🔒 BalanceT</div>`;
  el.classList.remove('hidden');
  setLocked();
}

function hideOverlay() {
  if (!overlay) return;
  overlay.classList.add('hidden');
  overlay.innerHTML = '';
  document.body.classList.remove('is-locked');
  setBackgroundInert(false);
}

function isLocked() {
  return Boolean(overlay && !overlay.classList.contains('hidden') && overlay.dataset.mode === 'pin');
}

function renderPinPad() {
  const el = ensureOverlay();
  el.dataset.mode = 'pin';
  el.classList.remove('hidden');
  setLocked();
  let entered = '';
  let busy = false;
  let timer = null;

  const sec = () => opts.getSecurity();
  const pinLength = () => 8; // se valida al llegar a 4+ con "Entrar"; sin revelar la longitud del PIN

  const draw = (message = '', isError = false) => {
    const s = sec();
    const waitMs = Math.max(0, (s.lockedUntil || 0) - Date.now());
    const waiting = waitMs > 0;
    el.innerHTML = `
      <div class="lock-card">
        <div class="lock-brand">🔒 BalanceT</div>
        <div class="lock-title">Escribe tu PIN</div>
        <div class="lock-dots" aria-live="polite" aria-label="${entered.length} números escritos">
          ${Array.from({ length: Math.max(4, entered.length) }, (_, i) => `<span class="lock-dot ${i < entered.length ? 'filled' : ''}"></span>`).join('')}
        </div>
        <div class="lock-msg ${isError ? 'is-error' : ''}" role="status">
          ${waiting ? `Demasiados intentos. Espera ${Math.ceil(waitMs / 1000)} s.` : escape(message)}
        </div>
        <div class="lock-pad">
          ${[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `<button class="lock-key" data-k="${n}" type="button" ${waiting || busy ? 'disabled' : ''}>${n}</button>`).join('')}
          <button class="lock-key lock-key-text" data-k="del" type="button" aria-label="Borrar" ${waiting || busy ? 'disabled' : ''}>⌫</button>
          <button class="lock-key" data-k="0" type="button" ${waiting || busy ? 'disabled' : ''}>0</button>
          <button class="lock-key lock-key-text lock-key-ok" data-k="ok" type="button" ${waiting || busy || entered.length < 4 ? 'disabled' : ''}>Entrar</button>
        </div>
        <button class="lock-forgot" type="button">Olvidé mi PIN</button>
      </div>
    `;
    el.querySelectorAll('[data-k]').forEach((b) => b.addEventListener('click', () => press(b.dataset.k)));
    el.querySelector('.lock-forgot').addEventListener('click', forgot);
    clearTimeout(timer);
    if (waiting) timer = setTimeout(() => draw(), Math.min(1000, waitMs));
  };

  const tryUnlock = async () => {
    if (busy || entered.length < 4) return;
    const s = sec();
    if ((s.lockedUntil || 0) > Date.now()) return draw();
    busy = true;
    draw('Verificando…');
    const ok = await verifyPin(entered, s.pin);
    busy = false;
    if (ok) {
      opts.saveSecurity({ ...opts.getSecurity(), failedAttempts: 0, lockedUntil: 0 });
      clearTimeout(timer);
      hideOverlay();
      delete el.dataset.mode;
      document.removeEventListener('keydown', onKey);
      const r = unlockedResolver;
      unlockedResolver = null;
      r?.();
      return;
    }
    const failed = (opts.getSecurity().failedAttempts || 0) + 1;
    const delay = getLockoutDelayMs(failed);
    opts.saveSecurity({ ...opts.getSecurity(), failedAttempts: failed, lockedUntil: delay ? Date.now() + delay : 0 });
    entered = '';
    draw(failed >= 3 && !delay ? `PIN incorrecto (${failed} intentos)` : 'PIN incorrecto', true);
    el.querySelector('.lock-card')?.classList.add('shake');
  };

  const press = (k) => {
    if (busy) return;
    if (k === 'del') entered = entered.slice(0, -1);
    else if (k === 'ok') return tryUnlock();
    else if (entered.length < pinLength()) entered += k;
    draw();
  };

  const onKey = (e) => {
    if (!isLocked()) return;
    if (/^\d$/.test(e.key)) press(e.key);
    else if (e.key === 'Backspace') press('del');
    else if (e.key === 'Enter') press('ok');
  };
  document.addEventListener('keydown', onKey);

  const forgot = () => {
    el.innerHTML = `
      <div class="lock-card">
        <div class="lock-brand">🔒 BalanceT</div>
        <div class="lock-title">¿Olvidaste tu PIN?</div>
        <p class="lock-text">
          Por seguridad, el PIN no se puede recuperar. La única forma de entrar es <strong>borrar los datos de este teléfono</strong>
          y después restaurar tu último respaldo (en Ajustes → Restaurar).
        </p>
        <p class="lock-text">Si no tienes respaldo, perderás tus datos. Para confirmar escribe <strong>BORRAR</strong>.</p>
        <input id="lock-wipe-input" aria-label="Escribe BORRAR para confirmar" class="input" type="text" autocomplete="off" autocapitalize="characters" placeholder="BORRAR" />
        <div class="btn-row mt-12">
          <button id="lock-wipe-cancel" class="btn btn-secondary flex-1" type="button">Volver</button>
          <button id="lock-wipe-ok" class="btn btn-danger flex-1" type="button" disabled>Borrar datos</button>
        </div>
      </div>
    `;
    const input = el.querySelector('#lock-wipe-input');
    const okBtn = el.querySelector('#lock-wipe-ok');
    input.addEventListener('input', () => {
      okBtn.disabled = input.value.trim().toUpperCase() !== 'BORRAR';
    });
    el.querySelector('#lock-wipe-cancel').addEventListener('click', () => draw());
    okBtn.addEventListener('click', async () => {
      okBtn.disabled = true;
      await opts.onWipe();
    });
  };

  draw();
}

/** Muestra el teclado y espera a que pongas el PIN correcto. */
export function lockNow() {
  if (!opts?.getSecurity()?.pin) return Promise.resolve();
  if (isLocked()) return new Promise((resolve) => {
    const prev = unlockedResolver;
    unlockedResolver = () => {
      prev?.();
      resolve();
    };
  });
  return new Promise((resolve) => {
    unlockedResolver = resolve;
    renderPinPad();
  });
}

/**
 * Activa el bloqueo.
 * @param {{ getSecurity: () => object, saveSecurity: (s: object) => void, onWipe: () => Promise<void> }} options
 */
export function initLockScreen(options) {
  opts = options;
  ensureOverlay();
  document.addEventListener('visibilitychange', () => {
    const s = opts.getSecurity();
    if (!s?.pin) return;
    if (document.visibilityState === 'hidden') {
      if (!isLocked()) {
        hiddenAt = Date.now();
        showCover();
      }
    } else if (!isLocked()) {
      if (shouldLockOnResume(s, hiddenAt)) lockNow();
      else hideOverlay();
      hiddenAt = null;
    }
  });
  // Safari puede congelar la página sin "visibilitychange"; pagehide cubre ese caso.
  window.addEventListener('pagehide', () => {
    if (opts.getSecurity()?.pin && !isLocked()) {
      hiddenAt = hiddenAt || Date.now();
      showCover();
    }
  });
}
