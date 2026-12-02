// ============================================================================
// IVAE Marketing — Vista "Conexiones" (solo staff).
//
// Pedido de la dueña (2026-08-27, "que las empresas sean más fáciles de
// conectar"): UN tablero con el semáforo de redes de cada marca. Tarjeta por
// marca con estado de Instagram, Facebook y YouTube, botón de conectar cuando falta, y
// "Copiar invitación": el mensaje de WhatsApp listo para que el dueño de la
// página apruebe la solicitud de acceso (Meta exige ese "sí" una vez por
// página; ver guía en memoria del proyecto). Los datos ya viajan en la lista
// de clientes (ig_username / fb_page_name / tt_username); aquí no hay fetch
// propio: la vista lee el store y se repinta con él.
// ============================================================================
import { el, clear, toast, api, copyText, esCreador } from '../api.js?v=202612021212';
import { icon } from '../shell/icons.js?v=202612021212';
import { T, isEN } from '../shell/i18n.js?v=202612021212';
import { openSheet } from '../shell/sheet.js?v=202612021212';

const VIEW_ID = 'conexiones';

let ctx = null;
let rootEl = null;
let unsubs = [];
let reloj = 0;
let redesAntes = null;   // id de marca -> redes conectadas (para avisar las nuevas)

const INVITACION = () => T(
  'Te llegó una notificación de Facebook que dice "Vianey Dm solicitó acceso a tu página". Es de nuestra agencia, para publicarte también en Facebook en automático. Solo pícale Aprobar porfa 🙏 (La encuentras en la campanita de Facebook o en Business Suite → Configuración → Solicitudes.)',
  'You got a Facebook notification saying "Vianey Dm requested access to your Page". It is from our agency, so we can also auto-publish to Facebook for you. Just tap Approve please 🙏 (You will find it in the Facebook bell or in Business Suite → Settings → Requests.)'
);

function isClient() { return ((ctx.store.getState().me || {}).role === 'client'); }
// El conector es una CREDENCIAL: solo la dueña de la agencia (admin) lo ve.
function esAdmin() { return ((ctx.store.getState().me || {}).role === 'admin'); }

// Clientes que SÍ ven esta sección en su portal (pedido 2026-08-27: solo
// Regeneris). MISMA lista en shell.js y topbar.js — cámbialas juntas.
// Vianey 13-nov-2026: "las conexiones nadie más que nosotros". Ningún cliente conecta redes; solo el equipo.
// Vianey 17-nov-2026: "añade la sección de conexiones para que cada cliente le pueda conectar su cuenta" ('*' = todas las marcas).
const CLIENT_CONEXIONES_IDS = ['*'];
function clientAllowed() {
  return CLIENT_CONEXIONES_IDS.includes('*') || CLIENT_CONEXIONES_IDS.includes((ctx.store.getState().me || {}).client_id);
}

async function conectar(kind, clientId) {
  const url = `/api/marketing/${kind}/login?client_id=${encodeURIComponent(clientId)}${isEN ? '&lang=en' : ''}`;
  const r = await fetch(url, { credentials: 'include', redirect: 'manual' });
  if (r.status === 503) {
    toast(kind === 'yt'
      ? T('Falta configurar la app de YouTube (pídeme la guía).', 'YouTube still needs setup (ask me for the guide).')
      : kind === 'tt'
        ? T('Falta configurar la app de TikTok (pídeme la guía).', 'TikTok still needs setup (ask me for the guide).')
        : kind === 'li'
          ? T('Falta configurar la app de LinkedIn (pídeme la guía).', 'LinkedIn still needs setup (ask me for the guide).')
          : kind === 'pin'
            ? T('Falta configurar la app de Pinterest: falta su llave secreta en Cloudflare.', 'Pinterest still needs setup: its secret key is missing in Cloudflare.')
          : T('Falta configurar la app de Meta para esta red.', 'The Meta app still needs setup for this network.'), { type: 'error' });
    return;
  }
  window.location.href = url;
}

