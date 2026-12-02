// ============================================================================
// IVAE Marketing v2 — Shell orquestador (host de toda la app enterprise).
//
// boot(): auth gate -> prefs -> carga paralela (clients + unread best-effort)
//         -> chrome montado UNA sola vez -> router con hash inicial -> fade
//         del splash #boot.
//
// API publica (CONGELADA, la consumen los 10 paquetes):
//   registerView({id,label,icon,mount,unmount?,onParams?})
//   boot(), setFab(cfg|null), setViewControls(nodes|null),
//   setTabBadge(tabId, n), openEditor(id,{tab,commentId}), selectClient(id)
//
// ctx entregado a cada vista en mount(el, ctx):
//   { store, prefs, router:{navigate,current}, sheet:{openSheet,pickFrom,
//     closeAll,confirmDiscard}, pickers, dnd, toast, setFab, setViewControls, setTabBadge,
//     openEditor, selectClient, icons }
//
// Degradacion limpia: si /notifications devuelve 404 (migracion 004 sin
// aplicar) se ocultan campana y tab Avisos y todo lo demas funciona.
// ============================================================================

import { api, el, clear } from '../api.js?v=202612021300';
import { setRoleDefault } from './theme.js?v=202612021300';
import { vigilarSegmentados } from './segfade.js?v=202612021300';
import * as store from './store.js?v=202612021300';
import * as prefs from './prefs.js?v=202612021300';
import * as router from './router.js?v=202612021300';
import { openSheet, pickFrom, closeAll, confirmDiscard } from './sheet.js?v=202612021300';
import { toast } from './toast.js?v=202612021300';
import { icon } from './icons.js?v=202612021300';
import * as iconsMod from './icons.js?v=202612021300';
import { createTopbar } from './topbar.js?v=202612021300';
import { createBottomNav } from './bottomnav.js?v=202612021300';
import { createSearch } from './search.js?v=202612021300';
import { createNotifications } from './notifications.js?v=202612021300';
import { T } from './i18n.js?v=202612021300';
import { startTour, tourPendiente, tourCrmPendiente } from './tour.js?v=202612021300';
import * as version from './version.js?v=202612021300';
import * as tienda from './tienda.js?v=202612021300';
import * as pickers from '../ui/pickers.js?v=202612021300';
import * as dnd from '../ui/dnd.js?v=202612021300';

// Lista canonica (prefs.js): calendario/tablero/tabla/timeline/carga.
const CONTENT_VIEWS = prefs.CONTENT_VIEWS;
// El cliente solo ve las vistas de calendario (Calendario = meses,
// Cuadrícula = calendario). Nada de Inicio/Tablero/Tabla/Timeline/Carga.
// 26-oct-2026: la Cuadrícula ya no es del cliente (Vianey: "menos cosas
// irrelevantes"); su pantalla es "Mi contenido" + Calendario para quien escribe
// notas en la tabla.
// 17-nov-2026 (Vianey: "para ellos ya no va a haber sección de entregables"):
// Entregables sale de la versión cliente; sus videos se ven en Mi contenido.
// 17-nov-2026 (Vianey: "a calendario no ya no… y marca tampoco"): el cliente
// solo usa Mi contenido (Feed, Perfil, Métricas, Conexiones).
const CLIENT_VIEWS = [];
// Métricas (con su botón de Reporte PDF) se habilita en la versión CLIENTE
// solo para las marcas que Vianey aprueba una por una. Hoy: IVAE STUDIOS (su
// propia marca) y REGENERIS (lo pidió el 2026-07-29). El resto no la ve.
// La MISMA lista vive duplicada en topbar.js (patrón existente): si agregas
// una marca aquí, agrégala allá. El backend ya limita a cada cliente a SU
// marca (/report y /ig/metrics-range fuerzan session.client_id).
const CLIENT_METRICS_IDS = [
  '6ae5dd2381faa430d9e6966470b29602', // IVAE STUDIOS
  'demo-regeneris',                    // REGENERIS THERAPY
  '67322bb3c5f64991a9178b1d1784231a',  // DEMO (revisores de App Store / Play)
  '8de22da29a5def29149a8e86ae5c4096',  // SMILE NOW (tester, pedido 2026-08-20)
  '646fe49632aae374a1d7b66c1b228431',  // ADAGIO RH (tester, pedido 2026-08-20)
  'a8bdcae30524bbd32b4150eb962344a2',  // MELISA (tester, pedido 2026-08-20)
  'eaa44c9940a9549f9b17223cea054e29',  // PRODUCTIONS (pedido 2026-08-26)
];
const isClientRole = () => ((store.getState().me || {}).role === 'client');
// "Mi contenido" (views/contenido.js): la vista SENCILLA del cliente, pedida
// por Vianey el 26-oct-2026. Se prende marca por marca, como Métricas: '*' =
// todas. MISMA lista en topbar.js — cámbialas juntas.
const CLIENT_CONTENIDO_IDS = ['*'];
const clientVeContenido = () => CLIENT_CONTENIDO_IDS.includes('*')
  || CLIENT_CONTENIDO_IDS.includes((store.getState().me || {}).client_id);
