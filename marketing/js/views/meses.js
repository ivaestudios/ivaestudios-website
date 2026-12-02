// ============================================================================
// IVAE Marketing v2 - Vista Meses (la pantalla principal de Vianey).
// Ruta: #/meses
//
// Replica fiel de su flujo en Notion: "una pagina por marca y mes". Dentro de
// la marca activa se ven SECCIONES POR MES colapsables (FEBRERO 2026 + conteo)
// y, en cada una, UNA tabla simple estilo Notion:
//   N.º | Grabacion | Tarea | Plataforma | Tipo | Estado | Captions |
//   Notas <persona segun client.note_labels> ... | Inspo | Video final
// El N.º es DERIVADO (no vive en la base): numera cada pieza dentro de su mes
// y su tipo (Reel 1..12, Carrusel 1..5) y reinicia cada mes.
//
// - Edicion inline en cada celda: enums via ctx.pickers (sheet/popover
//   compartido), textos en la celda misma (blur o Enter guarda, Esc cancela),
//   URLs via mini-form en ctx.sheet.
// - "+ Nueva linea" al fondo de cada seccion (Enter crea y deja el foco listo
//   para la siguiente, flujo Notion). "+ Agregar mes" al final.
// - Movil (<768px): misma estructura por mes, cada fila en 2 renglones
//   (titulo que abre el editor + chips que abren su picker).
// - Datos SOLO del store global (loadPosts del shell); cero fetch propio.
// - Prefs por usuario y cliente: collapsedGroups.meses.<clientId> (colapso)
//   y mesesExtra.<clientId> (meses vacios agregados a mano).
//
// Contrato de vista: export default { mount(el, ctx), unmount(), onParams() }.
// ============================================================================

import {
  el, clear, copyText, clearClipboard, api, isClientRole, esCreador, ymd,
  STATUSES, STATUS_ORDER, CONTENT_TYPES, APPROVALS,
  statusLabel, contentTypeLabel, approvalLabel, fmtDate,
} from '../api.js?v=202612021212';
import { icon, iconMarca } from '../shell/icons.js?v=202612021212';
import { T } from '../shell/i18n.js?v=202612021212';
import { ACTION_LABELS, detalleEvento } from '../lib/actividad-fmt.js?v=202612021212';
import { confirmar } from '../shell/sheet.js?v=202612021212';
import { openNewClient } from '../shell/clientswitcher.js?v=202612021212';
// Tarjeta compartida "Error + Reintentar" (la misma de Inicio / Mi trabajo).
import { errorCard } from '../ui/states.js?v=202612021212';
import { buildInsertUpdates } from '../kanban/move-sheet.js?v=202612021212';
// El panel del guion vive fuera: lo comparten esta vista y la Cuadricula.
import { abrirGuion, cerrarGuion, vaciarPortapapeles as vaciarPortapapelesEn } from '../lib/guion-drawer.js?v=202612021212';
// Mismo mecanismo de subida que Entregables (por partes, sin tope de 100 MB).
import {
  MAX_VIDEO_MB, screenVideoFiles, msgUnplayable, msgHevc, multipartUpload, destinoVideo,
} from '../lib/video-upload.js?v=202612021212';

// Colores de los chips de grabacion (los de su Notion):
// 1=ambar, 2=morado, 3=gris, 4=azul, 5=rosa.
const GRAB_COLORS = {
  1: '#f59e0b',
  2: '#8b5cf6',
  3: '#64748b',
  4: '#3b82f6',
  5: '#ec4899',
};

const MONTHS_ES = [
  'enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio',
  'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre',
];
const MONTHS_EN = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];
const MONTHS = T(MONTHS_ES, MONTHS_EN);

const SIN_MES = 'sin';

// ── Estado del modulo (efimero, JAMAS en store ni localStorage) ──────────────
let ctx = null;
let rootEl = null;
let sectionsEl = null;
let unsubs = [];
let mq = null;            // matchMedia(min-width: 768px)
let mqHandler = null;
let renderQueued = false;
let renderPending = false;  // llego un render mientras se editaba una celda
let inlineEditing = false;  // hay un input/textarea inline abierto
let composer = null;        // { key:'YYYY-MM'|'sin', value:string, wantFocus:bool }
let composerInput = null;   // input vivo del composer (para restaurar foco)
let visibleKeys = new Set();// meses visibles del ultimo render (para Agregar mes)
let allPostsForFilters = []; // posts SIN filtrar del ultimo render (opciones de filtros)
let monthPostsForFilters = []; // idem, pero acotado al MES ACTIVO: los conteos de los filtros reflejan SOLO el mes en pantalla, no todos los meses
let sideEl = null;           // barra lateral de meses (desktop)
let activeMonth = null;      // mes seleccionado: el area principal muestra SOLO este
                             // (la navegacion por mes es la barra lateral / barra de meses)

// ── Helpers de fechas / agrupacion ───────────────────────────────────────────

function currentYM() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function isYM(s) { return /^\d{4}-\d{2}$/.test(String(s || '')); }

function monthKeyOf(post) {
  const s = String((post && post.publish_date) || '').slice(0, 7);
  return isYM(s) ? s : null;
}

/** "febrero 2026" (el uppercase lo pone el CSS del encabezado). */
function monthLabel(ym) {
  const [y, m] = String(ym).split('-').map(Number);
  const name = MONTHS[(m || 1) - 1] || '';
  return `${name} ${y || ''}`.trim();
}

function capitalize(s) { return s ? s.charAt(0).toUpperCase() + s.slice(1) : s; }

// Valor de una columna para ordenar (texto en minusculas o numero).
function sortValOf(p, key) {
  switch (key) {
    case 'task':     return String(p.title || '').toLowerCase();
    case 'status':   return (statusLabel(p.status) || '').toLowerCase();
    case 'platform': return String(p.platform || '').toLowerCase();
    case 'type':     return (contentTypeLabel(p.content_type) || '').toLowerCase();
    case 'grab':     return (p.grabacion == null || p.grabacion === '') ? 99 : Number(p.grabacion);
    case 'manual':   return Number(p.position) || 0;
    case 'date':
    default:         return String(p.publish_date || '9999-99-99');
  }
}

function sortRows(rows) {
  const { key, dir } = getSort();
  const mul = dir === 'desc' ? -1 : 1;
  return [...rows].sort((a, b) => {
    const va = sortValOf(a, key);
    const vb = sortValOf(b, key);
    let c;
    if (typeof va === 'number' && typeof vb === 'number') c = va - vb;
    else c = va < vb ? -1 : va > vb ? 1 : 0;
    if (c !== 0) return c * mul;
    // Desempate estable: posicion, luego creacion, luego id. Va MULTIPLICADO
    // por `mul` para que "desc" sea el reverso EXACTO de "asc": si no, dos
    // piezas del mismo dia se quedan en orden ascendente dentro de una lista
    // descendente y la columna N.º se lee salteada (7, 5, 6).
    const pa = Number(a.position) || 0;
    const pb = Number(b.position) || 0;
    if (pa !== pb) return (pa - pb) * mul;
    const ca = String(a.created_at || '');
    const cb = String(b.created_at || '');
    if (ca !== cb) return (ca < cb ? -1 : 1) * mul;
    return String(a.id).localeCompare(String(b.id)) * mul;
  });
}

function nextPosition(rows) {
  let max = 0;
  for (const p of rows || []) {
    const n = Number(p.position);
    if (!Number.isNaN(n) && n > max) max = n;
  }
  return max + 1000;
}

function notesOf(post) {
  return (post && post.notes_people && typeof post.notes_people === 'object')
    ? post.notes_people
    : {};
}

// ── N.º de pieza (columna "N.º"): DERIVADO, jamas guardado ───────────────────
// Cada pieza lleva su numero DENTRO de su mes y de su tipo: los reels van
// Reel 1..N y los carruseles Carrusel 1..N por su cuenta, y la numeracion
// REINICIA cada mes (julio 1..12, agosto otra vez 1..12).
//
// No hay columna en la base de datos ni migracion: se calcula al vuelo desde
// los posts del store. Por eso "si ya hay 12 y agregas una, se pone la 13" sale
// gratis, y mover una pieza de fecha o cambiarle el tipo re-acomoda la cuenta
// sola (un numero guardado se desincronizaria).
//
// El orden es SIEMPRE el cronologico de las consultas (publish_date, luego
// position, luego id), NO el orden visual: ordenar la tabla Z→A o filtrar por
// estado NO debe re-numerar nada — el 7 sigue siendo el 7 de esa pieza. Por lo
// mismo se calcula sobre los posts SIN filtrar.
let pieceNums = new Map(); // String(post.id) -> numero dentro de (mes, tipo)

