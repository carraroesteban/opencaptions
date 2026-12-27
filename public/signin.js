// Signing in to the dashboard and the welcome wizard (server side: src/auth.js, src/oidc.js). The password goes to
// the server once; the browser then holds only an HttpOnly session cookie, which scripts on the page can't read.
// Nothing is kept in localStorage and no password stays in a link: an old ?token= link, or a password a previous
// version stored in this browser, is swapped for a session and forgotten.
import { LANG, prefsControls } from '/prefs.js';
import { store, copyText, esc, embedded } from '/common.js';

const T = {
  es: {
    title: 'Ingresá al panel',
    lead: 'Este panel controla el evento. Ingresá con la contraseña de administración o la del equipo.',
    password: 'Contraseña',
    device: 'Nombre de este dispositivo',
    deviceHint: 'Aparece en Ajustes → Seguridad y en el Historial, para saber quién hizo cada cambio.',
    go: 'Ingresar',
    or: 'o',
    sso: (n) => `Ingresar con ${n}`,
    codeTitle: 'Código de verificación',
    codeLead: 'Abrí la app de autenticación (Google Authenticator, 1Password, Authy…) y escribí el código de 6 dígitos de OpenCaptions.',
    codeLabel: 'Código',
    verify: 'Verificar',
    back: 'Usar otra contraseña',
    bad: 'Esa contraseña no es correcta. Copiala completa, sin espacios.',
    badCode: 'Ese código no es correcto o ya se usó. Esperá el siguiente y probá de nuevo.',
    slow: 'Demasiados intentos fallidos. Esperá 10 minutos.',
    offline: 'No se pudo contactar al servidor. ¿Sigue encendido?',
    claimTitle: 'Creá la contraseña de administración',
    claimLead: 'Este OpenCaptions es nuevo. Elegí la contraseña que abre este panel: se pide una sola vez.',
    newPw: 'Contraseña (10 caracteres o más)',
    againPw: 'Repetila',
    mismatch: 'Las dos contraseñas no coinciden.',
    create: 'Crear y entrar',
    expired: 'Para crear la contraseña de administración, reiniciá OpenCaptions y volvé a abrir esta página dentro de la hora.',
    crewTitle: 'La contraseña del equipo',
    crewLead: 'Dásela a voluntarios y técnicos: con ella manejan los controles en vivo, sin poder cambiar la configuración. Está también en Ajustes → Seguridad.',
    copy: 'Copiar',
    copied: 'Copiada',
    next: 'Seguir',
  },
  en: {
    title: 'Sign in to the dashboard',
    lead: 'This dashboard runs the event. Sign in with the admin password or the crew password.',
    password: 'Password',
    device: 'Name this device',
    deviceHint: 'Shown in Settings → Security and in the History, so everyone knows who changed what.',
    go: 'Sign in',
    or: 'or',
    sso: (n) => `Sign in with ${n}`,
    codeTitle: 'Verification code',
    codeLead: 'Open your authenticator app (Google Authenticator, 1Password, Authy…) and type the 6-digit OpenCaptions code.',
    codeLabel: 'Code',
    verify: 'Verify',
    back: 'Use another password',
    bad: 'That password isn’t right. Copy all of it, with no spaces.',
    badCode: 'That code isn’t right or was already used. Wait for the next one and try again.',
    slow: 'Too many failed attempts. Wait 10 minutes.',
    offline: 'Couldn’t reach the server. Is it still running?',
    claimTitle: 'Create the admin password',
    claimLead: 'This OpenCaptions is new. Choose the password that opens this dashboard: it’s only asked once.',
    newPw: 'Password (10 characters or more)',
    againPw: 'Type it again',
    mismatch: 'The two passwords don’t match.',
    create: 'Create and sign in',
    expired: 'To create the admin password, restart OpenCaptions and open this page again within the hour.',
    crewTitle: 'The crew password',
    crewLead: 'Give it to volunteers and technicians: it opens the live controls, without changing the setup. It’s also in Settings → Security.',
    copy: 'Copy',
    copied: 'Copied',
    next: 'Continue',
  },
};
const t = T[LANG] || T.en;

/** "Chrome on Mac": a starting point for the device's name. */
export function guessDevice() {
  const ua = navigator.userAgent;
  const browser = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Browser';
  const os = /iPhone|iPad/.test(ua) ? 'iPhone/iPad' : /Android/.test(ua) ? 'Android' : /Mac OS X/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : '';
  return os ? `${browser} ${LANG === 'es' ? 'en' : 'on'} ${os}` : browser;
}
const savedDevice = () => store.get('device.name', '') || guessDevice();