// Conexiones en la versión CLIENTE: solo para las marcas que Vianey habilita
// una por una (pedido 2026-08-27: "solo para Regeneris"). MISMA lista en
// topbar.js y conexiones.js — cámbialas juntas.
// Vianey 13-nov-2026: "las conexiones nadie más que nosotros". Ningún cliente conecta redes; solo el equipo.
const CLIENT_CONEXIONES_IDS = [];
// Bandeja con equipo (migración 040): el AGENTE de una marca solo entra a la
// Bandeja; el SUPERVISOR ve sus vistas de cliente y además la Bandeja.
const rolBandeja = () => { const m = store.getState().me || {}; return m.role === 'client' ? (m.bandeja_rol || null) : null; };
const esAgenteBandeja = () => rolBandeja() === 'agente';
// Marca "solo CRM" (bandeja_cfg.solo_crm → /auth/me.solo_crm): su equipo,
// supervisor incluido, solo entra a la Bandeja (sin calendario ni contenido).
const soloBandeja = () => esAgenteBandeja() || (!!rolBandeja() && !!(store.getState().me || {}).solo_crm);
// Pauta y Administración son de la dueña (el backend responde 403 a los demás).
const esAdminShell = () => ((store.getState().me || {}).role === 'admin');
// Administración es el negocio de IVAE: solo el admin de la casa (2-dic-2026).
const esAdminCasaShell = () => esAdminShell() && (store.getState().me || {}).es_casa !== false;
const clientCanView = (view) => (soloBandeja() ? view === 'bandeja' : false)
  || (!soloBandeja() && CLIENT_VIEWS.includes(view))
  || (view === 'contenido' && !soloBandeja() && clientVeContenido())
  || (view === 'bandeja' && !!rolBandeja())
  // 17-nov-2026 ("y métricas también"): todas las marcas (el servidor ya limita a SU marca).
  || (view === 'metricas' && !soloBandeja())
  // 17-nov-2026 ("que cada cliente le pueda conectar su cuenta"): todas las marcas.
  || (view === 'conexiones' && !soloBandeja())
  // Asistente de IA (piloto): lo decide el servidor marca por marca (/auth/me.asistente_ia).
  || (view === 'asistente' && !soloBandeja() && !!(store.getState().me || {}).asistente_ia)
  // Pauta: APAGADA para los clientes (17-nov-2026, Vianey: "a todos quita la
  // opción de pauta porque todavía no está habilitada"; Meta aún no aprueba
  // los permisos de anuncios). Para volver a darla, regresa esta línea:
  //   || (view === 'pauta' && !soloBandeja())
  // y 't.id === pauta' en el filtro de pestañas del cliente (topbar.js).
  || false;
const CONTENT_LABELS = {
  meses: T('Calendario', 'Calendar'),
  calendario: T('Cuadrícula', 'Grid'),
  feed: 'Feed',
  entregables: T('Entregables', 'Deliverables'),
  marca: T('Marca', 'Brand'),
  metricas: T('Métricas', 'Metrics'),
  administracion: T('Administración', 'Administration'),
  pauta: T('Pauta', 'Ads'),
  asistente: T('Asistente', 'Assistant'),
  carrusel: T('Carrusel', 'Carousel'),
  descargar: T('Descargar', 'Download'),
  'video-ia': T('Video IA', 'AI video'),
  bandeja: T('Bandeja', 'Inbox'),
  tablero: T('Tablero', 'Board'),
  tabla: T('Tabla', 'Table'),
  timeline: 'Timeline',
  carga: T('Carga', 'Workload'),
};
const HEX_RE = /^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

let topbar = null;
let bottomnav = null;
let search = null;
let notifications = null;
let subheadEl = null;
let subheadSeg = null;
let subheadSlot = null;
let offlineBar = null;
let barsHost = null;
let viewScrollEl = null;
let redirected = false;

// ── Registro de vistas (delegado al router) ──────────────────────────────────
export const registerView = router.registerView;

// ── Acciones publicas ────────────────────────────────────────────────────────
export function setFab(cfg) { bottomnav?.setFab(cfg); }

export function setTabBadge(tabId, n) { bottomnav?.setTabBadge(tabId, n); }

export function setViewControls(nodes) {
  if (!subheadSlot) return;
  while (subheadSlot.firstChild) subheadSlot.removeChild(subheadSlot.firstChild);
  if (nodes) {
    const list = Array.isArray(nodes) ? nodes : [nodes];
    for (const n of list) if (n) subheadSlot.appendChild(n);
  }
  updateSubhead();
}

export function openEditor(id, { tab, commentId } = {}) {
  const { activeClientId } = store.getState();
  const params = { id };
  if (activeClientId && activeClientId !== 'todos') params.cliente = activeClientId;
  if (tab) params.tab = tab;
  if (commentId) params.comment = commentId;
  router.navigate('post', params);
}

/**
 * Cambia el cliente activo: set optimista + pref lastClient + ?cliente= con
 * replace + evento client:changed + recarga de posts (centralizada).
 */
export function selectClient(id) {
  const st = store.getState();
  if (id === st.activeClientId) return;
  // Se VACÍA el contenido de la marca anterior en el mismo instante que cambia
  // el nombre de arriba. Si no, y la carga de la marca nueva falla (bache de
  // señal, servidor caído), quedaba en pantalla el calendario de Dental Now
  // bajo el rótulo de Meli, con un toast de 4s como único aviso: se edita o se
  // aprueba la pieza equivocada. Con posts=[] la vista pinta su tarjeta de
  // "No se pudo cargar" y ofrece Reintentar.
  store.set({ activeClientId: id, search: '', posts: [], postsError: null, loading: true });
  prefs.set('lastClient', id);
  applyAccent(id);

  const cur = router.current();
  if (cur.view && cur.view !== 'post') {
    const params = { ...cur.params, cliente: id };
    delete params.q;
    router.navigate(cur.view, params, { replace: true });
  } else {
    router.navigate(prefs.lastContentView(id), { cliente: id });
  }
  store.emit('client:changed', { id });
  store.loadPosts(id);
}

// ── Helpers internos ─────────────────────────────────────────────────────────
function applyAccent(clientId) {
  const { clients } = store.getState();
  const c = clients.find((x) => x.id === clientId);
  const color = c && HEX_RE.test(String(c.brand_color || '')) ? c.brand_color : null;
  document.body.style.setProperty('--client-accent', color || 'var(--brand)');
}

function paramsToFilters(params) {
  const f = {};
  for (const [k, v] of Object.entries(params || {})) {
    if (['cliente', 'id', 'tab', 'comment'].includes(k)) continue;
    f[k] = v;
  }
  return f;
}