// Desconectar desde Conexiones (16-nov-2026, Vianey: "no hay el botón de
// desconectar en conexiones"). Mismo endpoint que la ficha de la marca.
const NOMBRE_RED = { ig: 'Instagram', fb: 'Facebook', yt: 'YouTube', tt: 'TikTok', li: 'LinkedIn', pin: 'Pinterest' };
async function desconectar(kind, c, btn) {
  const red = NOMBRE_RED[kind] || kind;
  const seguro = window.confirm(T(
    `¿Desconectar ${red} de ${c.name}? Lo programado para ${red} no se publicará hasta que lo vuelvas a conectar.`,
    `Disconnect ${red} from ${c.name}? Anything scheduled for ${red} won't publish until you connect it again.`
  ));
  if (!seguro) return;
  if (btn) btn.disabled = true;
  try {
    const r = await fetch(`/api/marketing/${kind}/disconnect`, {
      method: 'POST', credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ client_id: c.id }),
    });
    if (!r.ok) throw new Error(String(r.status));
    try {
      const clients = await api.get('/clients');
      if (Array.isArray(clients) && ctx) ctx.store.set({ clients });
    } catch { /* la lista se refresca sola en la siguiente carga */ }
    toast(T(`${red} desconectado de ${c.name}.`, `${red} disconnected from ${c.name}.`), { type: 'success' });
  } catch {
    if (btn) btn.disabled = false;
    toast(T(`No se pudo desconectar ${red}.`, `Could not disconnect ${red}.`), { type: 'error' });
  }
}

// Pinterest (25-nov-2026): los pines van al TABLERO que se elige aquí.
async function elegirTablero(c) {
  let datos = null;
  try { datos = await api.get(`/pin/boards?client_id=${encodeURIComponent(c.id)}`); } catch (e) {
    toast((e && e.message) || T('No se pudieron leer los tableros.', 'Could not read the boards.'), { type: 'error' });
    return;
  }
  if (!datos || !datos.conectado) { toast(T('Pinterest no está conectado en esta marca.', 'Pinterest is not connected for this brand.'), { type: 'error' }); return; }
  if (!Array.isArray(datos.boards) || !datos.boards.length) {
    toast(datos.error || T('La cuenta de Pinterest no tiene tableros: crea uno en Pinterest y vuelve aquí.', 'The Pinterest account has no boards: create one in Pinterest and come back.'), { type: 'error' });
    return;
  }
  openSheet({
    title: T('Tablero de Pinterest', 'Pinterest board'),
    mode: 'menu',
    build(body, close) {
      body.appendChild(el('p', { class: 'cx-tablero__nota', text: T(`Los pines de ${c.name} se publican en este tablero.`, `${c.name}'s pins are published to this board.`) }));
      const lista = el('div', { class: 'cx-tableros' });
      for (const b of datos.boards) {
        lista.appendChild(el('button', {
          class: 'cx-tablero' + (b.id === datos.board_id ? ' is-on' : ''), type: 'button',
          onclick: async (ev) => {
            const btn = ev.currentTarget; btn.disabled = true;
            try {
              await api.post('/pin/board', { client_id: c.id, board_id: b.id });
              try { const clients = await api.get('/clients'); if (Array.isArray(clients) && ctx) ctx.store.set({ clients }); } catch { /* se refresca luego */ }
              toast(T(`Listo: los pines irán a ${b.name}.`, `Done: pins will go to ${b.name}.`), { type: 'success' });
              close({ source: 'pick' });
            } catch (e) {
              btn.disabled = false;
              toast((e && e.message) || T('No se pudo guardar el tablero.', 'Could not save the board.'), { type: 'error' });
            }
          },
        }, [icon('board', 16), el('span', { text: b.name })]));
      }
      body.appendChild(lista);
    },
  });
}