function computePieceNums(posts) {
  const groups = new Map();
  for (const p of posts || []) {
    if (!p || !p.content_type) continue; // sin tipo no hay cuenta a la cual pertenecer
    // La cuenta es POR MARCA: en "Todas las marcas" el store trae los posts de
    // todos los clientes (scope=all) y sin client_id en la llave los reels de
    // Regeneris, Dental Now, Meli y Divi caerian en el mismo grupo de julio
    // (el "Reel 1" de una marca saldria como 14, 27...).
    const k = `${p.client_id || ''}|${monthKeyOf(p) || SIN_MES}|${p.content_type}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(p);
  }
  const nums = new Map();
  for (const list of groups.values()) {
    // Mismos criterios (y en el mismo orden) que sortRows: si se desincronizan,
    // el numero deja de coincidir con el orden que se ve en pantalla.
    list.sort((a, b) => {
      const da = String(a.publish_date || '9999-99-99');
      const db = String(b.publish_date || '9999-99-99');
      if (da !== db) return da < db ? -1 : 1;
      const pa = Number(a.position) || 0;
      const pb = Number(b.position) || 0;
      if (pa !== pb) return pa - pb;
      const ca = String(a.created_at || '');
      const cb = String(b.created_at || '');
      if (ca !== cb) return ca < cb ? -1 : 1;
      return String(a.id).localeCompare(String(b.id));
    });
    list.forEach((p, i) => nums.set(String(p.id), i + 1));
  }
  return nums;
}

function pieceNumOf(post) {
  return (post && pieceNums.get(String(post.id))) || null;
}

// Etiqueta CORTA del tipo para la celda. El nombre completo de dos tipos no
// cabe en la columna ("Experiencia/Testimonio 12" mide ~150px contra los 112px
// fijos de la columna y se derramaria encima de Grabacion), asi que cada tipo
// tiene su version corta. El nombre completo sigue en el `title` y en el
// aria-label. Si se agrega un tipo nuevo, la version corta cae al label normal.
const PIECE_SHORT = {
  reel:         () => T('REEL', 'REEL'),
  post:         () => T('POST', 'POST'),
  tiktok:       () => 'TIKTOK',
  informativo:  () => T('INFO', 'INFO'),
  carrusel:     () => T('CARRUSEL', 'CAROUSEL'),
  experiencia:  () => T('EXP.', 'EXP.'),
  pauta:        () => T('PAUTA', 'AD'),
  tratamientos: () => T('TRAT.', 'TREAT.'),
  historia:     () => T('HIST.', 'STORY'),
  foto:         () => T('FOTO', 'PHOTO'),
};

/** "REEL 12" — el texto que se ve. Vianey lo pidio literal, no el numero solo. */
function pieceNumTitle(post) {
  const n = pieceNumOf(post);
  if (!n) return T('Sin tipo asignado', 'No type assigned');
  const short = PIECE_SHORT[post.content_type];
  const t = short ? short() : (contentTypeLabel(post.content_type) || T('Pieza', 'Piece')).toUpperCase();
  return `${t} ${n}`;
}

/** "Reel 12" completo, para el `title` y el lector de pantalla. */
function pieceNumFull(post) {
  const n = pieceNumOf(post);
  if (!n) return T('Sin tipo asignado', 'No type assigned');
  return `${contentTypeLabel(post.content_type) || T('Pieza', 'Piece')} ${n}`;
}

/** Nodo del numero: "REEL 12" (o "—" si la pieza aun no tiene tipo). */
function pieceNumNode(post, extraClass) {
  const n = pieceNumOf(post);
  const full = pieceNumFull(post);
  return el('span', {
    class: 'meses-num' + (n ? '' : ' meses-num--empty') + (extraClass ? ` ${extraClass}` : ''),
    text: n ? pieceNumTitle(post) : '—',
    title: full,
    // El `title` NO es nombre accesible: sin esto el lector anuncia "REEL 12"
    // deletreado o el em dash solo.
    'aria-label': full,
  });
}

// ── Aprobación del cliente (approval_state) ──────────────────────────────────

// Sin approval_state guardado = pendiente (mismo default que tabla y editor).
function approvalOf(post) { return (post && post.approval_state) || 'pending'; }
// ¿La marca activa trabaja con aprobación del cliente? (migración 025). Si no,
// no se pinta ningún puntito, chip ni conteo de aprobación.
function aprobacionActivaMarca() {
  const { activeClientId, clients } = ctx.store.getState();
  const b = (clients || []).find((c) => c.id === activeClientId);
  return !(b && Number(b.approval_enabled) === 0);
}

// isClientRole() vive ahora en api.js (mismo criterio para editor y calendario).

// Puntito de aprobación junto al badge de Estado (desktop): el color dice si
// la pieza está pendiente/aprobada/con cambios; el detalle va en el title.
function approvalDotNode(post) {
  if (!aprobacionActivaMarca()) return null;
  const state = approvalOf(post);
  const def = APPROVALS[state] || APPROVALS.pending;
  const dot = el('span', {
    class: 'meses-apprdot', 'aria-hidden': 'true',
    title: `${T('Aprobación:', 'Approval:')} ${approvalLabel(state)}`,
  });
  dot.style.setProperty('--chipc', def.color);
  return dot;
}

// Decisión del cliente: POST /approve o /request-changes (mismos endpoints que
// tabla/editor). Optimista + rollback + toast. Devuelve true si se guardó.
async function sendApprovalDecision(post, decision, comment) {
  recienDecididos.add(post.id); // que NO se esfume bajo el dedo (ver applyFilters)
  const rollback = ctx.store.optimistic((s) => ({
    posts: (s.posts || []).map((p) => (p.id === post.id ? { ...p, approval_state: decision } : p)),
  }));
  try {
    await trackMutation((async () => {
      const path = decision === 'approved' ? 'approve' : 'request-changes';
      const res = await api.post(`/posts/${encodeURIComponent(post.id)}/${path}`, comment ? { comment } : {});
      if (res && res.post && res.post.id) ctx.store.upsertPost(res.post);
      ctx.store.emit('posts:changed');
      ctx.store.emit('mutated');
      ctx.store.refreshClientCounts();
    })());
    ctx.toast(decision === 'approved'
      ? T('¡Pieza aprobada! El equipo ya lo sabe. ✨', 'Piece approved! The team already knows. ✨')
      : T('Cambios pedidos. El equipo lo verá enseguida.', 'Changes requested. The team will see it right away.'), { type: 'success' });
    return true;
  } catch (e) {
    rollback();
    ctx.toast((e && e.message) || T('No se pudo guardar, intenta de nuevo.', 'Could not save, try again.'), { type: 'error' });
    return false;
  }
}

// "Pedir cambios" desde la tarjeta (cliente): sheet con comentario. El
// comentario se pide siempre (igual que en el editor: un "cambios" sin decir
// cuáles no le sirve al equipo y el backend arma el hilo con él).
function openPedirCambios(post) {
  let ta = null;
  let sheetRef = null;
  sheetRef = ctx.sheet.openSheet({
    title: T('Pedir cambios', 'Request changes'),
    mode: 'form',
    // Nunca tirar lo que el cliente ya escribio sin preguntar (el boton atras
    // del telefono cae aqui igual que la X, el backdrop o Esc).
    confirmClose() {
      if (!ta || !ta.value.trim() || !sheetRef) return true;
      ctx.sheet.confirmDiscard().then((yes) => {
        if (yes) sheetRef.close({ force: true });
        else if (ta) { try { ta.focus(); } catch { /* noop */ } }
      });
      return false;
    },
    build(body, close) {
      ta = el('textarea', {
        class: 'input meses-chgta', rows: '4', maxlength: '2000',
        placeholder: T('¿Qué quieres cambiar de esta pieza?', 'What would you like to change in this piece?'),
        'aria-label': T('Comentario de cambios', 'Change request comment'),
      });
      const help = el('div', { class: 'help', text: T('Tu comentario le llega directo al equipo.', 'Your comment goes straight to the team.') });
      const sendBtn = el('button', {
        class: 'btn btn-primary sheet-cta', type: 'button', text: T('Enviar', 'Send'),
        onclick: async () => {
          const comment = ta.value.trim();
          if (!comment) {
            help.textContent = T('Cuéntanos qué cambiar (es lo que verá el equipo).', 'Tell us what to change (it is what the team will see).');
            help.classList.add('meses-urlhelp--error');
            ta.focus();
            return;
          }
          sendBtn.disabled = true;
          const ok = await sendApprovalDecision(post, 'changes', comment);
          sendBtn.disabled = false;
          if (ok) close({ source: 'save' });
        },
      });
      body.append(
        el('div', { class: 'field' }, [el('label', { class: 'label', text: T('Comentario', 'Comment') }), ta]),
        help,
        el('div', { class: 'sheet__footer' }, [
          el('button', { class: 'btn', type: 'button', text: T('Cancelar', 'Cancel'), onclick: () => close({ source: 'cancel' }) }),
          sendBtn,
        ]),
      );
      setTimeout(() => { try { ta.focus(); } catch { /* noop */ } }, 60);
    },
  });
}

// Menú de la celda ESTADO para el CLIENTE (solo escritorio): en vez del selector
// completo de estados, su decisión en DOS botones nada más —
//   • Aprobado  -> aprueba (el estado pasa a "Aprobado").
//   • Modificar -> pide cambios con comentario (el equipo lo regresa a "Guion").
function openClientApproval(post, anchor) {
  ctx.sheet.pickFrom({
    title: T('¿Qué quieres hacer con esta pieza?', 'What do you want to do with this piece?'),
    anchor,
    options: [
      {
        value: 'approved',
        label: T('Aprobado', 'Approved'),
        color: (APPROVALS.approved || {}).color,
        sub: T('Queda lista y el equipo se entera.', 'Marks it ready and the team is notified.'),
      },
      {
        value: 'modificar',
        label: T('Modificar', 'Request changes'),
        color: (STATUSES.guion || {}).color,
        sub: T('Pides cambios; el equipo lo regresa a Guion.', 'Request changes; the team moves it back to Script.'),
      },
    ],
  }).then((v) => {
    if (v === 'approved') sendApprovalDecision(post, 'approved');
    else if (v === 'modificar') openPedirCambios(post);
  });
}

// ── Guardrail de caption (regla cero-errores) ────────────────────────────────
// El caption es el copy FINAL de IG: el guion (HOOK/BODY/CTA/SLIDES) y los
// hashtags viven en SUS campos. Si el caption trae líneas-etiqueta de guion o
// hashtags reales (#Palabra, no #1), se avisa UNA vez por pieza y por sesión —
// sin bloquear jamás el guardado.
const RE_CAPTION_ETIQUETA = /^\s*(HOOK|CUERPO|BODY|CTA|COPY|HASHTAGS?|GANCHO|SLIDE\s*\d+)\s*:?\s*$/im;
const RE_CAPTION_HASHTAG = /#\p{L}/u;
const captionAvisados = new Set(); // ids de posts ya avisados en esta sesión

function avisarCaptionSucio(postId, caption) {
  const txt = String(caption || '');
  if (!txt) return;
  if (!RE_CAPTION_ETIQUETA.test(txt) && !RE_CAPTION_HASHTAG.test(txt)) return;
  if (captionAvisados.has(postId)) return;
  captionAvisados.add(postId);
  ctx.toast(T('El caption trae guion/hashtags dentro — van en su campo.', 'The caption has script/hashtags inside — they go in their own field.'), { type: 'info', ms: 5200 });
}

/** URL valida http(s) o null (regla de seguridad: hrefs solo via new URL). */
function safeUrl(value) {
  const raw = String(value || '').trim();
  if (!raw) return null;
  try {
    const u = new URL(raw);
    if (u.protocol === 'http:' || u.protocol === 'https:') return u.href;
  } catch { /* invalida */ }
  return null;
}

function shortUrl(url) {
  try {
    const h = new URL(url).hostname.replace(/^www\./, '');
    return h.length > 18 ? `${h.slice(0, 17)}…` : h;
  } catch { return T('enlace', 'link'); }
}

// ── Prefs (colapso por mes + meses vacios agregados a mano) ──────────────────

function clientKey() {
  const { activeClientId } = ctx.store.getState();
  return activeClientId || 'todos';
}

function collapseKey() { return `collapsedGroups.meses.${clientKey()}`; }
function extraKey() { return `mesesExtra.${clientKey()}`; }

function getCollapseMap() {
  const m = ctx.prefs.get(collapseKey(), {});
  return (m && typeof m === 'object') ? m : {};
}

function isCollapsed(key, collapseMap) {
  if (Object.prototype.hasOwnProperty.call(collapseMap, key)) return !!collapseMap[key];
  // Default: el mes actual expandido, el resto (y "Sin mes") colapsado.
  return key !== currentYM();
}

function setCollapsed(key, collapsed) {
  const m = getCollapseMap();
  m[key] = !!collapsed;
  ctx.prefs.set(collapseKey(), m);
}

function getExtraMonths() {
  const list = ctx.prefs.get(extraKey(), []);
  return Array.isArray(list) ? list.filter(isYM) : [];
}

// ── Render scheduling ────────────────────────────────────────────────────────

// ── HISTORIAL DE CAMBIOS (pedido de Vianey 2026-08-06) ──────────────────────
// Única excepción al "cero fetch propio" de esta vista: el feed de actividad
// no vive en el store. Un solo GET por cliente (cache 60s), best-effort: si
// falla, la tabla sale sin la columna llena y ya.
let histFeed = [];            // eventos DESC del cliente activo
let histUltimo = new Map();   // post_id -> último evento
let histCliente = '';
let histAt = 0;
let histCargando = false;

function asegurarHistorial(cid) {
  if (!cid || cid === 'todos') return;
  const fresco = histCliente === cid && (Date.now() - histAt) < 60000;
  if (fresco || histCargando) return;
  histCargando = true;
  api.get(`/activity?client_id=${encodeURIComponent(cid)}&limit=200`)
    .then((list) => {
      histFeed = Array.isArray(list) ? list : [];
      histUltimo = new Map();
      for (const ev of histFeed) {
        if (ev && ev.post_id && !histUltimo.has(ev.post_id)) histUltimo.set(ev.post_id, ev);
      }
      histCliente = cid; histAt = Date.now();
      // Telemetría de diagnóstico (inofensiva): el estado interno visible
      // desde la consola — cazando el caso "todo corre y nada pinta".
      if (typeof window !== 'undefined') window.__histDebug = { feed: histFeed.length, ultimo: histUltimo.size, cliente: cid, en: Date.now() };
      scheduleRender();
    })
    .catch(() => { /* sin historial no se rompe el calendario */ })
    .finally(() => { histCargando = false; });
}

// "6 ago, 11:19 a.m." — corto, para celdas y filas del historial.
function histFecha(iso) {
  if (!iso) return '';
  const d = new Date(String(iso).replace(' ', 'T') + (String(iso).includes('Z') ? '' : 'Z'));
  if (isNaN(d)) return '';
  return `${d.toLocaleDateString(T('es-MX', 'en-US'), { day: 'numeric', month: 'short' })}, ${d.toLocaleTimeString(T('es-MX', 'en-US'), { hour: 'numeric', minute: '2-digit' })}`;
}

function abrirHistorialDe(post) {
  const cid = post.client_id || histCliente;
  location.hash = `#/post/${encodeURIComponent(post.id)}?cliente=${encodeURIComponent(cid)}&tab=actividad`;
}

function scheduleRender() {
  if (!rootEl) return;
  if (inlineEditing) {
    // AUTO-SANACIÓN: si un render externo se llevó el input inline antes del
    // blur, finish() jamás corre y la bandera queda podrida — y BLOQUEABA
    // todos los renders de la vista para siempre (cazado en vivo: el
    // historial jamás pintaba en la pestaña de Vianey). Sin input en el DOM,
    // la bandera miente: se limpia y la vida sigue.
    if (!rootEl.querySelector('.meses-edit')) {
      inlineEditing = false;
    } else {
      renderPending = true; return;
    }
  }
  if (renderQueued) return;
  renderQueued = true;
  // rAF se CONGELA en pestañas ocultas (document.hidden): los datos llegaban,
  // el render quedaba estacionado y la vista parecía muerta hasta enfocar la
  // pestaña (cazado 2026-08-06: 90 min persiguiendo un fantasma que era la
  // ventana de Chrome minimizada). En fondo, setTimeout pinta igual.
  const pintar = () => { renderQueued = false; render(); };
  if (typeof document !== 'undefined' && document.hidden) setTimeout(pintar, 0);
  else requestAnimationFrame(pintar);
}

// ── Mutaciones (el store es optimista + rollback + toast de error) ───────────

// Mutaciones de ESTA vista en vuelo: el store emite posts:changed al RESOLVER
// la red, no al momento del click. Mientras haya una en vuelo, ese evento NO
// debe cerrar sheets (la usuaria pudo abrir otro picker/form y estar
// escribiendo; ver el handler de posts:changed en mount()).
let mutacionesEnVuelo = 0;
async function trackMutation(promise) {
  mutacionesEnVuelo += 1;
  try { return await promise; } finally { mutacionesEnVuelo -= 1; }
}

// Si un PATCH resuelve DESPUÉS de cambiar de marca (p. ej. autosave del drawer
// pendiente al cambiar de cliente), replacePost del store mete el post como
// fila nueva en la lista de la marca activa. El texto ya quedó guardado en el
// servidor: aquí solo se saca la fila intrusa de la lista en memoria.
function descartarSiEsDeOtraMarca(saved) {
  if (!ctx || !saved || !saved.id || !saved.client_id) return;
  const { activeClientId, posts } = ctx.store.getState();
  if (!activeClientId || activeClientId === 'todos' || saved.client_id === activeClientId) return;
  ctx.store.set({ posts: (posts || []).filter((p) => p.id !== saved.id) });
}

async function patchWithUndo(post, fields, prevFields, msg) {
  const res = await trackMutation(ctx.store.patchPost(post.id, fields));
  if (res) {
    descartarSiEsDeOtraMarca(res);
    ctx.toast(msg, {
      type: 'success',
      action: { label: T('Deshacer', 'Undo'), onAction: () => { trackMutation(ctx.store.patchPost(post.id, prevFields)); } },
    });
  }
}

// Eliminar una fila (post) con confirmacion. El store es optimista: quita la
// fila al instante y hace rollback si la red falla.
function confirmDeleteRow(post) {
  ctx.sheet.openSheet({
    title: T('Eliminar fila', 'Delete row'),
    mode: 'form',
    build(body, close) {
      body.append(
        el('p', { class: 'meses-confirm__txt', text: `${T('Se eliminará', 'This will delete')} "${post.title || T('Sin título', 'Untitled')}". ${T('Esta acción no se puede deshacer.', 'This action cannot be undone.')}` }),
        // En un dialogo DESTRUCTIVO la salida segura es la grande: `sheet-cta`
        // (flex:1) va en Cancelar, no en Eliminar. Antes Eliminar se comia todo
        // el ancho sobrante y era ~3x mas grande que Cancelar en 390px.
        el('div', { class: 'sheet__footer' }, [
          el('button', { class: 'btn sheet-cta', type: 'button', text: T('Cancelar', 'Cancel'), onclick: () => close({ source: 'cancel' }) }),
          el('button', {
            class: 'btn btn-danger', type: 'button', text: T('Eliminar', 'Delete'),
            onclick: async () => {
              close({ source: 'confirm' });
              const ok = await trackMutation(ctx.store.removePost(post.id));
              if (ok) ctx.toast(T('Fila eliminada.', 'Row deleted.'), { type: 'success' });
            },
          }),
        ]),
      );
    },
  });
}

async function onPickGrabacion(post, anchor) {
  const v = await ctx.pickers.pickGrabacion({ current: post.grabacion, anchor });
  if (v == null || Number(v) === Number(post.grabacion)) return;
  patchWithUndo(post,
    { grabacion: Number(v) },
    { grabacion: post.grabacion == null || post.grabacion === '' ? null : Number(post.grabacion) },
    `${T('Grabación: nivel', 'Recording: level')} ${v}.`);
}

async function onPickStatus(post, anchor) {
  const v = await ctx.pickers.pickStatus({ current: post.status, anchor });
  if (v == null || v === post.status) return;
  patchWithUndo(post, { status: v }, { status: post.status }, `${T('Estado:', 'Status:')} ${statusLabel(v) || v}.`);
}

async function onPickType(post, anchor) {
  const v = await ctx.pickers.pickType({ current: post.content_type, anchor });
  if (v == null || v === post.content_type) return;
  patchWithUndo(post, { content_type: v }, { content_type: post.content_type },
    `${T('Tipo:', 'Type:')} ${contentTypeLabel(v) || v}.`);
}

async function onPickPlatform(post, anchor) {
  const cur = post.platform || '';
  const v = await ctx.pickers.pickPlatform({ current: cur, anchor });
  if (v == null || v === cur) return;
  patchWithUndo(post, { platform: v || null }, { platform: cur || null },
    v ? `${T('Plataforma:', 'Platform:')} ${v}.` : T('Plataforma quitada.', 'Platform removed.'));
}

// El chip de fecha abre "Programar publicación": día + hora + redes en un
// solo lugar (pedido de Vianey 2026-09-24: "solo me deja el día"). Guardar
// deja los campos; Programar además pone la pieza en 'programado' para que
// el reloj la publique sola a esa hora en las redes elegidas.
async function onPickDate(post, anchor) {
  const st = ctx.store.getState();
  const client = (st.clients || []).find((c) => c.id === post.client_id) || null;
  const r = await ctx.pickers.pickSchedule({ post, client, anchor, canProgram: !isClientRole() });
  if (!r || !r.fields) return;
  const fields = {};
  const prev = {};
  // Texto se compara como texto; los interruptores como número, pero NULL
  // cuenta aparte (also_instagram NULL = "como siempre", no es lo mismo que 0).
  const TEXTO = new Set(['publish_date', 'publish_time', 'platform', 'tt_options', 'yt_options']);
  for (const [k, v] of Object.entries(r.fields)) {
    const antes = post[k] == null ? null : post[k];
    const cambia = TEXTO.has(k)
      ? (antes || null) !== (v || null)
      : (antes == null ? null : Number(antes)) !== (v == null ? null : Number(v));
    if (cambia) { fields[k] = v; prev[k] = antes; }
  }
  // "Programar" otra vez sobre una pieza ya programada también cuenta: el
  // servidor la vuelve a poner en fila (reinicia intentos) con sus redes nuevas.
  if (r.programar) { fields.status = 'programado'; prev.status = post.status || null; }
  if (!Object.keys(fields).length) return;
  const f = r.fields;
  const cuando = f.publish_date ? `${fmtDate(f.publish_date, { day: 'numeric', month: 'long' })}${f.publish_time ? ' · ' + f.publish_time : ''}` : '';
  const msg = r.programar
    ? `${T('Programada:', 'Scheduled:')} ${cuando}.`
    : (f.publish_date ? `${T('Fecha:', 'Date:')} ${cuando}.` : T('Fecha quitada.', 'Date removed.'));
  patchWithUndo(post, fields, prev, msg);
}

// ── Edicion inline de texto (titulo, captions, notas por persona) ────────────

/**
 * Abre un editor inline dentro de la celda. multiline=true usa textarea
 * flotante (no brinca la altura de la fila); si no, input en el lugar.
 * Enter guarda (Shift+Enter = salto en textarea), Esc cancela, blur guarda.
 */
function openInlineEdit({ cell, current, label, maxLength = 2000, multiline = false, onSave }) {
  if (inlineEditing) return;
  inlineEditing = true;
  cell.classList.add('is-editing');

  const field = multiline
    ? el('textarea', { class: 'meses-edit', rows: '4', maxlength: String(maxLength), 'aria-label': label })
    : el('input', { class: 'meses-edit meses-edit--line', type: 'text', maxlength: String(maxLength), 'aria-label': label });
  field.value = current || '';

  let done = false;
  const finish = (save) => {
    if (done) return;
    done = true;
    inlineEditing = false;
    const value = field.value;
    const changed = value.trim() !== String(current || '').trim();
    if (save && changed) {
      onSave(value);
    } else {
      // Nada que guardar: restaura la celda original.
      render();
    }
    if (renderPending) { renderPending = false; render(); }
  };

  field.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.stopPropagation(); finish(false); return; }
    if (e.key === 'Enter' && (!multiline || !e.shiftKey)) { e.preventDefault(); finish(true); }
  });
  field.addEventListener('blur', () => finish(true));

  cell.appendChild(field);
  try {
    field.focus({ preventScroll: true });
    field.setSelectionRange(field.value.length, field.value.length);
  } catch { /* noop */ }
}

function saveTitle(post, value) {
  const title = String(value || '').trim();
  if (!title) { render(); return; }
  patchWithUndo(post, { title }, { title: post.title }, T('Título actualizado.', 'Title updated.'));
}

function saveCaption(post, value) {
  const caption = String(value || '').trim() || null;
  patchWithUndo(post, { caption }, { caption: post.caption || null }, T('Caption guardado.', 'Caption saved.'));
}

function saveNote(post, person, value) {
  // Merge inmutable: el backend guarda el objeto notes_people COMPLETO.
  const prev = { ...notesOf(post) };
  const merged = { ...prev };
  const txt = String(value || '').trim();
  if (txt) merged[person] = txt;
  else delete merged[person];
  patchWithUndo(post, { notes_people: merged }, { notes_people: prev }, T(`Nota de ${person} guardada.`, `Note for ${person} saved.`));
}


const vaciarPortapapeles = (mensaje) => vaciarPortapapelesEn(ctx, mensaje);

// ── Copiar caption + hashtags SIN abrir la pieza ─────────────────────────────
// Pedido de Vianey (2026-08-29): lo que ella hace todo el dia es pegar el
// caption en Instagram, y para eso tenia que abrir el panel de guion pieza por
// pieza. El boton vive AFUERA, en la propia fila (escritorio) y tarjeta (movil),
// y copia exactamente lo mismo que "Copiar caption + hashtags" del panel.
//
// Lee del STORE, no del snapshot con el que se pinto la fila: si el caption se
// acaba de editar en el panel o desde otra pestana, la fila puede traer el
// texto viejo y se copiaria la version anterior.
async function copiarCaptionYHashtags(post) {
  const { posts } = ctx.store.getState();
  const p = (posts || []).find((x) => String(x.id) === String(post.id)) || post;
  const caption = String(p.caption || '').trim();
  const tags = String(p.hashtags || '').trim();
  const texto = [caption, tags].filter(Boolean).join('\n\n');
  // Ley del portapapeles: copiar "nada" lo VACIA, nunca lo deja intacto
  // (ver vaciarPortapapeles: un pegado con el caption de otra pieza ya se
  // publico una vez en el Instagram de un cliente).
  if (!texto) {
    await vaciarPortapapeles(T('Esta pieza no tiene caption ni hashtags.', 'This piece has no caption or hashtags.'));
    return;
  }
  const ok = await copyText(texto);
  if (!ok) { ctx.toast(T('No se pudo copiar.', 'Could not copy.'), { type: 'error' }); return; }
  // Decir QUE se copio: si la pieza no trae hashtags, que se entere aqui y no
  // al pegar en Instagram.
  ctx.toast(
    tags
      ? T('Caption + hashtags copiados.', 'Caption + hashtags copied.')
      : T('Caption copiado. Esta pieza no tiene hashtags.', 'Caption copied. This piece has no hashtags.'),
    { type: tags ? 'success' : 'info', ms: tags ? 2500 : 6000 },
  );
}

// El boton, compartido por la fila del escritorio y la tarjeta del movil.
// stopPropagation es OBLIGATORIO: sin el, el clic sigue hasta el boton-celda
// (o la tarjeta) de atras y abre el panel encima del toast.
function botonCopiarCaption(post, clase, etiqueta) {
  const b = el('button', {
    class: clase, type: 'button',
    title: T('Copiar caption + hashtags', 'Copy caption + hashtags'),
    'aria-label': `${T('Copiar caption y hashtags de', 'Copy caption and hashtags for')} ${post.title || T('esta pieza', 'this piece')}`,
  }, [icon('copy', etiqueta ? 13 : 15), etiqueta ? el('span', { text: etiqueta }) : null].filter(Boolean));
  b.addEventListener('click', (e) => {
    e.stopPropagation(); e.preventDefault();
    copiarCaptionYHashtags(post);
  });
  return b;
}

// ── Enlaces (Inspo / Video final) ────────────────────────────────────────────