function updateSubhead() {
  if (!subheadEl) return;
  const { view } = store.getState();
  // Métricas no es vista de contenido, pero en móvil se navega desde este
  // mismo seg (staff siempre; cliente si su marca está aprobada): el seg se
  // queda visible ahí para poder regresar a Calendario/Cuadrícula.
  const isContent = CONTENT_VIEWS.includes(view)
    || (view === 'metricas' && (isClientRole() ? clientCanView('metricas') : true))
    || (view === 'asistente' && (isClientRole() ? clientCanView('asistente') : true))
    || (view === 'administracion' && esAdminCasaShell())
    || (view === 'pauta' && (isClientRole() ? clientCanView('pauta') : esAdminShell()))
    || (view === 'bandeja' && (!isClientRole() || !!rolBandeja()));
  if (isContent) {
    const client = isClientRole();
    for (const b of subheadSeg.querySelectorAll('button')) {
      const is = b.dataset.view === view;
      b.classList.toggle('is-active', is);
      b.setAttribute('aria-selected', is ? 'true' : 'false');
      if (b.dataset.view === 'carrusel') b.hidden = client; // herramienta de staff
      if (b.dataset.view === 'descargar') b.hidden = client; // herramienta de staff
      if (b.dataset.view === 'video-ia') b.hidden = client;  // herramienta de staff (cuesta dinero); el router ya lo rebota, pero la pestana se veia
      // Al cliente no se le ofrece una pestaña que el router le va a rebotar
      // (le pasaba con Feed: se veía y al tocarla regresaba a Calendario).
      if (client && !clientCanView(b.dataset.view)) b.hidden = true;
    }
  }
  // Un seg con UNA sola pestaña no navega a nada: al agente de la Bandeja le
  // ocupaba 48px en cada pantalla del teléfono (auditoría 8-oct-2026).
  const visibles = [...subheadSeg.querySelectorAll('button')].filter((b) => !b.hidden).length;
  // En Mi contenido el cliente ya trae sus 4 pestañas (Feed, Perfil, Métricas,
  // Conexiones): una segunda barra de pestañas encima lo complicaba.
  // El EQUIPO ya no usa esta fila (22-nov-2026, diseño de agencias aprobado por
  // Vianey): en el celular navega con la barra de abajo (Bandeja · Feed ·
  // Calendario · Resultados · Más) y en la compu con el menú de arriba. Los
  // controles de cada vista (el slot) siguen saliendo. El cliente no cambia.
  const segUtil = isClientRole() && isContent && visibles > 1 && view !== 'contenido';
  subheadSeg.hidden = !segUtil;
  const hasSlot = subheadSlot.children.length > 0;
  const show = segUtil || hasSlot;
  subheadEl.hidden = !show;
  document.body.classList.toggle('has-subhead', show);
}

function buildSubhead(root) {
  subheadSeg = el('div', { class: 'seg subhead-seg', role: 'tablist', 'aria-label': T('Vista de contenido', 'Content view') });
  // Vianey pidio quitar Tablero/Tabla/Timeline/Carga de su admin: tanto admin
  // como cliente solo ven las dos vistas de calendario (Calendario = meses,
  // Cuadricula = calendario).
  // OJO: esta lista es la ÚNICA entrada a las vistas desde el teléfono (las
  // tabs del topbar no existen bajo 1024px). Una vista nueva que no se agregue
  // aquí queda invisible en el celular, que es donde Vianey trabaja: le pasó a
  // Feed el 12-sep-2026 ("¿en qué parte está?").
  // Entregables ya no existe (1-dic-2026): todo se sube en "Subir" del Calendario.
  const VISIBLE_CONTENT_VIEWS = ['contenido', 'meses', 'calendario', 'feed', 'marca', 'carrusel', 'descargar', 'video-ia'];
  const segViews = soloBandeja() ? [] : CONTENT_VIEWS.filter((v) => VISIBLE_CONTENT_VIEWS.includes(v));
  // En móvil las tabs del topbar no existen (<1024px, shell.css): este seg es
  // la ÚNICA entrada a Métricas. Para el cliente, solo si su marca está en la
  // lista aprobada; para el STAFF, siempre — Vianey entró desde el cel y
  // Métricas no aparecía por ningún lado (hueco reportado 2026-07-29).
  // Al cliente, Métricas le vive DENTRO de Mi contenido (17-nov-2026): sin pestaña aquí.
  if (!isClientRole()) segViews.push('metricas');
  // Administración (5-nov-2026): solo la dueña. En el teléfono este seg es su única puerta.
  if (esAdminCasaShell()) segViews.push('administracion');
  // Pauta: la dueña (todas las marcas) y cada cliente (la suya). En el
  // teléfono este seg es la única puerta.
  if (isClientRole() ? clientCanView('pauta') : esAdminShell()) segViews.push('pauta');
  // Asistente de IA (piloto 30-oct-2026): staff siempre (para probar y encender); cliente si su marca lo tiene.
  if (isClientRole() ? clientCanView('asistente') : true) segViews.push('asistente');
  // Bandeja (comentarios + mensajes + CRM): staff, y el equipo de la marca
  // (agente o supervisor). Misma razón: en el teléfono este seg es la única puerta.
  if (!isClientRole() || rolBandeja()) segViews.push('bandeja');
  for (const v of segViews) {
    // Para el equipo, "Mi contenido" es la vista previa de lo que ve el cliente.
    const label = v === 'contenido'
      ? (isClientRole() ? T('Mi contenido', 'My content') : T('Vista cliente', 'Client view'))
      : (CONTENT_LABELS[v] || v);
    subheadSeg.appendChild(el('button', {
      type: 'button', role: 'tab', dataset: { view: v }, text: label,
      onclick: () => {
        const { activeClientId } = store.getState();
        router.navigate(v, activeClientId ? { cliente: activeClientId } : {});
      },
    }));
  }
  subheadSlot = el('div', { class: 'subhead-slot' });
  subheadEl = root;
  root.append(subheadSeg, subheadSlot);
  root.hidden = true;
}

// Interceptor global 401: guarda returnTo y manda al login (una sola vez).
function installAuthInterceptor() {
  for (const method of ['get', 'post', 'patch', 'put', 'del']) {
    const original = api[method].bind(api);
    api[method] = async (...args) => {
      try {
        return await original(...args);
      } catch (err) {
        if (err && err.status === 401 && store.getState().booted && !redirected) {
          redirected = true;
          prefs.set('returnTo', location.hash || '');
          // Si hay trabajo a medias (editor o sheet abiertos), NO descargar la
          // app a los 900ms: se perdería el texto sin guardar. Aviso persistente
          // con acción; la dueña decide cuándo ir al login.
          const editing = document.body.classList.contains('editor-open') || document.querySelector('.sheet');
          if (editing) {
            toast(T('Tu sesión expiró. Copia tu texto pendiente y vuelve a entrar.', 'Your session expired. Copy your unsaved text and sign in again.'), {
              type: 'error', ms: 60000,
              action: { label: T('Ir al login', 'Go to login'), onAction: () => location.replace('/marketing/') },
            });
          } else {
            toast(T('Tu sesión expiró. Vuelve a iniciar sesión.', 'Your session expired. Please sign in again.'), { type: 'info' });
            setTimeout(() => location.replace('/marketing/'), 900);
          }
        }
        throw err;
      }
    };
  }
}