async function copiarInvitacion() {
  try {
    await navigator.clipboard.writeText(INVITACION());
    toast(T('Invitación copiada: pégala en WhatsApp al dueño de la página.', 'Invite copied: paste it in WhatsApp to the page owner.'), { type: 'success' });
  } catch {
    toast(T('No se pudo copiar. Mantén presionado el texto para copiarlo.', 'Could not copy. Long-press the text to copy it.'), { type: 'error' });
  }
}

function botonDesconectar(onDisconnect) {
  return el('button', {
    class: 'cx-red__off', type: 'button',
    title: T('Desconectar', 'Disconnect'), 'aria-label': T('Desconectar', 'Disconnect'),
    onclick: (e) => onDisconnect(e.currentTarget),
  }, [el('span', { text: T('Desconectar', 'Disconnect') })]);
}

function filaRed({ nombre, icono, conectado, falla, detalle, onConnect, onDisconnect, cuentaAbajo = false, onRenovar = null }) {
  // 25-nov-2026 (Vianey: "que aparezca debajo del nombre de la red social qué
  // cuenta está conectada"). En la tarjeta angosta la cuenta iba a la derecha y
  // se cortaba ("TikTok ("). Para el equipo va DEBAJO del nombre de la red; la
  // vista del cliente se queda como estaba.
  const cuenta = cuentaAbajo && conectado && detalle
    ? el('span', { class: 'cx-red__cuenta cx-red__cuenta--abajo', text: detalle, title: detalle })
    : null;
  if (cuentaAbajo) detalle = '';
  // Tres estados y nada más (Vianey 16-nov-2026: "si ya está conectado debería
  // decir conectado, no reconectar"):
  //   Conectado          → verde, sin botón.
  //   Falla de conexión  → rojo, con botón Conectar para volver a dar acceso.
  //   Sin conectar       → botón Conectar.
  // Volver a dar permisos a una red que sí funciona vive en la ficha de la
  // marca (Desconectar y Conectar).
  let derecha;
  const ok = conectado && !falla;
  if (ok) {
    derecha = el('span', { class: 'cx-red__derecha' }, [
      detalle ? el('span', { class: 'cx-red__estado cx-red__cuenta', text: detalle }) : null,
      el('span', { class: 'cx-red__pill cx-red__pill--ok', text: T('Conectado', 'Connected') }),
      onDisconnect ? botonDesconectar(onDisconnect) : null,
      // LinkedIn a punto de vencer (25-nov-2026): renovar ANTES de que venza
      // es un clic y LinkedIn no vuelve a pedir el permiso.
      onRenovar ? el('button', {
        class: 'btn cx-red__btn cx-red__renovar', type: 'button', onclick: onRenovar,
        title: T('LinkedIn da el permiso por 60 días: renuévalo antes de que venza.', 'LinkedIn grants access for 60 days: renew it before it expires.'),
      }, [el('span', { text: T('Renovar', 'Renew') })]) : null,
    ].filter(Boolean));
  } else if (conectado && falla) {
    derecha = el('span', { class: 'cx-red__derecha' }, [
      el('span', { class: 'cx-red__pill cx-red__pill--falla', text: T('Falla de conexión', 'Connection failed') }),
      onConnect ? el('button', {
        class: 'btn cx-red__btn', type: 'button', onclick: onConnect,
        title: T('El permiso se venció o se perdió: vuelve a conectar la cuenta.', 'The permission expired or was lost: connect the account again.'),
      }, [el('span', { text: T('Conectar', 'Connect') })]) : null,
      onDisconnect ? botonDesconectar(onDisconnect) : null,
    ].filter(Boolean));
  } else if (onConnect) {
    derecha = el('button', {
      class: 'btn cx-red__btn', type: 'button', onclick: onConnect,
    }, [el('span', { text: T('Conectar', 'Connect') })]);
  } else {
    derecha = el('span', { class: 'cx-red__estado', text: T('En proceso…', 'In progress…') });
  }
  return el('div', { class: 'cx-red' + (ok ? ' cx-red--ok' : '') + (conectado && falla ? ' cx-red--falla' : '') + (cuenta ? ' cx-red--con-cuenta' : '') }, [
    el('span', { class: 'cx-red__ico' }, [icon(icono, 16)]),
    el('span', { class: 'cx-red__nombre', text: nombre }),
    derecha,
    // Renglón propio debajo del nombre, a todo lo ancho (así no se corta).
    cuenta,
  ].filter(Boolean));
}