function openUrlSheet(post, field, title, { allowUpload = false } = {}) {
  const current = safeUrl(post[field]) || '';
  const msgSaved = T('Enlace guardado.', 'Link saved.');
  // ¿El valor actual es un video subido a R2 (no un enlace externo)?
  const isUploaded = allowUpload && /\/posts\/[a-z0-9]+\/video(?:\?|$)/i.test(current);

  ctx.sheet.openSheet({
    title,
    mode: 'form',
    build(body, close) {
      const input = el('input', {
        class: 'input meses-urlinput', type: 'url', inputmode: 'url',
        placeholder: 'https://...', 'aria-label': title,
      });
      // Si lo actual es un video subido, el campo de enlace arranca vacío.
      input.value = isUploaded ? '' : current;
      const help = el('div', { class: 'help meses-urlhelp', text: T('Pega un enlace que empiece con http:// o https://', 'Paste a link starting with http:// or https://') });

      // Quitar el valor actual (enlace externo o video subido en R2).
      const removeNow = async () => {
        close({ source: 'save' });
        // El cliente NO destruye los bytes en R2 (el backend tambien lo
        // rechaza): para el, "quitar" solo desliga el video de la pieza
        // (video_url = NULL) y el toast trae Deshacer. El equipo si borra
        // el archivo de verdad.
        if (isUploaded && !isClientRole()) {
          try {
            const r = await fetch(`/api/marketing/posts/${post.id}/video`, { method: 'DELETE', credentials: 'include' });
            if (r.ok) { ctx.store.upsertPost(await r.json()); ctx.toast(T('Video quitado.', 'Video removed.'), { type: 'success' }); return; }
          } catch { /* cae al patch */ }
          patchWithUndo(post, { video_url: null }, { video_url: current }, T('Video quitado.', 'Video removed.'));
        } else {
          patchWithUndo(post, { [field]: null }, { [field]: current },
            isUploaded ? T('Video quitado.', 'Video removed.') : T('Enlace quitado.', 'Link removed.'));
        }
      };

      const save = () => {
        const raw = input.value.trim();
        if (!raw) {
          if (current) { removeNow(); } else { close({ source: 'cancel' }); }
          return;
        }
        const url = safeUrl(raw);
        if (!url) {
          help.textContent = T('Ese enlace no es válido. Debe empezar con http:// o https://', 'That link is not valid. It must start with http:// or https://');
          help.classList.add('meses-urlhelp--error');
          input.focus();
          return;
        }
        close({ source: 'save' });
        patchWithUndo(post, { [field]: url }, { [field]: current || null }, msgSaved);
      };

      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); save(); }
      });

      const footer = el('div', { class: 'sheet__footer' }, [
        el('button', { class: 'btn', type: 'button', text: T('Cancelar', 'Cancel'), onclick: () => close({ source: 'cancel' }) }),
        el('button', { class: 'btn btn-primary', type: 'button', text: T('Guardar', 'Save'), onclick: save }),
      ]);

      // ── Subir archivo (solo Video final): sube directo a R2 con progreso ──
      if (allowUpload) {
        const fileInput = el('input', {
          type: 'file', accept: 'video/mp4,video/quicktime,video/webm,video/*',
          style: { display: 'none' },
        });
        const upHint = el('div', { class: 'help meses-uphint', text: T('MP4, MOV o WebM · calidad original · videos grandes OK (se suben por partes)', 'MP4, MOV or WebM · original quality · big videos OK (uploaded in parts)') });
        const upBtn = el('button', { class: 'btn meses-upbtn', type: 'button', onclick: () => fileInput.click() },
          [icon('plus', 16), el('span', { text: isUploaded ? T('Reemplazar video', 'Replace video') : T('Subir video', 'Upload video') })]);

        // Subida POR PARTES (la misma de Entregables): ya no hay tope de 100 MB
        // ni hay que comprimir el video a mano. La calidad es la ORIGINAL.
        fileInput.addEventListener('change', async () => {
          const f = fileInput.files && fileInput.files[0];
          fileInput.value = '';
          if (!f) return;
          const fail = (m) => { upHint.textContent = m; upHint.classList.add('meses-urlhelp--error'); };

          // Revisión ANTES de subir: formato que el navegador no reproduce y aviso de HEVC.
          const { ok, noVideo, unplayable, hevc } = await screenVideoFiles([f]);
          if (noVideo.length) { fail(T('Ese archivo no es un video.', 'That file is not a video.')); return; }
          if (unplayable.length) { fail(msgUnplayable(unplayable)); return; }
          if (f.size > MAX_VIDEO_MB * 1024 * 1024) {
            fail(T('Ese video pasa de 3 GB. Mejor compártelo por enlace.', 'That video is over 3 GB. Better share it by link.'));
            return;
          }
          if (hevc.length && !(await confirmar({ title: msgHevc(hevc), accion: T('Subir de todos modos', 'Upload anyway') }))) return;

          upBtn.disabled = true;
          upHint.classList.remove('meses-urlhelp--error');
          upHint.textContent = `${T('Subiendo…', 'Uploading…')} 0%`;
          try {
            // Al video que de verdad usa la pieza: si vive en su entregable, se
            // reemplaza ahí (si no, el entregable viejo le seguía ganando).
            const dest = await destinoVideo(api, post);
            const updated = await multipartUpload(api, dest.base, ok[0], (p) => {
              upHint.textContent = p >= 100 ? T('Procesando…', 'Processing…') : `${T('Subiendo…', 'Uploading…')} ${p}%`;
            });
            if (updated && !dest.entregable) ctx.store.upsertPost(updated);
            close({ source: 'save' });
            ctx.toast(T('Video subido.', 'Video uploaded.'), { type: 'success' });
          } catch (e) {
            fail((e && e.message) || T('No se pudo subir el video.', 'Could not upload the video.'));
            // 422 = el video llegó incompleto y el servidor lo BORRÓ. Hay que
            // refrescar el post: si no, la pantalla sigue diciendo "Reemplazar
            // video" y la tarjeta del cliente enlaza a algo que ya da 404.
            if (e && e.status === 422) {
              try { ctx.store.upsertPost(await api.get(`/posts/${post.id}`)); } catch { /* noop */ }
            }
          } finally {
            upBtn.disabled = false;
          }
        });

        body.append(
          el('div', { class: 'field' }, [el('label', { class: 'label', text: T('Subir archivo', 'Upload file') }), upBtn, fileInput, upHint]),
          el('div', { class: 'meses-or', text: T('o pega un enlace', 'or paste a link') }),
        );
      }

      body.append(
        el('div', { class: 'field' }, [el('label', { class: 'label', text: T('Enlace', 'Link') }), input]),
        help,
      );
      if (current) {
        body.appendChild(el('button', {
          class: 'meses-urlremove', type: 'button',
          text: isUploaded ? T('Quitar video', 'Remove video') : T('Quitar enlace', 'Remove link'),
          onclick: removeNow,
        }));
      }
      body.appendChild(footer);
      if (!allowUpload) setTimeout(() => { try { input.focus(); } catch { /* noop */ } }, 60);
    },
  });
}

// ── Builders de celdas (desktop) ─────────────────────────────────────────────

function grabChipNode(g) {
  const n = Number(g);
  if (!n || !GRAB_COLORS[n]) return el('span', { class: 'meses-muted', text: '+' });
  const chip = el('span', { class: 'meses-grabchip', text: String(n) });
  chip.style.setProperty('--chipc', GRAB_COLORS[n]);
  return chip;
}

function statusPillNode(status) {
  const def = STATUSES[status];
  const pill = el('span', { class: 'meses-pill' }, [
    el('span', { class: 'meses-pill__dot', 'aria-hidden': 'true' }),
    el('span', { text: statusLabel(status) || T('Sin estado', 'No status') }),
  ]);
  pill.style.setProperty('--chipc', (def && def.color) || 'var(--text-mute)');
  return pill;
}

// Barra SEGMENTADA de progreso del mes: un segmento por etapa del pipeline
// (ancho proporcional al conteo, color de la etapa) para leer de un vistazo
// cuanto hay en cada fase. El % destacado es el de publicados.
function buildMonthProgress(rows) {
  const list = (rows || []).filter((p) => STATUSES[p.status]);
  if (!list.length) return null;
  const total = list.length;
  const counts = {};
  for (const p of list) counts[p.status] = (counts[p.status] || 0) + 1;
  const publicados = counts.publicado || 0;
  const pct = Math.round((publicados / total) * 100);

  const segs = STATUS_ORDER.filter((s) => counts[s]).map((s) => {
    const seg = el('span', { class: 'meses-prog__seg', title: `${statusLabel(s)}: ${counts[s]}` });
    seg.style.flexGrow = String(counts[s]);
    seg.style.background = (STATUSES[s] || {}).color || 'var(--brand)';
    return seg;
  });

  return el('div', { class: 'meses-prog' }, [
    el('div', { class: 'meses-prog__head' }, [
      el('span', { class: 'meses-prog__label', text: T('Progreso del mes', 'Month progress') }),
      el('span', { class: 'meses-prog__pct', text: `${pct}% · ${publicados}/${total} ${T('publicados', 'published')}` }),
    ]),
    el('div', { class: 'meses-prog__track meses-prog__track--seg' }, segs),
  ]);
}

// Franja de stats del mes activo: piezas, % publicado y atrasados.
function buildMonthStats(rows) {
  const list = rows || [];
  if (!list.length) return null;
  const total = list.length;
  const pub = list.filter((p) => p.status === 'publicado').length;
  const d = new Date();
  const todayStr = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const atrasados = list.filter((p) => p.publish_date && p.publish_date < todayStr && p.status !== 'publicado').length;
  // Sin aprobar = pendiente O con cambios pedidos (todo lo que aún no tiene
  // el visto bueno del cliente).
  const sinAprobar = list.filter((p) => approvalOf(p) !== 'approved').length;
  const stat = (k, v, cls) => el('div', { class: 'meses-stat' + (cls ? ` ${cls}` : '') }, [
    el('span', { class: 'meses-stat__v', text: String(v) }),
    el('span', { class: 'meses-stat__k', text: k }),
  ]);
  return el('div', { class: 'meses-stats' }, [
    stat(T('Piezas', 'Pieces'), total),
    stat(T('Publicado', 'Published'), `${Math.round((pub / total) * 100)}%`),
    stat(T('Atrasados', 'Overdue'), atrasados, atrasados ? 'is-danger' : 'is-ok'),
    aprobacionActivaMarca() ? stat(T('Sin aprobar', 'Unapproved'), sinAprobar, sinAprobar ? 'is-warn' : 'is-ok') : null,
  ]);
}

function typePillNode(type) {
  if (!type) return el('span', { class: 'meses-muted', text: '+' });
  const def = CONTENT_TYPES[type];
  const pill = el('span', { class: 'meses-pill' }, [
    el('span', { class: 'meses-pill__dot', 'aria-hidden': 'true' }),
    el('span', { text: contentTypeLabel(type) }),
  ]);
  pill.style.setProperty('--chipc', (def && def.color) || 'var(--text-mute)');
  return pill;
}

// Una pieza puede ir a varias redes: el valor viaja como texto separado por
// coma ("Instagram, LinkedIn"). Aqui se pinta el LOGO de cada una, no el nombre,
// que es lo que pidio la duena. Si la red no tiene logo, cae al nombre en texto.
const PLAT_ICONO = {
  instagram: 'instagram', linkedin: 'linkedin', facebook: 'facebook',
  tiktok: 'tiktok', 'tik tok': 'tiktok', youtube: 'youtube', 'you tube': 'youtube',
};
function platformNode(platform) {
  const p = String(platform || '').trim();
  if (!p) return el('span', { class: 'meses-muted', text: '+' });
  const redes = p.split(/[,/]+/).map((x) => x.trim()).filter(Boolean);
  const nodos = redes.map((nombre) => {
    const clave = nombre.toLowerCase();
    const logo = PLAT_ICONO[clave] ? iconMarca(PLAT_ICONO[clave], 17) : null;
    return logo || el('span', { class: 'meses-pill meses-pill--plain', text: nombre });
  });
  return el('span', { class: 'meses-plats', title: redes.join(' · ') }, nodos);
}

function cellButton(content, onClick, aria) {
  return el('button', {
    class: 'meses-cellbtn', type: 'button',
    'aria-label': aria || null,
    'aria-haspopup': 'dialog',
    onclick: (e) => onClick(e.currentTarget),
  }, [content]);
}

function textCellNode(value, placeholder) {
  const txt = String(value || '').trim();
  if (!txt) return el('span', { class: 'meses-muted meses-text', text: placeholder });
  return el('span', { class: 'meses-text', text: txt, title: txt });
}

// ¿La marca activa permite descargar? (mismo criterio que Entregables: ante
// la duda, sí — una marca sin el campo nunca pierde algo que ya tenía).
function descargasDeLaMarca() {
  const { activeClientId, clients } = ctx.store.getState();
  const c = (clients || []).find((x) => x.id === activeClientId);
  return !c || c.downloads_enabled == null || !!c.downloads_enabled;
}

function buildUrlCell(post, field, label, opts) {
  const td = el('td', { class: 'meses-td meses-td--url' });
  // Con las descargas apagadas el cliente no recibe el enlace directo al
  // archivo: se le muestra que existe, pero lo ve en Entregables.
  if (opts && opts.ocultarValor && post[field]) {
    td.appendChild(el('span', { class: 'meses-muted', title: T('Míralo en Entregables', 'View it in Deliverables'), text: '—' }));
    return td;
  }
  const url = safeUrl(post[field]);
  if (!url) {
    td.appendChild(cellButton(
      el('span', { class: 'meses-muted', text: '+' }),
      () => openUrlSheet(post, field, label, { allowUpload: field === 'video_url' }),
      `${T('Agregar', 'Add')} ${label}`,
    ));
    return td;
  }
  const link = el('a', {
    class: 'meses-url__a', href: url, target: '_blank', rel: 'noopener noreferrer', title: url,
  }, [icon('link', 13), el('span', { text: shortUrl(url) })]);
  const editBtn = el('button', {
    class: 'meses-url__edit', type: 'button', 'aria-label': `${T('Cambiar', 'Change')} ${label}`,
    onclick: () => openUrlSheet(post, field, label, { allowUpload: field === 'video_url' }),
  }, [icon('edit', 13)]);
  td.appendChild(el('span', { class: 'meses-url' }, [link, editBtn]));
  return td;
}

function buildRow(post, noteLabels) {
  const tr = el('tr', { class: 'meses-row', dataset: { id: String(post.id) } });

  // N.º de la pieza dentro de su mes y su tipo (sticky, derivado). Solo lectura:
  // no se edita porque no se guarda — sale del orden de las piezas.
  // TAMBIEN para el CLIENTE (pedido de Vianey 2026-07-30): "REEL 3" es como
  // identifica su pieza contra los Entregables. Es un span estatico, no boton.
  const tdNum = el('td', { class: 'meses-td meses-col--num' }, [pieceNumNode(post)]);

  // Grabacion (sticky). SOLO EQUIPO: los niveles 1-5 son planeacion interna de
  // sesiones de grabacion; al cliente no le dicen nada (pedido de Vianey
  // 2026-07-30). Se omite la celda entera para que <td> cuadre con <th>.
  const tdGrab = isClientRole() ? null : el('td', { class: 'meses-td meses-col--grab' }, [
    cellButton(
      grabChipNode(post.grabacion),
      (anchor) => onPickGrabacion(post, anchor),
      post.grabacion ? T(`Grabación nivel ${post.grabacion}, cambiar`, `Recording level ${post.grabacion}, change`) : T('Asignar grabación', 'Set recording'),
    ),
  ]);

  // Tarea (sticky): texto editable inline + affordance de abrir el editor.
  const tdTask = el('td', { class: 'meses-td meses-col--task' });
  const titleBtn = el('button', {
    class: 'meses-task__txt', type: 'button',
    title: post.title || '',
    onclick: () => openInlineEdit({
      cell: tdTask,
      current: post.title || '',
      label: T('Tarea', 'Task'),
      maxLength: 300,
      multiline: false,
      onSave: (v) => saveTitle(post, v),
    }),
  }, [el('span', { class: 'meses-task__label', text: post.title || T('Sin título', 'Untitled') })]);
  const openBtn = el('button', {
    class: 'meses-task__open', type: 'button', 'aria-label': T('Abrir en el editor', 'Open in editor'),
    title: T('Abrir', 'Open'),
    onclick: () => ctx.openEditor(post.id),
  }, [icon('edit', 14)]);
  // Borrar es SOLO del equipo: el cliente no destruye piezas de su calendario.
  // El borrado es DURO (se lleva comentarios, checklist y aprobaciones) y no
  // hay deshacer. El candado real vive en el backend (handleDeletePost devuelve
  // 403 a role=client); esconder el boton evita ofrecerle una accion que
  // siempre fallaria. MISMO criterio que calendar/dnd.js y editor/actions.js:
  // si algun dia se abre, se abre en los TRES sitios y en el backend a la vez.
  // El cliente conserva editar, aprobar, pedir cambios y borrar TODA su cuenta.
  const deleteBtn = el('button', {
    class: 'meses-task__del', type: 'button', 'aria-label': T('Eliminar fila', 'Delete row'),
    title: T('Eliminar fila', 'Delete row'),
    onclick: () => confirmDeleteRow(post),
  }, [icon('trash', 14)]);
  const dragBtn = el('button', {
    class: 'meses-task__drag', type: 'button',
    'aria-label': T('Arrastrar para reordenar', 'Drag to reorder'), title: T('Arrastrar para reordenar', 'Drag to reorder'),
  }, [icon('grip', 14)]);
  // Aviso "le falta el caption": se ve en la fila, sin abrir la pieza. Solo
  // para el equipo (el cliente no escribe captions) y solo en piezas que
  // todavía no se publicaron — regañar por lo ya publicado no sirve de nada.
  const faltaCap = !String(post.caption || '').trim();
  const faltaTags = !String(post.hashtags || '').trim();
  const yaPaso = String(post.publish_date || '') < ymd(new Date());
  const avisoTexto = faltaCap && faltaTags ? T('Sin caption ni hashtags', 'No caption or hashtags')
    : faltaCap ? T('Sin caption', 'No caption')
    : faltaTags ? T('Sin hashtags', 'No hashtags') : null;
  // El aviso va como SÍMBOLO, no como frase: el texto completo se comía el
  // nombre de la pieza y no se alcanzaba a leer (reporte de Vianey con
  // captura). El qué falta se lee al pasar el dedo/cursor y lo anuncia el
  // lector de pantalla; el color ámbar ya dice "algo falta".
  // SOLO ADMIN (pedido de Vianey 2026-08-12): el aviso es su control de
  // calidad, no un regaño para el equipo ni algo que el cliente deba ver.
  const soyAdmin = ((ctx.store.getState().me || {}).role === 'admin');
  const avisoNode = (soyAdmin && !yaPaso && avisoTexto)
    ? el('button', {
        class: 'meses-falta', type: 'button',
        title: `${avisoTexto} — ${T('toca para escribirlo', 'tap to write it')}`,
        'aria-label': `${avisoTexto}. ${T('Toca para escribirlo', 'Tap to write it')}`,
      }, [icon('warning', 15)])
    : null;
  if (avisoNode) avisoNode.addEventListener('click', (e) => { e.stopPropagation(); abrirGuion(post, {
      ctx, trackMutation, alGuardar: descartarSiEsDeOtraMarca, avisarCaption: avisarCaptionSucio,
    }); });
  // Copiar caption + hashtags SIN abrir la pieza. Va en la columna Tarea y no
  // en la de Guiones porque Tarea es la única sticky: la tabla mide ~1900px en
  // un hueco de ~1140px, así que un botón en Guiones queda fuera de la parte
  // visible hasta que se desliza a mano (medido, no supuesto).
  // Mismo candado que el móvil: el cliente no copia captions.
  const copyBtn = isClientRole() ? null : botonCopiarCaption(post, 'meses-task__copy');
  tdTask.appendChild(el('span', { class: 'meses-task' }, [dragBtn, titleBtn, avisoNode, copyBtn, openBtn, deleteBtn].filter(Boolean)));

  // Plataforma / Tipo / Estado (pickers compartidos)
  const tdPlat = el('td', { class: 'meses-td' }, [
    cellButton(platformNode(post.platform), (a) => onPickPlatform(post, a),
      post.platform ? T(`Plataforma ${post.platform}, cambiar`, `Platform ${post.platform}, change`) : T('Asignar plataforma', 'Set platform')),
  ]);
  const tdType = el('td', { class: 'meses-td' }, [
    cellButton(typePillNode(post.content_type), (a) => onPickType(post, a),
      post.content_type ? T(`Tipo ${contentTypeLabel(post.content_type)}, cambiar`, `Type ${contentTypeLabel(post.content_type)}, change`) : T('Asignar tipo', 'Set type')),
  ]);
  // Estado + puntito de aprobación (pendiente/aprobado/cambios) en la misma
  // celda. El CLIENTE (escritorio) NO ve el selector completo de estados: solo
  // su decisión en dos botones (Aprobado / Modificar). El equipo sí lo ve.
  const tdStatus = el('td', { class: 'meses-td' }, [
    cellButton(
      el('span', { class: 'meses-statuscell' }, [statusPillNode(post.status), approvalDotNode(post)]),
      isClientRole() ? (a) => openClientApproval(post, a) : (a) => onPickStatus(post, a),
      isClientRole()
        ? `${T('Aprobar o pedir cambios', 'Approve or request changes')}: ${statusLabel(post.status) || T('sin estado', 'no status')}, ${T('aprobación', 'approval')} ${approvalLabel(approvalOf(post)).toLowerCase()}`
        : `${T('Estado', 'Status')} ${statusLabel(post.status) || T('sin estado', 'no status')}, ${T('aprobación', 'approval')} ${approvalLabel(approvalOf(post)).toLowerCase()}, ${T('cambiar', 'change')}`,
    ),
  ]);

  // Fecha publicacion (columna real de su Notion; editar puede mover de mes)
  const tdDate = el('td', { class: 'meses-td meses-td--date' }, [
    cellButton(
      post.publish_date
        ? el('span', { class: 'meses-date', text: fmtDate(post.publish_date, { day: 'numeric', month: 'long' }) + (post.publish_time ? ` · ${String(post.publish_time).slice(0, 5)}` : '') })
        : el('span', { class: 'meses-empty', text: T('Programar', 'Schedule') }),
      (a) => onPickDate(post, a),
      post.publish_date ? `${T('Fecha', 'Date')} ${fmtDate(post.publish_date, { day: 'numeric', month: 'long' })}${post.publish_time ? ' ' + post.publish_time : ''}` : T('Programar publicación', 'Schedule post'),
    ),
  ]);

  // Captions: panel lateral DERECHO (side peek) con el guion completo por
  // secciones (HOOK/BODY/CTA/Caption/Hashtags + copiar), como en el móvil.
  const tdCaption = el('td', { class: 'meses-td meses-td--text' });
  // Preview del GUION: empieza por el HOOK (arranque del guion). Si no hay hook,
  // cae al body y por último al caption.
  const guionPreview = post.hook || post.body || post.caption;
  tdCaption.appendChild(cellButton(
    textCellNode(guionPreview, T('Agregar guion', 'Add script')),
    () => abrirGuion(post, {
      ctx, trackMutation, alGuardar: descartarSiEsDeOtraMarca, avisarCaption: avisarCaptionSucio,
    }),
    T('Abrir guion completo', 'Open full script'),
  ));

  // N.º + el orden EXACTO de su Notion:
  // N.º | Grab | Tarea | Estado | Fecha | Plataforma | Tipo | Captions
  // .filter(Boolean): al cliente tdNum viene null y append(null) insertaria el
  // TEXTO "null" en la fila (append nativo, no el helper el()).
  tr.append(...[tdNum, tdGrab, tdTask, tdStatus, tdDate, tdPlat, tdType, tdCaption].filter(Boolean));

  // Notas por persona (una columna por note_label del cliente)
  const notes = notesOf(post);
  for (const person of noteLabels) {
    const td = el('td', { class: 'meses-td meses-td--text' });
    td.appendChild(cellButton(
      textCellNode(notes[person], T('Agregar nota', 'Add note')),
      () => openInlineEdit({
        cell: td,
        current: notes[person] || '',
        label: `${T('Notas', 'Notes')} ${person}`,
        maxLength: 2000,
        multiline: true,
        onSave: (v) => saveNote(post, person, v),
      }),
      `${T('Editar notas de', 'Edit notes for')} ${person}`,
    ));
    tr.appendChild(td);
  }

  tr.append(
    buildUrlCell(post, 'inspo_url', 'Inspo'),
    // "Video final" abre el archivo crudo en otra pestaña, y ahí el
    // reproductor del navegador ofrece descargarlo: con las descargas
    // apagadas era la puerta de atrás del interruptor. El cliente lo ve en
    // Entregables, que sí respeta el permiso.
    buildUrlCell(post, 'video_url', T('Video final', 'Final video'), { ocultarValor: isClientRole() && !descargasDeLaMarca() }),
  );

  // HISTORIAL: el último cambio de esta pieza (quién y cuándo); clic = la
  // pieza abierta directo en su pestaña Actividad con el detalle completo.
  const ev = histUltimo.get(post.id);
  const evTxt = ev ? `${ev.actor_name || T('Alguien', 'Someone')} ${ACTION_LABELS[ev.action] || ev.action}` : '—';
  tr.appendChild(el('td', { class: 'meses-td meses-col--hist' }, [
    el('button', {
      class: 'meses-hist__btn', type: 'button',
      title: ev ? `${evTxt} · ${histFecha(ev.created_at)} — ${T('ver historial completo', 'view full history')}` : T('Ver historial de la pieza', 'View piece history'),
      onclick: () => abrirHistorialDe(post),
    }, [
      el('span', { class: 'meses-hist__quien', text: evTxt }),
      ev ? el('span', { class: 'meses-hist__cuando', text: histFecha(ev.created_at) }) : null,
    ]),
  ]));
  return tr;
}