// ── Franjas de aviso bajo el topbar (offline / verifica tu correo / versión) ──
// Las tres viven dentro de #barsHost, un contenedor fijo bajo el topbar. Se
// apilan solas (flujo normal) y su alto TOTAL se publica en --bars-h, que es
// lo que desplaza #subhead y #viewScroll (shell.css). Antes cada barra era
// `position: fixed` con su propio top y el CSS enumeraba las combinaciones a
// mano: con tres barras eso ya no escalaba y una combinación olvidada tapaba
// el seg de vistas.
function getBarsHost() {
  if (barsHost) return barsHost;
  barsHost = document.getElementById('barsHost');
  if (!barsHost) {
    barsHost = el('div', { id: 'barsHost' });
    const tb = document.getElementById('topbar');
    if (tb) tb.insertAdjacentElement('afterend', barsHost);
    else document.body.appendChild(barsHost);
  }
  if (typeof ResizeObserver !== 'undefined') {
    try { new ResizeObserver(() => requestAnimationFrame(syncBarsHeight)).observe(barsHost); } catch { /* noop */ }
  }
  window.addEventListener('resize', syncBarsHeight);
  return barsHost;
}

function syncBarsHeight() {
  const h = barsHost ? barsHost.offsetHeight : 0;
  document.body.style.setProperty('--bars-h', `${h}px`);
}

// Detector de versión nueva: la SPA congela sus módulos con ?v=SELLO al cargar,
// así que tras cada deploy las pestañas abiertas corren código viejo (fuente #1
// de "te dije que lo publiqué y no lo veo"). Se comprueba AL CARGAR, al volver
// a la pestaña y cada 5 min; el aviso es una FRANJA PERSISTENTE (no un toast de
// 10 min que se pierde si no estás mirando) que se queda hasta actualizar o
// cerrarla a mano. Nunca recarga sola: podría haber texto sin guardar.
function installVersionWatch() {
  if (!version.CURRENT) return; // sin sello propio no hay nada que comparar
  let bar = null;
  let dismissed = null; // sello del servidor que ya se descartó a mano

  const build = (serverStamp) => {
    const txt = el('span', {
      class: 'update-bar__txt',
      text: T('Hay una versión nueva de la app.', 'A new version is available.'),
    });
    const when = el('span', {
      class: 'update-bar__when',
      text: T(`Publicada ${version.formatStamp(serverStamp)}`, `Published ${version.formatStamp(serverStamp)}`),
    });
    const btn = el('button', {
      class: 'update-bar__btn', type: 'button',
      text: T('Actualizar', 'Update'),
      onclick: async () => {
        btn.disabled = true;
        btn.textContent = T('Actualizando…', 'Updating…');
        // applyUpdate devuelve false si no hay servidor del otro lado: en ese
        // caso NO tocó nada y el botón tiene que volver a estar disponible.
        const ok = await version.applyUpdate().catch(() => false);
        if (!ok) {
          btn.disabled = false;
          btn.textContent = T('Actualizar', 'Update');
          toast(T(
            'Sin conexión con el servidor. Inténtalo cuando vuelva la señal.',
            'No connection to the server. Try again when your signal is back.',
          ), 'warn');
        }
      },
    });
    const closeBtn = el('button', {
      class: 'update-bar__x', type: 'button',
      'aria-label': T('Cerrar este aviso', 'Dismiss this notice'),
      title: T('Cerrar este aviso', 'Dismiss this notice'),
      onclick: () => {
        dismissed = serverStamp;
        hide();
      },
    }, [icon('close', 16)]);
    // La franja nace VACÍA a propósito: una live region solo anuncia lo que
    // cambia DESPUÉS de insertarla, así que si naciera con el texto dentro el
    // lector de pantalla no diría nada. El contenido entra en render().
    const host = el('div', { class: 'update-bar', role: 'status', 'aria-live': 'polite' });
    return { host, parts: [txt, when, btn, closeBtn] };
  };

  const hide = () => {
    if (!bar) return;
    bar.remove();
    bar = null;
    syncBarsHeight();
  };

  const render = (res) => {
    // 'unknown' (se cayó la red o el servidor) NO borra un aviso ya puesto: la
    // versión nueva sigue existiendo aunque ahora no se pueda comprobar.
    if (res.state === 'unknown') return;
    if (res.state !== 'new' || !res.server) { hide(); return; }
    if (res.server === dismissed) return; // ya la cerró a mano: no insistir
    if (bar && bar.dataset.stamp === res.server) return; // ya está puesta
    hide();
    const { host, parts } = build(res.server);
    bar = host;
    bar.dataset.stamp = res.server;
    getBarsHost().appendChild(bar);
    syncBarsHeight(); // ya mide 40px (min-height): no hay salto al llenarla
    requestAnimationFrame(() => {
      if (bar !== host || !host.isConnected) return; // la cerraron mientras tanto
      host.append(...parts);
      syncBarsHeight();
    });
  };

  version.onChange(render);

  // maxAgeMs 30 s: volver a la pestaña sí re-comprueba, pero alt-tabbear diez
  // veces seguidas no dispara diez peticiones.
  const check = () => {
    if (document.visibilityState !== 'visible') return;
    version.check({ maxAgeMs: 30000 }).catch(() => {});
  };
  // 1) al cargar la app (tras el arranque, para no competir con las peticiones
  //    críticas), 2) cada 5 min, 3) al recuperar el foco de la pestaña.
  setTimeout(check, 2500);
  setInterval(check, 5 * 60 * 1000);
  document.addEventListener('visibilitychange', check);
  window.addEventListener('focus', check);
}

// ── Hojas de estilo que fallan al cargar (1-dic-2026) ───────────────────────
// Israel vio "Mi contenido" de un cliente SIN estilos en Safari: cada vista
// pide su hoja al entrar (contenido.css, feed.css…) y, si esa carga falla una
// vez (un corte de red, un tropiezo durante una publicación), la vista no la
// vuelve a pedir porque ya "existe" la etiqueta, y se queda así hasta recargar.
// Aquí cualquier hoja de /marketing/css que falle se pide otra vez sola, hasta
// 2 veces, con una URL nueva (así no la contesta ningún caché).
function installCssRetry() {
  document.addEventListener('error', (e) => {
    const l = e.target;
    if (!l || l.tagName !== 'LINK' || String(l.rel).toLowerCase() !== 'stylesheet') return;
    const href = l.getAttribute('href') || '';
    if (!href.startsWith('/marketing/css/')) return;
    const n = Number(l.dataset.reintento || 0);
    if (n >= 2) return;
    setTimeout(() => {
      if (!l.isConnected) return;
      const nuevo = document.createElement('link');
      nuevo.rel = 'stylesheet';
      nuevo.href = href.replace(/([?&])r=\d+/, '$1').replace(/[?&]$/, '') + (href.includes('?') ? '&' : '?') + 'r=' + (n + 1);
      nuevo.dataset.reintento = String(n + 1);
      l.replaceWith(nuevo);
    }, 700 * (n + 1));
  }, true);
}