function tarjeta(c) {
  const cliente = isClient();
  const ig = c.ig_username ? '@' + c.ig_username : null;
  const fb = c.fb_page_name || null;
  const yt = c.yt_channel_title || null;
  const tt = c.tt_username ? '@' + c.tt_username : null;
  // LinkedIn: la página de empresa manda si existe; si no, el perfil de la persona.
  const li = c.li_org_name ? c.li_org_name : (c.li_person_name || null);
  // LinkedIn vence a los 60 días (25-nov-2026): debajo de la cuenta va la fecha,
  // y si faltan 7 días o menos, cuántos. Solo equipo (la cuenta va abajo solo ahí).
  let liDias = null;
  const liVence = (() => {
    if (!li || cliente || !c.li_vence) return '';
    const t = Date.parse(String(c.li_vence).replace(' ', 'T') + 'Z');
    if (!Number.isFinite(t)) return '';
    const dias = Math.ceil((t - Date.now()) / 86400000);
    liDias = dias;
    if (dias <= 0) return '';
    const fecha = new Date(t).toLocaleDateString(T('es-MX', 'en-US'), { day: 'numeric', month: 'short', timeZone: 'America/Cancun' });
    return dias <= 7
      ? T(` · vence\u00a0en\u00a0${dias}\u00a0${dias === 1 ? 'día' : 'días'}`, ` · expires\u00a0in\u00a0${dias}\u00a0${dias === 1 ? 'day' : 'days'}`)
      : T(` · vence\u00a0el\u00a0${fecha.replace(/ /g, '\u00a0')}`, ` · expires\u00a0${fecha.replace(/ /g, '\u00a0')}`);
  })();
  const pin = c.pin_username ? '@' + c.pin_username : null;
  const fx = c.conexion_falla || {};
  const completa = !!(ig && fb && !fx.ig && !fx.fb);
  return el('article', { class: 'cx-card' + (completa ? ' cx-card--full' : '') }, [
    el('header', { class: 'cx-card__head' }, [
      el('span', { class: 'cx-card__dot', style: { background: c.brand_color || 'var(--acc, #7c3aed)' } }),
      el('h2', { class: 'cx-card__name', text: c.name }),
      completa ? el('span', { class: 'cx-card__badge', text: T('Completa', 'Complete') }) : null,
    ].filter(Boolean)),
    // El cliente habilitado también tiene su botón Conectar (pedido
    // 2026-08-27); el backend lo fuerza a su propia marca. OJO: mientras la
    // app de Meta siga en modo desarrollo, cuentas sin rol verán el aviso de
    // Meta "la app no está activa" — por eso abajo se conserva la nota con el
    // camino de aprobar la solicitud, que sí funciona hoy.
    filaRed({
      nombre: 'Instagram', icono: 'camera',
      conectado: !!ig, falla: !!fx.ig, detalle: ig || '',
      cuentaAbajo: !cliente,
      onDisconnect: cliente ? null : (b) => desconectar('ig', c, b),
      onConnect: () => conectar('ig', c.id),
    }),
    filaRed({
      nombre: 'Facebook', icono: 'link',
      conectado: !!fb, falla: !!fx.fb, detalle: fb || '',
      cuentaAbajo: !cliente,
      onDisconnect: cliente ? null : (b) => desconectar('fb', c, b),
      onConnect: () => conectar('fb', c.id),
    }),
    // YouTube (pedido 2026-09-24: "en Conexiones debería aparecer la opción de
    // conectar YouTube"). Mismo flujo que la ficha de la marca (/yt/login con
    // la cuenta de Google del canal). El cliente no puede conectar YouTube
    // (el backend responde 403), así que a él solo se le muestra si ya está.
    filaRed({
      nombre: 'YouTube', icono: 'play',
      conectado: !!yt, falla: !!fx.yt, detalle: yt || '',
      cuentaAbajo: !cliente,
      onDisconnect: cliente ? null : (b) => desconectar('yt', c, b),
      onConnect: () => conectar('yt', c.id),
    }),
    // TikTok (30-sep-2026): la fila NO existía y la cuenta conectada con Login
    // Kit no se veía por ningún lado ("no se conecta con el de ivae studios").
    // Mismo flujo que la ficha de la marca (/tt/login).
    filaRed({
      nombre: 'TikTok', icono: 'spark',
      conectado: !!tt, falla: !!fx.tt, detalle: tt || '',
      cuentaAbajo: !cliente,
      onDisconnect: cliente ? null : (b) => desconectar('tt', c, b),
      onConnect: () => conectar('tt', c.id),
    }),
    // LinkedIn (9-oct-2026): perfil de la persona y, cuando LinkedIn apruebe el
    // permiso de páginas, la página de empresa. Mismo flujo (/li/login). El
    // permiso dura 60 días: si se vence, la fila dice Falla de conexión.
    filaRed({
      nombre: 'LinkedIn', icono: 'linkedin',
      conectado: !!li, falla: !!fx.li, detalle: li ? li + liVence : '',
      onRenovar: !cliente && liDias != null && liDias > 0 && liDias <= 7 ? () => conectar('li', c.id) : null,
      cuentaAbajo: !cliente,
      onDisconnect: cliente ? null : (b) => desconectar('li', c, b),
      onConnect: () => conectar('li', c.id),
    }),
    // Pinterest (25-nov-2026): la cuenta y el tablero donde se publican los pines.
    filaRed({
      nombre: 'Pinterest', icono: 'board',
      conectado: !!pin, falla: !!fx.pin,
      detalle: pin ? (c.pin_board_name ? `${pin} · ${c.pin_board_name}` : pin) + (c.pin_en_prueba && !cliente ? T(' · en espera de aprobación de Pinterest', ' · awaiting Pinterest approval') : '') + (c.pin_sandbox && !cliente ? T(' · modo sandbox (pruebas de Pinterest)', ' · sandbox mode (Pinterest testing)') : '') : '',
      cuentaAbajo: !cliente,
      onDisconnect: cliente ? null : (b) => desconectar('pin', c, b),
      onConnect: () => conectar('pin', c.id),
    }),
    pin && !fx.pin ? el('button', {
      class: 'cx-invitar cx-tablero-btn' + (c.pin_board_name ? '' : ' is-falta'), type: 'button', onclick: () => elegirTablero(c),
    }, [icon('board', 14), ' ' + (c.pin_board_name
      ? T(`Tablero de Pinterest: ${c.pin_board_name} · Cambiar`, `Pinterest board: ${c.pin_board_name} · Change`)
      : T('Falta elegir el tablero de Pinterest', 'Choose the Pinterest board'))]) : null,
    // Sin Facebook aún: al equipo le damos el botón de invitación; al cliente,
    // la instrucción de UN tap para aprobar la solicitud que ya le enviamos.
    // El creador conecta SU página él mismo: no hay dueño a quien invitar.
    (fb || esCreador() || cliente) ? null : (el('button', {
          class: 'cx-invitar', type: 'button', onclick: copiarInvitacion,
        }, [icon('copy', 14), ' ' + T('Copiar invitación para el dueño', "Copy the owner's invite")])),
  ].filter(Boolean));
}