// ── Historial de cambios del mes (sección bajo la tabla) ────────────────────
function buildHistorialMes(rows) {
  if (typeof window !== 'undefined') window.__histRender = { feed: histFeed.length, filas: rows.length, en: Date.now() };
  if (!histFeed.length) return null;
  const ids = new Set(rows.map((p) => String(p.id)));
  const porId = new Map(rows.map((p) => [String(p.id), p]));
  const eventos = histFeed.filter((ev) => ev.post_id && ids.has(String(ev.post_id))).slice(0, 25);
  if (!eventos.length) return null;
  return el('section', { class: 'meses-hist' }, [
    el('h3', { class: 'meses-hist__h' }, [
      icon('clock', 15),
      el('span', { text: T('Historial de cambios', 'Change history') }),
      el('span', { class: 'meses-sec__count', text: String(eventos.length) }),
    ]),
    el('ul', { class: 'meses-hist__lista' }, eventos.map((ev) => {
      const post = porId.get(String(ev.post_id));
      const detalle = detalleEvento(ev);
      return el('li', { class: 'meses-hist__it' }, [
        el('button', {
          class: 'meses-hist__fila', type: 'button',
          title: T('Abrir la pieza en su historial', 'Open the piece history'),
          onclick: () => abrirHistorialDe(post || { id: ev.post_id, client_id: ev.client_id }),
        }, [
          el('span', { class: 'meses-hist__cuando', text: histFecha(ev.created_at) }),
          el('span', { class: 'meses-hist__quien', text: ev.actor_name || T('Alguien', 'Someone') }),
          el('span', { class: 'meses-hist__que', text: ACTION_LABELS[ev.action] || ev.action }),
          el('span', { class: 'meses-hist__pieza', text: post ? (post.title || T('(sin título)', '(untitled)')) : T('(pieza eliminada)', '(deleted piece)') }),
          detalle ? el('span', { class: 'meses-hist__det', text: detalle }) : null,
        ]),
      ]);
    })),
  ]);
}

// ── Drag & drop de filas (reordenar con el puño ⠿; persiste en position) ────
let dndDispose = null;

function wireRowDnd(tbody) {
  if (!ctx || !ctx.dnd) return;
  if (dndDispose) { try { dndDispose(); } catch { /* noop */ } dndDispose = null; }
  let ph = null;
  const clearPh = () => { if (ph) { ph.remove(); ph = null; } };
  dndDispose = ctx.dnd.draggableList(tbody, 'tr.meses-row', (tr) => ({
    mode: 'move',
    data: { id: tr.dataset.id },
    handle: tr.querySelector('.meses-task__drag'),
    dropSelector: 'tbody',
    touchAction: 'none',
    onMove: (c) => {
      if (!ph) ph = el('tr', { class: 'meses-row--ph' }, [el('td', { colspan: '99' })]);
      const others = [...tbody.querySelectorAll('tr.meses-row:not(.dnd-origin)')];
      let before = null;
      for (const r of others) {
        const rect = r.getBoundingClientRect();
        if (c.y < rect.top + rect.height / 2) { before = r; break; }
      }
      if (before) tbody.insertBefore(ph, before);
      else tbody.appendChild(ph);
    },
    onDrop: async (c) => {
      if (!ph || !ph.parentNode) { clearPh(); return; }
      // Índice de inserción: filas visibles (sin el origen) antes del placeholder.
      let idx = 0;
      for (let n = tbody.firstElementChild; n && n !== ph; n = n.nextElementSibling) {
        if (n.classList && n.classList.contains('meses-row') && !n.classList.contains('dnd-origin')) idx += 1;
      }
      const ids = [...tbody.querySelectorAll('tr.meses-row:not(.dnd-origin)')].map((r) => r.dataset.id);
      clearPh();
      const { posts } = ctx.store.getState();
      const byId = new Map((posts || []).map((p) => [String(p.id), p]));
      const list = ids.map((id) => byId.get(String(id))).filter(Boolean);
      const moved = byId.get(String(c.data.id));
      if (!moved) return;
      const updates = buildInsertUpdates(list, idx, moved, null);
      if (!updates.length) return;
      const wasManual = getSort().key === 'manual';
      if (!wasManual) setSort('manual', 'asc');
      const ok = await trackMutation(ctx.store.reorder(updates));
      if (ok && !wasManual) {
        ctx.toast(T('Orden manual activado: las filas quedan como las acomodes.', 'Manual order on: rows stay where you arrange them.'), { type: 'info' });
      }
      scheduleRender();
    },
    onCancel: clearPh,
  }));
}

function buildTable(rows, noteLabels) {
  // Encabezados con filtro INTEGRADO (estilo Excel): clic en la columna abre
  // el picker de esa columna; si hay filtro activo se pinta con la marca.
  // Encabezado con menu ordenar+filtrar integrado (estilo Excel). La flecha
  // apunta arriba/abajo cuando ESA columna es la que ordena.
  const colHeader = ({ skey, sortType, label, filterDim, extra = {} }) => {
    const f = getFilters();
    const s = getSort();
    const dimDef = filterDim ? FILTER_DIMS.find((x) => x.dim === filterDim) : null;
    const filtered = !!(filterDim && f[filterDim]);
    const sorted = !!(skey && s.key === skey);
    const txt = filtered ? `${label}: ${dimDef.labelOf(f[filterDim])}` : label;
    return el('th', { scope: 'col', ...extra }, [
      el('button', {
        class: 'meses-th__filter' + (filtered ? ' is-active' : '') + (sorted ? ' is-sorted' : ''),
        type: 'button', 'aria-haspopup': 'dialog', title: T('Ordenar y filtrar', 'Sort and filter'),
        onclick: (e) => openColMenu({ skey, sortType, label, filterDim }, e.currentTarget),
      }, [
        el('span', { text: txt }),
        icon(sorted && s.dir === 'asc' ? 'up' : 'down', 12),
      ]),
    ]);
  };
  const headCells = [
    // N.º: encabezado simple, SIN ordenar ni filtrar. El numero es derivado del
    // orden cronologico dentro del mes y del tipo; ordenar por el mezclaria las
    // cuentas (Reel 1, Carrusel 1, Reel 2…) y no diria nada nuevo — el criterio
    // util es Fecha, que ya es ordenable.
    // Tambien para el cliente (ver tdNum).
    el('th', {
      text: T('N.º', 'No.'), scope: 'col', class: 'meses-col--num',
      // El numero sigue SIEMPRE la fecha: si ordenas por otra columna o
      // arrastras las filas, la columna se vera salteada a proposito (el 7 es
      // el 7 de esa pieza, no el septimo renglon de la pantalla).
      title: T('Número de la pieza dentro de su mes y su tipo (sigue el orden por fecha)',
        'Piece number within its month and type (follows the date order)'),
    }),
    // Grab.: SOLO EQUIPO (ver tdGrab).
    isClientRole() ? null : colHeader({ skey: 'grab', sortType: 'num', label: T('Grab.', 'Rec.'), filterDim: 'grab', extra: { class: 'meses-col--grab' } }),
    colHeader({ skey: 'task', sortType: 'text', label: T('Tarea', 'Task'), filterDim: null, extra: { class: 'meses-col--task' } }),
    colHeader({ skey: 'status', sortType: 'text', label: T('Estado', 'Status'), filterDim: 'status' }),
    colHeader({ skey: 'date', sortType: 'date', label: T('Fecha publicación', 'Publish date'), filterDim: null }),
    colHeader({ skey: 'platform', sortType: 'text', label: T('Plataforma', 'Platform'), filterDim: 'platform' }),
    colHeader({ skey: 'type', sortType: 'text', label: T('Tipo', 'Type'), filterDim: 'type' }),
    el('th', { text: T('Guiones', 'Scripts'), scope: 'col' }),
    ...noteLabels.map((p) => el('th', { text: `${T('Notas', 'Notes')} ${p}`, scope: 'col' })),
    el('th', { text: T('Inspo', 'Inspo'), scope: 'col' }),
    el('th', { text: T('Video final', 'Final video'), scope: 'col' }),
    el('th', { text: T('Historial', 'History'), scope: 'col', class: 'meses-col--hist' }),
  ];
  const tbody = el('tbody', {}, rows.map((p) => buildRow(p, noteLabels)));
  // Con la columna Grabacion omitida (cliente), el `left` de Tarea cambia:
  // la clase extra deja que el CSS recalcule la cadena sticky sin huecos.
  const table = el('table', { class: 'meses-table' + (isClientRole() ? ' meses-table--client' : '') }, [
    el('thead', {}, [el('tr', {}, headCells)]),
    tbody,
  ]);
  wireRowDnd(tbody);
  return el('div', { class: 'meses-tablewrap' }, [table]);
}

// ── Filas movil (2 renglones: titulo + chips) ────────────────────────────────

function mobileChip({ text, node, color, ghost, aria, onTap }) {
  const b = el('button', {
    class: 'meses-chip' + (ghost ? ' meses-chip--ghost' : ''),
    type: 'button', 'aria-label': aria, 'aria-haspopup': 'dialog',
    onclick: (e) => onTap(e.currentTarget),
  }, [node || el('span', { text })]);
  if (color) b.style.setProperty('--chipc', color);
  return b;
}

function buildMobileItem(post, noteLabels) {
  const grab = Number(post.grabacion);
  const typeDef = CONTENT_TYPES[post.content_type];
  const statusDef = STATUSES[post.status];

  // Chips en orden de lectura para el cliente: FECHA primero (cuándo se
  // publica), luego tipo y estado, y al final plataforma/grabación.
  const chips = el('div', { class: 'meses-item__chips' }, [
    mobileChip({
      text: post.publish_date ? fmtDate(post.publish_date) + (post.publish_time ? ` · ${String(post.publish_time).slice(0, 5)}` : '') : T('Programar', 'Schedule'),
      ghost: !post.publish_date,
      aria: post.publish_date ? `${T('Fecha', 'Date')} ${fmtDate(post.publish_date, { day: 'numeric', month: 'long' })}${post.publish_time ? ' ' + post.publish_time : ''}` : T('Programar publicación', 'Schedule post'),
      onTap: (a) => onPickDate(post, a),
    }),
    mobileChip({
      text: post.content_type ? contentTypeLabel(post.content_type) : T('Tipo', 'Type'),
      color: post.content_type ? ((typeDef && typeDef.color) || null) : null,
      ghost: !post.content_type,
      aria: post.content_type ? `${T('Tipo', 'Type')} ${contentTypeLabel(post.content_type)}` : T('Asignar tipo', 'Set type'),
      onTap: (a) => onPickType(post, a),
    }),
    // Estado: el CLIENTE no mueve el flujo de produccion del equipo (no puede
    // marcar "Publicado" algo que nunca salio). Toca y obtiene SU decision:
    // Aprobado / Modificar — igual que en escritorio (buildRow, tdStatus).
    mobileChip({
      text: statusLabel(post.status) || T('Estado', 'Status'),
      color: (statusDef && statusDef.color) || null,
      ghost: !STATUSES[post.status],
      aria: isClientRole()
        ? `${T('Aprobar o pedir cambios', 'Approve or request changes')}: ${statusLabel(post.status) || T('sin estado', 'no status')}`
        : `${T('Estado', 'Status')} ${statusLabel(post.status) || T('sin estado', 'no status')}`,
      onTap: isClientRole() ? (a) => openClientApproval(post, a) : (a) => onPickStatus(post, a),
    }),
    mobileChip({
      node: post.platform ? platformNode(post.platform) : null,
      text: post.platform ? null : T('Plataforma', 'Platform'),
      ghost: !post.platform,
      aria: post.platform ? `${T('Plataforma', 'Platform')} ${post.platform}` : T('Asignar plataforma', 'Set platform'),
      onTap: (a) => onPickPlatform(post, a),
    }),
    // Grabacion: SOLO EQUIPO (planeacion interna, ver tdGrab del escritorio).
    isClientRole() ? null : mobileChip({
      text: grab && GRAB_COLORS[grab] ? `G${grab}` : T('Grab.', 'Rec.'),
      color: grab ? GRAB_COLORS[grab] : null,
      ghost: !grab,
      aria: grab ? `${T('Grabación nivel', 'Recording level')} ${grab}` : T('Asignar grabación', 'Set recording'),
      onTap: (a) => onPickGrabacion(post, a),
    }),
  ].filter(Boolean));

  const card = el('div', { class: 'meses-item' }, [
    el('div', { class: 'meses-item__top' }, [
      el('button', {
        class: 'meses-item__main', type: 'button',
        onclick: () => ctx.openEditor(post.id),
      }, [
        // N.º de la pieza como prefijo del titulo (movil es lo canonico): un
        // cuadrito chico y discreto delante del nombre. Si la pieza aun no tiene
        // tipo no hay numero que mostrar y simplemente no sale el cuadrito (el
        // chip "Tipo" de abajo ya avisa que falta).
        // Tambien para el cliente, igual que la columna del escritorio.
        pieceNumOf(post) ? pieceNumNode(post, 'meses-num--m') : null,
        el('span', { class: 'meses-item__title', text: post.title || T('Sin título', 'Untitled') }),
        icon('right', 16),
      ]),
      // Bote de basura: TAMBIEN para el cliente (decision explicita de Vianey,
      // ver handleDeletePost en el backend). Lo que protege es el dialogo de
      // confirmDeleteRow(). Ojo: en movil queda cerca del boton de abrir la
      // pieza — si algo hay que hacer aqui es SEPARARLOS, no esconderlo.
      el('button', {
        class: 'meses-item__del', type: 'button', 'aria-label': T('Eliminar fila', 'Delete row'),
        title: T('Eliminar fila', 'Delete row'),
        onclick: () => confirmDeleteRow(post),
      }, [icon('trash', 18)]),
    ]),
  ]);

  // Preview del caption (el CONTENIDO real): es lo que el cliente quiere leer.
  // Toca para abrir el caption completo en panel.
  // Preview del GUION: empieza por el HOOK (no el caption). Fallback: body, caption.
  const cap = String(post.hook || post.body || post.caption || '').trim();
  if (cap) {
    card.appendChild(el('button', {
      class: 'meses-item__cap', type: 'button', 'aria-label': T('Ver guion completo', 'View full script'),
      onclick: () => abrirGuion(post, {
      ctx, trackMutation, alGuardar: descartarSiEsDeOtraMarca, avisarCaption: avisarCaptionSucio,
    }),
    }, [el('span', { class: 'meses-item__captext', text: cap })]));
  }

  // Link de Inspo (referencia): si la pieza tiene uno, un chip resaltado que
  // abre el link en pestaña nueva — se ve de un vistazo si hay referencia.
  const inspoUrl = safeUrl(post.inspo_url);
  if (inspoUrl) {
    chips.insertBefore(
      el('a', {
        class: 'meses-chip meses-chip--inspo', href: inspoUrl,
        target: '_blank', rel: 'noopener noreferrer',
        'aria-label': `${T('Ver inspiración', 'View inspiration')} (${shortUrl(inspoUrl)})`, title: inspoUrl,
      }, [icon('link', 13), el('span', { text: 'Inspo' })]),
      chips.children[1] || null, // justo después de la fecha
    );
  }

  // Chip de aprobación (solo lectura): cliente y dueña ven de un vistazo si la
  // pieza está pendiente, aprobada o con cambios pedidos.
  const apprState = approvalOf(post);
  if (aprobacionActivaMarca()) {
    const apprDef = APPROVALS[apprState] || APPROVALS.pending;
    const apprChip = el('span', {
      class: 'meses-chip meses-chip--appr',
      'aria-label': `${T('Aprobación:', 'Approval:')} ${approvalLabel(apprState)}`,
    }, [
      el('span', { class: 'meses-chip__dot', 'aria-hidden': 'true' }),
      el('span', { text: approvalLabel(apprState) }),
    ]);
    apprChip.style.setProperty('--chipc', apprDef.color);
    chips.appendChild(apprChip);
  }
  // Copiar caption + hashtags sin abrir la pieza. SOLO EQUIPO (pedido de
  // Vianey 2026-08-29: "solo para mí, no para el cliente"): pegar el caption en
  // Instagram es trabajo nuestro, el cliente solo aprueba o pide cambios.
  // Va aquí y no en la cabecera porque allá un botón más dejaba el título en
  // "Carrusel 1…" (medido en iPhone), y porque en el teléfono un ícono suelto
  // no dice qué copia.
  if (!isClientRole()) {
    chips.appendChild(botonCopiarCaption(post, 'meses-chip meses-chip--copy', T('Copiar caption + hashtags', 'Copy caption + hashtags')));
  }
  card.appendChild(chips);

  // Notas por persona (Jairo, contacto del cliente...): se muestran DIRECTO en
  // la tarjeta para que el cliente las lea sin abrir la pieza. Solo las que
  // tienen texto (las vacias no ensucian). Tocar = abrir el editor para
  // leer/responder. Es SOLO lectura del dato existente: no escribe ni mueve nada.
  const np = notesOf(post);
  const noteEls = (noteLabels || [])
    .map((person) => {
      const txt = String((np && np[person]) || '').trim();
      if (!txt) return null;
      return el('button', {
        class: 'meses-note', type: 'button',
        'aria-label': T(`Nota de ${person}, abrir para editar`, `Note from ${person}, open to edit`),
        onclick: () => ctx.openEditor(post.id, { tab: 'contenido' }),
      }, [
        el('span', { class: 'meses-note__who', text: person }),
        el('span', { class: 'meses-note__txt', text: txt }),
      ]);
    })
    .filter(Boolean);
  if (noteEls.length) card.appendChild(el('div', { class: 'meses-notes' }, noteEls));

  // Acciones rapidas: abren el editor DIRECTO en la pestaña (sin entrar y
  // buscar). Es lo que mas se usa por pieza: el guion y las notas.
  card.appendChild(el('div', { class: 'meses-item__actions' }, [
    el('button', {
      class: 'meses-act', type: 'button', 'aria-label': T('Abrir guion', 'Open script'),
      onclick: () => ctx.openEditor(post.id, { tab: 'guion' }),
    }, [icon('edit', 15), el('span', { text: T('Guion', 'Script') })]),
    el('button', {
      class: 'meses-act', type: 'button', 'aria-label': T('Abrir notas del equipo', 'Open team notes'),
      onclick: () => ctx.openEditor(post.id, { tab: 'contenido' }),
    }, [icon('copy', 15), el('span', { text: T('Notas', 'Notes') })]),
  ]));

  // El CLIENTE decide desde la tarjeta (solo si sigue pendiente): Aprobar de
  // un toque, o Pedir cambios con comentario. Optimista + toast.
  if (isClientRole() && apprState === 'pending') {
    const okBtn = el('button', {
      class: 'meses-approve__btn meses-approve__btn--ok', type: 'button',
      'aria-label': `${T('Aprobar', 'Approve')} "${post.title || T('Sin título', 'Untitled')}"`,
      onclick: async () => {
        okBtn.disabled = true;
        await sendApprovalDecision(post, 'approved', null);
        okBtn.disabled = false;
      },
    }, [icon('check', 15), el('span', { text: T('Aprobar', 'Approve') })]);
    card.appendChild(el('div', { class: 'meses-approve' }, [
      okBtn,
      el('button', {
        class: 'meses-approve__btn meses-approve__btn--chg', type: 'button',
        'aria-label': `${T('Pedir cambios en', 'Request changes on')} "${post.title || T('Sin título', 'Untitled')}"`,
        onclick: () => openPedirCambios(post),
      }, [icon('edit', 15), el('span', { text: T('Pedir cambios', 'Request changes') })]),
    ]));
  }
  return card;
}