// ── Volver a la app = estado fresco de las marcas (1-dic-2026) ──────────────
// Israel: "cuando alguien se conecta y vuelve a la página no aparece conectado
// desde la app, tengo que cerrar la app". En la app del teléfono, Conectar abre
// Instagram o Facebook FUERA de la app (Safari o la app de la red) y al regresar
// la app seguía con la lista de antes. Ahora, al volver (pestaña o app visible,
// foco, o página restaurada con Atrás) se vuelve a pedir; como mucho cada 4 s.
function installClientsRefresh() {
  let ultimo = 0;
  const refrescar = () => {
    if (document.visibilityState !== 'visible') return;
    if (!store.getState().me) return;
    const ahora = Date.now();
    if (ahora - ultimo < 4000) return;
    ultimo = ahora;
    store.refreshClientsIfChanged();
  };
  document.addEventListener('visibilitychange', refrescar);
  window.addEventListener('focus', refrescar);
  window.addEventListener('pageshow', (e) => { if (e.persisted) { ultimo = 0; refrescar(); } });
}

// ── "Actualiza la app de la tienda" ─────────────────────────────────────────
// installVersionWatch (arriba) resuelve el codigo WEB: una recarga y listo.
// Esto avisa de lo OTRO: el envoltorio nativo de la App Store, que solo cambia
// publicando en la tienda. Toda la logica (y por que las versiones 1.0/1.1 no
// se pueden distinguir) vive en shell/tienda.js.
//
// Nunca abre la tienda sola: el enlace es un toque de la usuaria. Y si cierra
// el aviso con la X no se vuelve a insistir con ESA version.
const STORE_DISMISS_KEY = 'mkt_store_update_ok';

async function installStoreUpdateWatch() {
  const nueva = await tienda.hayVersionNueva();
  if (!nueva) return;

  let yaDicho = null;
  try { yaDicho = localStorage.getItem(STORE_DISMISS_KEY); } catch { /* sin storage */ }
  if (yaDicho === nueva.tienda) return;

  const bar = el('div', { class: 'update-bar', role: 'status', 'aria-live': 'polite' });
  bar.append(
    el('span', {
      class: 'update-bar__txt',
      text: T(
        `Hay una versión nueva de la app (${nueva.tienda}).`,
        `A new version of the app is available (${nueva.tienda}).`,
      ),
    }),
    el('span', {
      class: 'update-bar__when',
      text: T(`Tienes la ${nueva.instalada}`, `You have ${nueva.instalada}`),
    }),
    el('a', {
      class: 'update-bar__btn', href: nueva.url, target: '_blank', rel: 'noopener',
      text: T('Actualizar', 'Update'),
    }),
    el('button', {
      class: 'update-bar__x', type: 'button',
      'aria-label': T('Cerrar este aviso', 'Dismiss this notice'),
      title: T('Cerrar este aviso', 'Dismiss this notice'),
      onclick: () => {
        try { localStorage.setItem(STORE_DISMISS_KEY, nueva.tienda); } catch { /* noop */ }
        bar.remove();
        syncBarsHeight();
      },
    }, [icon('close', 16)]),
  );
  getBarsHost().appendChild(bar);
  syncBarsHeight();
}

// Banner de verificación de correo (clientes auto-registrados): franja delgada
// bajo el topbar, SOLO si /auth/me trae email_verified === false explícito
// (los usuarios de agencia no traen el campo y no ven nada). El botón reenvía
// el correo vía POST /auth/resend-verify.
function installVerifyBanner(me) {
  if (!me || me.email_verified !== false) return;
  const btn = el('button', {
    class: 'verify-bar__btn', type: 'button', text: T('Reenviar correo', 'Resend email'),
    onclick: async () => {
      btn.disabled = true;
      try {
        await api.post('/auth/resend-verify');
        toast(T('Te reenviamos el correo de verificación. Revisa tu bandeja (y spam).', 'We resent the verification email. Check your inbox (and spam).'), { type: 'success' });
      } catch (e) {
        toast(e.message || T('No se pudo reenviar el correo. Intenta de nuevo.', 'Could not resend the email. Try again.'), { type: 'error' });
        btn.disabled = false;
      }
    },
  });
  const bar = el('div', { class: 'verify-bar' }, [
    el('span', { class: 'verify-bar__txt', text: T('Confirma tu correo para proteger tu cuenta.', 'Confirm your email to protect your account.') }),
    btn,
  ]);
  // Vive en #barsHost: su alto entra en --bars-h y desplaza #subhead y
  // #viewScroll (shell.css), así que el banner no tapa nada aunque coincida
  // con la barra offline o con la franja de versión nueva.
  getBarsHost().appendChild(bar);
  syncBarsHeight();
}

// El link del correo de verificación redirige a /marketing/app?verified=1|0.
// Antes nadie leía el param y un fallo se tragaba en silencio: ahora hay toast
// de éxito/fracaso y el param se limpia para no repetirlo al recargar.
function consumeVerifiedParam() {
  const qs = new URLSearchParams(location.search);
  if (!qs.has('verified')) return;
  const ok = qs.get('verified') === '1';
  if (ok) {
    toast(T('Correo verificado. ¡Listo!', 'Email verified. All set!'), { type: 'success' });
  } else {
    toast(T('El enlace de verificación no sirvió (inválido o caducado). Usa "Reenviar correo" para recibir uno nuevo.', 'The verification link did not work (invalid or expired). Use "Resend email" to get a new one.'), { type: 'error', ms: 10000 });
  }
  qs.delete('verified');
  const rest = qs.toString();
  history.replaceState(null, '', location.pathname + (rest ? `?${rest}` : '') + location.hash);
}