// ── TU IA: un conector POR AGENCIA ───────────────────────────────────────────
// Regla dura de la dueña (21-sep-2026): "cada uno tiene que tener su propio
// conector, no pueden mezclarse conectores de las agencias". El conector que
// se crea aquí nace con el workspace de quien lo crea y el servidor MCP filtra
// TODAS sus consultas por ese workspace: solo ve las marcas de esta agencia.
let iaEstado = null;   // { claves:[], tiene_clave_acceso:bool } | 'cargando' | 'error'
let iaVer = false;     // ¿se muestra el enlace completo en pantalla?

function enmascarar(url) {
  const i = url.lastIndexOf('/');
  const tok = url.slice(i + 1);
  return url.slice(0, i + 1) + tok.slice(0, 6) + '•'.repeat(18) + tok.slice(-4);
}

async function cargarIA() {
  iaEstado = 'cargando';
  try {
    iaEstado = await api.get('/mcp/claves');
  } catch {
    iaEstado = 'error';
  }
  render();
}

async function crearConector() {
  try {
    await api.post('/mcp/claves', { label: T('Conector de la agencia', 'Agency connector') });
    toast(T('Conector creado. Cópialo y pégalo en tu IA.', 'Connector created. Copy it into your AI.'), { type: 'success' });
    iaVer = true;
    await cargarIA();
  } catch (e) {
    toast((e && e.message) || T('No se pudo crear el conector.', 'Could not create the connector.'), { type: 'error' });
  }
}