// Lista movil: una tarjeta por pieza dentro del contenedor `.meses-list`.
function buildMobileList(rows, noteLabels) {
  return el('div', { class: 'meses-list' }, rows.map((p) => buildMobileItem(p, noteLabels)));
}

// ── Composer "+ Nueva linea" ─────────────────────────────────────────────────

function buildComposer(key, monthRows) {
  // "+ Nueva línea": agrega una fila NUEVA EN BLANCO en la tabla (con todas sus
  // celdas vacías) y deja el título listo para escribir. Se llena celda por
  // celda ahí mismo, sin abrir otra pantalla.
  const btn = el('button', {
    class: 'meses-newline', type: 'button',
  }, [icon('plus', 16), el('span', { text: T('Nueva línea', 'New row') })]);
  btn.addEventListener('click', async () => {
    const { activeClientId } = ctx.store.getState();
    if (!activeClientId || activeClientId === 'todos') return;
    btn.disabled = true;
    // La fila nueva nace con status 'idea' y sin tipo/plataforma: con un filtro
    // activo quedaría INVISIBLE y parecería que el botón no hizo nada (y los
    // reintentos crean filas fantasma). Se limpian los filtros antes de crear.
    if (Object.values(getFilters()).some(Boolean)) {
      setFilters({});
      ctx.toast(T('Quitamos los filtros para que veas tu fila nueva.', 'We cleared the filters so you can see your new row.'), { type: 'info' });
    }
    // La fila nueva va AL FINAL del mes, no al principio. `monthRows` son las
    // filas VISIBLES (recortadas si habia un filtro), asi que el final del mes
    // se mide sobre el mes COMPLETO de esta marca.
    const monthAll = (allPostsForFilters || []).filter((p) => (
      p && p.client_id === activeClientId && (monthKeyOf(p) || SIN_MES) === key
    ));
    const monthEnd = monthAll.length ? monthAll : (monthRows || []);
    const data = {
      client_id: activeClientId,
      title: '',
      status: 'idea',
      position: nextPosition(monthEnd),
    };
    // Fecha = la ULTIMA usada en el mes (no el dia 01). Naciendo el dia 01 la
    // pieza nueva es la mas temprana del mes: con 12 reels ya numerados 1..12,
    // se numeraria 1 y correria a los otros doce a 2..13 — exactamente lo
    // contrario de "ya hay 12, que se ponga la 13". Empatada en el ultimo dia,
    // `position` (max+1000) la deja al final y se lleva el 13.
    if (key !== SIN_MES) {
      const last = monthEnd
        .map((p) => String((p && p.publish_date) || ''))
        .filter((d) => d.slice(0, 7) === key)
        .sort()
        .pop();
      data.publish_date = last || `${key}-01`;
    }
    const post = await trackMutation(ctx.store.createPost(data));
    btn.disabled = false;
    // La fila nueva aparece sola (el store emite -> re-render). Solo hago scroll
    // hacia ella para dejarla a la vista, lista para llenar celda por celda.
    if (post && post.id) {
      setTimeout(() => {
        const row = sectionsEl && sectionsEl.querySelector(`tr.meses-row[data-id="${post.id}"]`);
        if (row) row.scrollIntoView({ block: 'nearest' });
      }, 200);
    }
  });
  return btn;
}

// ── Agregar mes ──────────────────────────────────────────────────────────────

async function openAddMonth() {
  const now = new Date();
  const options = [];
  for (let i = -3; i <= 12; i++) {
    const d = new Date(now.getFullYear(), now.getMonth() + i, 1);
    const ym = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    if (visibleKeys.has(ym)) continue;
    options.push({ value: ym, label: capitalize(monthLabel(ym)), current: false });
  }
  if (!options.length) {
    ctx.toast(T('Esos meses ya están en la lista.', 'Those months are already in the list.'), { type: 'info' });
    return;
  }
  const v = await ctx.sheet.pickFrom({ title: T('Agregar mes', 'Add month'), options });
  if (!v) return;

  const list = getExtraMonths();
  if (!list.includes(v)) {
    list.push(v);
    ctx.prefs.set(extraKey(), list);
  }
  activeMonth = v; // el mes nuevo queda activo (la navegacion es por mes)
  render();
}

// ── Copiar mes (staff): duplica las piezas de un mes origen al mes ACTIVO ────
// Por cada post del origen: POST /posts/:id/duplicate (el server copia guion y
// checklist) y luego PATCH publish_date al MISMO día del mes destino (topado
// al último día: 31 de enero → 28/29 de febrero).

let copiandoMes = false;

async function openCopyMonth() {
  if (copiandoMes) return;
  const { activeClientId, posts } = ctx.store.getState();
  if (!activeClientId || activeClientId === 'todos') return;
  if (!activeMonth || activeMonth === SIN_MES) {
    ctx.toast(T('Elige primero un mes destino con fecha.', 'First pick a target month with a date.'), { type: 'info' });
    return;
  }

  // Meses origen: los que tienen contenido (SIN filtros), menos el destino.
  const byM = new Map();
  for (const p of posts || []) {
    const k = monthKeyOf(p);
    if (!k || k === activeMonth) continue;
    if (!byM.has(k)) byM.set(k, []);
    byM.get(k).push(p);
  }
  const keys = [...byM.keys()].sort().reverse(); // el más reciente primero
  if (!keys.length) {
    ctx.toast(T('No hay otro mes con contenido para copiar.', 'No other month has content to copy.'), { type: 'info' });
    return;
  }

  const destLbl = capitalize(monthLabel(activeMonth));
  const src = await ctx.sheet.pickFrom({
    title: `${T('Copiar a', 'Copy to')} ${destLbl} ${T('desde…', 'from…')}`,
    options: keys.map((ym) => ({
      value: ym,
      label: capitalize(monthLabel(ym)),
      sub: `${byM.get(ym).length} ${byM.get(ym).length === 1 ? T('pieza', 'piece') : T('piezas', 'pieces')}`,
    })),
  });
  if (!src) return;

  const rows = byM.get(src) || [];
  const [dy, dm] = activeMonth.split('-').map(Number);
  const lastDay = new Date(dy, dm, 0).getDate();
  copiandoMes = true;
  ctx.toast(`${T('Copiando', 'Copying')} ${rows.length} ${rows.length === 1 ? T('pieza', 'piece') : T('piezas', 'pieces')} ${T('de', 'from')} ${capitalize(monthLabel(src))} ${T('a', 'to')} ${destLbl}…`, { type: 'info' });

  let ok = 0;
  let fail = 0;
  await trackMutation((async () => {
    for (const p of rows) {
      try {
        const res = await api.post(`/posts/${encodeURIComponent(p.id)}/duplicate`, {
          include_checklist: 1, include_script: 1,
        });
        const nuevo = (res && res.post) || res;
        if (!nuevo || !nuevo.id) { fail += 1; continue; }
        const day = Math.min(Number(String(p.publish_date || '').slice(8, 10)) || 1, lastDay);
        // patchPost inserta el duplicado en memoria al resolver (la copia va
        // apareciendo en el mes destino conforme avanza) y toastea si falla.
        const saved = await ctx.store.patchPost(nuevo.id, {
          publish_date: `${activeMonth}-${String(day).padStart(2, '0')}`,
        });
        if (saved) ok += 1; else fail += 1;
      } catch { fail += 1; }
    }
  })());
  copiandoMes = false;

  // Estado fresco del servidor al final (posiciones, títulos, contadores).
  await ctx.store.loadPosts();
  ctx.store.refreshClientCounts();
  if (fail) ctx.toast(`${T('Se copiaron', 'Copied')} ${ok} ${T('de', 'of')} ${rows.length} ${T('piezas;', 'pieces;')} ${fail} ${T('fallaron. Inténtalo de nuevo para las que faltan.', 'failed. Try again for the missing ones.')}`, { type: 'error' });
  else ctx.toast(`${T('Listo:', 'Done:')} ${ok} ${ok === 1 ? T('pieza copiada', 'piece copied') : T('piezas copiadas', 'pieces copied')} ${T('a', 'to')} ${destLbl}. ✨`, { type: 'success' });
}






// Captura manual de resultados de Instagram del mes activo (bridge mientras
// Meta aprueba el acceso automático). Aparecen en el reporte mensual.
function openIgManual() {
  const { activeClientId, clients } = ctx.store.getState();
  if (!activeClientId || activeClientId === 'todos' || !activeMonth || activeMonth === SIN_MES) return;
  const brand = (clients || []).find((c) => c.id === activeClientId);
  const mesLbl = capitalize(monthLabel(activeMonth));
  ctx.sheet.openSheet({
    title: `${T('Resultados de IG', 'IG results')} · ${mesLbl}`,
    mode: 'form',
    build(body, close) {
      const field = (label, key, ph) => {
        const input = el('input', { class: 'input', type: 'number', min: '0', inputmode: 'numeric', placeholder: ph, dataset: { k: key } });
        return { row: el('div', { class: 'field' }, [el('label', { class: 'label', text: label }), input]), input };
      };
      const f1 = field(T('Seguidores', 'Followers'), 'followers', T('ej. 4100', 'e.g. 4100'));
      const f2 = field(T('Alcance del mes', 'Month reach'), 'reach', T('ej. 35000', 'e.g. 35000'));
      const f3 = field(T('Interacciones (likes + comentarios)', 'Interactions (likes + comments)'), 'interactions', T('ej. 1200', 'e.g. 1200'));
      const f4 = field(T('Publicaciones del mes', 'Posts this month'), 'posts', T('ej. 12', 'e.g. 12'));
      // Pauta: la API de IG solo trae lo orgánico; este número se copia del
      // panel de la marca (Promocionar en el reel) y sale APARTE en métricas
      // y reporte, para que el total se vea completo (pedido 2026-08-26).
      const f5 = field(T('Vistas de pauta del mes (del panel de la marca)', 'Paid views this month (from the brand\'s panel)'), 'paid_views', T('ej. 230000', 'e.g. 230000'));
      const inputs = [f1, f2, f3, f4, f5];
      const hint = el('p', {
        class: 'meses-confirm__txt',
        text: `${T('Abre Meta Business Suite →', 'Open Meta Business Suite →')} ${(brand && brand.name) || T('la marca', 'the brand')} ${T('→ Estadísticas, copia los números de', '→ Insights, copy the numbers for')} ${mesLbl} ${T('y pégalos aquí. Saldrán en el reporte mensual con tu logo.', 'and paste them here. They will show in the monthly report with your logo.')}`,
      });
      const saveBtn = el('button', { class: 'btn btn-primary sheet-cta', type: 'button', text: T('Guardar resultados', 'Save results') });
      saveBtn.addEventListener('click', async () => {
        saveBtn.disabled = true;
        const payload = { client_id: activeClientId, month: activeMonth };
        for (const { input } of inputs) payload[input.dataset.k] = input.value.trim() === '' ? null : Number(input.value);
        try {
          const r = await fetch('/api/marketing/ig/manual', {
            method: 'POST', credentials: 'include',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
          });
          if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || T('No se pudo guardar.', 'Could not save.'));
          close({ source: 'saved' });
          ctx.toast(`${T('Resultados de IG de', 'IG results for')} ${mesLbl} ${T('guardados. Ya salen en el reporte. ✨', 'saved. They already show in the report. ✨')}`, { type: 'success' });
        } catch (e) {
          ctx.toast(e.message || T('No se pudo guardar.', 'Could not save.'), { type: 'error' });
          saveBtn.disabled = false;
        }
      });
      body.append(hint, f1.row, f2.row, f3.row, f4.row, f5.row, el('div', { class: 'sheet__footer' }, [
        el('button', { class: 'btn', type: 'button', text: T('Cancelar', 'Cancel'), onclick: () => close({ source: 'cancel' }) }),
        saveBtn,
      ]));
      // La usuaria puede empezar a teclear antes de que llegue la precarga:
      // se marca cada campo tocado para que el fetch tardío no lo pise.
      for (const { input } of inputs) input.addEventListener('input', () => { input.dataset.dirty = '1'; });
      // Precargar lo que ya esté guardado (SOLO en campos vírgenes y vacíos).
      (async () => {
        try {
          const d = await fetch(`/api/marketing/ig/manual?client_id=${activeClientId}&month=${activeMonth}`, { credentials: 'include' }).then((r) => r.json());
          if (d && d.manual) for (const { input } of inputs) {
            const v = d.manual[input.dataset.k];
            if (v != null && !input.dataset.dirty && input.value.trim() === '') input.value = v;
          }
        } catch { /* noop */ }
      })();
      setTimeout(() => f1.input.focus(), 60);
    },
  });
}

// ── Brief de la marca (solo staff) ───────────────────────────────────────────
// Lo que la marca contestó en su onboarding, en un sheet de solo lectura.
// Cache simple en memoria por client_id: el brief casi nunca cambia y así el
// segundo toque abre al instante (se limpia al desmontar la vista).
const briefCache = new Map();

// Convierte cualquier respuesta a texto legible (listas → comas, vacío → em dash).
function briefAnswerText(v) {
  if (v == null || v === '') return '—';
  if (Array.isArray(v)) return v.length ? v.map(briefAnswerText).join(', ') : '—';
  if (typeof v === 'object') {
    return Object.entries(v).map(([k, x]) => `${k}: ${briefAnswerText(x)}`).join(' · ') || '—';
  }
  return String(v);
}

// Pinta el brief bonito: título de sección (estilo mfilt__glabel) y por item
// la pregunta chiquita + la respuesta legible. Tolerante a varias formas del
// JSON: arreglo de secciones, {secciones:[...]}, u objeto plano pregunta→respuesta.
function renderBrief(brief) {
  const root = el('div', { class: 'mbrief' });
  const addItem = (q, a) => root.appendChild(el('div', { class: 'mbrief__item' }, [
    q ? el('div', { class: 'mbrief__q', text: String(q) }) : null,
    el('div', { class: 'mbrief__a', text: briefAnswerText(a) }),
  ]));
  const addSecTitle = (t) => root.appendChild(el('div', { class: 'mfilt__glabel mbrief__sec', text: String(t) }));

  const secs = Array.isArray(brief) ? brief
    : (brief && (Array.isArray(brief.secciones) ? brief.secciones
      : (Array.isArray(brief.sections) ? brief.sections : null)));
  if (secs) {
    for (const s of secs) {
      if (!s || typeof s !== 'object') continue;
      const title = s.titulo || s.title || s.seccion || s.section || s.nombre || '';
      if (title) addSecTitle(title);
      const items = Array.isArray(s.items) ? s.items : (Array.isArray(s.preguntas) ? s.preguntas : []);
      for (const it of items) {
        if (!it || typeof it !== 'object') continue;
        const q = it.pregunta || it.question || it.q || it.label || '';
        const a = 'respuesta' in it ? it.respuesta : ('answer' in it ? it.answer : it.a);
        addItem(q, a);
      }
    }
  } else if (brief && typeof brief === 'object') {
    // Objeto plano: cada llave es la pregunta; un sub-objeto es una sección.
    for (const [q, a] of Object.entries(brief)) {
      if (a && typeof a === 'object' && !Array.isArray(a)) {
        addSecTitle(q);
        for (const [q2, a2] of Object.entries(a)) addItem(q2, a2);
      } else {
        addItem(q, a);
      }
    }
  }
  if (!root.childNodes.length) {
    root.appendChild(el('p', { class: 'meses-confirm__txt', text: T('El brief está vacío.', 'The brief is empty.') }));
  }
  return root;
}

