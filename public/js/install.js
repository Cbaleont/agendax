/* =========================================================
   INSTALAR LA APP
   - Android y PC (Chrome/Edge): botón que instala con un toque.
   - iPhone/iPad: pasos con Safari → Compartir → "Añadir a pantalla de inicio".
   - Si ya está instalada (abierta desde su ícono), no se muestra nada.
   ========================================================= */

const INSTALL_SEEN_KEY = 'agendax-instalar-visto';
let installPrompt = null;   // el aviso de instalación que da Chrome en Android y PC

const ua = navigator.userAgent;
const isIOS = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
const isAndroid = /Android/.test(ua);
const isMobile = isIOS || isAndroid;
// Navegadores dentro de otras apps (Facebook, Instagram, etc.): ahí no se puede instalar
const inAppBrowser = /FBAN|FBAV|FB_IAB|Instagram|Line\/|TikTok|Snapchat|WhatsApp/i.test(ua);
const isInstalled = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
// Versión de iOS (para avisar si es muy antigua para los recordatorios)
const iosVersion = (() => {
  const m = ua.match(/OS (\d+)_(\d+)/);
  return m ? Number(m[1]) + Number(m[2]) / 100 : null;
})();

window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();          // lo usamos cuando la persona toque "Instalar"
  installPrompt = e;
  updateInstallButton();
});
window.addEventListener('appinstalled', () => {
  installPrompt = null;
  localStorage.setItem(INSTALL_SEEN_KEY, '1');
  updateInstallButton();
  if ($('#install-dialog').open) $('#install-dialog').close();
  showInfo('✅ AgendaX quedó instalada. Ábrela desde su ícono.');
});

function updateInstallButton() {
  // En PC solo aparece si el navegador permite instalar; en el celular, siempre (hasta instalarla)
  $('#btn-install').hidden = isInstalled() || (!isMobile && !installPrompt);
}

const step = (n, ...content) => h('li', null, h('span', { class: 'step-n' }, String(n)), h('span', null, ...content));
// Dibujo del botón Compartir de Safari (cuadrado con flecha hacia arriba)
const shareIcon = () => {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('viewBox', '0 0 24 24');
  s.setAttribute('class', 'ios-share');
  s.setAttribute('aria-label', 'botón Compartir');
  s.innerHTML = '<path d="M12 3v12M7.5 7.5 12 3l4.5 4.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>'
    + '<path d="M8 10H6a1 1 0 0 0-1 1v9a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-9a1 1 0 0 0-1-1h-2" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>';
  return s;
};

// device: lo detectado en este aparato (se puede pasar otro para probar cada caso)
function openInstallDialog(device = { ios: isIOS, android: isAndroid, inApp: inAppBrowser, iosVersion, installed: isInstalled() }) {
  localStorage.setItem(INSTALL_SEEN_KEY, '1');
  const body = $('#install-body');
  const nodes = [];

  if (device.installed) {
    nodes.push(h('p', null, '✅ Ya estás usando AgendaX instalada. No tienes que hacer nada más.'));
  } else if (device.inApp) {
    nodes.push(
      h('p', { class: 'install-warn' }, '⚠️ Abriste AgendaX dentro de otra app (WhatsApp, Facebook…). Desde aquí no se puede instalar.'),
      h('ol', { class: 'install-steps' },
        step(1, 'Toca los ', h('strong', null, 'tres puntos ⋯'), ' o el ícono de la brújula, arriba o abajo de la pantalla.'),
        step(2, 'Elige ', h('strong', null, device.ios ? '"Abrir en Safari"' : '"Abrir en Chrome"'), '.'),
        step(3, 'Allí vuelve a tocar ', h('strong', null, '📲 Instalar la app'), ' en el menú.')));
  } else if (device.ios) {
    nodes.push(
      h('p', null, 'En iPhone la app se instala desde ', h('strong', null, 'Safari'), ' (toma 10 segundos):'),
      h('ol', { class: 'install-steps' },
        step(1, 'Toca el botón ', h('strong', null, 'Compartir '), shareIcon(), ' abajo en el centro de la pantalla (en iPad, arriba a la derecha).'),
        step(2, 'Baja un poco y toca ', h('strong', null, '"Añadir a pantalla de inicio"'), ' ➕.'),
        step(3, 'Toca ', h('strong', null, '"Añadir"'), ' arriba a la derecha.'),
        step(4, 'Listo: abre AgendaX desde su ícono 📲, como cualquier app.')),
      h('p', { class: 'muted small' }, 'Si no ves "Añadir a pantalla de inicio", abre este enlace en Safari (no dentro de WhatsApp).'));
    if (device.iosVersion && device.iosVersion < 16.4) {
      nodes.push(h('p', { class: 'install-warn' }, '⚠️ Tu iPhone tiene una versión antigua de iOS: la app funciona, pero los recordatorios necesitan iOS 16.4 o más nuevo (Ajustes → General → Actualización de software).'));
    } else {
      nodes.push(h('p', { class: 'muted small' }, '🔔 Los recordatorios en iPhone solo llegan con la app instalada así.'));
    }
  } else if (installPrompt && !device.ios) {
    nodes.push(
      h('p', null, 'Instala AgendaX para abrirla desde su ícono, a pantalla completa y con recordatorios.'),
      h('button', { type: 'button', class: 'btn primary install-now', onclick: async () => {
        const p = installPrompt;
        installPrompt = null;
        await p.prompt();
        const { outcome } = await p.userChoice;
        if (outcome !== 'accepted') showInfo('Puedes instalarla cuando quieras desde 📲 Instalar la app.');
        $('#install-dialog').close();
        updateInstallButton();
      } }, '📲 Instalar ahora'));
  } else if (device.android) {
    nodes.push(
      h('p', null, 'En Android se instala desde ', h('strong', null, 'Chrome'), ':'),
      h('ol', { class: 'install-steps' },
        step(1, 'Toca el menú ', h('strong', null, '⋮'), ' arriba a la derecha.'),
        step(2, 'Toca ', h('strong', null, '"Instalar aplicación"'), ' o ', h('strong', null, '"Agregar a pantalla principal"'), '.'),
        step(3, 'Confirma con ', h('strong', null, '"Instalar"'), '. Listo: abre AgendaX desde su ícono 📲.')));
  } else {
    nodes.push(
      h('p', null, 'En la computadora, con Chrome o Edge:'),
      h('ol', { class: 'install-steps' },
        step(1, 'Busca el ícono de instalar ', h('strong', null, '⊕'), ' a la derecha de la barra de direcciones.'),
        step(2, 'Toca ', h('strong', null, '"Instalar"'), '. AgendaX se abre en su propia ventana.')));
  }
  body.replaceChildren(...nodes);
  $('#install-dialog').showModal();
}

$('#btn-install').addEventListener('click', () => { closeSidebar(); openInstallDialog(); });

// Después de registrarse o entrar, en el celular: se ofrece una sola vez
function offerInstallOnce() {
  if (!isMobile || isInstalled() || localStorage.getItem(INSTALL_SEEN_KEY)) return;
  setTimeout(() => { if (!document.querySelector('dialog[open]')) openInstallDialog(); }, 1500);
}

updateInstallButton();