function installOnlineOffline() {
  let wasOnline = navigator.onLine !== false;
  const update = () => {
    const online = navigator.onLine !== false;
    // Al RECUPERAR la senal nadie recargaba los posts: la vista se quedaba con
    // la tarjeta de error (o antes, con el vacio de "no hay contenido") hasta
    // cerrar y reabrir la app. Ahora el shell reintenta la carga que fallo, y
    // con ella se arreglan TODAS las vistas del store (calendario, cuadricula,
    // tablero, tabla...). Las vistas con datos propios (Entregables) escuchan
    // 'online' por su cuenta.
    if (online && !wasOnline && store.getState().postsError) store.loadPosts();
    wasOnline = online;
    store.set({ online });
    if (offlineBar) offlineBar.hidden = online;
    // La barra vive en #barsHost: al ocultarse/mostrarse cambia --bars-h y
    // #subhead/#viewScroll se recolocan solos (shell.css). No roba taps.
    document.body.classList.toggle('is-offline', !online);
    syncBarsHeight();
  };
  window.addEventListener('online', update);
  window.addEventListener('offline', update);
  update();
}

// ── Pantalla de arranque fallido ─────────────────────────────────────────────
// El arranque puede fallar por DOS motivos MUY distintos y antes los dos
// terminaban en el login:
//   · sesión vencida (401)  → sí hay que ir al login.
//   · sin red / servidor caído (la petición ni siquiera llegó, o respondió
//     5xx) → NO es culpa de la contraseña. Mandar al login hace que el cliente
//     la escriba, vea "Error de conexión" y concluya que la app está rota.
// api.js solo pone `err.status` cuando HUBO respuesta del servidor: sin status
// = falla de red o timeout.
const isNetworkError = (err) => !err || err.status === undefined;

function showBootError(bootEl, err) {
  if (!bootEl) return;
  const offline = (navigator.onLine === false) || isNetworkError(err);
  const title = offline
    ? T('Sin conexión', 'Offline')
    : T('No pudimos cargar', "We couldn't load");
  // Nada de textos crudos del servidor aquí: el cliente no es técnico y un
  // "boom"/"D1_ERROR" en la primera pantalla asusta más que ayuda. El detalle
  // real va a la consola para nosotros.
  const detail = offline
    ? T('Revisa tu internet y vuelve a intentar. Tu sesión sigue abierta.',
        'Check your internet and try again. Your session is still open.')
    : T('El servidor no está respondiendo. Inténtalo en un momento; tu sesión sigue abierta.',
        'The server is not responding. Try again in a moment; your session is still open.');
  if (err) console.error('[shell] boot', err);

  clear(bootEl); // fuera el spinner: seguir girando parece "aún cargando"
  bootEl.appendChild(el('div', { class: 'boot-error' }, [
    el('div', { class: 'boot-error__icon', 'aria-hidden': 'true' }, [icon(offline ? 'wifi-off' : 'warning', 30)]),
    el('h2', { class: 'boot-error__title', text: title }),
    // Sin la clase `muted`: --text-mute sobre el fondo oscuro da 3.29:1 y
    // reprueba AA a 14px. El color lo pone .boot-error__msg (--text-dim,
    // 7.12:1 en oscuro y 6.96:1 en claro). Y justo esta linea es la unica que
    // explica que pasó y que tranquiliza ("tu sesión sigue abierta").
    el('p', { class: 'boot-error__msg', text: detail }),
    el('button', {
      class: 'btn btn-primary', type: 'button', text: T('Reintentar', 'Retry'),
      onclick: () => location.reload(),
    }),
    // Salida manual al login. En el TWA de Android NO hay barra de direcciones:
    // si el servidor devolviera algo que no es 401 con una cookie invalida
    // (error de Cloudflare, 502 durante un deploy, WAF), sin este enlace el
    // usuario quedaba encerrado en esta pantalla para siempre.
    el('button', {
      class: 'btn btn-ghost boot-error__alt', type: 'button',
      text: T('Iniciar sesión', 'Sign in'),
      onclick: () => location.replace('/marketing/'),
    }),
  ]));

  // Al volver la señal se reintenta solo: el cliente no tiene que hacer nada.
  // Con debounce: en un elevador o con wifi malo la señal parpadea y cada
  // rebote recargaba la pagina entera. Se espera a que la conexion se
  // sostenga ~1.2s antes de recargar.
  let onlineTimer = null;
  window.addEventListener('online', () => {
    clearTimeout(onlineTimer);
    onlineTimer = setTimeout(() => {
      if (navigator.onLine !== false) location.reload();
    }, 1200);
  });
  window.addEventListener('offline', () => clearTimeout(onlineTimer));
}

// ── ctx por vista ────────────────────────────────────────────────────────────
function ctxFactory(view, params) {
  return {
    store,
    prefs,
    router: { navigate: router.navigate, current: router.current },
    sheet: { openSheet, pickFrom, closeAll, confirmDiscard },
    pickers,
    dnd,
    toast,
    setFab,
    setViewControls,
    setTabBadge,
    openEditor,
    selectClient,
    icons: iconsMod.icon,
    params,
  };
}