// Abre el brief de la marca activa. 404 = la marca aún no lo llena (toast
// suave, sin sheet); cualquier otro error = toast de error.
async function openBrief() {
  const { activeClientId, clients } = ctx.store.getState();
  if (!activeClientId || activeClientId === 'todos') return;
  const brand = (clients || []).find((c) => c.id === activeClientId);
  let brief = briefCache.get(activeClientId);
  if (brief === undefined) {
    try {
      brief = await api.get(`/clients/${activeClientId}/brief`);
    } catch (e) {
      if (!ctx) return; // la vista se desmontó mientras cargaba
      if (e && e.status === 404) ctx.toast(T('Esta marca aún no llena su brief', 'This brand has not filled out its brief yet'), { type: 'info' });
      else ctx.toast((e && e.message) || T('No se pudo cargar el brief.', 'Could not load the brief.'), { type: 'error' });
      return;
    }
    if (!ctx) return;
    if (brief == null) { ctx.toast(T('Esta marca aún no llena su brief', 'This brand has not filled out its brief yet'), { type: 'info' }); return; }
    briefCache.set(activeClientId, brief);
  }
  ctx.sheet.openSheet({
    title: `${T('Brief de', 'Brief for')} ${(brand && brand.name) || T('la marca', 'the brand')}`,
    mode: 'menu',
    build(body) {
      body.appendChild(renderBrief(brief));
    },
  });
}

// Interruptor de APROBACIÓN DEL CLIENTE por marca (migración 025). Apagado:
// la marca no pide aprobación ni enseña "Pendiente"; sus piezas se programan
// y publican igual. Persiste en mkt_clients.approval_enabled vía PATCH.
async function toggleAprobacion(btn) {
  const { activeClientId, clients } = ctx.store.getState();
  if (!activeClientId || activeClientId === 'todos') return;
  const brand = (clients || []).find((c) => c.id === activeClientId);
  if (!brand) return;
  const next = brand.approval_enabled === 0 ? 1 : 0;
  btn.disabled = true;
  try {
    const r = await fetch(`/api/marketing/clients/${activeClientId}`, {
      method: 'PATCH', credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ approval_enabled: next }),
    });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || T('No se pudo guardar.', 'Could not save.'));
    ctx.store.set({ clients: clients.map((c) => (c.id === activeClientId ? { ...c, approval_enabled: next } : c)) });
    const span = btn.querySelector('.meses-remtoggle__txt');
    if (span) span.textContent = `${T('Aprobación del cliente:', 'Client approval:')} ${next ? T('Activada', 'On') : T('Desactivada', 'Off')}`;
    btn.classList.toggle('is-off', !next);
    ctx.toast(next
      ? `${T('Aprobación del cliente activada para', 'Client approval turned on for')} ${brand.name}.`
      : `${T('Aprobación del cliente desactivada para', 'Client approval turned off for')} ${brand.name}: ${T('todo se programa y publica sin pedirla.', 'everything schedules and publishes without asking.')}`, { type: 'success' });
  } catch (e) {
    ctx.toast(e.message, { type: 'error' });
  } finally { btn.disabled = false; }
}

// Interruptor de avisos automáticos por marca (recordatorios, atrasados,
// sin-aprobar). Persiste en mkt_clients.reminders_enabled vía PATCH.
async function toggleReminders(btn) {
  const { activeClientId, clients } = ctx.store.getState();
  if (!activeClientId || activeClientId === 'todos') return;
  const brand = (clients || []).find((c) => c.id === activeClientId);
  if (!brand) return;
  const next = brand.reminders_enabled === 0 ? 1 : 0;
  btn.disabled = true;
  try {
    const r = await fetch(`/api/marketing/clients/${activeClientId}`, {
      method: 'PATCH', credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reminders_enabled: next }),
    });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || T('No se pudo guardar.', 'Could not save.'));
    ctx.store.set({ clients: clients.map((c) => (c.id === activeClientId ? { ...c, reminders_enabled: next } : c)) });
    const span = btn.querySelector('.meses-remtoggle__txt');
    if (span) span.textContent = `${T('Avisos automáticos:', 'Automatic alerts:')} ${next ? T('Activados', 'On') : T('Desactivados', 'Off')}`;
    btn.classList.toggle('is-off', !next);
    ctx.toast(next
      ? `${T('Avisos automáticos activados para', 'Automatic alerts turned on for')} ${brand.name}.`
      : `${T('Avisos automáticos desactivados para', 'Automatic alerts turned off for')} ${brand.name}.`, { type: 'success' });
  } catch (e) {
    ctx.toast(e.message || T('No se pudo guardar.', 'Could not save.'), { type: 'error' });
  } finally {
    btn.disabled = false;
  }
}

// ── Secciones ────────────────────────────────────────────────────────────────

function toggleSection(secEl, key) {
  const body = secEl.querySelector('.meses-sec__body');
  const head = secEl.querySelector('.meses-sec__head');
  if (!body || !head) return;
  const collapsed = !body.hidden;
  body.hidden = collapsed;
  secEl.classList.toggle('is-collapsed', collapsed);
  head.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
  setCollapsed(key, collapsed);
}

// Botón "PDF de contenido" del mes (staff, cliente concreto): arma el PDF
// móvil pre-producción — una página por VIDEO con su guion (gancho/desarrollo/
// cierre) y el botón a su inspo_url. Mismo lenguaje que el PDF de Entregables.
// Solo AGENCIAS (Israel, 2-dic-2026): la cuenta de creador no lo trae. El
// Calendario de la agencia tiene el mismo botón ("Descargar PDF").
let pdfContenidoBusy = false;
function buildPdfContenidoBtn(key, rows) {
  if (isClientRole() || esCreador() || key === SIN_MES || !/^\d{4}-\d{2}$/.test(key)) return null;
  const { activeClientId, clients } = ctx.store.getState();
  if (!activeClientId || activeClientId === 'todos') return null;
  return el('button', {
    class: 'meses-pdfbtn', type: 'button', disabled: pdfContenidoBusy || null, 'data-mes': key,
    'aria-label': T('Descargar el PDF de contenido del mes', 'Download the month content PDF'),
    title: T('Un PDF bonito con el guion y la inspiración de cada video del mes, para mandar por WhatsApp', 'A polished PDF with each video script and inspiration link'),
    onclick: async (e) => {
      if (pdfContenidoBusy) return;
      pdfContenidoBusy = true;
      const btn = e.currentTarget;
      const label = btn.querySelector('span');
      const antes = label ? label.textContent : '';
      btn.disabled = true;
      try {
        const mod = await import('../lib/pdf-contenido.js?v=202612021212');
        const { vozDeMarca } = await import('../lib/pdf-lienzo.js?v=202612021212');
        const cliente = (clients || []).find((c) => c.id === activeClientId) || {};
        const voz = vozDeMarca(cliente);
        const res = await mod.generarPdfContenido({
          month: key,
          piezas: rows,
          marca: voz.marca,
          handle: voz.handle,
          clientId: activeClientId,
          onPaso: (msg) => { if (label) label.textContent = msg; },
        });
        ctx.toast(`${T('PDF listo:', 'PDF ready:')} ${res.paginas} ${T('páginas', 'pages')} · ${(res.bytes / 1048576).toFixed(1)} MB`, { type: 'success' });
      } catch (err) {
        ctx.toast((err && err.message) || T('No se pudo armar el PDF', 'Could not build the PDF'), { type: 'error' });
      } finally {
        pdfContenidoBusy = false;
        btn.disabled = false;
        if (label) label.textContent = antes;
      }
    },
  }, [icon('archive', 15), el('span', { text: T('PDF de contenido', 'Content PDF') })]);
}

// Los tres pasos del primer día. Solo aparece con el calendario 100% vacío.
// 2026-09-19: el camino que SÍ funciona para cualquier agencia es darle acceso
// a su cliente, llenar el mes y que el cliente lo apruebe. Antes el paso 1 era
// "Conecta la cuenta" y prometía que "la app publica sola", pero Meta aún no
// aprueba publicar en cuentas que no son de IVAE; y la agencia no tenía pista
// de dónde darle acceso a su cliente (vivía escondido en el menú de su foto).
function buildPrimerosPasos(key) {
  const st = ctx.store.getState();
  const { activeClientId } = st;
  const marca = (st.clients || []).find((c) => c.id === activeClientId) || null;
  const esCliente = isClientRole();

  // El cliente NO arma nada: espera a que su agencia le prepare el mes.
  if (esCliente) {
    return el('div', { class: 'meses-empty pp-card' }, [
      el('h3', { class: 'pp-t', text: T('Tu mes se está preparando', 'Your month is being prepared') }),
      el('p', { class: 'pp-s pp-espera', text: T(
        'Tu agencia está armando tu contenido. Cuando esté listo te aparece aquí y te avisamos para que lo revises y lo apruebes con un toque.',
        'Your agency is putting your content together. When it is ready it shows up here and we let you know, so you can review and approve it with one tap.') }),
    ]);
  }

  // ¿Esta marca ya tiene acceso de cliente? La lista de usuarios se carga sola
  // la primera vez; al llegar, la vista se vuelve a pintar (suscrita a 'users').
  const users = st.users;
  if (!Array.isArray(users) && ctx.store.loadUsers) ctx.store.loadUsers().catch(() => {});
  const conAcceso = Array.isArray(users) && users.some((u) => u.role === 'client' && u.client_id === activeClientId);

  const fila = (hecho, titulo, sub, boton) => el('div', { class: 'pp-paso' + (hecho ? ' pp-paso--ok' : '') }, [
    el('span', { class: 'pp-paso__n', text: hecho ? '✓' : '' }),
    el('div', { class: 'pp-paso__txt' }, [
      el('b', { text: titulo }),
      el('span', { text: sub }),
    ]),
    hecho ? null : boton,
  ]);

  // CREADOR de contenido (2026-09-24): no tiene cliente al que darle acceso.
  // Sus tres pasos son conectar sus redes, llenar el mes y dejar que el reloj
  // publique solo a la hora de cada pieza.
  if (esCreador()) {
    const redes = marca && (marca.ig_username || marca.fb_page_name || marca.yt_channel_title);
    const irAConexiones = () => {
      location.hash = '#/conexiones' + (activeClientId && activeClientId !== 'todos' ? `?cliente=${encodeURIComponent(activeClientId)}` : '');
    };
    return el('div', { class: 'meses-empty pp-card' }, [
      el('h3', { class: 'pp-t', text: T('Empieza aquí', 'Start here') }),
      el('p', { class: 'pp-s', text: T('Tres pasos para que tu contenido salga solo, a su hora.', 'Three steps so your content goes out on its own, on time.') }),
      fila(
        !!redes,
        T('1 · Conecta tus redes', '1 · Connect your networks'),
        T('Instagram, tu página de Facebook y tu canal de YouTube, con tus propias cuentas.',
          'Instagram, your Facebook Page and your YouTube channel, with your own accounts.'),
        el('button', { class: 'btn btn-primary btn-sm', type: 'button', text: T('Conectar', 'Connect'), onclick: irAConexiones }),
      ),
      fila(
        false,
        T('2 · Llena el mes', '2 · Fill the month'),
        T('Deja que la IA lo escriba con tu voz, o agrégalo tú con Nueva línea.',
          'Let the AI write it in your voice, or add it yourself with New row.'),
        el('button', {
          class: 'btn btn-sm', type: 'button',
          text: T('Generar mes (IA)', 'Generate month (AI)'),
          onclick: () => {
            const mes = /^\d{4}-\d{2}$/.test(String(key)) ? key : new Date().toISOString().slice(0, 7);
            if (activeClientId && activeClientId !== 'todos') abrirDialogoMesIa(mes, activeClientId);
          },
        }),
      ),
      fila(
        false,
        T('3 · Programa y listo', '3 · Schedule and done'),
        T('Cada pieza con fecha, hora y su video o imagen, en estado "Programado": la app la publica sola.',
          'Each piece with a date, a time and its video or image, in "Scheduled" status: the app publishes it on its own.'),
        null,
      ),
    ]);
  }

  const kids = [
    el('h3', { class: 'pp-t', text: T('Empieza aquí', 'Start here') }),
    el('p', { class: 'pp-s', text: T('Tres pasos para que tu cliente apruebe su mes desde el teléfono.', 'Three steps so your client approves their month from their phone.') }),
  ];

  kids.push(fila(
    conAcceso,
    T('1 · Dale acceso a tu cliente', '1 · Give your client access'),
    T('Le creas su usuario y entra a ver solo su calendario, nada de tus otras marcas.',
      'You create their login and they only see their own calendar, none of your other brands.'),
    marca ? el('button', {
      class: 'btn btn-primary btn-sm', type: 'button',
      text: T('Crear acceso', 'Create access'),
      onclick: () => window.dispatchEvent(new CustomEvent('mkt:crear-acceso', { detail: { clientId: marca.id } })),
    }) : null,
  ));

  kids.push(fila(
    false,
    T('2 · Llena el mes', '2 · Fill the month'),
    T('Deja que la IA lo escriba con la voz de la marca, o agrégalo tú con Nueva línea.',
      'Let the AI write it in the brand voice, or add it yourself with New row.'),
    el('button', {
      class: 'btn btn-sm', type: 'button',
      text: T('Generar mes (IA)', 'Generate month (AI)'),
      onclick: () => {
        const mes = /^\d{4}-\d{2}$/.test(String(key)) ? key : new Date().toISOString().slice(0, 7);
        if (activeClientId && activeClientId !== 'todos') abrirDialogoMesIa(mes, activeClientId);
      },
    }),
  ));

  kids.push(fila(
    false,
    T('3 · Tu cliente lo aprueba', '3 · Your client approves it'),
    T('Le llega el aviso, revisa cada pieza y la aprueba o te pide cambios con un toque.',
      'They get a notification, review each piece and approve it or ask for changes with one tap.'),
    null,
  ));

  kids.push(el('button', {
    class: 'pp-otra', type: 'button',
    text: T('¿Llevas varias marcas? Agrega la siguiente', 'Managing several brands? Add the next one'),
    onclick: () => openNewClient({ selectClient: (id) => ctx.selectClient && ctx.selectClient(id) }),
  }));

  return el('div', { class: 'meses-empty pp-card' }, kids);
}

// Botón "Generar mes (IA)" — etapa 1 del sistema integral (2026-08-15): Claude
// escribe el mes completo de la marca con su voz real. Solo staff, cliente
// concreto. Las piezas nacen como borrador INTERNO (el cliente no las ve
// hasta que el equipo revisa): la IA propone, el humano firma.
let mesIaBusy = false;
function buildGenerarMesBtn(key) {
  if (isClientRole() || key === SIN_MES || !/^\d{4}-\d{2}$/.test(key)) return null;
  const { activeClientId } = ctx.store.getState();
  if (!activeClientId || activeClientId === 'todos') return null;
  return el('button', {
    class: 'meses-pdfbtn meses-iabtn', type: 'button', disabled: mesIaBusy || null,
    'aria-label': T('Generar el mes con IA', 'Generate the month with AI'),
    title: T('Claude escribe el mes completo con la voz de la marca: temas, guiones, captions y hashtags. Nacen como borrador interno.', 'Claude drafts the whole month in the brand voice.'),
    onclick: () => abrirDialogoMesIa(key, activeClientId),
  }, [icon('sparkles', 15), el('span', { text: T('Generar mes (IA)', 'Generate month (AI)') })]);
}

function abrirDialogoMesIa(key, clientId) {
  if (mesIaBusy) return;
  const brief = el('textarea', {
    class: 'input mesia-brief', rows: '3', maxlength: '600',
    placeholder: T('¿De qué va el mes? Promos, fechas clave, temas que el cliente pidió… (opcional)', 'What is the month about? (optional)'),
  });
  const nIn = el('input', { class: 'input mesia-n', type: 'number', min: '1', max: '20', value: '10', inputmode: 'numeric' });
  const cerrar = () => overlay.remove();
  const generar = async () => {
    if (mesIaBusy) return;
    mesIaBusy = true;
    go.disabled = true;
    go.textContent = T('Escribiendo el mes… (1-2 min)', 'Writing the month… (1-2 min)');
    try {
      const res = await api.post('/mes-ia', {
        client_id: clientId,
        month: key,
        brief: brief.value.trim(),
        n: Math.max(1, Math.min(20, Number(nIn.value) || 10)),
      });
      (res.posts || []).forEach((p) => ctx.store.upsertPost(p));
      ctx.store.emit('posts:changed');
      ctx.store.emit('mutated');
      ctx.store.refreshClientCounts();
      ctx.toast(T(`${res.creadas} piezas nuevas en borrador — revísalas antes de abrirlas al cliente.`, `${res.creadas} new draft pieces.`), { type: 'success' });
      cerrar();
    } catch (err) {
      ctx.toast((err && err.message) || T('La IA no respondió — intenta de nuevo.', 'The AI did not respond.'), { type: 'error' });
      go.disabled = false;
      go.textContent = T('Generar', 'Generate');
    } finally {
      mesIaBusy = false;
    }
  };
  const go = el('button', { class: 'btn btn-primary', type: 'button', onclick: generar }, [T('Generar', 'Generate')]);
  const overlay = el('div', { class: 'mesia-overlay', onclick: (e) => { if (e.target === overlay && !mesIaBusy) cerrar(); } }, [
    el('div', { class: 'mesia-card', role: 'dialog', 'aria-modal': 'true', 'aria-label': T('Generar mes con IA', 'Generate month with AI') }, [
      el('h3', { class: 'mesia-title', text: T('Generar mes con IA', 'Generate month with AI') }),
      el('p', {
        class: 'mesia-sub',
        text: T('Claude estudia la voz real de la marca (sus piezas anteriores) y escribe el mes: guiones, captions finales y hashtags. Todo nace como borrador interno para tu revisión.', 'Claude drafts the month in the brand voice as internal drafts.'),
      }),
      brief,
      el('label', { class: 'mesia-nrow' }, [
        el('span', { text: T('Piezas a generar', 'Pieces to generate') }),
        nIn,
      ]),
      el('div', { class: 'mesia-acciones' }, [
        el('button', { class: 'btn', type: 'button', onclick: () => { if (!mesIaBusy) cerrar(); } }, [T('Cancelar', 'Cancel')]),
        go,
      ]),
    ]),
  ]);
  document.body.appendChild(overlay);
  brief.focus();
}