async function login(body) {
  const r = await fetch('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: r.status, body: await r.json().catch(() => ({})) };
}

/** Who this browser is signed in as: { role: 'admin' | 'crew' | null, label, via, twoFactor, sso }. */
export const whoAmI = async () => embedded('me') || (await fetch('/api/auth/me')).json();

export async function signOut() {
  await fetch('/api/auth/logout', { method: 'POST' }).catch(() => {});
  location.reload();
}

/**
 * Make sure this browser is signed in, asking if needed. Resolves with whoAmI().
 * @returns {Promise<any>}
 */
export async function ensureSignedIn() {
  try { return await signedIn(); }
  finally { delete document.body.dataset.gate; } // a page that waited blank behind the sign-in (style.css) shows now, even if signing in failed
}

async function signedIn() {
  // A password handed over in a link (?token=, the Docker link) or kept by an older version: use it once, forget it.
  const qs = new URLSearchParams(location.search);
  const handed = qs.get('token') || store.get('admin.token', '');
  const message = qs.get('signin') || '';
  if (qs.has('token') || qs.has('signin')) {
    qs.delete('token');
    qs.delete('signin');
    history.replaceState(null, '', location.pathname + (qs.toString() ? `?${qs}` : '') + location.hash);
  }
  store.set('admin.token', '');
  let me = await whoAmI().catch(() => ({ role: null }));
  if (me.role) return me;
  let prefill = '';
  if (handed) {
    const r = await login({ password: handed, device: savedDevice() });
    if (r.status === 200) return whoAmI();
    if (r.body.need === 'code') prefill = handed;
  }
  await signInScreen({ message, password: prefill });
  embedded('event'); // it may have waited here for hours: the page asks again
  me = await whoAmI();
  return me;
}

/**
 * The sign-in screen. Resolves once the server has set the session cookie.
 * @param {{ message?: string, password?: string }} [o]
 */
export async function signInScreen({ message = '', password = '' } = {}) {
  const cfg = await fetch('/api/auth/config').then((r) => r.json()).catch(() => ({ password: true, sso: null }));
  const dlg = document.createElement('dialog');
  dlg.className = 'signin';
  document.body.append(dlg);
  dlg.addEventListener('cancel', (e) => e.preventDefault()); // Esc would leave an empty dashboard behind
  let pw = password;
  const ssoButton = cfg.sso ? `<button type="button" class="sso">${t.sso(cfg.sso)}</button>` : '';
  const passwordStep = () => {
    dlg.innerHTML = `<form method="dialog" class="u-stack14">
      <div class="signin-top"><h3 class="u-m0">${t.title}</h3></div>
      <p class="muted-note u-m0">${t.lead}</p>
      <p class="err u-m0 u-bad" role="alert"></p>
      ${cfg.password ? `<label class="field">${t.password}<input name="pw" type="password" autocomplete="current-password" required spellcheck="false" /></label>
      <label class="field">${t.device}<input name="device" maxlength="60" autocomplete="off" /><small class="u-fg2">${t.deviceHint}</small></label>
      <div class="dlg-actions"><button class="primary" type="submit">${t.go}</button></div>` : ''}
      ${cfg.sso && cfg.password ? `<p class="muted-note u-m0 u-center">${t.or}</p>` : ''}
      ${ssoButton}
    </form>`;
    const f = dlg.querySelector('form');
    const sso = f.querySelector('.sso');
    if (sso) sso.onclick = () => { location.href = `/auth/oidc/start?device=${encodeURIComponent(f.device?.value.trim() || savedDevice())}`; };
    if (f.device) f.device.value = savedDevice();
    if (f.pw) { f.pw.value = pw; f.pw.focus(); }
    return f;
  };
  const codeStep = () => {
    dlg.innerHTML = `<form method="dialog" class="u-stack14">
      <div class="signin-top"><h3 class="u-m0">${t.codeTitle}</h3></div>
      <p class="muted-note u-m0">${t.codeLead}</p>
      <p class="err u-m0 u-bad" role="alert"></p>
      <label class="field">${t.codeLabel}<input name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="7" required class="u-code-input" /></label>
      <div class="dlg-actions"><button type="button" class="back">${t.back}</button><button class="primary" type="submit">${t.verify}</button></div>
    </form>`;
    const f = dlg.querySelector('form');
    f.code.focus();
    f.querySelector('.back').onclick = () => { pw = ''; wire(passwordStep()); };
    return f;
  };
  const claimStep = () => {
    dlg.innerHTML = `<form method="dialog" class="u-stack14">
      <div class="signin-top"><h3 class="u-m0">${t.claimTitle}</h3></div>
      <p class="muted-note u-m0">${t.claimLead}</p>
      <p class="err u-m0 u-bad" role="alert"></p>
      <label class="field">${t.newPw}<input name="pw" type="password" autocomplete="new-password" minlength="10" required spellcheck="false" /></label>
      <label class="field">${t.againPw}<input name="pw2" type="password" autocomplete="new-password" minlength="10" required spellcheck="false" /></label>
      <label class="field">${t.device}<input name="device" maxlength="60" autocomplete="off" /><small class="u-fg2">${t.deviceHint}</small></label>
      <div class="dlg-actions"><button class="primary" type="submit">${t.create}</button></div>
    </form>`;
    const f = dlg.querySelector('form');
    f.device.value = savedDevice();
    f.pw.focus();
    return f;
  };
  const crewStep = (crew, body) => {
    dlg.innerHTML = `<form method="dialog" class="u-stack14">
      <div class="signin-top"><h3 class="u-m0">${t.crewTitle}</h3></div>
      <p class="muted-note u-m0">${t.crewLead}</p>
      <div class="row"><code class="u-grow">${esc(crew)}</code><button type="button" class="copy">${t.copy}</button></div>
      <div class="dlg-actions"><button class="primary" type="submit">${t.next}</button></div>
    </form>`;
    const f = dlg.querySelector('form');
    const c = f.querySelector('.copy');
    c.onclick = () => copyText(crew).then(() => { c.textContent = t.copied; }, () => {});
    f.onsubmit = (e) => { e.preventDefault(); dlg.close(); dlg.remove(); finish(body); };
    f.querySelector('.primary').focus();
  };
  // The page behind is covered: its language and theme buttons come along on every step.
  new MutationObserver(() => { const top = dlg.querySelector('.signin-top'); if (top && !top.querySelector('.prefs')) top.append(prefsControls()); }).observe(dlg, { childList: true });
  dlg.showModal();
  let device = savedDevice();
  let finish;
  const done = new Promise((resolve) => { finish = resolve; });
  const wire = (f) => {
    f.addEventListener('submit', async (e) => {
      e.preventDefault();
      const err = f.querySelector('.err');
      err.textContent = '';
      if (f.pw) { pw = f.pw.value.trim(); device = f.device.value.trim() || guessDevice(); store.set('device.name', device); }
      let r;
      try { r = await login({ password: pw, device, code: f.code?.value }); } catch { err.textContent = t.offline; return; }
      if (r.status === 200) { dlg.close(); dlg.remove(); return finish(r.body); }
      if (r.status === 429) { err.textContent = t.slow; return; }
      if (r.body.need === 'code' && !f.code) return wire(codeStep());
      err.textContent = f.code ? t.badCode : r.body.error === 'wrong password' ? t.bad : r.body.error || t.bad;
      (f.code || f.pw)?.select?.();
    });
  };
  if (cfg.claim === 'open' && !pw) {
    const f = claimStep();
    f.addEventListener('submit', async (e) => {
      e.preventDefault();
      const err = f.querySelector('.err');
      if (f.pw.value !== f.pw2.value) { err.textContent = t.mismatch; return; }
      device = f.device.value.trim() || guessDevice();
      store.set('device.name', device);
      let r;
      try { r = await fetch('/api/auth/claim', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: f.pw.value, device }) }); } catch { err.textContent = t.offline; return; }
      const body = await r.json().catch(() => ({}));
      if (r.ok) return crewStep(body.crew, body);
      if (r.status === 409) { wire(passwordStep()); return; } // someone else just did it, or it's already set: sign in
      err.textContent = body.error || t.bad;
    });
    return done;
  }
  const first = pw ? codeStep() : passwordStep();
  if (message) first.querySelector('.err').textContent = message;
  else if (cfg.claim === 'expired') first.querySelector('.err').textContent = t.expired;
  wire(first);
  return done;
}