// ── BOOT ─────────────────────────────────────────────────────────────────────
// ── Compuerta del EULA (Apple 1.2) ──────────────────────────────────────────
// Hoja a pantalla completa, NO descartable: o se acepta o se sale. El texto va
// EMBEBIDO (Apple exige que el usuario pueda LEERLO, no solo un enlace) y el
// botón "Acepto" registra la aceptación en el servidor con su fecha.
function pedirEula() {
  return new Promise((resolve) => {
    const cap = document.createElement('div');
    cap.className = 'eulagate';
    cap.innerHTML = `
      <div class="eulagate__card" role="dialog" aria-modal="true" aria-labelledby="eulagate-t">
        <h2 id="eulagate-t" class="eulagate__t">Términos de Uso</h2>
        <p class="eulagate__sub">Para seguir usando IVAE Marketing necesitamos que aceptes estos Términos.</p>
        <div class="eulagate__body" tabindex="0">
          <p><strong>Tolerancia cero al contenido ofensivo y a los usuarios abusivos.</strong>
          Queda estrictamente prohibido publicar insultos, acoso, amenazas, discurso de odio,
          contenido sexual explícito o violento, suplantación de identidad, spam o cualquier
          contenido ilegal.</p>
          <p>La app filtra automáticamente el lenguaje ofensivo. Además puedes
          <strong>reportar</strong> cualquier contenido y <strong>bloquear</strong> a cualquier
          usuario desde la propia app; al bloquear, su contenido desaparece de tu vista al
          instante.</p>
          <p><strong>Revisamos todo reporte en menos de 24 horas.</strong> Si confirmamos una
          violación, eliminamos el contenido y desactivamos la cuenta responsable.</p>
          <p>Puedes eliminar tu cuenta cuando quieras desde tu foto de perfil, arriba a la
          derecha.</p>
          <p><a href="/marketing/terminos" target="_blank" rel="noopener">Leer los Términos completos</a>
          · <a href="/privacy-policy" target="_blank" rel="noopener">Aviso de Privacidad</a></p>
        </div>
        <div class="eulagate__acts">
          <button type="button" class="btn btn-primary eulagate__ok">Acepto</button>
          <button type="button" class="btn eulagate__no">Salir</button>
        </div>
      </div>`;
    document.body.appendChild(cap);
    const ok = cap.querySelector('.eulagate__ok');
    ok.addEventListener('click', async () => {
      ok.disabled = true; ok.textContent = 'Guardando…';
      try { await api.post('/auth/accept-eula'); cap.remove(); resolve(true); }
      catch { ok.disabled = false; ok.textContent = 'Acepto'; }
    });
    cap.querySelector('.eulagate__no').addEventListener('click', async () => {
      try { await api.post('/auth/logout'); } catch { /* la cookie muere igual */ }
      resolve(false);
    });
    setTimeout(() => ok.focus(), 60);
  });
}