async function revocarConector(token) {
  const seguro = window.confirm(T(
    'Se apaga este conector. La IA que lo tenga pegado dejará de entrar al instante. ¿Seguimos?',
    'This turns the connector off. Any AI using it loses access immediately. Continue?'
  ));
  if (!seguro) return;
  try {
    await api.post('/mcp/claves/revocar', { token });
    toast(T('Conector apagado.', 'Connector turned off.'), { type: 'success' });
    await cargarIA();
  } catch (e) {
    toast((e && e.message) || T('No se pudo apagar.', 'Could not turn it off.'), { type: 'error' });
  }
}

function pasos() {
  return el('div', { class: 'cx-ia__pasos' }, [
    el('div', { class: 'cx-ia__paso' }, [
      el('b', { text: 'Claude' }),
      el('span', { text: T(
        'Ajustes → Conectores → Agregar conector personalizado. Pega el enlace y listo (no pide contraseña).',
        'Settings → Connectors → Add custom connector. Paste the link and you are done (no password needed).'
      ) }),
    ]),
    el('div', { class: 'cx-ia__paso' }, [
      el('b', { text: 'ChatGPT' }),
      el('span', { text: T(
        'Ajustes → Conectores (modo desarrollador) → Nuevo servidor MCP. Pega el mismo enlace y deja la autenticación en "ninguna".',
        'Settings → Connectors (developer mode) → New MCP server. Paste the same link and leave authentication as "none".'
      ) }),
    ]),
  ]);
}