function buildSection({ key, rows, noteLabels, collapsed = false, desktop, isTodos, single = false }) {
  const label = key === SIN_MES ? T('Sin mes', 'No date') : monthLabel(key);
  const bodyId = `meses-body-${key.replace(/[^a-z0-9-]/gi, '')}`;

  let heading;
  let head = null;
  if (single) {
    // Modo "mes activo": encabezado simple (NO colapsable). La navegacion por
    // mes es la barra lateral (desktop) / la barra de meses (movil).
    heading = el('h2', { class: 'meses-sec__h meses-sec__h--single' }, [
      el('span', { class: 'meses-sec__title', text: label }),
      el('span', { class: 'meses-sec__count', text: String(rows.length) }),
    ]);
  } else {
    head = el('button', {
      class: 'meses-sec__head', type: 'button',
      'aria-expanded': collapsed ? 'false' : 'true',
      'aria-controls': bodyId,
    }, [
      el('span', { class: 'meses-sec__chev' }, [icon('down', 16)]),
      el('span', { class: 'meses-sec__title', text: label }),
      el('span', { class: 'meses-sec__count', text: String(rows.length) }),
    ]);
    heading = el('h2', { class: 'meses-sec__h' }, [head]);
  }

  const bodyKids = [];
  // Barra de herramientas del mes (staff, cliente concreto): "Generar mes
  // (IA)" vive AUN con el mes vacío — ese es justo su caso estrella.
  {
    const genIa = buildGenerarMesBtn(key);
    const pdfContenido = rows.length ? buildPdfContenidoBtn(key, rows) : null;
    if (genIa || pdfContenido) bodyKids.push(el('div', { class: 'meses-pdfbar' }, [genIa, pdfContenido].filter(Boolean)));
  }
  if (rows.length) {
    // Desktop/tablet (>=768px): tabla completa. Movil (<768px): una tarjeta por
    // pieza con la misma info en chips (sin scroll horizontal). Sigue siendo
    // "una fila por pieza" — solo reflowada para que quepa en el telefono.
    bodyKids.push(desktop ? buildTable(rows, noteLabels) : buildMobileList(rows, noteLabels));
    // Barra unica de progreso del mes: pegada bajo la tabla para que se lea
    // como su resumen, antes del boton "Nueva linea".
    const progress = buildMonthProgress(rows);
    if (progress) bodyKids.push(progress);
    // HISTORIAL DE CAMBIOS del mes en pantalla: detallado (quién, qué cambió,
    // en qué pieza) y cada fila redirige AL LUGAR (la pieza, tab Actividad).
    const hist = buildHistorialMes(rows);
    if (hist) bodyKids.push(hist);
  } else if (!(allPostsForFilters || []).length) {
    // PRIMEROS PASOS (2026-09-14). Una cuenta recién creada aterrizaba en una
    // rejilla vacía con ocho botones del mismo peso y ninguna pista de por
    // dónde empezar; lo único que se le ofrecía era "agrega una línea", que es
    // justo la acción que menos enseña lo que hace la app. Aquí van los tres
    // pasos en orden (acceso del cliente, llenar el mes, aprobación). Al
    // cliente le dice que su agencia le está preparando el mes. La tarjeta se
    // va sola en cuanto hay una pieza.
    const paso = buildPrimerosPasos(key);
    if (paso) bodyKids.push(paso);
  } else if (Object.values(getFilters()).some(Boolean)) {
    // Vacío POR FILTRO, no por falta de contenido: decirlo y dar la salida.
    // Antes se mostraba "Mes despejado" y el cliente creía que le habían
    // borrado su calendario (auditoría 2026-07-31).
    bodyKids.push(el('div', { class: 'meses-empty empty-rich' }, [
      el('div', { class: 'empty-rich__ico' }, [icon('calendar', 26)]),
      el('h3', { class: 'empty-rich__t', text: T('Nada que coincida con el filtro', 'Nothing matches the filter') }),
      el('p', { class: 'empty-rich__s', text: T('Tu contenido sigue ahí: ahora mismo hay un filtro activo que lo esconde.', 'Your content is still there: a filter is hiding it right now.') }),
      el('button', {
        class: 'btn btn-primary', type: 'button',
        text: T('Ver todo el contenido', 'Show all content'),
        onclick: () => { setFilters({}); render(); },
      }),
    ]));
  } else {
    bodyKids.push(el('div', { class: 'meses-empty empty-rich' }, [
      el('div', { class: 'empty-rich__ico' }, [icon('calendar', 26)]),
      el('h3', { class: 'empty-rich__t', text: T('Mes despejado', 'Clear month') }),
      el('p', { class: 'empty-rich__s', text: T('Aun no hay contenidos en este mes. Agrega la primera línea abajo para arrancar.', 'No content in this month yet. Add the first row below to get started.') }),
    ]));
  }
  if (!isTodos) bodyKids.push(buildComposer(key, rows));

  const showCollapsed = !single && collapsed;
  const body = el('div', { class: 'meses-sec__body', id: bodyId, hidden: showCollapsed }, bodyKids);

  // Franja de stats del mes (solo en modo "mes activo", con contenido).
  const statsStrip = (single && rows.length) ? buildMonthStats(rows) : null;

  const sec = el('section', {
    class: 'meses-sec' + (showCollapsed ? ' is-collapsed' : ''),
    dataset: { mes: key },
    'aria-label': `${label}, ${rows.length} ${rows.length === 1 ? T('fila', 'row') : T('filas', 'rows')}`,
  }, [heading, statsStrip, body]);

  if (head) head.addEventListener('click', () => toggleSection(sec, key));
  return sec;
}

// ── Filtros (persistidos por cliente, estilo Notion) ─────────────────────────

const FILTER_DIMS = [
  { dim: 'status',   label: T('Estado', 'Status'),     getVal: (p) => p.status || '',       labelOf: (v) => statusLabel(v) || v },
  { dim: 'type',     label: T('Tipo', 'Type'),         getVal: (p) => p.content_type || '', labelOf: (v) => contentTypeLabel(v) || v },
  { dim: 'platform', label: T('Plataforma', 'Platform'), getVal: (p) => p.platform || '',     labelOf: (v) => v },
  { dim: 'grab',     label: T('Grabación', 'Recording'),  getVal: (p) => (p.grabacion == null || p.grabacion === '' ? '' : String(p.grabacion)), labelOf: (v) => `${T('Nivel', 'Level')} ${v}` },
  // Aprobación del cliente: sirve al cliente (banner "por revisar") y a la
  // dueña en su panel de filtros. Sin valor guardado cuenta como pendiente.
  { dim: 'approval', label: T('Aprobación', 'Approval'), getVal: (p) => approvalOf(p), labelOf: (v) => approvalLabel(v) || v },
];

function filtersKey() {
  const { activeClientId } = ctx.store.getState();
  return `meses.filtros.${activeClientId || 'global'}`;
}

// La elección de la SESIÓN vive en memoria y manda sobre localStorage: si el
// navegador bloquea el storage (Safari privado, cuota llena), prefs.set falla
// EN SILENCIO y sin esta capa el usuario elige "reciente primero" y la vista
// se queda en el default — el bug de "elijo un orden y no pasa nada".
const filterSession = new Map(); // filtersKey() -> objeto de filtros
const sortSession = new Map();   // sortPrefKey() -> { key, dir }

function getFilters() {
  const k = filtersKey();
  if (filterSession.has(k)) return filterSession.get(k);
  const f = ctx.prefs.get(k, null);
  return (f && typeof f === 'object' && !Array.isArray(f)) ? f : {};
}

// `ephemeral` = el filtro vive SOLO en esta sesión y NO se guarda en el
// navegador. Lo usa el banner "piezas por revisar" del cliente: un filtro que
// sobrevivía al cierre del navegador dejaba al cliente con el calendario
// aparentemente vacío días después, sin saber por qué (auditoría 2026-07-31).
function setFilters(f, { ephemeral = false } = {}) {
  const any = Object.values(f).some(Boolean);
  filterSession.set(filtersKey(), any ? f : {});
  if (!ephemeral) ctx.prefs.set(filtersKey(), any ? f : undefined); // undefined = borrar la pref
  else ctx.prefs.set(filtersKey(), undefined);
}

// Piezas que el usuario acaba de decidir (aprobar / pedir cambios) en ESTA
// pantalla. Aunque dejen de cumplir el filtro activo, siguen visibles: ver que
// tu pieza se marca "Aprobado" es la confirmación de que tu toque funcionó —
// si desaparece de golpe se siente un error (pedido de Vianey 2026-07-31).
// Se vacía al cambiar de mes o al volver a entrar a la vista.
const recienDecididos = new Set();

function applyFilters(posts) {
  const f = getFilters();
  if (!Object.values(f).some(Boolean)) return posts;
  return posts.filter((p) => recienDecididos.has(p.id)
    || FILTER_DIMS.every(({ dim, getVal }) => !f[dim] || getVal(p) === f[dim]));
}

// ── Orden (persistido por cliente) ───────────────────────────────────────────

function sortPrefKey() {
  const { activeClientId } = ctx.store.getState();
  return `meses.orden.${activeClientId || 'global'}`;
}

function getSort() {
  const k = sortPrefKey();
  if (sortSession.has(k)) return sortSession.get(k);
  // Por defecto SIEMPRE por fecha de publicacion, arrancando por el DIA 1 del mes
  // (1 -> 31). Asi se lee un calendario de trabajo y es lo que Vianey llama
  // "mas reciente" (2026-08-04). El orden que elijas (o el arrastre manual) dura
  // mientras estas en la vista; al recargar vuelve a abrir por el dia 1.
  return { key: 'date', dir: 'asc' };
}

function setSort(key, dir) {
  const v = { key, dir: dir === 'desc' ? 'desc' : 'asc' };
  sortSession.set(sortPrefKey(), v);  // solo en esta sesion; el default al abrir es fecha
}

// Menu de columna estilo Excel: ordenar (segun la columna) + filtrar (si aplica).
async function openColMenu({ skey, sortType, label, filterDim }, anchor) {
  const f = getFilters();
  const s = getSort();
  const options = [];
  if (skey) {
    if (sortType === 'date') {
      // Criterio de Vianey (2026-08-04): "reciente" = empezar por el dia 1 del mes,
      // "antiguo" = empezar por el ultimo dia. Es al reves de lo que dicta la
      // intuicion de fechas, pero es como ella lee su calendario de trabajo.
      options.push({ value: 'sort:asc',  label: T('Ordenar: más reciente (día 1 → 31)', 'Sort: newest (day 1 → 31)'), current: s.key === skey && s.dir === 'asc' });
      options.push({ value: 'sort:desc', label: T('Ordenar: más antiguo (día 31 → 1)', 'Sort: oldest (day 31 → 1)'), current: s.key === skey && s.dir === 'desc' });
    } else if (sortType === 'num') {
      options.push({ value: 'sort:asc',  label: T('Ordenar: 1 → 5', 'Sort: 1 → 5'), current: s.key === skey && s.dir === 'asc' });
      options.push({ value: 'sort:desc', label: T('Ordenar: 5 → 1', 'Sort: 5 → 1'), current: s.key === skey && s.dir === 'desc' });
    } else {
      options.push({ value: 'sort:asc',  label: T('Ordenar: A → Z', 'Sort: A → Z'), current: s.key === skey && s.dir === 'asc' });
      options.push({ value: 'sort:desc', label: T('Ordenar: Z → A', 'Sort: Z → A'), current: s.key === skey && s.dir === 'desc' });
    }
  }
  if (filterDim) {
    const dimDef = FILTER_DIMS.find((x) => x.dim === filterDim);
    const seen = new Map();
    // Conteos por opcion acotados al MES ACTIVO (no a todos los meses).
    for (const p of monthPostsForFilters) { const v = dimDef.getVal(p); if (v) seen.set(v, (seen.get(v) || 0) + 1); }
    options.push({ value: 'all', label: T('Mostrar todos', 'Show all'), current: !f[filterDim] });
    for (const [v, n] of [...seen.entries()].sort((a, b) => String(a[0]).localeCompare(String(b[0])))) {
      options.push({ value: 'f:' + v, label: `${dimDef.labelOf(v)} (${n})`, current: f[filterDim] === v });
    }
  }
  const v = await ctx.sheet.pickFrom({ title: label, options, anchor });
  if (!v) return;
  if (v.startsWith('sort:')) setSort(skey, v.slice(5));
  else if (v === 'all') setFilters({ ...f, [filterDim]: '' });
  else if (v.startsWith('f:')) setFilters({ ...f, [filterDim]: v.slice(2) });
  render();
}

async function onFilterChip(dimDef, allPosts, anchor) {
  const f = getFilters();
  const seen = new Map();
  for (const p of allPosts) {
    const v = dimDef.getVal(p);
    if (v) seen.set(v, (seen.get(v) || 0) + 1);
  }
  const options = [{ value: 'all', label: T('Todos', 'All'), current: !f[dimDef.dim] }];
  for (const [v, n] of [...seen.entries()].sort((a, b) => String(a[0]).localeCompare(String(b[0])))) {
    options.push({ value: v, label: `${dimDef.labelOf(v)} (${n})`, current: f[dimDef.dim] === v });
  }
  const v = await ctx.sheet.pickFrom({ title: `${T('Filtrar por', 'Filter by')} ${dimDef.label.toLowerCase()}`, options, anchor });
  if (!v) return;
  setFilters({ ...f, [dimDef.dim]: v === 'all' ? '' : v });
  render();
}

const SORT_MENU = [
  { value: 'date:asc',     label: T('Fecha: más reciente (día 1 → 31)', 'Date: newest (day 1 → 31)') },
  { value: 'date:desc',    label: T('Fecha: más antiguo (día 31 → 1)', 'Date: oldest (day 31 → 1)') },
  { value: 'task:asc',     label: T('Tarea: A → Z', 'Task: A → Z') },
  { value: 'task:desc',    label: T('Tarea: Z → A', 'Task: Z → A') },
  { value: 'status:asc',   label: T('Estado: A → Z', 'Status: A → Z') },
  { value: 'platform:asc', label: T('Plataforma: A → Z', 'Platform: A → Z') },
  { value: 'type:asc',     label: T('Tipo: A → Z', 'Type: A → Z') },
  { value: 'grab:asc',     label: T('Grabación: 1 → 5', 'Recording: 1 → 5') },
];

async function onSortChip(anchor) {
  const s = getSort();
  const cur = `${s.key}:${s.dir}`;
  // "Grabación" es planeación interna: no se le ofrece al cliente (misma regla
  // que la columna y el chip — auditoría 2026-07-31).
  const options = SORT_MENU
    .filter((o) => !(isClientRole() && o.value.startsWith('grab:')))
    .map((o) => ({ ...o, current: o.value === cur }));
  const v = await ctx.sheet.pickFrom({ title: T('Ordenar', 'Sort'), options, anchor });
  if (!v) return;
  const [key, dir] = v.split(':');
  setSort(key, dir);
  render();
}

// Etiqueta corta del criterio de orden actual (se muestra en el boton Ordenar).
function sortShortLabel(s) {
  const map = {
    // OJO: invertido a proposito. Ver el comentario en openColMenu.
    'date:asc': T('Reciente', 'Newest'),
    'date:desc': T('Antiguo', 'Oldest'),
    'task:asc': T('Tarea A→Z', 'Task A→Z'),
    'task:desc': T('Tarea Z→A', 'Task Z→A'),
    'status:asc': T('Estado', 'Status'),
    'platform:asc': T('Plataforma', 'Platform'),
    'type:asc': T('Tipo', 'Type'),
    'grab:asc': T('Grabación', 'Recording'),
  };
  return map[`${s.key}:${s.dir}`] || T('Reciente', 'Newest');
}

// Barra movil: 2 controles solidos (Ordenar con su criterio actual + Filtros
// con un badge de cuantos hay activos) y un boton Limpiar solo si aplica. Todos
// los filtros viven en UN solo panel (openFilterSheet), no en chips sueltos.
function buildFilterBar(allPosts) {
  const f = getFilters();
  const activeCount = Object.values(f).filter(Boolean).length;
  const s = getSort();
  const bar = el('div', { class: 'meses-toolbar', role: 'toolbar', 'aria-label': T('Ordenar y filtrar', 'Sort and filter') });

  bar.appendChild(el('button', {
    class: 'meses-tool', type: 'button', 'aria-haspopup': 'dialog',
    onclick: (e) => onSortChip(e.currentTarget),
  }, [
    icon('sort', 16),
    el('span', { class: 'meses-tool__lbl', text: T('Ordenar', 'Sort') }),
    el('span', { class: 'meses-tool__val', text: sortShortLabel(s) }),
  ]));

  bar.appendChild(el('button', {
    class: 'meses-tool meses-tool--filters' + (activeCount ? ' is-active' : ''),
    type: 'button', 'aria-haspopup': 'dialog',
    onclick: () => openFilterSheet(allPosts),
  }, [
    icon('sliders', 16),
    el('span', { class: 'meses-tool__lbl', text: T('Filtros', 'Filters') }),
    activeCount ? el('span', { class: 'meses-tool__badge', text: String(activeCount) }) : null,
  ]));

  // Limpiar NO va en la barra (se desbordaria en pantallas angostas): vive
  // dentro del panel de filtros. El badge comunica que hay filtros activos.
  return bar;
}

// Panel unico de filtros (bottom sheet): una seccion por dimension con chips
// seleccionables (single-select) + conteo por valor, y footer con Limpiar y
// "Ver N piezas" (conteo en vivo). Se trabaja sobre un borrador; solo al
// pulsar Aplicar se commitea y re-renderiza la lista.
function openFilterSheet(allPosts) {
  const draft = { ...getFilters() };

  // Valores disponibles por dimension (con conteo); se omiten las vacias.
  const groups = FILTER_DIMS.filter((d) => !(isClientRole() && d.dim === 'grab')).map((d) => {
    const seen = new Map();
    for (const p of allPosts) { const v = d.getVal(p); if (v) seen.set(v, (seen.get(v) || 0) + 1); }
    const values = [...seen.entries()].sort((a, b) => String(a[0]).localeCompare(String(b[0])));
    return { d, values };
  }).filter((g) => g.values.length);

  ctx.sheet.openSheet({
    title: T('Filtros', 'Filters'),
    mode: 'menu',
    build(body, close) {
      const paint = () => {
        clear(body);
        const wrap = el('div', { class: 'mfilt' });
        if (!groups.length) {
          wrap.appendChild(el('div', { class: 'mfilt__empty', text: T('No hay filtros disponibles todavía.', 'No filters available yet.') }));
        }
        for (const { d, values } of groups) {
          const cur = draft[d.dim] || '';
          const chips = el('div', { class: 'mfilt__chips' });
          chips.appendChild(el('button', {
            class: 'mfilt-chip' + (!cur ? ' is-on' : ''), type: 'button',
            'aria-pressed': !cur ? 'true' : 'false',
            onclick: () => { draft[d.dim] = ''; paint(); },
          }, [!cur ? icon('check', 14) : null, el('span', { text: T('Todos', 'All') })]));
          for (const [v, n] of values) {
            const on = cur === v;
            chips.appendChild(el('button', {
              class: 'mfilt-chip' + (on ? ' is-on' : ''), type: 'button',
              'aria-pressed': on ? 'true' : 'false',
              onclick: () => { draft[d.dim] = on ? '' : v; paint(); },
            }, [
              on ? icon('check', 14) : null,
              el('span', { text: d.labelOf(v) }),
              el('span', { class: 'mfilt-chip__n', text: String(n) }),
            ]));
          }
          wrap.appendChild(el('div', { class: 'mfilt__group' }, [
            el('div', { class: 'mfilt__glabel', text: d.label }),
            chips,
          ]));
        }
        body.appendChild(wrap);

        const anyDraft = Object.values(draft).some(Boolean);
        const count = allPosts.filter((p) => FILTER_DIMS.every(({ dim, getVal }) => !draft[dim] || getVal(p) === draft[dim])).length;
        const clearBtn = el('button', {
          class: 'btn', type: 'button', text: T('Limpiar', 'Clear'),
          onclick: () => { for (const k of Object.keys(draft)) draft[k] = ''; paint(); },
        });
        clearBtn.disabled = !anyDraft;
        const applyBtn = el('button', {
          class: 'btn btn-primary sheet-cta', type: 'button',
          text: `${T('Ver', 'View')} ${count} ${count === 1 ? T('pieza', 'piece') : T('piezas', 'pieces')}`,
          onclick: () => { setFilters(draft); render(); close({ source: 'apply' }); },
        });
        body.appendChild(el('div', { class: 'sheet__footer' }, [clearBtn, applyBtn]));
      };
      paint();
    },
  });
}

// ── Barra lateral de meses (desktop) ─────────────────────────────────────────

// Selecciona el mes activo (la navegacion por mes). El area principal se
// re-renderiza mostrando SOLO ese mes; nada de secciones apiladas.
function selectMonth(key) {
  if (activeMonth === key) return;
  activeMonth = key;
  recienDecididos.clear(); // la gracia de "no desaparecer" es por pantalla
  render();
  if (rootEl) {
    const main = rootEl.querySelector('.meses-main');
    if (main && main.scrollIntoView) main.scrollIntoView({ block: 'start' });
  }
}