export async function boot() {
  installCssRetry();
  const bootEl = document.getElementById('boot');

  // 1) Auth gate. Se DISPARA /clients en paralelo con /auth/me (no depende de él;
  // la sesión la valida el backend) → ahorra una vuelta de red en cada arranque.
  const clientsP = api.get('/clients')
    .then((c) => (Array.isArray(c) ? c : []))
    .catch((e) => ({ __err: e }));
  let me;
  try {
    me = await api.get('/auth/me');
  } catch (err) {
    // SOLO un 401 significa "tu sesión ya no vale" → login. Si no hubo red (o
    // el servidor respondió 5xx) la sesión sigue viva: mandar al login hacía
    // que el cliente escribiera su contraseña, viera "Error de conexión" y
    // creyera que la app está descompuesta. Ahora: "Sin conexión — Reintentar".
    if (err && err.status === 401) { location.replace('/marketing/'); return; }
    showBootError(bootEl, err);
    return;
  }
  if (!me || !me.role) { location.replace('/marketing/'); return; }
  // El cliente ahora usa la MISMA app (calendario compartido editable), no el
  // portal de solo lectura. Marca el body para ocultar el chrome de agencia
  // (Equipo, Accesos de cliente, etc.). El backend limita todo a SU marca.
  if (me.role === 'client') document.body.classList.add('is-client');
  // Tema de la marca del cliente (bandeja_cfg.tema): pinta la app con SUS
  // colores (css/marca-<tema>.css). Solo cuentas de cliente; el staff no.
  if (me.role === 'client' && me.marca_tema) document.documentElement.dataset.marca = me.marca_tema;
  // Creador de contenido: misma app, sin el chrome de agencia (accesos de
  // cliente, "tu cliente aprueba", invitación al dueño de la página).
  if (me.workspace_type === 'creador') document.body.classList.add('is-creador');
  setRoleDefault();          // TODOS arrancan en claro (si no eligieron); limpia la llave vieja del default por rol

  // ── EULA obligatorio (Apple guideline 1.2 — rechazo del 6-ago-2026) ───────
  // Compuerta BLOQUEANTE antes de que la app se revele. Sin esto, ninguna
  // cuenta EXISTENTE vería nunca los Términos (el registro auto-entra y el
  // login salta directo) — incluida la cuenta demo del revisor de Apple.
  if (me.eula_accepted === false) {
    const aceptado = await pedirEula();
    if (!aceptado) { location.replace('/marketing/'); return; }
    me.eula_accepted = true;
  }

  prefs.init(me.id);
  prefs.migrate();
  store.set({ me }, { silent: true });

  // 2) Clientes (crítica) — ya venía cargando en paralelo desde arriba.
  const clients = await clientsP;
  if (clients && clients.__err) {
    // Sin clients no hay app: mismo estado de error que el auth gate (antes el
    // spinner se quedaba girando bajo el mensaje, como si siguiera cargando).
    if (clients.__err.status === 401) { location.replace('/marketing/'); return; }
    showBootError(bootEl, clients.__err);
    return;
  }
  store.set({ clients }, { silent: true });

  // 3) Cliente activo: deep link > pref > primer cliente.
  const initialRoute = router.parse();
  const fromUrl = initialRoute.params.cliente;
  const fromPref = prefs.get('lastClient');
  const firstId = (clients.find((c) => !c.archived) || clients[0] || {}).id || null;
  const validIds = new Set(clients.map((c) => c.id));
  validIds.add('todos');
  const activeClientId =
    (fromUrl && validIds.has(fromUrl) && fromUrl) ||
    (fromPref && validIds.has(fromPref) && fromPref) ||
    firstId;
  store.set({ activeClientId }, { silent: true });

  // 4) Chrome (una sola vez).
  const topbarRoot = document.getElementById('topbar');
  const subheadRoot = document.getElementById('subhead');
  const bottomnavRoot = document.getElementById('bottomnav');
  const fabHost = document.getElementById('fabHost');
  const viewHost = document.getElementById('view');
  viewScrollEl = document.getElementById('viewScroll');

  notifications = createNotifications({
    router,
    onUnavailable: () => {
      topbar?.setNotifAvailable(false);
      bottomnav?.setNotifAvailable(false);
    },
  });
  search = createSearch({ router, selectClient });
  topbar = createTopbar({
    root: topbarRoot,
    router,
    selectClient,
    openSearch: (anchor) => search.open(anchor),
    openNotifications: (anchor, opts) => notifications.openPanel(anchor, opts),
  });
  buildSubhead(subheadRoot);
  // Los segmented que no caben avisan que siguen, en vez de cortar la palabra.
  vigilarSegmentados();
  bottomnav = createBottomNav({
    root: bottomnavRoot,
    fabHost,
    scrollEl: viewScrollEl,
    router,
    openNotifications: (anchor, opts) => notifications.openPanel(anchor, opts),
    // En el celular del equipo, Buscar y Tu cuenta viven en "Más" (22-nov-2026).
    openSearch: () => search.open(),
    openAccount: () => topbar?.openAccount?.(),
  });

  offlineBar = el('div', { class: 'offline-bar', hidden: true, text: T('Sin conexión', 'Offline') });
  getBarsHost().appendChild(offlineBar);

  applyAccent(activeClientId);
  installAuthInterceptor();
  installOnlineOffline();
  installVersionWatch();
  installClientsRefresh();
  installStoreUpdateWatch().catch(() => { /* el aviso es un extra: nunca tumba el arranque */ });
  installVerifyBanner(me);
  consumeVerifiedParam();
  // Limpia el ?_v= que deja el botón "Actualizar" (version.applyUpdate): la
  // URL vuelve a quedar limpia para compartir o guardar en favoritos.
  version.consumeCacheBustParam();
  notifications.start();

  // 5) Router.
  router.init({
    host: viewHost,
    ctxFactory,
    fallback: 'tablero',
    onUnknownView: () => toast(T('Esa vista no existe. Te llevamos al tablero.', "That view doesn't exist. Taking you to the board."), { type: 'info' }),
    onBeforeMount(view, params, { paramsOnly }) {
      // ENTREGABLES YA NO EXISTE (1-dic-2026, la dueña: "no quiero que exista el
      // área de entregables; un área donde se suba y se ponga todo en orden").
      // Los enlaces viejos (avisos, PDF, marcadores) llevan al Calendario, donde
      // vive "Subir"; al cliente, a su Feed.
      if (view === 'entregables') {
        toast(T('Entregables ya no existe: todo se sube en "Subir" del Calendario y queda en su pieza.', 'Deliverables no longer exists: everything is uploaded in "Upload" in the Calendar and lands on its piece.'), { type: 'info' });
        router.navigate(isClientRole() ? 'contenido' : 'plan', params.cliente ? { cliente: params.cliente } : {}, { replace: true });
        return;
      }
      // El cliente solo entra a las vistas de calendario (+ editor de post via
      // deep-link). Cualquier otra vista lo regresa a su Calendario.
      // Un aviso lleva a #/post/<id>: el cliente con "Mi contenido" abre ahí
      // esa misma pieza, no el editor del equipo.
      if (isClientRole() && view === 'post' && !soloBandeja() && clientCanView('contenido') && params.id) {
        router.navigate('contenido', { ...(params.cliente ? { cliente: params.cliente } : {}), pieza: params.id });
        return;
      }
      if (isClientRole() && !clientCanView(view) && (view !== 'post' || soloBandeja())) {
        router.navigate(soloBandeja() ? 'bandeja' : (clientCanView('contenido') ? 'contenido' : 'meses'), params.cliente ? { cliente: params.cliente } : {});
        return;
      }
      // Coherencia de cliente: la URL manda. La validez se calcula con el
      // estado VIVO (store.clients), no con el Set del boot: clientes creados
      // despues (switcher u otra sesion) tambien cuentan para deep-links.
      const st = store.getState();
      const clienteValido = params.cliente === 'todos' ||
        st.clients.some((c) => c.id === params.cliente);
      if (params.cliente && params.cliente !== st.activeClientId && clienteValido) {
        store.set({ activeClientId: params.cliente });
        prefs.set('lastClient', params.cliente);
        applyAccent(params.cliente);
        store.emit('client:changed', { id: params.cliente });
        store.loadPosts(params.cliente);
      }
      if (CONTENT_VIEWS.includes(view)) {
        prefs.setLastContentView(store.getState().activeClientId, view);
      }
      store.set({ view, params, filters: paramsToFilters(params) });
      if (!paramsOnly) {
        setFab(null);
        setViewControls(null);
      }
    },
    onAfterMount(view, params, { paramsOnly }) {
      updateSubhead();
      if (!paramsOnly) viewScrollEl?.scrollTo({ top: 0 });
    },
  });

  // Primera carga de posts del cliente activo (las vistas leen store.posts).
  store.loadPosts(activeClientId);

  // Demo del CRM: el equipo de una marca demo entra directo a la Bandeja.
  // El cliente con "Mi contenido" prendido siempre aterriza ahí: es SU pantalla.
  const defaultView = soloBandeja() || ((store.getState().me || {}).bandeja_demo && rolBandeja()) ? 'bandeja'
    : (isClientRole() && clientCanView('contenido')) ? 'contenido'
      // El creador aterriza en Subir (1-dic-2026): graba antes de planear.
      : document.body.classList.contains('is-creador') ? 'subir'
        : prefs.lastContentView(activeClientId);
  router.start({ view: defaultView, params: activeClientId ? { cliente: activeClientId } : {} });

  store.set({ booted: true });

  // 6) Fade del splash.
  if (bootEl) {
    bootEl.classList.add('is-hidden');
    setTimeout(() => bootEl.remove(), 350);
  }
  const appEl = document.getElementById('app');
  if (appEl) appEl.hidden = false;
  // Visita guiada: SOLO para cuentas nuevas y UNA vez (Israel, 7-oct-2026:
  // "solo es una vez y para empresas nuevas y negocios nuevos; para Regeneris
  // y las cuentas no debería aparecer ya"). Lo decide el servidor (041).
  if (tourPendiente(me)) setTimeout(() => startTour({ router, store, prefs, closeAll, me }).catch(() => { /* la visita jamás tumba la app */ }), 1600);
  // Demo del CRM: su propia visita, una vez por persona (me.tour_crm_pendiente).
  else if (tourCrmPendiente(me)) setTimeout(() => startTour({ router, store, prefs, closeAll, me, modo: 'crm' }).catch(() => { /* la visita jamás tumba la app */ }), 1800);
  // #barsHost vive DENTRO de #app, así que todo lo que se midió durante el
  // arranque (offline / verifica tu correo) midió 0: #app estaba hidden. Ahora
  // que es visible hay que volver a publicar --bars-h, o la franja se quedaría
  // encima del subhead tapando el selector de vistas. El ResizeObserver también
  // lo haría, pero depende de que exista y de un frame de retraso: esto lo
  // vuelve determinista.
  requestAnimationFrame(syncBarsHeight);
}

// Re-exports utiles para los paquetes de vistas.
export { store, prefs, router, openSheet, pickFrom, closeAll, toast, icon };