function seccionIA() {
  const caja = el('section', { class: 'cx-ia' });
  caja.append(
    el('header', { class: 'cx-ia__head' }, [
      el('span', { class: 'cx-ia__ico' }, [icon('activity', 16)]),
      el('h2', { class: 'cx-ia__title', text: T('Conecta tu IA', 'Connect your AI') }),
    ]),
    el('p', { class: 'cx-ia__sub', text: T(
      'Claude o ChatGPT pueden leer y escribir TU calendario: llenar captions, proponer guiones, armar el mes. Cada agencia tiene su propio conector y solo alcanza sus marcas; el de una agencia nunca ve el calendario de otra.',
      'Claude or ChatGPT can read and write YOUR calendar: fill captions, draft scripts, build the month. Each agency has its own connector and only reaches its own brands; one agency never sees another one\'s calendar.'
    ) }),
  );

  if (iaEstado === 'cargando' || iaEstado === null) {
    caja.appendChild(el('div', { class: 'cx-ia__cargando' }, [el('span', { class: 'spinner' })]));
    return caja;
  }
  if (iaEstado === 'error') {
    caja.appendChild(el('p', { class: 'cx-nota', text: T('No se pudo leer tus conectores.', 'Could not read your connectors.') }));
    return caja;
  }

  const vivas = (iaEstado.claves || []).filter((k) => !k.revoked);
  if (!vivas.length) {
    caja.append(
      pasos(),
      el('button', {
        class: 'btn btn-primary cx-ia__crear', type: 'button',
        text: T('Crear mi conector', 'Create my connector'),
        onclick: crearConector,
      }),
    );
    return caja;
  }

  const lista = el('div', { class: 'cx-ia__lista' });
  for (const k of vivas) {
    lista.appendChild(el('div', { class: 'cx-ia__fila' }, [
      el('div', { class: 'cx-ia__datos' }, [
        el('span', { class: 'cx-ia__label', text: (k.client_name
          ? T('Solo ', 'Only ') + k.client_name
          : (k.label || T('Todas mis marcas', 'All my brands'))) + (k.readonly ? T(' · solo lectura', ' · read only') : '') }),
        el('code', { class: 'cx-ia__url', text: iaVer ? k.url : enmascarar(k.url) }),
      ]),
      el('div', { class: 'cx-ia__acciones' }, [
        el('button', {
          class: 'btn btn-sm', type: 'button', text: T('Copiar', 'Copy'),
          onclick: async () => {
            await copyText(k.url);
            toast(T('Enlace copiado.', 'Link copied.'), { type: 'success' });
          },
        }),
        el('button', {
          class: 'btn btn-sm', type: 'button', text: iaVer ? T('Ocultar', 'Hide') : T('Ver', 'Show'),
          onclick: () => { iaVer = !iaVer; render(); },
        }),
        el('button', {
          class: 'btn btn-sm cx-ia__off', type: 'button', text: T('Apagar', 'Turn off'),
          onclick: () => revocarConector(k.token),
        }),
      ]),
    ]));
  }
  caja.append(
    lista,
    el('p', { class: 'cx-ia__aviso', text: T(
      'Este enlace ES la llave: quien lo tenga entra a tu calendario. No lo pegues en chats ni en documentos compartidos, y si se te sale de las manos, apágalo y crea otro.',
      'This link IS the key: whoever holds it gets into your calendar. Do not paste it in chats or shared documents, and if it leaks, turn it off and create another.'
    ) }),
    pasos(),
    el('button', {
      class: 'btn cx-ia__crear', type: 'button',
      text: T('Crear otro conector', 'Create another connector'),
      onclick: crearConector,
    }),
  );
  return caja;
}

function render() {
  if (!rootEl) return;
  clear(rootEl);

  const cliente = isClient();
  if (cliente && !clientAllowed()) {
    rootEl.appendChild(el('div', { class: 'cx-empty' }, [
      icon('link', 28),
      el('p', { text: T('Esta sección es del equipo.', 'This section is for the team.') }),
    ]));
    return;
  }

  rootEl.appendChild(el('div', { class: 'mk-head' }, [
    el('h1', { class: 'mk-title', text: T('Conexiones', 'Connections') }),
    el('p', { class: 'mk-sub', text: cliente
      ? T(
        'Las redes de tu marca conectadas a tu portal. Verde = publicando y midiendo en automático.',
        'Your brand networks connected to your portal. Green = auto-publishing and measuring.'
      )
      : esCreador()
      ? T(
        'Tus redes por marca. Verde = publica en automático. Conecta Instagram, tu página de Facebook, tu canal de YouTube y tu LinkedIn con tus propias cuentas.',
        'Your networks per brand. Green = auto-publishing. Connect Instagram, your Facebook Page, your YouTube channel and your LinkedIn with your own accounts.'
      )
      : T(
        'El semáforo de redes por marca. Verde = publica en automático. Si falta Facebook: conéctalo si administras la página, o copia la invitación y mándasela al dueño (solo tiene que picar Aprobar).',
        'The per-brand network status. Green = auto-publishing. If Facebook is missing: connect it if you manage the Page, or copy the invite and send it to the owner (they just tap Approve).'
      ) }),
  ]));

  // El conector de IA lo maneja la DUEÑA de la agencia: el enlace es la llave.
  if (esAdmin()) rootEl.appendChild(seccionIA());

  const clients = (ctx.store.getState().clients || []).filter((c) => !c.archived);
  if (!clients.length) {
    rootEl.appendChild(el('div', { class: 'cx-empty' }, [
      el('span', { class: 'spinner' }),
      el('p', { text: T('Cargando marcas…', 'Loading brands…') }),
    ]));
    return;
  }

  const grid = el('div', { class: 'cx-grid' });
  for (const c of clients) grid.appendChild(tarjeta(c));
  rootEl.appendChild(grid);
}