// Barra de meses horizontal para movil/tablet (la barra lateral solo existe
// >=1024px). Mismas opciones que la lateral, en chips.
function buildMonthBar(keys, byMonth, sinMes) {
  // Del mes MÁS NUEVO hacia atrás (pedido de Vianey 2026-08-26): en el celular
  // la barra se corta y el mes vigente quedaba escondido hasta el final del
  // scroll. "Sin mes" se queda al final; la barra LATERAL de escritorio no
  // cambia (vertical, se ve completa).
  const orden = keys.filter((k) => k !== SIN_MES).sort().reverse();
  if (keys.includes(SIN_MES)) orden.push(SIN_MES);
  const bar = el('div', { class: 'meses-monthbar', role: 'tablist', 'aria-label': T('Meses', 'Months') });
  for (const k of orden) {
    const label = k === SIN_MES ? T('Sin mes', 'No date') : capitalize(monthLabel(k));
    const n = k === SIN_MES ? sinMes.length : (byMonth.get(k) || []).length;
    const active = k === activeMonth;
    bar.appendChild(el('button', {
      class: 'meses-monthpill' + (active ? ' is-active' : ''),
      type: 'button', role: 'tab', 'aria-selected': active ? 'true' : 'false',
      onclick: () => selectMonth(k),
    }, [
      el('span', { class: 'meses-monthpill__lbl', text: label }),
      el('span', { class: 'meses-monthpill__n', text: String(n) }),
    ]));
  }
  return bar;
}

function buildSideNav(ordered, byMonth, sinMes, isTodos) {
  if (!sideEl) return;
  clear(sideEl);
  const items = ordered.map((ym) => ({ key: ym, label: capitalize(monthLabel(ym)), n: (byMonth.get(ym) || []).length }));
  if (sinMes.length) items.push({ key: SIN_MES, label: T('Sin mes', 'No date'), n: sinMes.length });
  sideEl.appendChild(el('div', { class: 'meses-side__title', text: T('Meses', 'Months') }));
  for (const it of items) {
    const active = it.key === activeMonth;
    sideEl.appendChild(el('button', {
      class: 'meses-side__item' + (active ? ' is-active' : ''),
      type: 'button',
      'aria-current': active ? 'true' : 'false',
      onclick: () => selectMonth(it.key),
    }, [
      el('span', { class: 'meses-side__lbl', text: it.label }),
      el('span', { class: 'meses-side__n', text: String(it.n) }),
    ]));
  }
  // "Agregar mes" para TODOS los roles: el cliente dueño de su calendario
  // (self-signup) tambien lo necesita para planear el mes siguiente. Los
  // endpoints ya lo permiten; esto es solo UI.
  if (!isTodos) {
    sideEl.appendChild(el('button', {
      class: 'meses-side__add', type: 'button',
      onclick: () => openAddMonth(),
    }, [icon('plus', 14), el('span', { text: T('Agregar mes', 'Add month') })]));
  }
}

// ── Render principal ─────────────────────────────────────────────────────────

function render() {
  // El historial se pide en cada render (cache 60s): en frío, el primer
  // armado corría antes de que el store hidratara el cliente y el feed
  // quedaba vacío hasta cambiar de mes (cazado con Vianey en vivo).
  asegurarHistorial(clientKey());
  if (!rootEl || !ctx) return;
  const st = ctx.store.getState();
  const { posts, loading, activeClientId, clients, postsError } = st;
  const isTodos = activeClientId === 'todos';
  const client = !isTodos ? (clients || []).find((c) => c.id === activeClientId) : null;
  const noteLabels = (client && Array.isArray(client.note_labels))
    ? client.note_labels.map((s) => String(s || '').trim()).filter(Boolean)
    : [];
  const desktop = mq ? mq.matches : window.matchMedia('(min-width: 768px)').matches;

  // Cargando sin datos: skeleton.
  if (loading && (!posts || !posts.length)) {
    clear(sectionsEl);
    for (let i = 0; i < 2; i++) {
      sectionsEl.appendChild(el('section', { class: 'meses-sec meses-sec--skel', 'aria-hidden': 'true' }, [
        el('div', { class: 'meses-skel meses-skel--head' }),
        el('div', { class: 'meses-skel' }),
        el('div', { class: 'meses-skel' }),
        el('div', { class: 'meses-skel meses-skel--short' }),
      ]));
    }
    return;
  }

  // FALLO la carga y no hay NADA que mostrar: tarjeta de error con Reintentar.
  // Nunca el vacio de bienvenida — un problema de senal se leia como "mi
  // agencia no subio nada". Si ya habia contenido en pantalla se conserva
  // (el store avisa del fallo por toast) en vez de vaciar la vista.
  if (postsError && !(posts || []).length) {
    clear(sectionsEl);
    clear(sideEl);
    // Red vs servidor: decirle "revisa tu internet" a alguien cuyo internet
    // esta bien lo manda a revisar el wifi 10 minutos por nada.
    const esRed = st.postsErrorNet !== false || navigator.onLine === false;
    sectionsEl.appendChild(errorCard({
      title: T('No se pudo cargar tu calendario', "Couldn't load your calendar"),
      message: esRed
        ? T('Revisa tu conexión e intenta de nuevo. Tu contenido sigue guardado.',
            'Check your connection and try again. Your content is still saved.')
        : T('El servidor no está respondiendo. Inténtalo en un momento; tu contenido sigue guardado.',
            'The server is not responding. Try again in a moment; your content is still saved.'),
      onRetry: () => ctx.store.loadPosts(),
    }));
    return;
  }

  // Filtros activos (por cliente) + agrupar por mes + bucket "Sin mes".
  const allPosts = posts || [];
  allPostsForFilters = allPosts;
  // N.º de cada pieza (mes + tipo). Se recalcula en CADA render y sobre los
  // posts SIN filtrar: crear, borrar, cambiar el tipo o la fecha re-acomoda la
  // numeracion sola, y filtrar/ordenar la tabla no la mueve.
  pieceNums = computePieceNums(allPosts);
  const visiblePosts = applyFilters(allPosts);
  const byMonth = new Map();
  const sinMes = [];
  for (const p of visiblePosts) {
    const k = monthKeyOf(p);
    if (k) {
      if (!byMonth.has(k)) byMonth.set(k, []);
      byMonth.get(k).push(p);
    } else {
      sinMes.push(p);
    }
  }

  // LOS MESES SON UN REGISTRO (pedido de Vianey 2026-08-01): la lista de meses
  // se arma con TODOS los posts, SIN filtros. Antes salia de los posts ya
  // filtrados, asi que un filtro guardado (p. ej. por estado) hacia desaparecer
  // meses COMPLETOS de la barra — julio, 100% "publicado", parecia borrado.
  // Un filtro esconde filas DENTRO del mes; jamas quita un mes del registro.
  const byMonthAll = new Map();
  const sinMesAll = [];
  for (const p of allPosts) {
    const k = monthKeyOf(p);
    if (k) {
      if (!byMonthAll.has(k)) byMonthAll.set(k, []);
      byMonthAll.get(k).push(p);
    } else {
      sinMesAll.push(p);
    }
  }

  // Meses vacios agregados a mano: se persisten hasta que tengan filas.
  const extraAll = getExtraMonths();
  const extra = extraAll.filter((m) => !byMonthAll.has(m));
  if (!isTodos && extra.length !== extraAll.length) ctx.prefs.set(extraKey(), extra);

  // Meses visibles: los que tienen contenido (REAL, sin filtros) + los
  // agregados a mano. El mes actual SOLO se fuerza si no hay nada mas.
  const keySet = new Set([...byMonthAll.keys(), ...extra]);
  if (keySet.size === 0) keySet.add(currentYM());
  const ordered = [...keySet].sort();
  visibleKeys = new Set(ordered);

  // Si el composer apunta a una seccion que ya no existe (cambio de cliente,
  // mes vaciado), se descarta.
  const allKeys = new Set(ordered);
  if (sinMesAll.length) allKeys.add(SIN_MES);
  if (composer && (!allKeys.has(composer.key) || isTodos)) composer = null;

  // Mes activo: se resuelve ANTES de construir los filtros para poder acotar sus
  // conteos al mes en pantalla (no a todos los meses). Por defecto cae en el MES
  // MAS RECIENTE con contenido (el ultimo calendario creado), no en el mes actual
  // del sistema. `ordered` viene ascendente, asi que el ultimo es el mas nuevo.
  const selectableKeys = [...ordered];
  if (sinMesAll.length) selectableKeys.push(SIN_MES);
  if (!activeMonth || !selectableKeys.includes(activeMonth)) {
    activeMonth = ordered.length
      ? ordered[ordered.length - 1]
      : (selectableKeys[0] || currentYM());
  }
  // Base de los conteos de filtros = posts del MES ACTIVO (sin aplicar los
  // filtros de columna, para que se vean TODAS las opciones del mes). Asi el
  // menu de filtros y el "Ver N piezas" reflejan solo el mes, no toda la vida.
  monthPostsForFilters = activeMonth === SIN_MES
    ? allPosts.filter((p) => !monthKeyOf(p))
    : allPosts.filter((p) => monthKeyOf(p) === activeMonth);

  const collapseMap = getCollapseMap();

  // Conservar scroll horizontal por seccion y el foco del composer.
  const prevScroll = new Map();
  for (const sec of sectionsEl.querySelectorAll('.meses-sec')) {
    const wrap = sec.querySelector('.meses-tablewrap');
    if (wrap && wrap.scrollLeft) prevScroll.set(sec.dataset.mes, wrap.scrollLeft);
  }
  const composerHadFocus = !!(composerInput && document.activeElement === composerInput);
  composerInput = null;

  clear(sectionsEl);

  // Banner del CLIENTE arriba del calendario: "Tienes N piezas por revisar"
  // (todas las pendientes de su aprobación, de cualquier mes). Tocar filtra
  // por Aprobación=Pendiente y salta al mes más reciente con piezas por ver.
  if (isClientRole()) {
    const porRevisar = allPosts.filter((p) => approvalOf(p) === 'pending');
    if (porRevisar.length) {
      sectionsEl.appendChild(el('button', {
        class: 'meses-revisar', type: 'button',
        onclick: () => {
          // NO filtra: filtrar hacía que cada pieza aprobada desapareciera de
          // la lista y el cliente creía que se le borraba el contenido. Solo
          // salta al mes que tiene piezas por revisar; el punto de aprobación
          // de cada fila ya dice cuáles faltan (pedido de Vianey 2026-07-31).
          const meses = porRevisar.map(monthKeyOf).filter(Boolean).sort();
          if (meses.length) activeMonth = meses[meses.length - 1];
          recienDecididos.clear();
          render();
        },
      }, [
        icon('bell', 18),
        el('span', {
          class: 'meses-revisar__txt',
          text: `${T('Tienes', 'You have')} ${porRevisar.length} ${porRevisar.length === 1 ? T('pieza', 'piece') : T('piezas', 'pieces')} ${T('por revisar', 'to review')}`,
        }),
        icon('right', 16),
      ]));
    }
  }

  // En desktop los filtros viven en los encabezados de la tabla (estilo Excel).
  // La barra de chips solo se usa en movil (la lista no tiene encabezados).
  // Se alimenta con los posts del MES ACTIVO para que los conteos sean del mes.
  if (!desktop) sectionsEl.appendChild(buildFilterBar(monthPostsForFilters));

  if (isTodos) {
    sectionsEl.appendChild(el('div', {
      class: 'meses-todos-note',
      text: T('Estás viendo todas las marcas. Elige una marca para agregar filas y meses.', 'You are viewing all brands. Pick a brand to add rows and months.'),
    }));
  }

  // La navegacion por mes vive en la barra lateral (desktop) / barra de meses
  // (movil). El area principal muestra SOLO el mes activo (activeMonth ya se
  // resolvio arriba, antes de construir los filtros).
  // Selector de meses para movil/tablet (la barra lateral solo existe >=1024px).
  if (selectableKeys.length > 1) {
    sectionsEl.appendChild(buildMonthBar(selectableKeys, byMonthAll, sinMesAll));
  }

  const activeRows = activeMonth === SIN_MES ? sinMes : (byMonth.get(activeMonth) || []);
  sectionsEl.appendChild(buildSection({
    key: activeMonth,
    rows: sortRows(activeRows),
    noteLabels,
    desktop,
    isTodos,
    single: true,
  }));

  const esCliente = isClientRole(); // (helper de módulo; sin shadowing local)
  // "Agregar mes" para TODOS los roles (cliente incluido): el dueño de su
  // calendario lo necesita para planear el mes siguiente.
  if (!isTodos) {
    sectionsEl.appendChild(el('button', {
      class: 'meses-addmonth', type: 'button',
      onclick: () => openAddMonth(),
    }, [icon('plus', 16), el('span', { text: T('Agregar mes', 'Add month') })]));
  }
  if (!isTodos && !esCliente) {
    // Copiar mes anterior: duplica las piezas de otro mes en el mes activo
    // (solo staff, y solo con un mes destino con fecha).
    if (activeMonth && activeMonth !== SIN_MES) {
      sectionsEl.appendChild(el('button', {
        class: 'meses-addmonth meses-copymonth', type: 'button',
        title: `${T('Duplica todas las piezas de otro mes en', 'Duplicate all pieces from another month into')} ${capitalize(monthLabel(activeMonth))}`,
        onclick: () => openCopyMonth(),
      }, [icon('copy', 16), el('span', { text: T('Copiar mes anterior…', 'Copy previous month…') })]));
    }
    // Avisos automáticos por marca (solo admin/equipo).
    const brandRow = (ctx.store.getState().clients || []).find((c) => c.id === activeClientId);
    const remOn = !brandRow || brandRow.reminders_enabled !== 0;
    sectionsEl.appendChild(el('button', {
      class: 'meses-addmonth meses-remtoggle' + (remOn ? '' : ' is-off'), type: 'button',
      title: T('Recordatorios de publicación, atrasados y sin-aprobar de esta marca', 'Publish, overdue and unapproved reminders for this brand'),
      onclick: (e) => toggleReminders(e.currentTarget),
    }, [icon('bell', 16), el('span', { class: 'meses-remtoggle__txt', text: `${T('Avisos automáticos:', 'Automatic alerts:')} ${remOn ? T('Activados', 'On') : T('Desactivados', 'Off')}` })]));
    // Aprobación del cliente por marca (migración 025): apagada = sin pedirla.
    const aprOn = !brandRow || brandRow.approval_enabled !== 0;
    sectionsEl.appendChild(el('button', {
      class: 'meses-addmonth meses-remtoggle' + (aprOn ? '' : ' is-off'), type: 'button',
      title: T('Si está apagada, las piezas de esta marca no piden aprobación al cliente: se programan y publican directo', 'If off, this brand\'s pieces never ask the client for approval: they schedule and publish directly'),
      onclick: (e) => toggleAprobacion(e.currentTarget),
    }, [icon('check', 16), el('span', { class: 'meses-remtoggle__txt', text: `${T('Aprobación del cliente:', 'Client approval:')} ${aprOn ? T('Activada', 'On') : T('Desactivada', 'Off')}` })]));
  }
  // Reporte mensual imprimible con el branding de la marca (admin y cliente).
  if (!isTodos && activeClientId && activeMonth && activeMonth !== SIN_MES) {
    sectionsEl.appendChild(el('a', {
      class: 'meses-icslink meses-replink',
      href: `/api/marketing/report?client_id=${encodeURIComponent(activeClientId)}&month=${encodeURIComponent(activeMonth)}`,
      target: '_blank', rel: 'noopener',
    }, [icon('activity', 15), el('span', { text: `${T('Reporte de', 'Report for')} ${capitalize(monthLabel(activeMonth))}` })]));
    // Brief de la marca: lo que contestó en su onboarding (SOLO staff).
    if (!esCliente) {
      sectionsEl.appendChild(el('button', {
        class: 'meses-icslink mbrief-open', type: 'button',
        title: T('Lo que la marca contestó en su brief de onboarding', 'What the brand answered in its onboarding brief'),
        onclick: () => openBrief(),
      }, [icon('briefcase', 15), el('span', { text: T('Brief de la marca', 'Brand brief') })]));
    }
    // Captura manual de resultados de Instagram para el mes (solo staff).
    if (!esCliente) {
      sectionsEl.appendChild(el('button', {
        class: 'meses-addmonth meses-igmanual', type: 'button',
        onclick: () => openIgManual(),
      }, [icon('camera', 16), el('span', { text: `${T('Resultados de Instagram de', 'Instagram results for')} ${capitalize(monthLabel(activeMonth))}` })]));
    }
  }

  // Barra lateral de meses (desktop): salta y expande la seccion del mes.
  buildSideNav(ordered, byMonthAll, sinMesAll, isTodos);

  // Restaurar scroll horizontal.
  for (const sec of sectionsEl.querySelectorAll('.meses-sec')) {
    const left = prevScroll.get(sec.dataset.mes);
    if (left) {
      const wrap = sec.querySelector('.meses-tablewrap');
      if (wrap) wrap.scrollLeft = left;
    }
  }

  // Restaurar foco del composer (flujo Notion: Enter y sigues escribiendo).
  if (composer && composerInput && (composerHadFocus || composer.wantFocus)) {
    composer.wantFocus = false;
    try {
      composerInput.focus({ preventScroll: true });
      composerInput.setSelectionRange(composerInput.value.length, composerInput.value.length);
    } catch { /* noop */ }
  }
}

// ── Contrato de vista ────────────────────────────────────────────────────────

export default {
  id: 'meses',

  mount(host, c) {
    ctx = c;
    sectionsEl = el('div', { class: 'meses-sections' });
    sideEl = el('nav', { class: 'meses-side', 'aria-label': T('Meses', 'Months') });
    rootEl = el('div', { class: 'meses-root' }, [
      sideEl,
      el('div', { class: 'meses-main' }, [sectionsEl]),
    ]);
    host.appendChild(rootEl);

    unsubs.push(
      // 'users': la tarjeta de primeros pasos palomea "Dale acceso a tu cliente".
      ctx.store.subscribe(['posts', 'loading', 'activeClientId', 'clients', 'postsError', 'users'], scheduleRender),
      // Regla anti popovers huerfanos: antes de procesar posts:changed se
      // cierran sheets/pickers abiertos (su anchor pudo dejar de existir).
      // OJO: si el evento viene de una mutación de ESTA vista que resolvió
      // tarde (red lenta), NO se cierra nada — la usuaria pudo abrir otro
      // sheet en ese lapso y estar escribiendo (closeAll tiraría lo tecleado).
      ctx.store.on('posts:changed', () => {
        if (mutacionesEnVuelo > 0) return;
        try { ctx.sheet.closeAll(); } catch { /* noop */ }
      }),
      ctx.store.on('client:changed', () => { composer = null; composerInput = null; activeMonth = null; cerrarGuion({ force: true }); }),
    );

    mq = window.matchMedia('(min-width: 768px)');
    mqHandler = () => scheduleRender();
    if (mq.addEventListener) mq.addEventListener('change', mqHandler);
    else mq.addListener(mqHandler);

    render();
  },

  onParams() {
    scheduleRender();
  },

  unmount() {
    cerrarGuion({ force: true });
    if (dndDispose) { try { dndDispose(); } catch { /* noop */ } dndDispose = null; }
    for (const u of unsubs) { try { u(); } catch { /* noop */ } }
    unsubs = [];
    if (mq && mqHandler) {
      if (mq.removeEventListener) mq.removeEventListener('change', mqHandler);
      else mq.removeListener(mqHandler);
    }
    mq = null;
    mqHandler = null;
    renderQueued = false;
    renderPending = false;
    inlineEditing = false;
    composer = null;
    composerInput = null;
    visibleKeys = new Set();
    pieceNums = new Map();
    briefCache.clear();
    recienDecididos.clear();
    activeMonth = null;
    sectionsEl = null;
    sideEl = null;
    rootEl = null;
    ctx = null;
  },
};