// ── Ver la conexión en cuanto pasa (1-dic-2026) ──────────────────────────────
// La red se conecta FUERA de esta pantalla (Safari, la app de la red o el
// teléfono del cliente con su enlace). El shell vuelve a pedir las marcas al
// regresar a la app; aquí además se revisa cada 20 s mientras la vista está a
// la vista, y se avisa qué quedó conectado.
const REDES_K = ['ig', 'fb', 'yt', 'tt', 'li', 'pin'];
function redesDe(clients) {
  const m = new Map();
  for (const c of clients || []) {
    m.set(c.id, {
      nombre: c.name,
      ig: !!c.ig_username, fb: !!c.fb_page_name, yt: !!c.yt_channel_title, tt: !!c.tt_username,
      li: !!(c.li_org_name || c.li_person_name), pin: !!c.pin_username,
    });
  }
  return m;
}
function avisarNuevas() {
  if (!ctx) return;
  const ahora = redesDe(ctx.store.getState().clients);
  if (redesAntes) {
    const nuevas = [];
    for (const [id, r] of ahora) {
      const a = redesAntes.get(id);
      if (!a) continue;
      for (const k of REDES_K) if (r[k] && !a[k]) nuevas.push(T(`${NOMBRE_RED[k]} de ${r.nombre}`, `${NOMBRE_RED[k]} for ${r.nombre}`));
    }
    if (nuevas.length) {
      toast(nuevas.length === 1
        ? T(`Listo: ${nuevas[0]} ya quedó conectado.`, `Done: ${nuevas[0]} is now connected.`)
        : T(`Listo, ya quedaron conectados: ${nuevas.join(', ')}.`, `Done, now connected: ${nuevas.join(', ')}.`), 'success', 6000);
    }
  }
  redesAntes = ahora;
}

function ensureCss() {
  const has = [...document.querySelectorAll('link[rel="stylesheet"]')]
    .some((l) => (l.getAttribute('href') || '').includes('/marketing/css/conexiones.css'));
  if (has) return;
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = '/marketing/css/conexiones.css?v=202612021212';
  document.head.appendChild(link);
}

export default {
  id: VIEW_ID,
  mount(host, c) {
    ctx = c;
    ensureCss();
    rootEl = el('div', { class: 'cx-root' });
    host.appendChild(rootEl);
    redesAntes = redesDe(ctx.store.getState().clients);
    unsubs.push(ctx.store.subscribe(['clients'], () => { avisarNuevas(); render(); }));
    render();
    if (esAdmin()) cargarIA();
    // Al entrar se pide fresco (pudo conectarse mientras estaba en otra vista)
    // y luego cada 20 s solo si la pantalla está a la vista.
    if (ctx.store.refreshClientsIfChanged) {
      ctx.store.refreshClientsIfChanged();
      reloj = setInterval(() => {
        if (ctx && document.visibilityState === 'visible') ctx.store.refreshClientsIfChanged();
      }, 20000);
    }
  },
  unmount() {
    for (const u of unsubs) { try { u(); } catch { /* noop */ } }
    unsubs = [];
    clearInterval(reloj); reloj = 0; redesAntes = null;
    rootEl = null; ctx = null;
    iaEstado = null; iaVer = false;
  },
};
