// ============================================================================
// IVAE Marketing — Vista "Entregables" (contenido final para el cliente).
// El equipo (staff) sube REELS (arrastrar/soltar -> R2, calidad original) y
// agrega CARRUSELES por link. El CLIENTE de la marca ve cada reel con
// reproductor + boton Descargar, y los carruseles como boton "Ver carrusel"
// (abre el link, nunca el link crudo). Todo agrupado por mes.
// Backend: GET/POST /deliverables · POST/GET /deliverables/:id/video · DELETE.
// ============================================================================
import { api, el, clear, toast } from '../api.js?v=202612011355';
import { icon } from '../shell/icons.js?v=202612011355';
import { T } from '../shell/i18n.js?v=202612011355';
import { openSheet, pickFrom, confirmar } from '../shell/sheet.js?v=202612011355';
// Apple 1.2: reportar contenido / bloquear autor desde cualquier comentario.
import { moderarComentario } from '../shell/moderacion.js?v=202612011355';
// Tarjeta compartida "Error + Reintentar" (la misma de Inicio / Mi trabajo).
import { errorCard } from '../ui/states.js?v=202612011355';
import {
  tieneWebCodecs, cargarVideo, soltarPagina, analizarPagina, slidesRealesDe,
  cortarWebCodecs, cuadroDeSlides, armarZip, MAX_SLIDES,
  aceptarCortesDudosos, resumenDudoso,
} from '../lib/cortador-video.js?v=202612011355';
// Todo lo de subir video (revisión previa de formato/HEVC + subida por partes)
// vive en UN solo módulo compartido con la columna "Video final" del calendario.
import {
  MAX_VIDEO_MB, isVideoFile, screenVideoFiles, msgUnplayable, msgHevc, multipartUpload,
} from '../lib/video-upload.js?v=202612011355';

const VIEW_ID = 'entregables';
const MES = T(['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'], ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']);

let ctx = null;
let rootEl = null;
let unsubs = [];
let items = [];
let loading = false;
let loadErr = null;         // null | Error de la ÚLTIMA carga (para no confundir
                            // un fallo de red con "todavía no hay contenido")
let busy = false;
let addMonth = '';          // 'YYYY-MM' al que se agregan nuevos entregables
let addMonthPicked = false; // true = el staff lo eligió a mano (gana al default)
let lastClientId = null;
let uploadPct = 0;          // progreso de subida (0-100)
let progressEls = null;     // refs vivos de la barra (se actualizan sin re-render)
let queueInfo = null;       // { index, total } al subir varios reels en fila
let progressNote = '';      // texto de la barra cuando NO es una subida a secas ("Cortando…")
let cutPreview = [];        // <video>s de la tira que se está cortando (se ven en la zona de subida)
let swapId = null;          // id del entregable al que se le está CAMBIANDO el video
let activeMonthNav = '';    // 'YYYY-MM' del mes visible (navegación por píldoras)
let dlAllBusy = false;      // "Descargar todos" en curso (evita dobles arranques)
let lastLoadAt = 0;         // cuándo se recargó la lista (para no recargar de más al volver)
// mes -> { file, index }: en móvil SÓLO se guarda UN reel a la vez en memoria
// (el que está esperando el toque para guardarse). Nunca el mes entero.
const dlAllCache = new Map();
// mes -> [títulos] de los reels que fallaron en la tanda actual. Un reel que
// falla YA NO tumba el lote: se sigue con el siguiente y al final se dice cuáles
// faltaron (antes había que volver a empezar desde el 1).
const dlAllFailed = new Map();
// mes -> reels que quedaron para una segunda tanda, cuando el lote completo
// pesaba demasiado para tenerlo entero en memoria.
const dlAllPendientes = new Map();

// ── Carga perezosa de videos (velocidad en móvil) ───────────────────────────
// Antes: CADA reel del mes creaba un <video preload="metadata"> que disparaba
// descargas de metadatos EN PARALELO (decenas de MB compitiendo) → los primeros
// videos tardaban. Ahora nacen con preload="none" (0 bytes de video) + póster;
// solo se "activan" (cargan metadatos / primer frame) al acercarse al viewport.
// El archivo COMPLETO se transmite intacto al reproducir — no se pierde calidad.
let vidObserver = null;
let bucleObserver = null;   // los carruseles de video en bucle: corren solo en pantalla
// Pide el primer cuadro como vista previa (#t=0.1). Es lo que se usa cuando NO
// hay miniatura propia: sin esto el reproductor se queda en negro.
function firstFramePreview(v) {
  if (v.src && !/#t=/.test(v.src)) { try { v.src = `${v.src}#t=0.1`; } catch { /* noop */ } }
}
function activateVideo(v) {
  if (!v || v.dataset.activated) return;
  v.dataset.activated = '1';
  // Si el usuario ya lo abrió/reproduce, NO tocar (load() lo reiniciaría).
  if (v.readyState >= 1 || !v.paused || v.currentTime > 0) return;
  v.preload = 'metadata';
  const poster = v.getAttribute('poster');
  if (!poster) firstFramePreview(v);
  else {
    // El póster puede NO existir (404): el servidor borra el póster viejo al
    // cambiar el video, y generarlo es best-effort (falla con HEVC y a veces en
    // iOS). Un <video> con póster roto se queda EN BLANCO y no avisa de nada,
    // así que se comprueba (mismo URL -> sale de la caché del navegador) y si no
    // está se quita el atributo y se cae al primer cuadro del video.
    const probe = new Image();
    probe.onerror = () => {
      try { v.removeAttribute('poster'); } catch { /* noop */ }
      firstFramePreview(v);
      try { v.load(); } catch { /* noop */ }
    };
    probe.src = poster;
  }
  try { v.load(); } catch { /* noop */ }
}
function observeVideo(v) {
  if (!('IntersectionObserver' in window)) { activateVideo(v); return; }
  if (!vidObserver) {
    vidObserver = new IntersectionObserver((entries) => {
      for (const e of entries) {
        if (e.isIntersecting) { activateVideo(e.target); vidObserver.unobserve(e.target); }
      }
    }, { rootMargin: '200% 0px' });
  }
  vidObserver.observe(v);
}
function resetVideoObserver() {
  if (vidObserver) { try { vidObserver.disconnect(); } catch { /* noop */ } vidObserver = null; }
  if (bucleObserver) { try { bucleObserver.disconnect(); } catch { /* noop */ } bucleObserver = null; }
}

function isClient() { return ((ctx.store.getState().me || {}).role === 'client'); }
function pad2(n) { return String(n).padStart(2, '0'); }
function currentMonth() { const d = new Date(); return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}`; }

// Mes por defecto para subir: el MÁS NUEVO entre el mes actual y el último mes
// que ya tiene contenido. Si ya empezaste a subir septiembre, lo que sigue cae
// a septiembre solo, sin cambiarlo a mano cada vez (pedido 2026-08-26). La
// elección manual (addMonthPicked) le gana hasta cambiar de marca.
function defaultAddMonth() {
  const ultimo = items.reduce((a, it) => ((it.month || '') > a ? it.month : a), '');
  const hoy = currentMonth();
  return ultimo > hoy ? ultimo : hoy;
}

function sumaMeses(ym, n) {
  const [y, m] = String(ym).split('-').map(Number);
  const t = y * 12 + (m - 1) + n;
  return `${Math.floor(t / 12)}-${pad2((t % 12) + 1)}`;
}
function monthLabel(ym) { const [y, m] = String(ym).split('-').map(Number); return `${(MES[(m || 1) - 1] || '').toUpperCase()} ${y}`; }
// "Julio 2026" (para las píldoras de la barra de meses; el encabezado usa MAYÚSCULAS).
function monthTitle(ym) { const [y, m] = String(ym).split('-').map(Number); const n = MES[(m || 1) - 1] || ''; return `${n.charAt(0).toUpperCase()}${n.slice(1)} ${y}`; }

function activeClient() {
  const { activeClientId, clients } = ctx.store.getState();
  if (!activeClientId || activeClientId === 'todos') return null;
  return (clients || []).find((c) => c.id === activeClientId) || { id: activeClientId, name: T('Marca', 'Brand') };
}

// Prender/apagar las descargas de ESTA marca. Solo staff llega aquí; el
// servidor vuelve a comprobarlo en cada intento de descarga.
async function toggleDescargas(btn) {
  const { activeClientId, clients } = ctx.store.getState();
  if (!activeClientId || activeClientId === 'todos') return;
  const brand = (clients || []).find((c) => c.id === activeClientId);
  if (!brand) return;
  const next = descargasActivas() ? 0 : 1;
  btn.disabled = true;
  try {
    const r = await fetch(`/api/marketing/clients/${activeClientId}`, {
      method: 'PATCH', credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ downloads_enabled: next }),
    });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || T('No se pudo guardar.', 'Could not save.'));
    // Salir de la pantalla mientras viaja el PATCH deja ctx en null (unmount
    // lo limpia): sin esta guardia truena en el try Y otra vez en el catch.
    if (!ctx || !rootEl) return;
    ctx.store.set({ clients: clients.map((c) => (c.id === activeClientId ? { ...c, downloads_enabled: next } : c)) });
    ctx.toast(next
      ? `${T('El cliente ya puede descargar el contenido de', 'The client can now download content for')} ${brand.name}.`
      : `${T('Descargas desactivadas para', 'Downloads turned off for')} ${brand.name}. ${T('Solo podrá verlo.', 'They can only view it.')}`,
      { type: 'success' });
    render();   // repinta: los botones de descarga aparecen o se van
  } catch (e) {
    if (ctx) ctx.toast(e.message || T('No se pudo guardar.', 'Could not save.'), { type: 'error' });
    btn.disabled = false;
  }
}

// ¿La marca activa permite que el cliente descargue? Ante la duda, SÍ: así una
// marca vieja (sin el campo) nunca pierde algo que ya tenía.
function descargasActivas() {
  if (!ctx) return true;
  const { activeClientId, clients } = ctx.store.getState();
  const c = (clients || []).find((x) => x.id === activeClientId);
  return !c || c.downloads_enabled == null || !!c.downloads_enabled;
}

// `clients` se carga UNA vez al arrancar la app. Si Vianey apaga las descargas
// mientras la clienta tiene la PWA abierta, esa pantalla se quedaba con el
// permiso viejo por días. Al ENTRAR a Entregables se vuelve a pedir: es el
// único momento en que ese dato importa.
async function refrescarPermisos() {
  try {
    const cl = await api.get('/clients');
    if (!ctx || !Array.isArray(cl)) return;
    ctx.store.set({ clients: cl });
  } catch { /* si falla, se queda con lo que había: nadie pierde la vista */ }
}

function ensureCss() {
  const has = [...document.querySelectorAll('link[rel="stylesheet"]')]
    .some((l) => (l.getAttribute('href') || '').includes('/marketing/css/entregables.css'));
  if (has) return;
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = '/marketing/css/entregables.css?v=202612011355';
  document.head.appendChild(link);
}

// Token de carga: cada load() se queda con el suyo y SOLO escribe `items` si
// sigue siendo el último Y la marca activa no cambió mientras viajaba la
// respuesta. Sin esto había fuga ENTRE MARCAS: cambiar de cliente dispara dos
// load() a la vez (el API tarda ~0.9s por marca), y si la respuesta de la marca
// ANTERIOR llegaba después, `items` se quedaba con los entregables de la otra
// marca mientras la pantalla decía la nueva. Entonces "Descargar todos" bajaba
// los videos del cliente equivocado. Reportado por Vianey 2026-08-29.
let loadSeq = 0;

async function load() {
  const client = activeClient();
  const mySeq = ++loadSeq;
  const myClientId = client ? client.id : null;
  // ¿Sigo siendo la carga vigente y de la marca que está en pantalla?
  const vigente = () => {
    if (mySeq !== loadSeq) return false;
    const ahora = (ctx && ctx.store.getState().activeClientId) || null;
    return ahora === myClientId;
  };
  // El permiso de descarga puede haber cambiado desde que se abrió la app.
  // No se espera (no debe retrasar la lista); cuando llegue, repinta.
  if (isClient()) refrescarPermisos().then(() => { if (rootEl) render(); });
  dlAllCache.clear(); // los archivos armados de "Descargar todos" caducan al recargar la lista
  dlAllPendientes.clear();   // y la segunda tanda pendiente, si la había
  // ⚠️ fileCache está indexado por it.id, y con "Cambiar video" un MISMO id pasa a
  // tener OTROS bytes. Si no se suelta aquí, el 2º toque de "Descargar" en el
  // iPhone guardaría en el teléfono el reel VIEJO (el del eco) — y el sello ?v=
  // no lo cubre, porque es un File que ya está en la memoria del navegador.
  fileCache.clear();
  lastLoadAt = Date.now();
  if (!client) { items = []; loadErr = null; render(); return; }
  loading = true; render();
  try {
    const res = await api.get(`/deliverables?client_id=${encodeURIComponent(client.id)}`);
    // Llegó tarde o ya cambió la marca: se TIRA. Pintarla mostraría (y dejaría
    // descargar) los entregables de otro cliente.
    if (!vigente()) return;
    items = (res && res.deliverables) || [];
    loadErr = null;
  } catch (e) {
    if (!vigente()) return;
    // items se VACÍA a propósito (son de UNA marca: dejar los viejos mostraría
    // los entregables del cliente anterior al cambiar de marca). Lo que ya no
    // se hace es pintar el vacío: con loadErr, render() saca la tarjeta de
    // error con Reintentar. El toast sobraría encima de la tarjeta.
    items = [];
    loadErr = e;
  }
  if (!vigente()) return;
  loading = false;
  render();
}

// ── Acciones (staff) ─────────────────────────────────────────────────────────
// Actualiza la barra de progreso en vivo (sin re-render, para no perder fluidez).
function updateProgressUI() {
  if (!progressEls) return;
  progressEls.fill.style.width = uploadPct + '%';
  const q = (queueInfo && queueInfo.total > 1) ? `(${queueInfo.index}/${queueInfo.total}) ` : '';
  progressEls.label.textContent = progressNote
    ? `${q}${progressNote} ${uploadPct}%`
    : (uploadPct >= 100 ? `${q}${T('Procesando…', 'Processing…')}` : `${q}${T('Subiendo…', 'Uploading…')} ${uploadPct}%`);
}

// Captura un cuadro del video (en el cliente) como miniatura JPEG. Best-effort:
// si falla (p.ej. iOS al subir), devuelve null y la tarjeta usa el 1er cuadro.
function generatePoster(file) {
  return new Promise((resolve) => {
    let done = false; let url;
    const finish = (v) => { if (done) return; done = true; try { URL.revokeObjectURL(url); } catch { /* noop */ } resolve(v); };
    try {
      const v = document.createElement('video');
      url = URL.createObjectURL(file);
      v.muted = true; v.playsInline = true; v.preload = 'metadata'; v.src = url;
      v.onloadeddata = () => { const t = Math.min(0.6, (v.duration || 1) / 3); try { v.currentTime = (isFinite(t) && t > 0) ? t : 0; } catch { finish(null); } };
      v.onseeked = () => {
        try {
          const w = v.videoWidth, h = v.videoHeight;
          if (!w || !h) return finish(null);
          const scale = Math.min(1, 720 / Math.max(w, h));
          const cw = Math.round(w * scale), ch = Math.round(h * scale);
          const c = document.createElement('canvas'); c.width = cw; c.height = ch;
          c.getContext('2d').drawImage(v, 0, 0, cw, ch);
          c.toBlob((b) => finish(b), 'image/jpeg', 0.72);
        } catch { finish(null); }
      };
      v.onerror = () => finish(null);
      setTimeout(() => finish(null), 8000); // timeout de seguridad
    } catch { finish(null); }
  });
}

// ── CARRUSEL DE VIDEO ───────────────────────────────────────────────────────
// Una "tira" de video es lo mismo que una de imagen: varios slides pegados lado
// a lado, solo que se mueven. Hasta el 30-sep-2026 Entregables solo partía las
// IMÁGENES y cualquier video entraba entero como reel: una tira quedaba
// aplastada dentro de un reproductor vertical, con negro arriba y abajo.
// Vianey: "tiene que detectar si es un carrusel de video y ponerlo como
// carrusel". Se reconoce por la FORMA, con el MISMO juez que las imágenes
// (numSlidesDeTira): si el ancho da 2 o más slides, no es un reel.
export function medirVideo(file) {
  return new Promise((resolve) => {
    let listo = false; let url;
    const fin = (v) => { if (listo) return; listo = true; try { URL.revokeObjectURL(url); } catch { /* noop */ } resolve(v); };
    try {
      const v = document.createElement('video');
      url = URL.createObjectURL(file);
      v.muted = true; v.playsInline = true; v.preload = 'metadata'; v.src = url;
      v.onloadedmetadata = () => fin({ w: v.videoWidth || 0, h: v.videoHeight || 0 });
      v.onerror = () => fin(null);
      setTimeout(() => fin(null), 8000);
    } catch { fin(null); }
  });
}

// 🚨 LA FORMA NO BASTA. Un video horizontal 16:9 (1920×1080) mide EXACTAMENTE
// lo mismo que una tira de 3 slides verticales 9:16: numSlidesDeTira dice "3" en
// los dos casos. Tratar un video normal como carrusel sería peor que el bug que
// esto arregla. Así que además de la forma se MIRA el contenido: una tira de
// verdad tiene COSTURAS, cortes verticales duros donde termina un slide y
// empieza el siguiente; un video continuo no las tiene.
function costuraFuerte(cv, n) {
  const W = cv.width, H = cv.height;
  if (W < n * 8) return 0;
  const d = cv.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, W, H).data;
  // Color medio de cada columna.
  const col = new Float32Array(W * 3);
  for (let x = 0; x < W; x++) {
    let r = 0, g = 0, b = 0;
    for (let y = 0; y < H; y++) { const i = (y * W + x) * 4; r += d[i]; g += d[i + 1]; b += d[i + 2]; }
    col[x * 3] = r / H; col[x * 3 + 1] = g / H; col[x * 3 + 2] = b / H;
  }
  const salto = (x) => Math.abs(col[x * 3] - col[(x + 1) * 3])
    + Math.abs(col[x * 3 + 1] - col[(x + 1) * 3 + 1])
    + Math.abs(col[x * 3 + 2] - col[(x + 1) * 3 + 2]);
  // Vara: el salto TÍPICO entre columnas vecinas de este mismo cuadro.
  const todos = [];
  for (let x = 0; x < W - 1; x++) todos.push(salto(x));
  const orden = todos.slice().sort((a, b) => a - b);
  const mediana = orden[Math.floor(orden.length / 2)] || 0.5;
  // En cada corte se mira una ventanita de ±2 px: el corte real rara vez cae
  // en el pixel exacto (redondeos, reencodes).
  let peor = Infinity;
  for (let k = 1; k < n; k++) {
    const x0 = Math.round((W * k) / n);
    let mejor = 0;
    for (let x = Math.max(0, x0 - 2); x <= Math.min(W - 2, x0 + 2); x++) mejor = Math.max(mejor, salto(x));
    peor = Math.min(peor, mejor / Math.max(mediana, 0.5));
  }
  return peor === Infinity ? 0 : peor;
}

// Umbral 3.5: medido contra los dos casos que importan. En una tira real el
// corte salta muchísimo más que el ruido del cuadro; en un video continuo el
// "corte" imaginario es tan suave como cualquier otra columna (≈1).
const COSTURA_MIN = 3.5;
// Más ancho que 2.6:1 nadie graba: ahí no hay duda y entra solo. Entre 1.5 y
// 2.6 (donde vive el 16:9, que mide IGUAL que una tira de 3 verticales) se
// pregunta, porque equivocarse en automático es peor que un toque de más.
export const SIN_DUDA = 2.6;

export async function esTiraDeVideo(file, m) {
  if (!m || !m.w || !m.h) return 0;
  const prop = m.w / m.h;
  if (prop < 1.5) return 0;                      // ni de lejos una tira
  const n = numSlidesDeTira(m.w, m.h);
  if (n < 2) return 0;
  // Más ancho que 2.6:1 NO se mira el contenido: ningún video de verdad tiene
  // esa forma. Y hace falta que sea así: una tira real de Vianey (5400×1350,
  // proporción 4.0) tenía los 4 slides de la derecha en BLANCO en el segundo
  // 0.6 — las costuras daban 0.00 y se habría subido como reel otra vez.
  if (prop >= SIN_DUDA) return n;
  // Zona dudosa (ahí vive el 16:9): se mira el contenido, y en VARIOS cuadros,
  // porque uno solo puede caer en un fundido o en una pantalla plana. Se queda
  // con el MEJOR: basta que en algún momento se vean las costuras.
  let mejor = 0;
  for (const t of [0.25, 0.5, 0.75]) {
    // eslint-disable-next-line no-await-in-loop
    const cuadro = await cuadroDeTira(file, 200, t);
    if (!cuadro) continue;
    try {
      // eslint-disable-next-line no-await-in-loop
      const bmp = await createImageBitmap(cuadro);
      const cv = document.createElement('canvas');
      cv.width = bmp.width; cv.height = bmp.height;
      cv.getContext('2d').drawImage(bmp, 0, 0);
      mejor = Math.max(mejor, costuraFuerte(cv, n));
      if (mejor >= COSTURA_MIN) break;
    } catch { /* ese cuadro no se pudo leer: se prueba el siguiente */ }
  }
  return mejor >= COSTURA_MIN ? n : 0;
}

// La tira que ve el cliente: UN cuadro completo del video, a lo ancho entero.
// generatePoster topa el lado largo en 720 px, que en una tira de 7 slides deja
// cuadros de 100 px, ilegibles. Aquí manda el ALTO para que cada slide salga con
// ancho de sobra, y el ancho se topa en 8000 como en subirTira.
export function cuadroDeTira(file, alto = 900, punto = null) {
  return new Promise((resolve) => {
    let listo = false; let url;
    const fin = (v) => { if (listo) return; listo = true; try { URL.revokeObjectURL(url); } catch { /* noop */ } resolve(v); };
    try {
      const v = document.createElement('video');
      url = URL.createObjectURL(file);
      v.muted = true; v.playsInline = true; v.preload = 'metadata'; v.src = url;
      // Cuadro temprano pero no el 0: muchas tiras abren en negro.
      v.onloadeddata = () => {
        const dur = isFinite(v.duration) && v.duration > 0 ? v.duration : 1;
        const t = punto == null ? Math.min(0.6, dur / 3) : dur * punto;
        try { v.currentTime = (isFinite(t) && t > 0) ? Math.min(t, Math.max(0, dur - 0.05)) : 0; } catch { fin(null); }
      };
      v.onseeked = () => {
        try {
          const w = v.videoWidth, h = v.videoHeight;
          if (!w || !h) return fin(null);
          const k = Math.min(alto / h, 8000 / w, 1);
          const cv = document.createElement('canvas');
          cv.width = Math.round(w * k); cv.height = Math.round(h * k);
          cv.getContext('2d').drawImage(v, 0, 0, cv.width, cv.height);
          cv.toBlob((b) => fin(b), 'image/jpeg', 0.9);
        } catch { fin(null); }
      };
      v.onerror = () => fin(null);
      setTimeout(() => fin(null), 10000);
    } catch { fin(null); }
  });
}

// Sube UNA tira de video como carrusel: el video completo va a R2 (es el
// entregable de verdad) y la tira de cuadros va de poster, que es lo que el
// visor ya sabe partir en slides. Si algo falla se borra el alta: un carrusel
// sin tira es un cascarón que el cliente ve vacío (mismo patrón que uploadReel).
async function subirTiraDeVideo(file, m, qinfo) {
  const client = activeClient();
  if (!client) return false;
  const month = addMonth || currentMonth();
  let creado = null;
  busy = true; uploadPct = 0; queueInfo = qinfo || null; render();
  try {
    creado = await api.post('/deliverables', { client_id: client.id, month, type: 'carrusel', title: null });
    await multipartUpload(api, `/deliverables/${creado.id}/video`, file, (pp) => { uploadPct = pp; updateProgressUI(); }, { ligero: false });
    // Cuadro tardío a propósito: en una tira animada los slides de la derecha
    // aparecen después, y un cuadro del arranque dejaría la tira medio en blanco.
    const tira = (await cuadroDeTira(file, 900, 0.85)) || (await cuadroDeTira(file));
    if (!tira) throw new Error(T('No se pudo sacar la tira del video.', 'Could not extract the strip from the video.'));
    const fd = new FormData(); fd.append('poster', tira, 'tira.jpg');
    const r = await fetch(`/api/marketing/deliverables/${creado.id}/poster`, { method: 'POST', credentials: 'same-origin', body: fd });
    if (!r.ok) throw new Error(T('La tira no se pudo subir', 'The strip could not be uploaded'));
    activeMonthNav = month;
    return true;
  } catch (e) {
    if (creado && creado.id) { try { await api.del(`/deliverables/${creado.id}`); } catch { /* cascarón: se borra a mano */ } }
    toast((e && e.message) || T('No se pudo subir el carrusel de video', 'Could not upload the video carousel'), 'error');
    return false;
  } finally {
    busy = false; uploadPct = 0; queueInfo = null; render();
  }
}

// COLA de subida. Todo lo que arrastres o elijas se ENCOLA y se sube uno tras otro
// (encolar, no paralelizar, evita saturar la conexión). Si sueltas/eliges MÁS mientras
// otra subida sigue en curso, se AGREGAN a la fila en vez de ignorarse — así funciona
// igual si arrastras varios de golpe o de uno en uno.
let uploadQueue = [];   // Files pendientes de subir
let draining = false;   // hay un drenado de la cola en curso

// Se revisa TODO antes de subir un solo byte: qué no es video, qué formato no
// reproduce ningún navegador (el servidor lo rechazaría al final de la subida) y
// qué viene en HEVC/H.265 (sube bien pero se ve negro en Android/Chrome).
async function enqueueReels(fileList) {
  const all = [...(fileList || [])];
  // Las IMÁGENES son tiras de carrusel: se suben con el mismo gesto que los
  // videos (pedido 2026-08-07 "así como subo los videos, así los carruseles").
  const tiras = all.filter((f) => /^image\//i.test(f.type || ''));
  const videos = all.filter((f) => !/^image\//i.test(f.type || ''));
  if (tiras.length) await subirTirasComoCarruseles(tiras);
  if (!videos.length) return;
  const { ok, noVideo, unplayable, hevc } = await screenVideoFiles(videos);

  if (unplayable.length) toast(msgUnplayable(unplayable), 'error', 9000);
  const skipped = noVideo.length;
  if (skipped > 0) toast(T(`${skipped} no ${skipped > 1 ? 'eran' : 'era'} video y se ${skipped > 1 ? 'omitieron' : 'omitió'}.`, `${skipped} ${skipped > 1 ? 'were not videos and were skipped' : 'was not a video and was skipped'}.`), 'info', 4000);
  if (!ok.length) {
    if (!unplayable.length) toast(T('Ninguno de esos archivos es un video.', 'None of those files is a video.'), 'error');
    return;
  }
  // AVISO de HEVC: no bloquea, ella decide (Cancelar = no subir esos).
  let vids = ok;
  if (hevc.length && !(await confirmar({ title: msgHevc(hevc), accion: T('Subir de todos modos', 'Upload anyway') }))) {
    vids = ok.filter((f) => !hevc.includes(f));
    if (!vids.length) return;
  }

  // Antes de encolar como reel: ¿alguno es una TIRA? Se mide la forma de cada
  // video y los que dan 2+ slides se van por el camino de carrusel. Medir
  // cuesta un `loadedmetadata` por archivo, nada.
  const formas = await Promise.all(vids.map((f) => medirVideo(f)));
  const cuantos = await Promise.all(vids.map((f, i) => esTiraDeVideo(f, formas[i])));
  // Los dudosos se preguntan UNO POR UNO antes de subir nada.
  for (let i = 0; i < vids.length; i++) {
    const m = formas[i];
    if (cuantos[i] < 2 || !m) continue;
    if (m.w / m.h >= SIN_DUDA) continue;                    // sin duda: tira
    // eslint-disable-next-line no-await-in-loop
    const esTira = await confirmar({
      title: T(`"${vids[i].name}" parece una tira de ${cuantos[i]} slides. ¿Cómo lo subo?`,
        `"${vids[i].name}" looks like a ${cuantos[i]}-slide strip. How should I upload it?`),
      accion: T(`Como carrusel de ${cuantos[i]} slides`, `As a ${cuantos[i]}-slide carousel`),
      cancelar: T('Como un reel', 'As a single reel'),
    });
    if (!esTira) cuantos[i] = 0;
  }
  const tirasV = vids.filter((f, i) => cuantos[i] >= 2);
  const reels = vids.filter((f, i) => cuantos[i] < 2);
  if (tirasV.length) {
    // Un carrusel puede venir en dos archivos ("X" y "X (2)", misma regla que
    // las imágenes): se juntan y se cortan en sus N videos de slide.
    const grupos = grupoDePaginas(tirasV);
    toast(T(
      grupos.length === 1
        ? `${tirasV.length === 1 ? 'Ese video es una tira de carrusel' : `${tirasV.length} archivos son una sola tira de carrusel`}: se corta en sus slides y entra como carrusel de video.`
        : `${grupos.length} carruseles de video: se cortan en sus slides y entran como carruseles.`,
      grupos.length === 1
        ? `${tirasV.length === 1 ? 'That video is a carousel strip' : `${tirasV.length} files are one carousel strip`}: it gets cut into its slides and goes in as a video carousel.`
        : `${grupos.length} video carousels: cut into their slides and added as carousels.`), 'info', 7000);
    let i = 0;
    for (const grupo of grupos) {
      i += 1;
      // eslint-disable-next-line no-await-in-loop
      await subirCarruselDeVideo(grupo, { index: i, total: grupos.length });
    }
    await load();
  }
  if (!reels.length) return;

  uploadQueue.push(...reels);
  // `busy` sin `draining` = hay un CAMBIO de video en curso (puede durar minutos).
  // Antes se arrancaba el drenado igual, uploadReel salía en seco por `busy` y los
  // archivos se DESCARTABAN con un "N reels no se subieron" falso. Ahora esperan
  // en la fila y swapVideo la drena al terminar.
  if (draining || busy) { toast(`+${reels.length} ${T('en la fila', 'in the queue')}`, 'info', 2500); return; }
  drainQueue();
}

async function drainQueue() {
  if (draining || busy) return;
  draining = true;
  let processed = 0; const failedNames = [];
  try {
    while (uploadQueue.length) {
      const file = uploadQueue.shift();
      processed += 1;
      const qinfo = { index: processed, total: processed + uploadQueue.length };
      // try/catch propio: un throw NUNCA debe abandonar el resto de la fila.
      let ok = false;
      try { ok = await uploadReel(file, qinfo); } catch { ok = false; }
      // Reintento automático del archivo completo (cubre fallos transitorios). uploadReel
      // borra el registro huérfano al fallar, así que el reintento arranca limpio (sin duplicar).
      if (!ok) { try { ok = await uploadReel(file, qinfo); } catch { ok = false; } }
      if (!ok) failedNames.push(file.name);
    }
  } finally {
    draining = false; queueInfo = null;
    if (processed > 1) { try { await load(); } catch { /* recarga best-effort */ } }
    // Cambios de video que se encolaron mientras subían reels: arrancarlos.
    if (swapQueue.length && !swapDraining && !busy) drainSwaps();
    if (failedNames.length) {
      const n = failedNames.length;
      toast(T(`${n === 1 ? '1 reel no se subió' : `${n} reels no se subieron`}: ${failedNames.join(', ')}. Vuelve a soltarlos para reintentar.`, `${n === 1 ? '1 reel failed to upload' : `${n} reels failed to upload`}: ${failedNames.join(', ')}. Drop them again to retry.`), 'error', 9000);
    }
  }
}

async function uploadReel(file, qinfo) {
  const client = activeClient();
  if (!client || busy) return false;
  if (!isVideoFile(file)) { toast(T(`"${file.name}" no es un video.`, `"${file.name}" is not a video.`), 'error'); return false; }
  if (file.size > MAX_VIDEO_MB * 1024 * 1024) { toast(T(`"${file.name}" es enorme (más de 3 GB). Compártelo por link mejor.`, `"${file.name}" is huge (over 3 GB). Better share it by link.`), 'error', 6000); return false; }
  busy = true; uploadPct = 0; queueInfo = qinfo || null; render();
  let created = null;
  const month = addMonth || currentMonth();
  try {
    created = await api.post('/deliverables', {
      client_id: client.id, month, type: 'reel',
      title: file.name.replace(/\.[^.]+$/, '').slice(0, 120),
    });
    // Subir por partes en paralelo -> mantiene la conexión llena.
    await multipartUpload(api, `/deliverables/${created.id}/video`, file, (p) => { uploadPct = p; updateProgressUI(); });
    uploadPct = 100; updateProgressUI();
    // Miniatura (best-effort): capturar un cuadro del video.
    try {
      const posterBlob = await generatePoster(file);
      if (posterBlob) {
        const pf = new FormData(); pf.append('poster', posterBlob, 'poster.jpg');
        await fetch(`/api/marketing/deliverables/${created.id}/poster`, { method: 'POST', credentials: 'same-origin', body: pf });
      }
    } catch { /* sin poster: la tarjeta usa el primer cuadro del video */ }
    toast((queueInfo && queueInfo.total > 1) ? `${T('Subido', 'Uploaded')} ${queueInfo.index}/${queueInfo.total} ✓` : T('Reel subido ✓', 'Reel uploaded ✓'), 'success');
    activeMonthNav = month; // al subir, la vista te lleva al mes donde quedó el reel
    if (!qinfo || qinfo.total <= 1) await load(); // en lote, drainQueue recarga 1 sola vez al final
    return true;
  } catch (e) {
    if (created) { try { await api.del(`/deliverables/${created.id}`); } catch { /* limpia el registro huerfano */ } }
    toast(e.message || T('No se pudo subir el reel', 'Could not upload the reel'), 'error');
    return false;
  } finally {
    busy = false; uploadPct = 0; progressEls = null; render();
  }
}

// ── CAMBIAR VIDEO (solo staff) ───────────────────────────────────────────────
// El cliente pide un ajuste en los comentarios ("bajar el eco", "poner Dr.") y el
// equipo re-edita el reel. Antes la única forma de subir la corrección era BORRAR
// el entregable y crear otro — y al borrarlo se iban EN CASCADA los comentarios,
// así que se perdía el hilo de lo que se había pedido.
//
// Aquí el video se reemplaza sobre el MISMO id: la fila de mkt_deliverables no se
// toca (mismo título, mismo mes, mismo orden) y los comentarios, que cuelgan de
// ese id, siguen intactos. Se usa la MISMA subida por partes que un reel nuevo
// (lib/video-upload.js), que además NO borra el video anterior hasta que el nuevo
// está completo y verificado en el servidor.
//
// Texto del comentario automático que se publica al terminar. Firma sola: el
// backend lo guarda con el nombre y el rol de quien lo hizo.
// SIEMPRE en español, NO con T(): esto lo lee EL CLIENTE, no el equipo. Con T()
// bastaba que el equipo tuviera la app en inglés para que al cliente de Regeneris
// le llegara "All set — I just uploaded…". Misma regla que el aviso del backend
// y que los mensajes de WhatsApp: lo que ve el cliente va en su idioma, no en el
// de quien aprieta el botón.
function swapCommentBody(note, hadVideo = true) {
  // Si el reel NO tenía video (se está subiendo por primera vez a un entregable
  // que ya existía) no se le puede decir al cliente "la nueva versión con los
  // cambios que pediste": no había versión anterior.
  const base = hadVideo
    ? '✅ Listo, ya subí la nueva versión de este reel con los cambios que pediste.'
    : '✅ Listo, ya subí el video de este reel.';
  const extra = String(note || '').trim();
  return extra ? `${base}\n\n${extra}` : base;
}

// Abre el selector de archivo del entregable `it` y arranca el reemplazo.
// El <input> se limpia SIEMPRE: con 'change' si eligió archivo, con 'cancel' (y
// un respaldo al volver el foco) si cerró el selector. Antes solo se quitaba en
// 'change', así que cada cancelación dejaba un nodo pegado en el <body>.
function pickSwapFile(it) {
  let gone = false;
  const drop = () => { if (gone) return; gone = true; try { input.remove(); } catch { /* noop */ } };
  const input = el('input', {
    type: 'file', accept: 'video/*', class: 'dlv-fileinput', hidden: true,
    onchange: (e) => {
      const f = (e.target.files || [])[0];
      e.target.value = '';
      drop();
      if (f) prepararSwap(it, f);
    },
    oncancel: drop,
  });
  document.body.appendChild(input);
  input.click();
  // Respaldo para navegadores sin evento 'cancel' (Safari viejo): al volver el
  // foco a la ventana el selector ya se cerró; si no hubo archivo, se limpia.
  window.addEventListener('focus', () => { setTimeout(() => { if (!input.files || !input.files.length) drop(); }, 400); }, { once: true });
}

// Entregable → pieza del calendario. El servidor crea la pieza, la vincula y
// deja que la IA lea el video y escriba guion/copy/hashtags; si la IA falla,
// la pieza existe igual y se avisa. Tarda lo que tarde en leer el video.
async function alCalendario(it, btn) {
  const label = btn.querySelector('span');
  const original = label ? label.textContent : '';
  btn.disabled = true;
  if (label) label.textContent = it.type === 'carrusel' ? T('Leyendo los slides…', 'Reading the slides…') : T('Leyendo el video…', 'Reading the video…');
  try {
    const r = await api.post(`/deliverables/${encodeURIComponent(it.id)}/al-calendario`, {});
    const post = r && r.post;
    const abrir = post ? { label: T('Abrir', 'Open'), onAction: () => { location.hash = `#/post/${encodeURIComponent(post.id)}?cliente=${encodeURIComponent(it.client_id)}`; } } : undefined;
    if (r && r.ia && r.ia.ok) {
      ctx.toast(T('Pieza creada en el calendario con guion, copy y hashtags. Revísala y prográmala.', 'Piece created in the calendar with script, copy and hashtags. Review it and schedule it.'), { type: 'success', action: abrir });
    } else {
      const porque = r && r.ia && r.ia.error ? ` ${r.ia.error}` : '';
      ctx.toast(T('Pieza creada en el calendario, pero la IA no pudo escribir los textos.', 'Piece created in the calendar, but the AI could not write the texts.') + porque, { type: 'info', action: abrir });
    }
    try { await ctx.store.loadPosts(it.client_id); } catch { /* la vista Calendario la recarga sola */ }
    await load();
  } catch (e) {
    ctx.toast((e && e.message) || T('No se pudo crear la pieza.', 'Could not create the piece.'), { type: 'error' });
    btn.disabled = false;
    if (label) label.textContent = original;
  }
}

// Hoja para la nota opcional del aviso. Devuelve el texto (puede ser ''), o
// null si canceló/cerró — null aborta el reemplazo, '' publica solo el aviso
// automático. Mismo componente que el resto de la app (tema, movil, foco).
function askSwapNote() {
  return new Promise((resolve) => {
    let value = null; // null = cancelado mientras no se confirme
    openSheet({
      title: T('Cambiar el video', 'Replace the video'),
      mode: 'form',
      onClose: () => resolve(value),
      build(body, close) {
        const ta = el('textarea', {
          class: 'input', rows: '3', maxlength: '300',
          placeholder: T('Ej.: ya bajé el eco de la voz', 'E.g.: I lowered the echo on the voice'),
          'aria-label': T('Nota para el cliente', 'Note for the client'),
        });
        body.append(
          el('p', { class: 'help', style: 'margin-bottom:10px',
            text: T('Se le avisa al cliente que subiste una versión nueva. Los comentarios que ya dejó NO se borran.',
              'The client is notified that you uploaded a new version. The comments they already left are NOT deleted.') }),
          ta,
          el('div', { class: 'sheet-actions', style: 'display:flex;gap:8px;margin-top:14px' }, [
            el('button', {
              class: 'btn btn--primary', type: 'button', style: 'flex:1',
              text: T('Cambiar video', 'Replace video'),
              onclick: () => { value = ta.value.trim(); close({ source: 'ok' }); },
            }),
            el('button', {
              class: 'btn', type: 'button',
              text: T('Cancelar', 'Cancel'),
              onclick: () => { value = null; close({ source: 'cancel' }); },
            }),
          ]),
        );
        setTimeout(() => { try { ta.focus(); } catch { /* noop */ } }, 60);
      },
    });
  });
}

// Cola de "Cambiar video" (pedido 2026-08-26: elegir el video de VARIAS
// tarjetas sin esperar a que termine la anterior). Todo lo interactivo —
// revisión del archivo, aviso de HEVC y la nota para el cliente — se contesta
// AL ELEGIR; después la tarjeta entra a la fila y los cambios corren solos,
// uno tras otro (en serie: la subida multipart satura la conexión y dos en
// paralelo se pisan la barra de progreso).
const swapQueue = [];   // { it, file, note, hadVideo }
let swapDraining = false;

function swapEnCola(id) { return swapQueue.some((s) => s.it.id === id); }

async function prepararSwap(it, file) {
  const hadVideo = !!it.video_url;   // false = el reel se quedó sin archivo y se está reponiendo
  // MISMA revisión previa que al subir un reel nuevo (formato imposible de
  // reproducir + aviso de HEVC): se revisa ANTES de tocar el video que ya está.
  const { ok, unplayable, hevc } = await screenVideoFiles([file]);
  if (unplayable.length) { toast(msgUnplayable(unplayable), 'error', 9000); return; }
  if (!ok.length) { toast(T(`"${file.name}" no es un video.`, `"${file.name}" is not a video.`), 'error'); return; }
  if (file.size > MAX_VIDEO_MB * 1024 * 1024) {
    toast(T(`"${file.name}" es enorme (más de 3 GB). Compártelo por link mejor.`, `"${file.name}" is huge (over 3 GB). Better share it by link.`), 'error', 6000);
    return;
  }
  if (hevc.length && !(await confirmar({ title: msgHevc(hevc), accion: T('Subir de todos modos', 'Upload anyway') }))) return;

  // Nota OPCIONAL para el cliente, además del texto automático. Vacío = solo el
  // automático; Cancelar/cerrar = no se cambia nada (escape a mitad de camino).
  // Va en la hoja PROPIA de la app (misma de "Agregar mes"), no en window.prompt:
  // el dialogo nativo se ve ajeno, en movil tapa media pantalla y no respeta el
  // tema — y esta pantalla la ve el equipo desde el celular.
  const note = await askSwapNote();
  if (note === null) return; // canceló

  // Si esta MISMA tarjeta ya estaba en la fila, el archivo nuevo la reemplaza.
  const prev = swapQueue.findIndex((s) => s.it.id === it.id);
  if (prev >= 0) swapQueue.splice(prev, 1);
  swapQueue.push({ it, file, note, hadVideo });
  if (busy || draining || swapDraining) {
    toast(T(`En la fila: se cambiará al terminar la subida en curso.`, `Queued: it will be replaced when the current upload finishes.`), 'info');
    render();   // la tarjeta pinta su estado "en fila"
  }
  drainSwaps();
}

async function drainSwaps() {
  if (swapDraining || busy || draining) return;
  swapDraining = true;
  try {
    while (swapQueue.length) {
      const s = swapQueue.shift();
      // eslint-disable-next-line no-await-in-loop
      await ejecutarSwap(s);
    }
  } finally {
    swapDraining = false;
    // Los reels soltados en la zona de arrastrar mientras corrían los cambios
    // quedaron esperando: arrancarlos ahora.
    if (uploadQueue.length && !draining && !busy) drainQueue();
  }
}

async function ejecutarSwap({ it, file, note, hadVideo }) {
  swapId = it.id; busy = true; uploadPct = 0; queueInfo = null; render();
  try {
    // Mismo endpoint y mismo id -> los comentarios NO se tocan.
    await multipartUpload(api, `/deliverables/${it.id}/video`, file, (p) => { uploadPct = p; updateProgressUI(); }, { ligero: it.type === 'reel' });
    uploadPct = 100; updateProgressUI();
    // Miniatura del video NUEVO (best-effort): si no, la tarjeta se quedaría con
    // el póster del video viejo.
    try {
      const posterBlob = await generatePoster(file);
      if (posterBlob) {
        const pf = new FormData(); pf.append('poster', posterBlob, 'poster.jpg');
        await fetch(`/api/marketing/deliverables/${it.id}/poster`, { method: 'POST', credentials: 'same-origin', body: pf });
      }
    } catch { /* sin poster: la tarjeta usa el primer cuadro del video */ }
    // Comentario automático en el MISMO hilo, firmado por quien lo hizo, y aviso
    // al cliente. Si esto falla, el video YA quedó cambiado: se avisa y punto.
    try {
      await api.post(`/deliverables/${it.id}/comments`, { body: swapCommentBody(note, hadVideo), notify_client: true });
    } catch {
      toast(T('El video se cambió ✓, pero no se pudo publicar el aviso. Escríbelo a mano en los comentarios.', 'The video was replaced ✓, but the message could not be posted. Write it by hand in the comments.'), 'error', 8000);
    }
    toast(hadVideo
      ? T('Video cambiado ✓ — los comentarios siguen ahí.', 'Video replaced ✓ — the comments are still there.')
      : T('Video subido ✓ — los comentarios siguen ahí.', 'Video uploaded ✓ — the comments are still there.'), 'success', 5000);
    // Si se salió de la pantalla a media subida, load() reventaría contra ctx=null
    // y caeríamos al catch diciendo "no se pudo cambiar el video" cuando SÍ se
    // cambió (y el aviso al cliente ya salió). El cambio ya está hecho: recargar
    // la lista es solo cosmético.
    if (rootEl && ctx) { try { await load(); } catch { /* la vista ya no está */ } }
    return true;
  } catch (e) {
    // Aquí el video anterior sigue intacto salvo que el servidor avise lo
    // contrario: el mensaje del 422 ya dice cuál de los dos casos fue.
    toast(e.message || T('No se pudo cambiar el video. El anterior sigue ahí.', 'Could not replace the video. The previous one is still there.'), 'error', 9000);
    return false;
  } finally {
    // El siguiente de la fila lo arranca drainSwaps; los reels esperando en la
    // zona de arrastrar los arranca su finally cuando la fila quede vacía.
    swapId = null; busy = false; uploadPct = 0; progressEls = null; render();
  }
}

// Devuelve true SOLO si el carrusel quedó guardado: el botón limpia las
// casillas únicamente en ese caso (si falla, lo tecleado se conserva).
async function addCarrusel(link, title, tiraFile) {
  const client = activeClient();
  if (!client || busy) return false;
  let url = String(link || '').trim();
  // Con TIRA el link es opcional (pedido de Vianey 2026-08-07: el carrusel se
  // ve por sus SLIDES, no por link). Sin tira, el link sigue siendo obligatorio.
  if (!url && !tiraFile) { toast(T('Sube la tira del carrusel o pega su link.', 'Upload the strip or paste the link.'), 'error'); return false; }
  if (!url && tiraFile) {
    return await crearCarruselConTira(client, null, title, tiraFile);
  }
  // Un link real SIEMPRE lleva un punto en el dominio (canva.link, instagram.com,
  // drive.google.com…). Si NO trae protocolo NI punto, casi seguro es el título
  // escrito en la casilla equivocada (ej. "CARRUSELES") -> avisamos claro en vez de
  // guardar un enlace roto como "https://CARRUSELES".
  const hasProto = /^https?:\/\//i.test(url);
  if (!hasProto && !/[^\s]\.[^\s]/.test(url)) {
    toast(T('Eso no parece un link. Aquí va el ENLACE (ej. canva.link/…); el nombre va en la casilla "Título".', 'That doesn\'t look like a link. The LINK goes here (e.g. canva.link/…); the name goes in the "Title" box.'), 'error', 7000);
    return false;
  }
  if (!hasProto) url = 'https://' + url.replace(/^\/+/, '');
  // Validación final con el parser de URL: el dominio debe tener un punto, o no se guarda.
  try {
    const u = new URL(url);
    if (!u.hostname.includes('.')) throw 0;
    url = u.href;
  } catch {
    toast(T('Ese enlace no es válido. Revisa que sea un link completo (ej. https://canva.link/…).', 'That link is not valid. Make sure it\'s a full link (e.g. https://canva.link/…).'), 'error', 7000);
    return false;
  }
  return await crearCarruselConTira(client, url, title, tiraFile);
}

// ── Composición de tiras ─────────────────────────────────────────────────────
// Canva exporta un carrusel largo en VARIAS páginas ("DISEÑO-1.png",
// "DISEÑO-2.png") y RELLENA la última con cuadros BLANCOS. Aquí las páginas de
// un mismo diseño se unen en UNA sola tira y los blancos se descartan, para
// que el carrusel suba COMPLETO como una sola pieza (pedido 2026-08-21).
function esSlideBlanco(bmp, sx, sw) {
  // "Relleno" de Canva = página SIN CONTENIDO: blanca, de color SÓLIDO de
  // marca o con degradado suave (ADAGIO 2026-08-26 rellenaba con naranja y
  // con degradado, y el detector de "blanco puro" las dejaba pasar). Se mide
  // ENERGÍA DE BORDES en el centro: texto y fotos tienen contraste local;
  // el relleno, del color que sea, no. El muestreo ignora 10%/6% de orilla
  // (el vecino sangra unos px al cortar).
  const W = 48, H = 60;
  const cv = document.createElement('canvas');
  cv.width = W; cv.height = H;
  const c = cv.getContext('2d');
  const mx = sw * 0.10, my = bmp.height * 0.06;
  c.drawImage(bmp, sx + mx, my, sw - 2 * mx, bmp.height - 2 * my, 0, 0, W, H);
  const d = c.getImageData(0, 0, W, H).data;
  const lum = (i) => (d[i] + d[i + 1] + d[i + 2]) / 3;
  let bordes = 0, tot = 0;
  for (let y = 0; y < H - 1; y++) {
    for (let x = 0; x < W - 1; x++) {
      const i = (y * W + x) * 4;
      const dx = Math.abs(lum(i) - lum(i + 4));
      const dy = Math.abs(lum(i) - lum(i + W * 4));
      if (Math.max(dx, dy) > 14) bordes++;
      tot++;
    }
  }
  // <0.4% de pixeles con borde = no hay nada dibujado. Un slide minimalista
  // real (fondo liso + UNA palabra) supera esto de sobra.
  return (bordes / tot) < 0.004;
}

// La LÍNEA en el borde de un slide (reporte de Vianey 2026-08-26): cuando las
// páginas del export no miden exacto, el corte nominal se come unos px de la
// página vecina y queda un filo (blanco si la vecina era el relleno). Regla de
// Vianey: MINI ZOOM proporcional SOLO en los slides donde se detecte la línea
// (lo justo para sacarla del cuadro) y los demás quedan INTACTOS.
// anchoRebaba mide, en px reales, cuántas columnas pegadas a un borde difieren
// FUERTE del interior del propio slide y son planas (una línea, no foto). Un
// marco blanco DE DISEÑO no dispara: su interior también es claro y no hay
// contraste. Devuelve 0 si el borde está limpio.
function anchoRebaba(bmp, sx, sw, desdeIzq) {
  const COLS = Math.min(Math.round(sw), 2000), ROWS = 64;
  const cv = document.createElement('canvas');
  cv.width = COLS; cv.height = ROWS;
  const c = cv.getContext('2d');
  c.drawImage(bmp, sx, 0, sw, bmp.height, 0, 0, COLS, ROWS);
  const d = c.getImageData(0, 0, COLS, ROWS).data;
  const col = (k) => (desdeIzq ? k : COLS - 1 - k);
  // Medias POR CANAL (r,g,b) + desviación de luminosidad: el contraste se
  // mide en el canal que MÁS difiera, para no perdonar bandas de otro COLOR
  // con la misma luminosidad (azul sobre naranja, reporte 2026-08-26).
  const stats = (x) => {
    let r = 0, g = 0, b = 0, sum = 0, sum2 = 0;
    for (let y = 0; y < ROWS; y++) {
      const i = (y * COLS + x) * 4;
      r += d[i]; g += d[i + 1]; b += d[i + 2];
      const l = (d[i] + d[i + 1] + d[i + 2]) / 3;
      sum += l; sum2 += l * l;
    }
    const m = sum / ROWS;
    return { r: r / ROWS, g: g / ROWS, b: b / ROWS, sd: Math.sqrt(Math.max(0, sum2 / ROWS - m * m)) };
  };
  let bR = 0, bG = 0, bB = 0;
  const b0 = Math.max(3, Math.floor(COLS * 0.05)), b1 = Math.max(b0 + 3, Math.floor(COLS * 0.10));
  for (let k = b0; k < b1; k++) { const s = stats(col(k)); bR += s.r; bG += s.g; bB += s.b; }
  const nB = b1 - b0; bR /= nB; bG /= nB; bB /= nB;
  const MAX = Math.floor(COLS * 0.04);
  let w = 0;
  while (w < MAX) {
    const s = stats(col(w));
    const contraste = Math.max(Math.abs(s.r - bR), Math.abs(s.g - bG), Math.abs(s.b - bB));
    // Banda plana que contrasta fuerte con el interior — clara, oscura o de
    // OTRO COLOR (ADAGIO 2026-08-26).
    if (contraste > 50 && s.sd < 60) w++;
    else break;
  }
  // Si la banda NO termina dentro del 4%, no es una línea de corte: es parte
  // del diseño (una barra de acento, un fondo) y no se toca.
  if (w >= MAX) return 0;
  return Math.round(w * (sw / COLS));
}

// Costura de FOTO AJENA al borde: cuando el corte no cae exacto, el slide
// arrastra unos px de la foto de al lado — no es banda plana (tiene textura),
// es un CORTE vertical brusco (salto fuerte entre columnas vecinas en la
// mayoría de las filas) pegado al borde. Regla de Vianey 2026-08-26: "cada
// slide no puede ir con la info de la siguiente foto". Solo se busca en
// bordes INTERNOS del bitmap (el borde exterior no tiene vecino).
function costuraAjena(bmp, sx, sw, desdeIzq) {
  const ZONA = Math.max(8, Math.floor(sw * 0.04));
  const ROWS = 80;
  const cv = document.createElement('canvas');
  cv.width = ZONA + 1; cv.height = ROWS;
  const c = cv.getContext('2d');
  const srcX = desdeIzq ? sx : sx + sw - ZONA - 1;
  c.drawImage(bmp, srcX, 0, ZONA + 1, bmp.height, 0, 0, ZONA + 1, ROWS);
  const d = c.getImageData(0, 0, ZONA + 1, ROWS).data;
  // POR COLOR, no por luminosidad: un azul y un naranja igual de luminosos
  // eran "iguales" para la versión anterior y la banda azul pasaba de largo
  // (reporte de Vianey 2026-08-26). Se toma el salto MÁXIMO entre canales.
  const dif = (x, y) => {
    const i = (y * (ZONA + 1) + x) * 4, j = i + 4;
    return Math.max(Math.abs(d[i] - d[j]), Math.abs(d[i + 1] - d[j + 1]), Math.abs(d[i + 2] - d[j + 2]));
  };
  for (let k = 1; k < ZONA; k++) {
    const x = desdeIzq ? k : ZONA - k;
    let suma = 0, fuertes = 0;
    for (let y = 0; y < ROWS; y++) {
      const df = dif(x, y);
      suma += df; if (df > 25) fuertes++;
    }
    if (suma / ROWS > 25 && fuertes / ROWS > 0.55) return k;
  }
  return 0;
}

// Compone las páginas en tira(s). Instagram permite MÁXIMO 20 slides por
// carrusel (y numSlidesDeTira solo prueba n=1..20): si el material trae más,
// devuelve VARIAS tiras completas en vez de una incortable. Una página
// ilegible (HEIC de iPhone, archivo corrupto) se SALTA con aviso por nombre
// en vez de tirar el diseño entero o subir el archivo crudo.
// Exportadas (1-dic-2026): las usa también "Subir" del Calendario (views/subir-agencia.js),
// igual que medirVideo, esTiraDeVideo, SIN_DUDA, cuadroDeTira, preguntarPartesDudosas y
// subirSlide (el carrusel de VIDEO, que Subir corta en sus láminas como lo hacía Entregables),
// el área única que reemplaza a Entregables para subir carruseles.
export async function componerTiras(files) {
  const paginas = [];
  const malas = [];
  for (const f of files) {
    try { paginas.push(await createImageBitmap(f)); } // eslint-disable-line no-await-in-loop
    catch { malas.push(f.name || T('imagen', 'image')); }
  }
  if (malas.length) {
    toast(T(`No se pudo leer: ${malas.join(', ')}. Exporta en PNG o JPG.`,
      `Could not read: ${malas.join(', ')}. Export as PNG or JPG.`), 'error', 9000);
  }
  if (!paginas.length) return { tiras: [], original: false };
  const cortes = [];
  let blancos = 0, rebabas = 0;
  for (const p of paginas) {
    const n = numSlidesDeTira(p.width, p.height);
    const sw = p.width / n;
    for (let i = 0; i < n; i++) {
      if (esSlideBlanco(p, i * sw, sw)) { blancos++; continue; }
      let bandaI = anchoRebaba(p, i * sw, sw, true);
      let bandaD = anchoRebaba(p, i * sw, sw, false);
      // Un filete FINO (≤0.5% del ancho) es rebaba aunque salga en ambos
      // lados; bandas ANCHAS en LOS DOS lados = marco simétrico de diseño,
      // no se toca.
      const fino = sw * 0.005;
      if (bandaI > fino && bandaD > fino) { bandaI = 0; bandaD = 0; }
      // Costura de foto ajena: solo en bordes con vecino dentro del bitmap.
      // Si sale a distancia PAREJA en ambos lados es un margen de diseño
      // (foto enmarcada) y no se toca.
      let cosI = i > 0 ? costuraAjena(p, i * sw, sw, true) : 0;
      let cosD = i < n - 1 ? costuraAjena(p, i * sw, sw, false) : 0;
      if (cosI && cosD && Math.max(cosI, cosD) < 2 * Math.min(cosI, cosD)) { cosI = 0; cosD = 0; }
      const rIzq = Math.max(bandaI, cosI);
      const rDer = Math.max(bandaD, cosD);
      if (rIzq || rDer) rebabas++;
      cortes.push({ bmp: p, sx: i * sw, sw, rIzq, rDer });
    }
  }
  if (!cortes.length) return { tiras: [], original: false };  // puro blanco
  // Nada que rehacer: una sola página limpia viaja tal cual (sin recomprimir).
  if (files.length === 1 && paginas.length === 1 && !blancos && !rebabas) {
    return { tiras: [files[0]], original: true };
  }
  let outH = Math.min(...cortes.map((s) => s.bmp.height));
  // TODOS los slides salen con el MISMO ancho (mediana de los nominales): el
  // visor corta la tira en n partes iguales, y anchos desiguales moverían
  // TODAS las fronteras de ahí en adelante.
  const anchos = cortes.map((s) => s.sw * (outH / s.bmp.height)).sort((a, b) => a - b);
  let outW = Math.round(anchos[Math.floor(anchos.length / 2)]);
  // Techo de 16000px de ancho por tira (límite de canvas en Safari), por PARTE.
  const porParte = Math.min(20, cortes.length);
  if (outW * porParte > 16000) {
    const k = 16000 / (outW * porParte);
    outH = Math.floor(outH * k); outW = Math.floor(outW * k);
  }
  const tiras = [];
  for (let c0 = 0; c0 < cortes.length; c0 += 20) {
    const parte = cortes.slice(c0, c0 + 20);
    const cv = document.createElement('canvas');
    cv.width = outW * parte.length; cv.height = outH;
    const c = cv.getContext('2d');
    let x = 0;
    for (const s of parte) {
      // Recorte con detección: SOLO si hay línea en ese borde, y proporcional
      // (mismo % a lo alto, centrado) para que sea zoom y no estirón.
      let sx = Math.round(s.sx), sw = Math.round(s.sw), sy = 0, sh = s.bmp.height;
      if (s.rIzq || s.rDer) {
        const cIzq = s.rIzq ? s.rIzq + 2 : 0, cDer = s.rDer ? s.rDer + 2 : 0;
        const nsw = sw - cIzq - cDer;
        const nsh = Math.round(sh * (nsw / sw));
        sx += cIzq; sy = Math.floor((sh - nsh) / 2);
        sw = nsw; sh = nsh;
      }
      // Corte AISLADO 1:1 (rect entero, sin escalar): así el escalado final no
      // puede arrastrar por muestreo bilineal ni un pixel de la página vecina.
      const iso = document.createElement('canvas');
      iso.width = sw; iso.height = sh;
      iso.getContext('2d').drawImage(s.bmp, sx, sy, sw, sh, 0, 0, sw, sh);
      c.drawImage(iso, 0, 0, sw, sh, x, 0, outW, outH);
      x += outW;
    }
    // eslint-disable-next-line no-await-in-loop
    const blob = await new Promise((ok) => cv.toBlob(ok, 'image/jpeg', 0.92));
    if (!blob) throw new Error(T('La imagen es demasiado grande para este dispositivo.', 'The image is too large for this device.'));
    tiras.push(new File([blob], 'tira.jpg', { type: 'image/jpeg' }));
  }
  return { tiras, original: false };
}

// Compatibilidad: la PRIMERA tira (los caminos multi-carrusel usan componerTiras).
async function componerTira(files) {
  const r = await componerTiras(files);
  return r.tiras[0] || null;
}

// Páginas de un MISMO diseño: el separador debe ser guion o guion bajo pegado
// al número ("MI DISEÑO-1.png" + "MI DISEÑO-2.png" = un diseño). Con espacio
// ("CARRUSEL 1.png" y "CARRUSEL 2.png") son diseños DISTINTOS y no se mezclan.
export function grupoDePaginas(files) {
  const grupos = new Map();
  for (const f of files) {
    // NFC: "DISEÑO" escrito desde Finder (NFD) y desde Chrome (NFC) deben
    // agrupar juntos. El sufijo " (1)" del navegador se pela ANTES de leer el
    // número de página, para que "X-1 (1).png" no invente el diseño "x-1 (1)".
    const sinExt = String(f.name || '').normalize('NFC').replace(/\.[a-z0-9]+$/i, '');
    const dup = sinExt.match(/^(.+?) \((\d{1,3})\)$/);
    const cuerpo = dup ? dup[1] : sinExt;
    let base, pag;
    const m = cuerpo.match(/^(.+)[-_](\d{1,3})$/);
    if (m) { base = m[1].trim().toLowerCase(); pag = Number(m[2]); }
    else { base = cuerpo.trim().toLowerCase(); pag = dup ? Number(dup[2]) + 1 : 1; }
    if (!grupos.has(base)) grupos.set(base, []);
    grupos.get(base).push({ f, pag });
  }
  return [...grupos.values()].map((arr) => {
    // El MISMO peso dentro de un grupo = el mismo archivo bajado dos veces
    // ("X.png" + "X (1).png" idénticos): entra una sola vez, no dos slides
    // repetidos. Dos páginas DISTINTAS jamás pesan idéntico al byte.
    const pesos = new Set();
    const unicos = arr.filter((x) => {
      if (pesos.has(x.f.size)) return false;
      pesos.add(x.f.size);
      return true;
    });
    return unicos.sort((a, b) => a.pag - b.pag).map((x) => x.f);
  });
}

// Tiras soltadas en el dropzone: las páginas de un mismo diseño se unen en UN
// carrusel (sin los blancos de relleno); diseños distintos, uno cada quien.
const tiraQueue = [];   // tiras soltadas mientras otra subida corre: a la fila, no a la basura
async function subirTirasComoCarruseles(files) {
  const client = activeClient();
  if (!client) return;
  if (busy || draining) {
    tiraQueue.push(...files);
    toast(T(`+${files.length} en la fila; se subirán al terminar.`, `+${files.length} queued; they'll upload when the current one finishes.`), 'info');
    return;
  }
  for (const grupo of grupoDePaginas([...files])) {
    let res = null;
    try {
      // eslint-disable-next-line no-await-in-loop
      res = await componerTiras(grupo);
    } catch (e) {
      toast((e && e.message) || T('No se pudo leer la imagen.', 'Could not read the image.'), 'error');
      continue;
    }
    if (!res.tiras.length) { toast(T('Esa imagen venía en blanco: no se subió.', 'That image was blank: not uploaded.'), 'info'); continue; }
    if (grupo.length > 1 && res.tiras.length === 1) toast(T(`${grupo.length} páginas unidas en un solo carrusel ✓`, `${grupo.length} pages merged into one carousel ✓`), 'success');
    if (res.tiras.length > 1) toast(T(`El diseño trae más de 20 slides (tope de Instagram): se dividió en ${res.tiras.length} carruseles.`, `The design has over 20 slides (Instagram's cap): split into ${res.tiras.length} carousels.`), 'info', 9000);
    for (const t of res.tiras) {
      // eslint-disable-next-line no-await-in-loop
      await crearCarruselConTira(client, null, '', t, { yaCompuesta: true });
    }
  }
  if (tiraQueue.length) {
    const cola = tiraQueue.splice(0);
    subirTirasComoCarruseles(cola);
  }
}

// Alta del carrusel + subida de su tira como poster (la tira ES el carrusel:
// la vista y el PDF la dividen en slides).
async function crearCarruselConTira(client, url, title, tiraFile, opts = {}) {
  busy = true; render();
  const month = addMonth || currentMonth();
  let creado = null;
  try {
    let tiras = tiraFile ? [tiraFile] : [];
    if (tiraFile && !opts.yaCompuesta) {
      const res = await componerTiras([tiraFile]).catch(() => null);
      if (res && res.tiras.length) tiras = res.tiras;
    }
    const alta = () => api.post('/deliverables', {
      client_id: client.id, month, type: 'carrusel',
      link: url || null, title: (title || '').trim().slice(0, 200) || null,
    });
    creado = await alta();
    if (tiras.length && creado && creado.id) await subirTira(creado.id, tiras[0]);
    // Partes extra (diseños de más de 20 slides, tope de Instagram): cada una
    // es su propio carrusel completo.
    for (let i = 1; i < tiras.length; i++) {
      // eslint-disable-next-line no-await-in-loop
      const extra = await alta();
      // eslint-disable-next-line no-await-in-loop
      if (extra && extra.id) await subirTira(extra.id, tiras[i]);
    }
    toast(T('Carrusel agregado ✓', 'Carousel added ✓'), 'success');
    activeMonthNav = month; // al agregar, la vista te lleva a ese mes
    await load();
    return true;
  } catch (e) {
    // Sin tira no hay carrusel: si la subida de la imagen falló, el alta se
    // revierte para no dejar un cascarón vacío en la app del cliente (ni
    // duplicados al reintentar). Mismo patrón que uploadReel.
    if (creado && creado.id && tiraFile) { try { await api.del(`/deliverables/${creado.id}`); } catch { /* quedó el cascarón: se borra a mano */ } }
    toast(e.message || T('No se pudo agregar el carrusel', 'Could not add the carousel'), 'error');
    return false;
  } finally {
    busy = false; render();
  }
}

// La tira viaja como JPEG al endpoint de poster (re-encodada si viene en PNG).
async function subirTira(id, file) {
  const bmp = await createImageBitmap(file);
  // Techo de 8000px de ancho: tiras gigantes de Canva (10800px) pesan 10+ MB
  // y el slide del PDF jamás necesita más de ~1600px por cuadro.
  const K = Math.min(1, 8000 / bmp.width);
  const cv = document.createElement('canvas');
  cv.width = Math.round(bmp.width * K); cv.height = Math.round(bmp.height * K);
  cv.getContext('2d').drawImage(bmp, 0, 0, cv.width, cv.height);
  const blob = await new Promise((ok) => cv.toBlob(ok, 'image/jpeg', 0.9));
  // iPads viejos topan por ÁREA de canvas y toBlob devuelve null: mejor un
  // error claro que subir un archivo basura como tira.
  if (!blob) throw new Error(T('La imagen es demasiado grande para este dispositivo.', 'The image is too large for this device.'));
  const fd = new FormData();
  fd.append('poster', blob, 'tira.jpg');
  // fetch crudo: api.post serializa TODO a JSON y destriparía la FormData.
  const r = await fetch(`/api/marketing/deliverables/${id}/poster`, { method: 'POST', credentials: 'same-origin', body: fd });
  if (!r.ok) throw new Error(T('La tira no se pudo subir', 'The strip could not be uploaded'));
  for (const k of [...tiraCache.keys()]) if (String(k).startsWith(`${id}|`)) tiraCache.delete(k);
}

// ── Slides de la tira (client-side): dataURLs por slide, cacheados ──────────
// El n de slides se elige probando cada n (1..20) y quedándose con el que deje
// el slide más cerca de un formato real de IG; "ancho/(alto×0.8)" asumía 4:5
// exacto y rebanaba mal tiras 3:4/cuadradas. En empate gana 4:5, luego 1:1.
// (Mismo algoritmo que pdf-entregables.js — cambiarlos JUNTOS.)
const RATIOS_IG = [
  { r: 4 / 5, p: 0 }, { r: 1, p: 1 }, { r: 3 / 4, p: 2 }, { r: 9 / 16, p: 3 },
];
export function numSlidesDeTira(w, h) {
  let mejor = { d: Infinity, p: 9, n: 1 };
  for (let n = 1; n <= 20; n++) {
    const r = w / (n * h);
    if (r < 0.4) break;
    for (const c of RATIOS_IG) {
      const d = Math.abs(r - c.r);
      const casiEmpate = Math.abs(d - mejor.d) <= 0.015;
      if ((d < mejor.d && !casiEmpate) || (casiEmpate && c.p < mejor.p)) mejor = { d, p: c.p, n };
    }
  }
  return mejor.n;
}

// Pinta los cuadros de la tira dentro del visor. Vive aparte porque el carrusel
// de VIDEO alterna entre los slides congelados y el video corriendo.
function pintarSlidesDe(it, visor, titleEl) {
  slidesDeTira(it).then((slides) => {
    if (!visor.isConnected || visor.dataset.modo === 'video') return;
    clear(visor);
    slides.forEach((d, i) => visor.appendChild(el('img', {
      class: 'dlv-slides__img', src: d, alt: `Slide ${i + 1}`, loading: 'lazy',
    })));
    visor.appendChild(el('span', { class: 'dlv-slides__n', text: slides.length === 1 ? 'Post' : `${slides.length} slides` }));
    if (slides.length === 1 && titleEl && !it.title) titleEl.textContent = 'Post';
  }).catch(() => { /* sin tira legible: se queda el ícono */ });
}

// El carrusel de VIDEO corre SOLO, en bucle y sin controles (Vianey, 2026-09-30:
// "que se reproduzca automáticamente en bucle infinito, no pongas ese botón de
// reproducir"). Arranca en silencio porque el navegador no deja autoplay con
// sonido; un toque en el video prende o apaga el audio. Se pausa fuera de
// pantalla para no gastar batería con seis videos corriendo a la vez.
function observarBucle(v) {
  if (!('IntersectionObserver' in window)) { v.play().catch(() => { /* noop */ }); return; }
  if (!bucleObserver) {
    bucleObserver = new IntersectionObserver((entries) => {
      for (const e of entries) {
        if (e.isIntersecting) e.target.play().catch(() => { /* noop */ });
        else e.target.pause();
      }
    }, { threshold: 0.1 });
  }
  bucleObserver.observe(v);
}
function pintarVideoEn(it, visor) {
  visor.dataset.modo = 'video';
  clear(visor);
  const v = el('video', {
    class: 'dlv-slides__video', src: it.video_url, preload: 'auto',
    loop: true, muted: true, autoplay: true, playsinline: true,
    'aria-label': T('Carrusel en movimiento; toca para el sonido', 'Carousel playing; tap for sound'),
  });
  // Las PROPIEDADES, no solo los atributos: Chrome decide el autoplay por
  // `muted` de propiedad, y setAttribute('muted') en un <video> creado por
  // script no la mueve (el video se quedaría congelado en el primer cuadro).
  v.muted = true; v.defaultMuted = true; v.loop = true; v.playsInline = true; v.autoplay = true;
  v.disablePictureInPicture = true;
  const n = el('span', { class: 'dlv-slides__n', text: T('Video', 'Video') });
  v.addEventListener('loadedmetadata', () => {
    const k = numSlidesDeTira(v.videoWidth, v.videoHeight);
    n.textContent = k > 1 ? `${k} slides` : T('Video', 'Video');
  });
  const snd = el('span', { class: 'dlv-slides__snd', 'aria-hidden': 'true' }, [icon('mute', 13)]);
  v.addEventListener('click', () => {
    v.muted = !v.muted;
    clear(snd); snd.appendChild(icon(v.muted ? 'mute' : 'volume', 13));
    if (v.paused) v.play().catch(() => { /* noop */ });
  });
  visor.appendChild(v); visor.appendChild(n); visor.appendChild(snd);
  observarBucle(v);
}

// Carrusel de VIDEO en slides: sus N videos en fila, cada uno corriendo solo en
// bucle (mudo; un toque prende el sonido de ESE slide y calla los demás), con el
// chip "N slides" y el de sonido. Se cargan al entrar en pantalla (observarBucle
// los arranca), no todos de golpe: siete videos por tarjeta en 4G pesan.
function pintarSlidesVideoEn(it, visor) {
  visor.dataset.modo = 'video';
  clear(visor);
  const urls = it.slide_urls;
  const snd = el('span', { class: 'dlv-slides__snd', 'aria-hidden': 'true' }, [icon('mute', 13)]);
  const vids = urls.map((src, i) => {
    const v = el('video', {
      class: 'dlv-slides__video dlv-slides__video--slide', src, preload: 'metadata',
      loop: true, muted: true, playsinline: true,
      'aria-label': T(`Slide ${i + 1} de ${urls.length}; toca para el sonido`, `Slide ${i + 1} of ${urls.length}; tap for sound`),
    });
    v.muted = true; v.defaultMuted = true; v.loop = true; v.playsInline = true;
    v.disablePictureInPicture = true;
    v.addEventListener('click', () => {
      const prender = v.muted;
      for (const o of vids) o.muted = true;
      v.muted = !prender;
      clear(snd); snd.appendChild(icon(v.muted ? 'mute' : 'volume', 13));
      if (v.paused) v.play().catch(() => { /* noop */ });
    });
    return v;
  });
  for (const v of vids) { visor.appendChild(v); observarBucle(v); }
  visor.appendChild(el('span', { class: 'dlv-slides__n', text: `${urls.length} slides` }));
  visor.appendChild(snd);
}

const tiraCache = new Map();   // id|selloPoster -> Promise<string[]>
function slidesDeTira(it) {
  // La clave incluye el sello ?v= del poster: al "Cambiar tira", el cliente
  // con la app abierta ve la tira NUEVA en cuanto recarga la lista (antes la
  // promesa vieja cacheada por id le enseñaba el carrusel incorrecto).
  const key = `${it.id}|${it.poster_url || ''}`;
  if (tiraCache.has(key)) return tiraCache.get(key);
  const pr = (async () => {
    const r = await fetch(it.poster_url, { credentials: 'include' });
    if (!r.ok) throw new Error('tira');
    const bmp = await createImageBitmap(await r.blob());
    const n = numSlidesDeTira(bmp.width, bmp.height);
    const sw = bmp.width / n;
    const out = [];
    for (let i = 0; i < n; i++) {
      const cv = document.createElement('canvas');
      const outW = Math.min(720, Math.round(sw));
      cv.width = outW; cv.height = Math.round(outW * bmp.height / sw);
      // Clamp del último slide (igual que pdf-entregables.js): WebKit no dibuja
      // NADA si el rect de origen se sale de la imagen por un flotante.
      const sx = Math.min(i * sw, bmp.width - 1);
      const anchoSrc = Math.min(sw, bmp.width - sx);
      cv.getContext('2d').drawImage(bmp, sx, 0, anchoSrc, bmp.height, 0, 0, cv.width, cv.height);
      out.push(cv.toDataURL('image/jpeg', 0.88));
    }
    return out;
  })();
  pr.catch(() => tiraCache.delete(key));
  tiraCache.set(key, pr);
  return pr;
}

// Un archivo cuyos slides cambian TODOS de golpe sin dejar huecos puede ser
// otra parte del carrusel (Canva exporta las partes una tras otra) o una sola
// animación (un video panorámico que cambia de escena). Se pregunta archivo por
// archivo, con el segundo exacto y cuántos slides saldrían.
export async function preguntarPartesDudosas(paginas) {
  for (const pg of paginas) {
    const r = resumenDudoso(pg);
    if (!r) continue;
    // eslint-disable-next-line no-await-in-loop
    const sonPartes = await confirmar({
      title: T(`En "${pg.file.name}" todos los slides cambian a la vez en el segundo ${r.segundo.toFixed(1)}. ¿Son ${r.partes} partes del carrusel, una después de otra (así exporta Canva)?`,
        `In "${pg.file.name}" every slide changes at once at second ${r.segundo.toFixed(1)}. Is it ${r.partes} parts of the carousel, one after another (the way Canva exports)?`),
      accion: T(`Sí, son ${r.partes} partes (${r.slides} slides)`, `Yes, ${r.partes} parts (${r.slides} slides)`),
      cancelar: T('No, es una sola animación', 'No, it is one animation'),
    });
    if (sonPartes) aceptarCortesDudosos(pg);
  }
}

// ── Carrusel de VIDEO → sus N videos de slide ────────────────────────────────
// La tira del diseñador (los slides pegados en un video ancho, a veces en dos
// archivos "X" y "X (2)") se mide y se CORTA aquí mismo, en el navegador, con el
// mismo motor de Crear → Carrusel: un MP4 de 1080×1350 por slide (H.264 + AAC,
// 30 fps, mínimo 3 s), sin huecos y numerado de corrido. Eso es lo que se guarda
// y lo que el cliente descarga: videos listos para publicar. (Vianey, 30-sep-2026:
// "tiene que quedar perfecto".) La tira de cuadros va de poster para el PDF y la
// IA. Con `existente`, se REEMPLAZAN los slides de ese carrusel.
async function subirCarruselDeVideo(grupo, qinfo, existente = null) {
  const client = activeClient();
  if (!client) return false;
  if (!tieneWebCodecs()) {
    // Sin WebCodecs (Safari viejo) no se puede cortar aquí: se sube la tira
    // entera (camino viejo) y se avisa que desde Chrome sale en slides.
    toast(T('Este navegador no puede cortar el video en slides: se sube la tira entera. Súbelo desde Chrome para que el cliente reciba cada slide como su propio video.', 'This browser can\'t cut the video into slides: the whole strip is uploaded. Upload it from Chrome so the client gets each slide as its own video.'), 'info', 9000);
    if (existente) return false;
    let ok = true;
    for (const f of grupo) {
      // eslint-disable-next-line no-await-in-loop
      ok = (await subirTiraDeVideo(f, null, qinfo)) && ok;
    }
    return ok;
  }
  const month = existente ? existente.month : (addMonth || currentMonth());
  const paginas = [];
  let creado = null;
  busy = true; uploadPct = 0; queueInfo = qinfo || null; progressNote = T('Leyendo el video…', 'Reading the video…'); cutPreview = []; render();
  try {
    for (const f of grupo) {
      // eslint-disable-next-line no-await-in-loop
      const { video, url, dur } = await cargarVideo(f);
      const cols = numSlidesDeTira(video.videoWidth, video.videoHeight);
      video.className = 'dlv-cut__vid';
      paginas.push({ file: f, video, url, dur, cols, rows: 1, durations: [], blancos: [] });
    }
    cutPreview = paginas.map((pg) => pg.video); render();
    progressNote = T('Midiendo los slides…', 'Measuring the slides…');
    let hechas = 0;
    for (const pg of paginas) {
      // eslint-disable-next-line no-await-in-loop
      await analizarPagina(pg, () => true, (p) => { uploadPct = Math.round(((hechas + p) / paginas.length) * 100); updateProgressUI(); });
      hechas += 1;
    }
    // Canva exporta un diseño de varias partes UNA TRAS OTRA en el mismo video.
    // Si la última parte trae huecos, el motor la reconoce solo; si todos los
    // slides cambian de golpe sin dejar huecos (10 = 5 + 5, o un video
    // panorámico que cambia de escena), lo decide quien lo subió.
    await preguntarPartesDudosas(paginas);
    const reales = slidesRealesDe(paginas);
    if (!reales.length) throw new Error(T('Ese video viene en blanco: no hay slides que cortar.', 'That video is blank: there are no slides to cut.'));
    if (reales.length > MAX_SLIDES) toast(T(`El carrusel trae ${reales.length} slides y el tope de Instagram es ${MAX_SLIDES}: entran los primeros ${MAX_SLIDES}.`, `The carousel has ${reales.length} slides and Instagram's cap is ${MAX_SLIDES}: the first ${MAX_SLIDES} go in.`), 'info', 9000);
    progressNote = T('Cortando los slides…', 'Cutting the slides…'); uploadPct = 0; updateProgressUI();
    const slides = await cortarWebCodecs({ paginas, zoom: 100, sigueVivo: () => true, onProgress: (p) => { uploadPct = Math.round(p * 100); updateProgressUI(); } });
    if (!slides || !slides.length) throw new Error(T('No se pudieron cortar los slides.', 'The slides could not be cut.'));
    creado = existente || await api.post('/deliverables', { client_id: client.id, month, type: 'carrusel', title: null });
    for (let i = 0; i < slides.length; i++) {
      progressNote = T(`Subiendo slide ${i + 1} de ${slides.length}…`, `Uploading slide ${i + 1} of ${slides.length}…`);
      uploadPct = 0; updateProgressUI();
      // eslint-disable-next-line no-await-in-loop
      await subirSlide(creado.id, i + 1, slides[i].blob, (p) => { uploadPct = p; updateProgressUI(); });
    }
    progressNote = T('Guardando…', 'Saving…'); uploadPct = 100; updateProgressUI();
    await api.post(`/deliverables/${creado.id}/slides`, { count: slides.length });
    // La tira de cuadros (poster): el PDF y la IA la leen. Best-effort: los
    // slides ya son el entregable.
    try {
      const tira = await cuadroDeSlides(paginas, 0.85, 900);
      if (!tira) throw new Error('tira');
      const fd = new FormData(); fd.append('poster', tira, 'tira.jpg');
      const r = await fetch(`/api/marketing/deliverables/${creado.id}/poster`, { method: 'POST', credentials: 'same-origin', body: fd });
      if (!r.ok) throw new Error('poster');
    } catch {
      toast(T('Los videos quedaron, pero la tira de cuadros para el PDF no se pudo guardar. Usa "Cambiar tira" con una imagen si la necesitas.', 'The videos are in, but the frame strip for the PDF could not be saved. Use "Replace strip" with an image if you need it.'), 'info', 8000);
    }
    for (const k of [...tiraCache.keys()]) if (String(k).startsWith(`${creado.id}|`)) tiraCache.delete(k);
    toast(existente
      ? T(`Carrusel actualizado: ${slides.length} videos ✓`, `Carousel updated: ${slides.length} videos ✓`)
      : T(`Carrusel de video listo: ${slides.length} videos ✓`, `Video carousel ready: ${slides.length} videos ✓`), 'success');
    activeMonthNav = month;
    return true;
  } catch (e) {
    if (creado && creado.id && !existente) { try { await api.del(`/deliverables/${creado.id}`); } catch { /* cascarón: se borra a mano */ } }
    toast((e && e.message) || T('No se pudo subir el carrusel de video', 'Could not upload the video carousel'), 'error', 8000);
    return false;
  } finally {
    for (const pg of paginas) soltarPagina(pg);
    cutPreview = [];
    busy = false; uploadPct = 0; queueInfo = null; progressNote = ''; render();
  }
}

// Sube UN slide (MP4 chico) con progreso y un reintento ante un corte de red.
export function subirSlide(id, n, blob, onProgress) {
  const intento = () => new Promise((resolve, reject) => {
    const fd = new FormData(); fd.append('video', blob, `slide-${String(n).padStart(2, '0')}.mp4`);
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `/api/marketing/deliverables/${id}/slide/${n}`);
    xhr.withCredentials = true;
    xhr.upload.onprogress = (ev) => { if (ev.lengthComputable && onProgress) onProgress(Math.min(99, Math.round((ev.loaded / ev.total) * 100))); };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) { if (onProgress) onProgress(100); resolve(); return; }
      let msg = '';
      try { msg = (JSON.parse(xhr.responseText) || {}).error || ''; } catch { /* noop */ }
      const err = new Error(msg || T(`No se pudo subir el slide ${n}`, `Could not upload slide ${n}`)); err.status = xhr.status; reject(err);
    };
    xhr.onerror = () => reject(new Error(T(`Se cortó la conexión subiendo el slide ${n}`, `Connection dropped while uploading slide ${n}`)));
    xhr.send(fd);
  });
  return intento().catch((e) => { if (e && e.status >= 400 && e.status < 500) throw e; return intento(); });
}

// Descargar las FOTOS del carrusel (o el post de 1 slide) en calidad original.
// En móvil usa Compartir (Guardar en Fotos); si iOS caduca el gesto mientras se
// preparan las fotos, quedan listas y el 2º toque las comparte al instante
// (mismo patrón que los reels). En escritorio baja archivo(s) directo.
const tiraDlCache = new Map();   // id -> File[] listos para el 2º toque
async function descargarSlides(it, btn) {
  const titulo = String(it.title || 'carrusel').replace(/[\r\n]+/g, ' ').trim() || 'carrusel';
  const base = titulo.replace(/[^\wÀ-ſ .-]+/g, '').trim().replace(/\s+/g, '_') || 'carrusel';
  const mobile = isMobileSave() && !!(navigator.canShare && navigator.share);
  const bajar = (files) => files.forEach((f, i) => setTimeout(() => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(f); a.download = f.name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => { try { URL.revokeObjectURL(a.href); } catch { /* noop */ } }, 5000);
  }, i * 800));
  const cached = tiraDlCache.get(it.id);
  if (cached) {
    tiraDlCache.delete(it.id);
    const sp = btn && btn.querySelector('span'); if (sp) sp.textContent = T('Descargar', 'Download');
    if (mobile && navigator.canShare({ files: cached })) {
      try { await navigator.share({ files: cached, title: titulo }); return; } catch { /* cae a bajar */ }
    }
    bajar(cached); return;
  }
  const r = await fetch(it.poster_url, { credentials: 'include' });
  if (!r.ok) throw new Error(T('No se pudo descargar la imagen.', 'Could not download the image.'));
  const blob = await r.blob();
  const bmp = await createImageBitmap(blob);
  const n = numSlidesDeTira(bmp.width, bmp.height);
  let files;
  if (n === 1) {
    files = [new File([blob], `${base}.jpg`, { type: blob.type || 'image/jpeg' })];
  } else {
    const sw = bmp.width / n;
    files = [];
    for (let i = 0; i < n; i++) {
      const cv = document.createElement('canvas');
      cv.width = Math.round(sw); cv.height = bmp.height;
      // Mismo clamp anti-WebKit que slidesDeTira/pdf-entregables.js.
      const sx = Math.min(i * sw, bmp.width - 1);
      const anchoSrc = Math.min(sw, bmp.width - sx);
      cv.getContext('2d').drawImage(bmp, sx, 0, anchoSrc, bmp.height, 0, 0, cv.width, cv.height);
      const b = await new Promise((res) => cv.toBlob(res, 'image/jpeg', 0.92));
      if (!b) throw new Error(T('La imagen es demasiado grande para este dispositivo.', 'The image is too large for this device.'));
      files.push(new File([b], `${base}-${i + 1}.jpg`, { type: 'image/jpeg' }));
    }
  }
  if (mobile && navigator.canShare({ files })) {
    try { await navigator.share({ files, title: titulo }); return; }
    catch (e) {
      if (e && e.name === 'AbortError') return;   // canceló: no duplicar
      // iOS: el gesto caducó -> dejar listo y pedir el 2º toque
      tiraDlCache.set(it.id, files);
      const sp = btn && btn.querySelector('span');
      if (sp) sp.textContent = T('Toca de nuevo para guardar', 'Tap again to save');
      return;
    }
  }
  bajar(files);
}

// Descargar los N videos del carrusel: en el teléfono por Compartir ("Guardar N
// videos" en Fotos), con el 2º toque si iOS caduca el gesto mientras se
// preparan; en escritorio un ZIP con todos (como en Crear → Carrusel).
async function descargarSlidesVideo(it, btn) {
  const titulo = String(it.title || 'carrusel').replace(/[\r\n]+/g, ' ').trim() || 'carrusel';
  const base = titulo.replace(/[^\wÀ-ſ .-]+/g, '').trim().replace(/\s+/g, '_') || 'carrusel';
  const mobile = isMobileSave() && !!(navigator.canShare && navigator.share);
  const label = btn ? btn.querySelector('span:not(.ico)') : null;
  const setLabel = (t) => { if (label) label.textContent = t; };
  const zipear = async (files) => blobDownload(new File([await armarZip(files.map((f) => ({ blob: f, name: f.name })))], `${base}-videos.zip`, { type: 'application/zip' }));
  const cached = tiraDlCache.get(it.id);
  if (cached) {
    tiraDlCache.delete(it.id); setLabel(T('Descargar', 'Download'));
    if (mobile && navigator.canShare({ files: cached })) {
      try { await navigator.share({ files: cached, title: titulo }); return; }
      catch (e) { if (e && e.name === 'AbortError') return; }
    }
    await zipear(cached);
    return;
  }
  const urls = it.slide_urls || [];
  const files = [];
  for (let i = 0; i < urls.length; i++) {
    setLabel(`${T('Preparando…', 'Preparing…')} ${i + 1}/${urls.length}`);
    // eslint-disable-next-line no-await-in-loop
    const r = await fetch(urls[i], { credentials: 'include' });
    if (!r.ok) throw new Error(T(`No se pudo descargar el slide ${i + 1}.`, `Could not download slide ${i + 1}.`));
    // eslint-disable-next-line no-await-in-loop
    files.push(new File([await r.blob()], `${base}-${String(i + 1).padStart(2, '0')}.mp4`, { type: 'video/mp4' }));
  }
  setLabel(T('Descargar', 'Download'));
  if (mobile && navigator.canShare({ files })) {
    try { await navigator.share({ files, title: titulo }); return; }
    catch (e) {
      if (e && e.name === 'AbortError') return;   // canceló: no duplicar
      // iOS: el gesto caducó -> dejar listos y pedir el 2º toque
      tiraDlCache.set(it.id, files);
      setLabel(T('Toca de nuevo para guardar', 'Tap again to save'));
      return;
    }
  }
  await zipear(files);
}

async function removeItem(it) {
  if (busy) return;
  const what = it.type === 'reel' ? T('este reel', 'this reel') : T('este carrusel', 'this carousel');
  if (!(await confirmar({ title: T(`¿Eliminar ${what}? No se puede deshacer.`, `Delete ${what}? This cannot be undone.`) }))) return;
  busy = true; render();
  try {
    await api.del(`/deliverables/${it.id}`);
    items = items.filter((x) => x.id !== it.id);
    toast(T('Eliminado', 'Deleted'), 'info');
  } catch (e) {
    toast(e.message || T('No se pudo eliminar', 'Could not delete'), 'error');
  } finally {
    busy = false; render();
  }
}

// Descargar/guardar un reel. En MÓVIL usa el menú nativo de Compartir
// (navigator.share con archivo) -> el usuario toca "Guardar video" (iOS Fotos)
// o "Guardar en Archivos". En ESCRITORIO descarga directa por enlace.
const TYPE_EXT = { 'video/mp4': 'mp4', 'video/quicktime': 'mov', 'video/webm': 'webm', 'video/x-m4v': 'm4v', 'video/mpeg': 'mpeg', 'video/3gpp': '3gp' };
// it.id -> File ya en memoria (para 2º toque instantáneo en iOS Safari).
// SÓLO UNO a la vez: si ella prepara otro reel, el anterior se suelta — en el
// teléfono cada archivo retenido son decenas de MB y varios tumban Safari.
const fileCache = new Map();
let shareEnCurso = 0; // desde cuándo (ms) se está abriendo el menú de Compartir del 2º toque
function cacheOneFile(id, file) {
  fileCache.clear();
  dlAllCache.clear();   // "Descargar todos" guarda su propio archivo: si no se
                        // suelta, quedarían DOS videos en la RAM del teléfono
  fileCache.set(id, file);
}

// video_url YA trae el sello anti-caché (`?v=<updated_at>`), así que "download"
// tiene que ir con & cuando ya hay query — concatenar '?download=1' a secas
// generaba "…?v=123?download=1" y el servidor no veía la descarga.
function withParam(u, k, v) {
  const s = String(u || '');
  return s + (s.includes('?') ? '&' : '?') + k + '=' + v;
}

function linkDownload(it) {
  const a = document.createElement('a');
  a.href = withParam(it.video_url, 'download', '1');
  a.download = String(it.title || 'reel');
  document.body.appendChild(a); a.click(); a.remove();
}

// Descarga UN tramo (Range) como ArrayBuffer.
// Lo que tumbaba Safari NO era el paralelismo sino el video entero acumulado en
// RAM (y el mes completo en caché); eso ya se arregló convirtiendo cada tramo a
// Blob en cuanto llega y bajando de uno en uno. Así que el móvil usa el MISMO
// troceado que el escritorio: bajarlo a 4MB×2 sólo hacía la descarga ~2.7× más
// lenta en el teléfono, que es justo donde el 99% de las clientas la usa.
const DL_LANES = 3;                                                       // tramos bajando a la vez
const DL_CHUNK = 8 * 1024 * 1024;                                         // por tramo
function fetchRange(url, start, end, onLoaded) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('GET', url);
    xhr.withCredentials = true;
    xhr.responseType = 'arraybuffer';
    xhr.setRequestHeader('Range', `bytes=${start}-${end}`);
    xhr.onprogress = (e) => { if (onLoaded) onLoaded(e.loaded); };
    xhr.onload = () => {
      if (xhr.status === 206 || xhr.status === 200) { resolve({ buf: xhr.response, status: xhr.status, xhr }); return; }
      // El status TIENE que viajar en el error: si se pierde aquí, quien llama
      // no puede distinguir "se cortó la red" de "esta marca no puede
      // descargar", y el aviso al cliente se vuelve inalcanzable.
      const err = new Error(xhr.status === 403
        ? T('Las descargas están desactivadas para esta marca.', 'Downloads are turned off for this brand.')
        : T('No se pudo descargar el video.', 'Could not download the video.'));
      err.status = xhr.status;
      if (xhr.status === 403) err.bloqueado = true;
      reject(err);
    };
    xhr.onerror = () => reject(new Error(T('Se cortó la conexión al descargar.', 'The connection dropped while downloading.')));
    xhr.send();
  });
}

// Descarga el video como Blob con progreso. Baja en VARIOS TRAMOS en paralelo y los
// rearma -> más rápido que una sola descarga (que se estanca). Si el servidor no
// soporta rangos (200) o el archivo es chico, cae a una sola descarga. onProgress(pct).
async function fetchVideoBlob(it, onProgress) {
  // download=1 SIEMPRE: este es el motor de descarga de verdad (móvil y
  // "Descargar todos"). Sin el parámetro, el candado del servidor —que solo
  // mira ese flag— nunca se activaba y el interruptor era decorativo en el
  // teléfono. Marcar la intención aquí es lo que lo vuelve real.
  const url = withParam(it.video_url, 'download', '1');
  // 1) primer tramo: trae el inicio y revela tamaño total + soporte de rangos.
  // fetchRange ya marca el 403 como `bloqueado` y lo relanza: aquí solo se
  // deja pasar (el catch de quien llama es el que muestra el aviso).
  const first = await fetchRange(url, 0, DL_CHUNK - 1);
  const ctype = first.xhr.getResponseHeader('Content-Type') || 'video/mp4';
  const cr = first.xhr.getResponseHeader('Content-Range') || '';
  const m = cr.match(/\/(\d+)\s*$/);
  const total = (first.status === 206 && m) ? Number(m[1]) : 0;
  if (first.status !== 206 || !total || total <= first.buf.byteLength) {
    if (onProgress) onProgress(100);
    return new Blob([first.buf], { type: ctype }); // sin rangos o archivo chico: ya está todo
  }
  // 2) bajar el resto en paralelo (hasta DL_LANES tramos a la vez) y rearmar en orden.
  // Cada tramo se convierte a Blob EN CUANTO llega: así el navegador puede
  // mandarlo a disco y no se acumulan decenas de MB de ArrayBuffer en RAM.
  const numChunks = Math.ceil(total / DL_CHUNK);
  const buffers = new Array(numChunks); buffers[0] = new Blob([first.buf]);
  const loaded = new Array(numChunks).fill(0); loaded[0] = first.buf.byteLength;
  first.buf = null; // libera el ArrayBuffer del 1er tramo (ya está en el Blob)
  const bump = () => { if (onProgress) onProgress(Math.min(99, Math.round((loaded.reduce((a, b) => a + b, 0) / total) * 100))); };
  bump();
  let next = 1; let aborted = false;
  const worker = async () => {
    while (!aborted) {
      const i = next++;
      if (i >= numChunks) return;
      const start = i * DL_CHUNK;
      const end = Math.min(start + DL_CHUNK, total) - 1;
      let res;
      try { res = await fetchRange(url, start, end, (n) => { loaded[i] = n; bump(); }); }
      catch (e) { aborted = true; throw e; }
      buffers[i] = new Blob([res.buf]); res.buf = null; // libera el ArrayBuffer
      loaded[i] = (end - start + 1); bump();
    }
  };
  await Promise.all(Array.from({ length: Math.min(DL_LANES, numChunks - 1) }, worker));
  if (onProgress) onProgress(100);
  return new Blob(buffers, { type: ctype });
}
function fileFromBlob(it, blob) {
  const ext = TYPE_EXT[String(blob.type || '').toLowerCase()] || 'mp4';
  const fname = (String(it.title || 'reel').replace(/[^\w.-]+/g, '_').slice(0, 60) || 'reel') + '.' + ext;
  return new File([blob], fname, { type: blob.type || 'video/mp4' });
}

// ¿Es un teléfono/tablet donde "Compartir → Guardar video/Guardar en Archivos" es el
// flujo natural (iPhone/iPad/Android)? En ESCRITORIO (Mac/PC) el menú de Compartir NO
// sirve para bajar a la compu (solo ofrece AirDrop, Mail, Mensajes…), así que ahí
// descargamos el archivo DIRECTO al equipo.
function isMobileSave() {
  const ua = navigator.userAgent || '';
  const uaMobile = /iPhone|iPod|Android/i.test(ua)
    || (navigator.userAgentData && navigator.userAgentData.mobile === true);
  const touch = (navigator.maxTouchPoints || 0) > 1;
  const iPadOnMac = /Macintosh/.test(ua) && touch; // iPadOS se hace pasar por Mac
  const coarseOnly = !!(window.matchMedia
    && window.matchMedia('(pointer: coarse)').matches
    && !window.matchMedia('(pointer: fine)').matches);
  return !!(uaMobile || iPadOnMac || (coarseOnly && touch));
}

// Guardar al teléfono. iPhone Safari (iOS16+)/Android: menú nativo de Compartir
// (navigator.share con archivo -> "Guardar video" en Fotos / "Guardar en Archivos").
// iOS exige que share() salga JUSTO tras el toque; si el video es grande, la descarga
// consume ese permiso -> cacheamos el archivo y el 2º toque lo comparte al instante.
// Escritorio (sin la API): descarga directa por enlace.
async function saveVideo(it, btn) {
  // Escritorio (Mac/PC): descarga directa al equipo con el gestor del navegador (muestra
  // su propio progreso). Solo en móvil (iPhone/iPad/Android) usamos el menú de Compartir.
  if (!isMobileSave()) { linkDownload(it); return; }
  if (!(navigator.canShare && navigator.share)) { linkDownload(it); return; }
  const label = btn ? btn.querySelector('span:not(.ico)') : null; // la etiqueta, NO el <span class="ico">
  const setLabel = (t) => { if (label) label.textContent = t; };
  const resetBtn = () => { if (btn) btn.classList.remove('dlv-dl--ready'); setLabel(T('Descargar', 'Download')); };

  // Un menú de Compartir ya se está abriendo: con videos de 150-250 MB el
  // iPhone tarda 10-20 s en mostrarlo y la pantalla no cambia. Los toques de
  // más llamaban share() otra vez (InvalidStateError) y salía "no se abrió".
  // Tope de 30 s: si iOS nunca resolviera la promesa, el botón no queda muerto.
  if (shareEnCurso && Date.now() - shareEnCurso < 30000) return;

  // 2º toque (archivo ya en memoria): compartir SINCRONO -> activación fresca, no falla.
  const cached = fileCache.get(it.id);
  if (cached) {
    shareEnCurso = Date.now();
    if (btn) btn.disabled = true;
    setLabel(T('Abriendo…', 'Opening…'));
    try {
      await navigator.share({ files: [cached], title: it.title || 'Reel' });
      fileCache.delete(it.id); resetBtn();
    } catch (e) {
      if (e && e.name === 'AbortError') { setLabel(T('Toca para guardar', 'Tap to save')); return; } // canceló el menú: queda armado
      // El iPhone no abrió el menú: plan B con el archivo que ya está en
      // memoria. Safari pregunta "¿Descargar?" y lo deja en Archivos ›
      // Descargas (probado en iPhone con 144 MB, sin depender del toque).
      blobDownload(cached, 10 * 60 * 1000); // ella puede tardar en tocar "Descargar"
      fileCache.delete(it.id); resetBtn();
      toast(T('Toca «Descargar» y tu video queda en Archivos › Descargas. Desde ahí lo puedes pasar a Fotos.', 'Tap "Download" and your video goes to Files › Downloads. From there you can move it to Photos.'), 'info', 10000);
    } finally {
      shareEnCurso = 0;
      if (btn) btn.disabled = false;
    }
    return;
  }

  try {
    if (btn) btn.disabled = true;
    setLabel(`${T('Preparando…', 'Preparing…')} 0%`);
    const blob = await fetchVideoBlob(it, (pct) => setLabel(`${T('Preparando…', 'Preparing…')} ${pct}%`));
    const file = fileFromBlob(it, blob);
    if (!navigator.canShare({ files: [file] })) { linkDownload(it); return; }
    try {
      await navigator.share({ files: [file], title: it.title || 'Reel' });
    } catch (e) {
      if (e && e.name === 'AbortError') return; // canceló el menú
      // iOS: la descarga consumió el permiso del toque. Dejamos el archivo LISTO y
      // ARMAMOS un 2º toque muy claro (botón resaltado) -> ahí sí abre "Guardar en el teléfono".
      cacheOneFile(it.id, file);
      if (btn) btn.classList.add('dlv-dl--ready');
      setLabel(T('Toca para guardar', 'Tap to save'));
      toast(T('Tu video ya está listo ✓. Toca otra vez el botón resaltado para guardarlo en tu teléfono.', 'Your video is ready ✓. Tap the highlighted button again to save it to your phone.'), 'info', 8000);
      return;
    }
  } catch (e) {
    // Si el servidor lo BLOQUEÓ, decirlo: caer a linkDownload solo repetiría
    // el 403 y la clienta se quedaría sin entender por qué no pasa nada.
    if (e && e.bloqueado) {
      toast(e.message, 'info', 6000);
      if (isClient()) refrescarPermisos().then(() => { if (rootEl) render(); });
    } else {
      linkDownload(it);
    }
  } finally {
    if (btn) btn.disabled = false;
    if (label && /Preparando|Preparing/.test(label.textContent)) resetBtn();
  }
}

// Guarda un File ya descargado con el gestor del navegador (escritorio y
// fallback móvil): enlace a un blob local -> directo a Descargas.
// `vida`: cuánto vive el enlace. En iPhone, Safari primero pregunta
// "¿Descargar?" y, si el enlace ya caducó cuando ella toca, no guarda nada.
function blobDownload(file, vida = 60000) {
  const url = URL.createObjectURL(file);
  const a = document.createElement('a');
  a.href = url; a.download = file.name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => { try { URL.revokeObjectURL(url); } catch { /* noop */ } }, vida);
}

// "Descargar todos" los reels del mes activo.
//
// ESCRITORIO: baja uno por uno y cada archivo se guarda en Descargas al terminar.
//
// MÓVIL (canónico: 99% de los clientes ven en celular): DE UNO EN UNO de verdad.
// Antes se bajaban TODOS los reels del mes a la memoria del teléfono y recién
// entonces se abría el menú de Compartir — 7 reels de 80MB = medio giga en un
// iPhone y Safari se cerraba solo. Ahora sólo hay UN video en memoria a la vez:
// se baja el 1, se arma el toque para guardarlo, se guarda, se libera y sigue el 2.
async function downloadAllReels(month, reels, btn) {
  const label = btn.querySelector('span:not(.ico)');
  const setLabel = (t) => { if (label) label.textContent = t; };
  const mobile = isMobileSave() && !!(navigator.canShare && navigator.share);

  // ── MÓVIL: uno a la vez, con el 2º toque que exige iOS para guardar ──
  if (mobile) {
    const armed = dlAllCache.get(month);

    // 2º toque, TODOS JUNTOS: el navegador exige un gesto para abrir el menú de
    // compartir, pero acepta varios archivos en la MISMA llamada. Así los 5
    // reels se guardan con un solo toque en vez de cinco.
    if (armed && armed.files && armed.files.length) {
      try {
        await navigator.share({ files: armed.files, title: T('Reels del mes', 'Reels of the month') });
      } catch (e) {
        if (e && e.name === 'AbortError') return; // canceló el menú: siguen armados
        toast(T('No se abrió el menú para guardar. Toca el botón otra vez.', 'The save menu didn\'t open. Tap the button again.'), 'error', 5000);
        return;
      }
      dlAllCache.delete(month);
      // ¿Quedó una segunda tanda porque el lote pesaba demasiado?
      const resto = dlAllPendientes.get(month);
      if (resto && resto.length) {
        dlAllPendientes.delete(month);
        toast(T(`Guardados ✓ — preparando los ${resto.length} que faltan.`, `Saved ✓ — preparing the remaining ${resto.length}.`), 'info', 5000);
        await mobilePrepararTodos(month, resto, btn, setLabel);
        return;
      }
      finishMobileBatch(month, reels, btn, setLabel);
      return;
    }

    // 2º toque, UNO A UNO (teléfonos que no aceptan varios archivos juntos).
    if (armed && armed.file) {
      try {
        await navigator.share({ files: [armed.file], title: armed.file.name || 'Reel' });
      } catch (e) {
        if (e && e.name === 'AbortError') return; // canceló el menú: sigue armado
        toast(T('No se abrió el menú para guardar. Toca el botón otra vez.', 'The save menu didn\'t open. Tap the button again.'), 'error', 5000);
        return;
      }
      // Guardado: se LIBERA el archivo y se sigue con el siguiente (si queda).
      const next = armed.index + 1;
      dlAllCache.delete(month);
      if (next >= reels.length) { finishMobileBatch(month, reels, btn, setLabel); return; }
      await mobilePrepare(month, reels, next, btn, setLabel);
      return;
    }

    // 1er toque: preparar TODO el mes de una vez.
    if (dlAllBusy) return;
    await mobilePrepararTodos(month, reels, btn, setLabel);
    return;
  }

  // ── ESCRITORIO: secuencial, cada archivo directo a Descargas ──
  if (dlAllBusy) return;
  dlAllBusy = true; btn.disabled = true;
  const failed = [];
  let bloqueado = null;   // mensaje del interruptor, si el servidor lo cortó
  try {
    for (let i = 0; i < reels.length; i++) {
      const it = reels[i];
      const pos = `${i + 1}/${reels.length}`;
      setLabel(`${T('Descargando', 'Downloading')} ${pos}…`);
      try {
        const blob = await fetchVideoBlob(it, (pct) => setLabel(`${T('Descargando', 'Downloading')} ${pos} · ${pct}%`));
        blobDownload(fileFromBlob(it, blob));
        await new Promise((r) => setTimeout(r, 350));
      } catch (e) {
        // Si es el interruptor, no tiene caso seguir con los demás: se avisa
        // una vez y se corta. Antes salía "3 reels no se descargaron… intenta
        // de nuevo" y la clienta reintentaba para siempre sin saber por qué.
        if (e && e.bloqueado) { bloqueado = e.message; break; }
        failed.push(it.title || 'Reel');
      }
    }
  } finally {
    dlAllBusy = false; btn.disabled = false;
    setLabel(T('Descargar todos', 'Download all'));
  }
  if (bloqueado) {
    toast(bloqueado, 'info', 7000);
    if (isClient()) refrescarPermisos().then(() => { if (rootEl) render(); });
    return;
  }
  if (failed.length) {
    toast(T(`${failed.length === 1 ? '1 reel no se descargó' : `${failed.length} reels no se descargaron`}: ${failed.join(', ')}. Intenta de nuevo.`, `${failed.length === 1 ? '1 reel failed to download' : `${failed.length} reels failed to download`}: ${failed.join(', ')}. Try again.`), 'error', 9000);
  } else {
    toast(`${reels.length} ${T('reels descargados', 'reels downloaded')} ✓`, 'success');
  }
}

// Móvil: baja los reels DE UNO EN UNO desde `index`. Se detiene en cuanto uno
// queda listo para guardarse (el toque que exige iOS); los que este teléfono no
// puede compartir se mandan al gestor de descargas y SIGUE con el siguiente, y
// un reel que falla tampoco corta la tanda. Nunca hay más de un video en memoria.
// Cuánto se permite tener en memoria a la vez antes de partir en lotes: cinco
// reels de 4K llenan un teléfono modesto y el navegador mata la pestaña.
const TOPE_LOTE_BYTES = 380 * 1024 * 1024;

// Baja TODOS los reels del mes y los deja listos para UN solo toque.
async function mobilePrepararTodos(month, reels, btn, setLabel) {
  if (dlAllBusy) return;
  dlAllBusy = true; btn.disabled = true;
  btn.classList.remove('dlv-dl--ready');
  const listos = [];
  const fallidos = [];
  let pesados = 0;
  try {
    for (let i = 0; i < reels.length; i++) {
      const it = reels[i];
      const pos = `${i + 1}/${reels.length}`;
      try {
        setLabel(`${T('Preparando', 'Preparing')} ${pos}… 0%`);
        const blob = await fetchVideoBlob(it, (pct) => setLabel(`${T('Preparando', 'Preparing')} ${pos} · ${pct}%`));
        listos.push(fileFromBlob(it, blob));
        pesados += blob.size || 0;
        // Si el lote ya pesa demasiado, se guarda lo que hay y se sigue con el
        // resto en una segunda tanda (mejor dos toques que una pestaña muerta).
        if (pesados > TOPE_LOTE_BYTES && i < reels.length - 1) {
          dlAllPendientes.set(month, reels.slice(i + 1));
          break;
        }
      } catch (e) {
        if (e && e.bloqueado) {
          toast(e.message, 'info', 7000);
          dlAllFailed.delete(month); dlAllPendientes.delete(month);
          if (isClient()) refrescarPermisos().then(() => { if (rootEl) render(); });
          return;
        }
        fallidos.push(it.title || 'Reel');
      }
    }
    if (!listos.length) {
      toast(T('No se pudo preparar ningún reel. Intenta de nuevo.', 'Could not prepare any reel. Try again.'), 'error', 6000);
      return;
    }
    // ¿Este teléfono acepta varios archivos en un solo compartir?
    let juntos = false;
    try { juntos = navigator.canShare && navigator.canShare({ files: listos }); } catch { juntos = false; }
    if (!juntos) {
      // No los acepta juntos: se cae al camino de siempre (uno por uno), que
      // funciona en todos lados. Nadie se queda sin sus videos.
      dlAllCache.delete(month); dlAllPendientes.delete(month);
      return mobilePrepare(month, reels, 0, btn, setLabel);
    }
    fileCache.clear();
    dlAllCache.set(month, { files: listos, index: 0 });
    btn.classList.add('dlv-dl--ready');
    const n = listos.length;
    setLabel(`${T('Toca para guardar los', 'Tap to save the')} ${n}`);
    toast(T(`${n} reels listos ✓ — toca el botón resaltado y guárdalos todos de una vez.`,
            `${n} reels ready ✓ — tap the highlighted button and save them all at once.`), 'info', 8000);
    if (fallidos.length) dlAllFailed.set(month, fallidos);
  } finally {
    dlAllBusy = false; btn.disabled = false;
  }
}

async function mobilePrepare(month, reels, index, btn, setLabel) {
  if (dlAllBusy) return;
  dlAllBusy = true; btn.disabled = true;
  btn.classList.remove('dlv-dl--ready');
  try {
    let i = index;
    while (i < reels.length) {
      const it = reels[i];
      const pos = `${i + 1}/${reels.length}`;
      try {
        setLabel(`${T('Preparando', 'Preparing')} ${pos}… 0%`);
        const blob = await fetchVideoBlob(it, (pct) => setLabel(`${T('Preparando', 'Preparing')} ${pos} · ${pct}%`));
        const file = fileFromBlob(it, blob);
        let shareable = false;
        try { shareable = navigator.canShare({ files: [file] }); } catch { shareable = false; }
        if (!shareable) {
          // Este teléfono no comparte archivos: cae al gestor de descargas y
          // CONTINÚA con el resto (antes se quedaba en el primero y los demás
          // no se bajaban nunca, sin avisar).
          blobDownload(file);
          await new Promise((r) => setTimeout(r, 350));
          i++;
          continue;
        }
        fileCache.clear();   // sólo UN video en memoria a la vez (ver cacheOneFile)
        dlAllCache.set(month, { file, index: i });
        btn.classList.add('dlv-dl--ready');
        setLabel(`${T('Toca para guardar', 'Tap to save')} ${pos}`);
        toast(T(`Reel ${pos} listo ✓ — toca el botón resaltado para guardarlo en tu teléfono.`, `Reel ${pos} ready ✓ — tap the highlighted button to save it to your phone.`), 'info', 7000);
        return; // espera el toque; al guardarse sigue el siguiente
      } catch (e) {
        // El interruptor no es un fallo de este reel: es que la marca no
        // descarga. Se avisa UNA vez y se corta el lote.
        if (e && e.bloqueado) {
          toast(e.message, 'info', 7000);
          dlAllFailed.delete(month);
          if (isClient()) refrescarPermisos().then(() => { if (rootEl) render(); });
          return;
        }
        // Falló ESTE reel: se anota y se sigue con el siguiente (antes el
        // siguiente toque reempezaba en el 1 y volvía a bajar lo ya guardado).
        const list = dlAllFailed.get(month) || [];
        list.push(it.title || 'Reel');
        dlAllFailed.set(month, list);
        toast(T(`No se pudo descargar el reel ${pos}. Se sigue con el siguiente.`, `Could not download reel ${pos}. Continuing with the next one.`), 'error', 5000);
        i++;
      }
    }
    finishMobileBatch(month, reels, btn, setLabel);
  } finally {
    dlAllBusy = false; btn.disabled = false;
  }
}

// Cierre de la tanda móvil: limpia el estado y dice qué quedó guardado y qué no.
function finishMobileBatch(month, reels, btn, setLabel) {
  const failed = dlAllFailed.get(month) || [];
  dlAllCache.delete(month);
  dlAllFailed.delete(month);
  btn.classList.remove('dlv-dl--ready');
  setLabel(T('Descargar todos', 'Download all'));
  if (failed.length) {
    toast(T(
      `${failed.length === 1 ? '1 reel no se descargó' : `${failed.length} reels no se descargaron`}: ${failed.join(', ')}. Intenta de nuevo.`,
      `${failed.length === 1 ? '1 reel failed to download' : `${failed.length} reels failed to download`}: ${failed.join(', ')}. Try again.`
    ), 'error', 9000);
  } else {
    toast(`${reels.length} ${T('reels guardados', 'reels saved')} ✓`, 'success');
  }
}

// ── Render ───────────────────────────────────────────────────────────────────
function buildAddBar() {
  if (!addMonthPicked) addMonth = defaultAddMonth();
  if (!addMonth) addMonth = currentMonth();
  // Selector de mes PROPIO (pickFrom, con el tema de la app): el <input
  // type="month"> nativo salía con el calendario blanco/azul del navegador,
  // fuera del branding (reporte de Vianey 2026-08-26).
  const monthBtn = el('button', {
    class: 'dlv-month dlv-month--btn', type: 'button',
    'aria-label': T('Mes de los entregables', 'Deliverables month'), 'aria-haspopup': 'listbox',
    onclick: async () => {
      const byM = new Map();
      for (const it of items) byM.set(it.month, (byM.get(it.month) || 0) + 1);
      const hoy = currentMonth();
      const base = defaultAddMonth();
      const meses = new Set([...byM.keys(), hoy]);
      for (let i = 1; i <= 3; i++) meses.add(sumaMeses(base, i));   // meses por venir
      for (let i = 1; i <= 2; i++) meses.add(sumaMeses(hoy, -i));   // por si hay que rellenar atrás
      const options = [...meses].sort().reverse().map((m) => {
        const n = byM.get(m) || 0;
        const sub = [
          n ? `${n} ${n === 1 ? T('pieza', 'item') : T('piezas', 'items')}` : '',
          m === hoy ? T('mes actual', 'current month') : '',
        ].filter(Boolean).join(' · ');
        return { value: m, label: monthTitle(m), sub: sub || null, current: m === addMonth };
      });
      const val = await pickFrom({ title: T('Subir al mes', 'Upload to month'), options, anchor: monthBtn });
      if (val) { addMonth = val; addMonthPicked = true; render(); }
    },
  }, [
    icon('calendar', 16),
    el('span', { class: 'dlv-month__t', text: monthTitle(addMonth) }),
    icon('down', 13),
  ]);

  // Drop zone para reels
  const fileInput = el('input', {
    type: 'file', accept: 'video/*,image/*', multiple: true, class: 'dlv-fileinput', hidden: true,
    // Se copia la lista ANTES de limpiar el input: la revisión previa es async.
    onchange: (e) => { const fs = [...e.target.files]; e.target.value = ''; enqueueReels(fs); },
  });
  let dropKids;
  if (busy && swapId) {
    // Se está CAMBIANDO el video de una tarjeta: el progreso se ve AHÍ (en la
    // tarjeta), no aquí. Esta zona solo queda bloqueada para no encimar subidas.
    dropKids = [
      icon('refresh', 26),
      el('span', { class: 'dlv-drop__t', text: T('Cambiando un video…', 'Replacing a video…') }),
      el('span', { class: 'dlv-drop__s', text: T('El progreso se ve en la tarjeta del reel.', 'The progress is shown on the reel card.') }),
      swapQueue.length ? el('span', { class: 'dlv-drop__s', text: T(
        `${swapQueue.length === 1 ? 'Queda 1 cambio' : `Quedan ${swapQueue.length} cambios`} en la fila.`,
        `${swapQueue.length === 1 ? '1 replacement' : `${swapQueue.length} replacements`} still queued.`,
      ) }) : null,
    ];
  } else if (busy) {
    // Barra de progreso (refs vivos -> updateProgressUI los actualiza sin re-render).
    const fill = el('div', { class: 'dlv-prog__fill' });
    fill.style.width = uploadPct + '%';
    const label = el('span', { class: 'dlv-drop__t dlv-prog__label' });
    progressEls = { fill, label };
    updateProgressUI();
    dropKids = [
      icon('camera', 26),
      label,
      el('div', { class: 'dlv-prog' }, [fill]),
      // La tira que se está cortando, a la vista (y en el documento: el corte la reproduce).
      cutPreview.length ? el('div', { class: 'dlv-cut' }, cutPreview) : null,
      el('span', { class: 'dlv-drop__s', text: cutPreview.length
        ? T('No cierres esta pantalla: se están cortando y subiendo los slides.', 'Don\'t close this screen: the slides are being cut and uploaded.')
        : T('No cierres esta pantalla mientras sube el video.', 'Don\'t close this screen while the video uploads.') }),
    ];
  } else {
    dropKids = [
      icon('camera', 26),
      el('span', { class: 'dlv-drop__t', text: T('Arrastra un reel o la tira de un carrusel', 'Drag a reel or a carousel strip') }),
      el('span', { class: 'dlv-drop__s', text: T('Video MP4/MOV/WebM o imagen JPG/PNG (la tira se divide en slides) · videos grandes OK', 'MP4/MOV/WebM video or JPG/PNG image (the strip splits into slides) · big videos OK') }),
      fileInput,
    ];
  }
  const drop = el('button', {
    class: 'dlv-drop' + (busy ? ' is-busy' : ''), type: 'button',
    onclick: busy ? null : () => fileInput.click(),
  }, dropKids);
  drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('is-over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('is-over'));
  drop.addEventListener('drop', (e) => {
    e.preventDefault(); drop.classList.remove('is-over');
    if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) enqueueReels(e.dataTransfer.files);
  });

  // Agregar carrusel por link. Cada casilla con su etiqueta visible para que no se
  // confunda el ENLACE (lo que abre el carrusel) con el TÍTULO (solo un nombre).
  const linkInput = el('input', { class: 'dlv-input', type: 'text', inputmode: 'url', placeholder: T('Opcional si subes la tira: canva.link/…', 'Optional if you upload the strip: canva.link/…') });
  const titleInput = el('input', { class: 'dlv-input dlv-input--title', type: 'text', placeholder: T('Nombre para el cliente', 'Name for the client'), maxlength: 200 });
  // La TIRA del carrusel (la imagen larga): la vista y el PDF la dividen en
  // slides — el cliente VE el carrusel, no un link (pedido 2026-08-07).
  const tiraInput = el('input', { class: 'dlv-tirafile', type: 'file', accept: 'image/*', hidden: true });
  const tiraBtn = el('button', {
    class: 'dlv-input dlv-tirabtn', type: 'button',
    onclick: () => tiraInput.click(),
  }, [icon('camera', 15), el('span', { text: T('Elegir imagen…', 'Choose image…') })]);
  tiraInput.addEventListener('change', () => {
    const f = tiraInput.files && tiraInput.files[0];
    const span = tiraBtn.querySelector('span');
    if (span) span.textContent = f ? f.name.slice(0, 34) : T('Elegir imagen…', 'Choose image…');
  });
  const addBtn = el('button', {
    class: 'dlv-addbtn', type: 'button', disabled: busy,
    onclick: async () => {
      // Limpia las casillas SOLO si se agregó de verdad: si la validación o el
      // POST fallan, el link/título se quedan para corregir sin volver a pegar.
      const ok = await addCarrusel(linkInput.value, titleInput.value, tiraInput.files && tiraInput.files[0]);
      if (ok) {
        linkInput.value = ''; titleInput.value = ''; tiraInput.value = '';
        const span = tiraBtn.querySelector('span');
        if (span) span.textContent = T('Elegir imagen…', 'Choose image…');
      }
    },
  }, [icon('plus', 16), el('span', { text: T('Agregar carrusel', 'Add carousel') })]);

  return el('div', { class: 'dlv-addbar' }, [
    el('div', { class: 'dlv-addbar__row' }, [
      el('label', { class: 'dlv-addbar__lbl', text: T('Subir al mes:', 'Upload to month:') }),
      monthBtn,
    ]),
    drop,
    el('div', { class: 'dlv-carrusel-add' }, [
      el('div', { class: 'dlv-field' }, [
        el('label', { class: 'dlv-field__lbl', text: T('Tira del carrusel (se divide en slides)', 'Carousel strip (split into slides)') }),
        tiraBtn, tiraInput,
      ]),
      el('div', { class: 'dlv-field' }, [
        el('label', { class: 'dlv-field__lbl', text: T('Link del carrusel', 'Carousel link') }),
        linkInput,
      ]),
      el('div', { class: 'dlv-field dlv-field--title' }, [
        el('label', { class: 'dlv-field__lbl', text: T('Título (opcional)', 'Title (optional)') }),
        titleInput,
      ]),
      addBtn,
    ]),
  ]);
}

// Tiempo relativo en español. created_at viene en UTC ('YYYY-MM-DD HH:MM:SS').
function relTime(iso) {
  if (!iso) return '';
  const s = String(iso);
  const t = Date.parse(s.replace(' ', 'T') + (/[zZ]|[+-]\d\d:?\d\d$/.test(s) ? '' : 'Z'));
  if (isNaN(t)) return '';
  const sec = Math.floor((Date.now() - t) / 1000);
  if (sec < 60) return T('ahora', 'now');
  if (sec < 3600) return T(`hace ${Math.floor(sec / 60)} min`, `${Math.floor(sec / 60)} min ago`);
  if (sec < 86400) return T(`hace ${Math.floor(sec / 3600)} h`, `${Math.floor(sec / 3600)} h ago`);
  if (sec < 7 * 86400) return T(`hace ${Math.floor(sec / 86400)} d`, `${Math.floor(sec / 86400)} d ago`);
  return new Date(t).toLocaleDateString(T('es-MX', 'en-US'), { day: 'numeric', month: 'short' });
}

async function deleteComment(it, c, node) {
  if (!(await confirmar({ title: T('¿Eliminar este comentario?', 'Delete this comment?') }))) return;
  try {
    await api.del(`/deliverables/${it.id}/comments/${c.id}`);
    node.remove();
    it.comments = (it.comments || []).filter((x) => x.id !== c.id);
  } catch (e) { toast(e.message || T('No se pudo eliminar', 'Could not delete'), 'error'); }
}

function commentEl(it, c, staff) {
  // Encabezado (quién y cuándo: "Nombre · hace 2h") + texto. Los comentarios del
  // CLIENTE se distinguen con borde y etiqueta de color. Para staff, × para borrar.
  const fromClient = c.author_role === 'client';
  const when = relTime(c.created_at);
  const top = el('div', { class: 'dlv-comment__top' }, [
    el('span', { class: 'dlv-comment__who', text: c.author_name || (fromClient ? T('Cliente', 'Client') : T('Equipo IVAE', 'IVAE Team')) }),
    c.author_role ? el('span', { class: 'dlv-comment__role' + (fromClient ? ' is-client' : ''), text: fromClient ? T('Cliente', 'Client') : T('Equipo', 'Team') }) : null,
    when ? el('span', { class: 'dlv-comment__when', text: when }) : null,
    // Apple 1.2: reportar / bloquear, visible para TODOS los roles.
    el('button', {
      class: 'dlv-comment__mod', type: 'button',
      'aria-label': T('Reportar o bloquear', 'Report or block'),
      title: T('Reportar o bloquear', 'Report or block'),
      onclick: (e) => moderarComentario(e.currentTarget, {
        target_type: 'deliverable_comment',
        target_id: c.id,
        target_author_id: c.user_id || null,
        author_name: c.author_name || '',
        excerpt: c.body || '',
      }),
    }, [icon('dots', 14)]),
  ]);
  const node = el('div', { class: 'dlv-comment' + (fromClient ? ' dlv-comment--client' : '') }, [
    el('div', { class: 'dlv-comment__main' }, [
      top,
      el('p', { class: 'dlv-comment__body', text: c.body }),
    ]),
    staff ? el('button', { class: 'dlv-comment__del', type: 'button', 'aria-label': T('Eliminar comentario', 'Delete comment') }, [icon('trash', 15)]) : null,
  ]);
  if (staff) { const d = node.querySelector('.dlv-comment__del'); if (d) d.addEventListener('click', () => deleteComment(it, c, node)); }
  return node;
}

// Sección de comentarios bajo cada entregable: el CLIENTE escribe los cambios que
// pide y el EQUIPO puede responder. Ambos pueden comentar.
function buildComments(it, staff) {
  const list = el('div', { class: 'dlv-comments__list' });
  const cs = it.comments || [];
  cs.forEach((c) => list.appendChild(commentEl(it, c, staff)));

  const input = el('textarea', {
    class: 'dlv-comment-input', rows: 1, maxlength: 4000, placeholder: T('Escribe un cambio o comentario…', 'Write a change or comment…'),
    oninput: (e) => {
      // En escritorio el textarea LLENA el alto (flex); no fijamos altura inline.
      if (window.matchMedia && window.matchMedia('(min-width: 768px)').matches) return;
      e.target.style.height = 'auto'; e.target.style.height = Math.min(e.target.scrollHeight, 320) + 'px';
    },
  });
  const send = el('button', { class: 'dlv-comment-send', type: 'button', text: T('Enviar', 'Send') });
  const submit = async () => {
    const body = (input.value || '').trim();
    if (!body || send.disabled) return;
    send.disabled = true;
    try {
      const c = await api.post(`/deliverables/${it.id}/comments`, { body });
      it.comments = (it.comments || []).concat(c);
      const node = commentEl(it, c, staff);
      list.appendChild(node);
      input.value = ''; input.style.height = 'auto';
      node.scrollIntoView({ block: 'nearest' });
    } catch (e) { toast(e.message || T('No se pudo enviar', 'Could not send'), 'error'); }
    finally { send.disabled = false; }
  };
  send.addEventListener('click', submit);
  // Cmd/Ctrl+Enter envía (Enter solo hace salto de línea).
  input.addEventListener('keydown', (e) => { if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); submit(); } });

  return el('div', { class: 'dlv-comments' }, [
    list,
    el('div', { class: 'dlv-comment-form' }, [input, send]),
  ]);
}

// Etiqueta de la pieza vinculada del CALENDARIO: "REEL 3". Vianey pidió la
// numeración justo para esto — al subir el reel final saber a qué publicación
// aprobada corresponde. Sin vínculo devuelve null (no se pinta nada).
const PIECE_SHORT_DLV = {
  reel: 'REEL', post: 'POST', tiktok: 'TIKTOK', informativo: 'INFO',
  carrusel: 'CARRUSEL', experiencia: 'EXP.', pauta: 'PAUTA',
  tratamientos: 'TRAT.', historia: 'HIST.', foto: 'FOTO',
};
function pieceBadge(it) {
  const p = it && it.piece;
  if (!p || !p.num) return null;
  const short = PIECE_SHORT_DLV[p.type] || (p.type || 'PIEZA').toUpperCase();
  return el('span', {
    class: 'dlv-piece', title: p.title ? `${short} ${p.num} · ${p.title}` : `${short} ${p.num}`,
    text: `${short} ${p.num}`,
  });
}

// Vincular el entregable con su pieza del CALENDARIO. Lista los posts del mes
// del entregable, numerados con el MISMO criterio que la vista Calendario, así
// Vianey elige "REEL 3 · Promo del mes" y la etiqueta viaja con el archivo.
async function linkPiece(it) {
  const client = activeClient();
  if (!client) return;
  let posts = [];
  try {
    const res = await api.get(`/posts?client_id=${encodeURIComponent(client.id)}`);
    posts = Array.isArray(res) ? res : (res && res.posts) || [];
  } catch {
    toast(T('No se pudo cargar el calendario.', 'Could not load the calendar.'), 'error');
    return;
  }
  const mine = posts.filter((p) => String(p.publish_date || '').slice(0, 7) === it.month);
  // Numeración por tipo, igual que en Calendario.
  const byType = new Map();
  for (const p of mine) {
    if (!p.content_type) continue;
    if (!byType.has(p.content_type)) byType.set(p.content_type, []);
    byType.get(p.content_type).push(p);
  }
  const nums = new Map();
  for (const list of byType.values()) {
    list.sort((a, b) => String(a.publish_date || '').localeCompare(String(b.publish_date || ''))
      || (Number(a.position) || 0) - (Number(b.position) || 0)
      || String(a.created_at || '').localeCompare(String(b.created_at || ''))
      || String(a.id).localeCompare(String(b.id)));
    list.forEach((p, i) => nums.set(String(p.id), i + 1));
  }
  openSheet({
    title: T('¿A qué pieza del calendario corresponde?', 'Which calendar piece is this?'),
    mode: 'menu',
    build(body, close) {
      body.appendChild(el('p', { class: 'acct-intro', text: T(
        'Elige la publicación aprobada que corresponde a este entregable. La etiqueta (REEL 3) aparecerá aquí y en el calendario.',
        'Pick the approved post this deliverable belongs to.',
      ) }));
      if (!mine.length) {
        body.appendChild(el('div', { class: 'muted', text: T('No hay publicaciones en este mes.', 'No posts this month.') }));
        return;
      }
      const list = el('div', { class: 'acct-list' });
      for (const p of mine) {
        const n = nums.get(String(p.id));
        const short = PIECE_SHORT_DLV[p.content_type] || (p.content_type || '').toUpperCase();
        list.appendChild(el('button', {
          class: 'dlv-piecerow' + (it.post_id === p.id ? ' is-active' : ''), type: 'button',
          onclick: async () => {
            close({ source: 'pick' });
            try {
              await api.patch(`/deliverables/${it.id}`, { post_id: it.post_id === p.id ? '' : p.id });
              toast(it.post_id === p.id ? T('Vínculo quitado.', 'Unlinked.') : T('Vinculado.', 'Linked.'), 'success');
              await load(true);
            } catch (e) { toast(e.message || T('No se pudo vincular.', 'Could not link.'), 'error'); }
          },
        }, [
          n ? el('span', { class: 'dlv-piece', text: `${short} ${n}` }) : null,
          el('span', { class: 'dlv-piecerow__t', text: p.title || T('(sin título)', '(untitled)') }),
          el('span', { class: 'dlv-piecerow__d', text: String(p.publish_date || '').slice(8, 10) + '/' + String(p.publish_date || '').slice(5, 7) }),
        ].filter(Boolean)));
      }
      body.appendChild(list);
    },
  });
}

function buildItem(it, staff) {
  if (it.type === 'reel') {
    const card = el('div', { class: 'dlv-card dlv-card--reel' });
    if (swapId !== it.id && swapEnCola(it.id)) {
      // Cambio de video EN FILA: el archivo ya está elegido y la nota escrita;
      // corre solo cuando le toque. La tarjeta lo dice para que nadie crea que
      // el toque se perdió.
      card.appendChild(el('div', { class: 'dlv-video dlv-video--pending' }, [
        el('span', { class: 'dlv-drop__t', text: T('En fila para cambiar el video…', 'Queued to replace the video…') }),
        el('span', { class: 'dlv-drop__s', text: T('Arranca solo al terminar la subida en curso.', 'It starts on its own when the current upload finishes.') }),
      ]));
    } else if (swapId === it.id) {
      // Cambio de video EN CURSO: el progreso va aquí, sobre la tarjeta, para que
      // se vea sin subir hasta la zona de arrastrar (en móvil queda lejísimos).
      const fill = el('div', { class: 'dlv-prog__fill' });
      fill.style.width = uploadPct + '%';
      const label = el('span', { class: 'dlv-drop__t dlv-prog__label', text: uploadPct >= 100 ? T('Procesando…', 'Processing…') : `${T('Subiendo…', 'Uploading…')} ${uploadPct}%` });
      progressEls = { fill, label };
      card.appendChild(el('div', { class: 'dlv-video dlv-video--pending dlv-video--swapping' }, [
        label,
        el('div', { class: 'dlv-prog' }, [fill]),
        el('span', { class: 'dlv-drop__s', text: T('No cierres esta pantalla. Los comentarios no se tocan.', 'Don\'t close this screen. The comments are untouched.') }),
      ]));
    } else if (it.video_url) {
      // Con las descargas apagadas hay que cerrar TAMBIÉN la puerta del
      // reproductor: el menú ⋮ de Chrome trae su propio "Descargar" y dejaba
      // sin efecto el interruptor. controlsList lo quita y se bloquea el menú
      // del clic derecho. (No es infalible —para VER el video hay que
      // servirlo— pero cierra el camino fácil, que es lo que se pidió.)
      const sinDescarga = isClient() && !descargasActivas();
      const v = el('video', {
        // Para VER, la copia ligera (1080p, rápida en el celular) si ya existe;
        // "Descargar" sigue bajando el original (video_url).
        class: 'dlv-video', src: it.video_ligero_url || it.video_url, poster: it.poster_url || null,
        controls: true, playsinline: true, preload: 'none',
        controlsList: sinDescarga ? 'nodownload noplaybackrate' : null,
        oncontextmenu: sinDescarga ? ((e) => e.preventDefault()) : null,
        disablePictureInPicture: sinDescarga || null,
      });
      observeVideo(v); // carga metadatos/frame solo al acercarse (rápido en móvil)
      card.appendChild(v);
    } else {
      // Al CLIENTE se le dice "Procesando…" (aún no hay nada que ver). Al EQUIPO
      // se le dice la verdad: ese reel no tiene archivo y hay un botón para
      // ponérselo sin borrar el entregable (ni sus comentarios).
      card.appendChild(el('div', { class: 'dlv-video dlv-video--pending', text: staff
        ? T('Sin video — usa "Subir video"', 'No video — use "Upload video"')
        : T('Procesando…', 'Processing…') }));
    }
    // "Cambiar video": SOLO staff. Sube el archivo conservando el entregable (y por
    // tanto sus comentarios). El cliente nunca lo ve, y el backend además rechaza a
    // role='client' en todas las rutas de subida — el botón oculto no es la única
    // defensa.
    // OJO: se muestra TAMBIÉN cuando el reel se quedó sin video ("Procesando…" que
    // ya no avanza: se cerró la pestaña a media subida, o la subida llegó cortada).
    // Si solo apareciera con video, ese reel sería un callejón sin salida: la única
    // forma de volver a ponerle archivo sería BORRARLO, y borrar se lleva en
    // cascada los comentarios del cliente — justo lo que esta función existe para
    // evitar. Con video dice "Cambiar video"; sin video, "Subir video".
    const canSwap = staff;
    const hasVideo = !!it.video_url;
    const badge = pieceBadge(it);
    const foot = el('div', { class: 'dlv-card__foot' + (staff ? ' is-staff' : '') }, [
      el('span', { class: 'dlv-card__titlewrap' }, [
        badge,
        el('span', { class: 'dlv-card__title', text: it.title || 'Reel' }),
      ]),
      el('div', { class: 'dlv-card__actions' }, [
        staff ? el('button', {
          class: 'dlv-link', type: 'button',
          'aria-label': T('Vincular con la pieza del calendario', 'Link to calendar piece'),
          title: T('Vincular con la pieza del calendario', 'Link to calendar piece'),
          onclick: () => linkPiece(it),
        }, [icon('link', 16), el('span', { text: it.piece && it.piece.num ? T('Cambiar', 'Change') : T('Vincular', 'Link') })]) : null,
        (it.video_url && (!isClient() || descargasActivas())) ? el('button', {
          class: 'dlv-dl', type: 'button', 'aria-label': T('Descargar reel', 'Download reel'),
          onclick: (e) => saveVideo(it, e.currentTarget),
        }, [icon('down', 16), el('span', { text: T('Descargar', 'Download') })]) : null,
        canSwap ? el('button', {
          // SIN disabled por busy: elegir el video de otra tarjeta EN PLENA
          // subida es justo lo que la fila permite (pedido 2026-08-26).
          class: 'dlv-swap' + (hasVideo ? '' : ' dlv-swap--empty'), type: 'button',
          'aria-label': hasVideo
            ? T('Cambiar el video de este reel (los comentarios se quedan)', 'Replace this reel\'s video (the comments stay)')
            : T('Subir el video de este reel (los comentarios se quedan)', 'Upload this reel\'s video (the comments stay)'),
          title: hasVideo
            ? T('Sube la versión corregida sin perder los comentarios', 'Upload the fixed version without losing the comments')
            : T('Este reel no tiene video: súbelo sin borrar el entregable ni sus comentarios', 'This reel has no video: upload it without deleting the deliverable or its comments'),
          onclick: () => pickSwapFile(it),
        }, [icon('refresh', 16), el('span', { text: hasVideo ? T('Cambiar video', 'Replace video') : T('Subir video', 'Upload video') })]) : null,
        staff ? el('button', { class: 'dlv-del', type: 'button', 'aria-label': T('Eliminar', 'Delete'), disabled: busy || null, onclick: () => removeItem(it) }, [icon('trash', 16)]) : null,
      ]),
      // Sin pieza en el calendario: un toque la crea en el mes del entregable y
      // la IA lee el video y le escribe guion, copy y hashtags (pedido 2026-09-24).
      (staff && !it.post_id && hasVideo) ? el('button', {
        class: 'btn btn--primary dlv-alcal', type: 'button',
        onclick: (e) => alCalendario(it, e.currentTarget),
      }, [icon('calendar', 16), el('span', { text: T('Agregar al calendario (IA)', 'Add to calendar (AI)') })]) : null,
    ].filter(Boolean));
    // foot + comentarios en un lado: en móvil van debajo del video; en escritorio
    // (CSS ≥768px) este lado se coloca AL COSTADO del video para leer el comentario.
    card.appendChild(el('div', { class: 'dlv-card__side' }, [foot, buildComments(it, staff)]));
    return card;
  }
  // carrusel: SLIDES de la tira (si hay) o el ícono de siempre; el link queda
  // como acceso secundario. Staff puede subir/cambiar la tira aquí mismo.
  const tiraIn = el('input', { type: 'file', accept: 'image/*,video/*', multiple: true, hidden: true });
  tiraIn.addEventListener('change', async () => {
    const files = [...(tiraIn.files || [])];
    tiraIn.value = '';
    if (!files.length) return;
    // Video(s) = la tira de video (una o dos páginas): se corta en slides y
    // REEMPLAZA los videos de este carrusel. Imagen = la tira de cuadros.
    const videos = files.filter((f) => !/^image\//i.test(f.type || ''));
    if (videos.length) {
      if (busy || draining) { toast(T('Espera a que termine la subida en curso.', 'Wait for the current upload to finish.'), 'info'); return; }
      const ok = await subirCarruselDeVideo(videos, null, it);
      if (ok) await load();
      return;
    }
    const f = files[0];
    busy = true; render();
    try {
      const res = await componerTiras([f]).catch(() => null);
      if (!res || !res.tiras.length) {
        toast(T('No se pudo leer esa imagen. Exporta en PNG o JPG.', 'Could not read that image. Export as PNG or JPG.'), 'error');
        return;
      }
      if (res.tiras.length > 1) toast(T('El diseño trae más de 20 slides (tope de Instagram): entraron los primeros 20; sube el resto como otro carrusel.', 'The design has over 20 slides (Instagram’s cap): the first 20 went in; upload the rest as another carousel.'), 'info', 9000);
      await subirTira(it.id, res.tiras[0]);
      toast(T('Tira actualizada ✓', 'Strip updated ✓'), 'success'); await load();
    }
    catch (e) { toast(e.message || T('No se pudo subir la tira', 'Could not upload the strip'), 'error'); }
    finally { busy = false; render(); }
  });
  const titleEl = el('span', { class: 'dlv-card__title', text: it.title || T('Carrusel', 'Carousel') });
  const slidesVideo = Array.isArray(it.slide_urls) ? it.slide_urls : [];
  let visor = null;
  if (slidesVideo.length || it.poster_url || it.video_url) {
    visor = el('div', { class: 'dlv-slides', 'aria-label': T('Slides del carrusel', 'Carousel slides') });
    // Carrusel de VIDEO en slides: cada video corriendo en bucle. Tira de video
    // entera (carruseles viejos): el video corriendo. Imagen: la tira en cuadros.
    if (slidesVideo.length) pintarSlidesVideoEn(it, visor);
    else if (it.video_url) pintarVideoEn(it, visor);
    else pintarSlidesDe(it, visor, titleEl);
  }
  const main = el('div', { class: 'dlv-carrusel__main' + (visor ? ' dlv-carrusel__main--slides' : '') }, [
    visor || el('div', { class: 'dlv-carrusel__ico' }, [icon('grip', 30)]),
    el('span', { class: 'dlv-card__titlewrap' }, [
      pieceBadge(it),
      titleEl,
    ]),
    el('div', { class: 'dlv-card__actions' }, [
      it.link ? el('a', {
        class: 'dlv-carrusel-btn', href: it.link, target: '_blank', rel: 'noopener noreferrer',
      }, [icon('eye', 16), el('span', { text: T('Ver carrusel', 'View carousel') })]) : null,
      ((staff || descargasActivas()) && (slidesVideo.length || it.poster_url || it.video_url)) ? el('button', {
        class: 'dlv-carrusel-btn', type: 'button',
        onclick: async (e) => {
          const b = e.currentTarget; b.disabled = true;
          try {
            // Carrusel de VIDEO: los N videos listos para publicar (o la tira
            // entera en los carruseles viejos). Imagen: los cuadros.
            if (slidesVideo.length) await descargarSlidesVideo(it, b);
            else if (it.video_url) await saveVideo(it, b);
            else await descargarSlides(it, b);
          } catch (err) { toast((err && err.message) || T('No se pudo descargar.', 'Could not download.'), 'error'); }
          finally { b.disabled = false; }
        },
      }, [icon('download', 16), el('span', { text: T('Descargar', 'Download') })]) : null,
      staff ? el('button', {
        class: 'dlv-carrusel-btn', type: 'button', disabled: busy || null,
        onclick: () => tiraIn.click(),
      }, [icon('camera', 15), el('span', { text: slidesVideo.length ? T('Cambiar videos', 'Replace videos') : it.poster_url ? T('Cambiar tira', 'Replace strip') : T('Subir tira', 'Upload strip') })]) : null,
      // Vincular con la pieza del calendario, igual que los reels (pedido
      // 2026-08-26): la etiqueta CARRUSEL N aparece en la tarjeta y el PDF.
      staff ? el('button', {
        class: 'dlv-link', type: 'button',
        'aria-label': T('Vincular con la pieza del calendario', 'Link to calendar piece'),
        title: T('Vincular con la pieza del calendario', 'Link to calendar piece'),
        onclick: () => linkPiece(it),
      }, [icon('link', 16), el('span', { text: it.piece && it.piece.num ? T('Cambiar', 'Change') : T('Vincular', 'Link') })]) : null,
      staff ? el('button', { class: 'dlv-del', type: 'button', 'aria-label': T('Eliminar', 'Delete'), onclick: () => removeItem(it) }, [icon('trash', 16)]) : null,
      tiraIn,
    ]),
    // Carrusel sin pieza: la IA lee la TIRA (todos los slides) y escribe el
    // guion slide por slide, el copy y los hashtags (mismo flujo que el reel).
    (staff && !it.post_id && (it.poster_url || it.video_url || slidesVideo.length)) ? el('button', {
      class: 'btn btn--primary dlv-alcal', type: 'button',
      onclick: (e) => alCalendario(it, e.currentTarget),
    }, [icon('calendar', 16), el('span', { text: T('Agregar al calendario (IA)', 'Add to calendar (AI)') })]) : null,
  ].filter(Boolean));
  return el('div', { class: 'dlv-card dlv-card--carrusel' }, [
    main,
    el('div', { class: 'dlv-card__side' }, [buildComments(it, staff)]),
  ]);
}

function render() {
  if (!rootEl) return;
  clear(rootEl);
  const staff = !isClient();
  // Descargas apagadas por marca (lo decide Vianey en Ajustes de la marca).
  // Solo afecta al CLIENTE: el equipo siempre puede bajar su propio material.
  // El botón se esconde por cortesía; el candado de verdad está en el servidor.
  const puedeDescargar = staff || descargasActivas();
  const client = activeClient();

  if (!client) {
    rootEl.appendChild(el('div', { class: 'dlv-empty' }, [
      el('div', { class: 'dlv-empty__ico' }, [icon('briefcase', 26)]),
      el('h3', { text: T('Elige una marca', 'Choose a brand') }),
      el('p', { text: T('Selecciona un cliente arriba para ver o subir sus entregables.', 'Select a client above to view or upload their deliverables.') }),
    ]));
    return;
  }

  const dlOn = descargasActivas();
  rootEl.appendChild(el('div', { class: 'dlv-head' }, [
    el('h1', { class: 'dlv-h1', text: T('Entregables', 'Deliverables') }),
    // Interruptor de descargas de la marca (solo el equipo lo ve).
    staff ? el('button', {
      class: 'dlv-dltoggle' + (dlOn ? '' : ' is-off'), type: 'button',
      title: dlOn
        ? T('El cliente puede descargar los reels. Toca para desactivarlo.', 'The client can download reels. Tap to turn off.')
        : T('El cliente solo puede VER los reels. Toca para permitir descargas.', 'The client can only VIEW reels. Tap to allow downloads.'),
      'aria-pressed': dlOn ? 'true' : 'false',
      onclick: (e) => toggleDescargas(e.currentTarget),
    }, [
      icon(dlOn ? 'down' : 'close', 15),
      el('span', { text: `${T('Descargas del cliente:', 'Client downloads:')} ${dlOn ? T('Activadas', 'On') : T('Desactivadas', 'Off')}` }),
    ]) : null,
    el('p', { class: 'dlv-sub', text: staff
      ? (descargasActivas()
          ? T('Sube los reels finales y agrega los carruseles. El cliente los verá y podrá descargarlos.', 'Upload the final reels and add the carousels. The client will see them and can download them.')
          : T('Sube los reels finales y agrega los carruseles. La descarga está DESACTIVADA para esta marca: el cliente solo puede verlos.', 'Upload the final reels and carousels. Downloads are OFF for this brand: the client can only view them.'))
      : (puedeDescargar
          ? T('Aquí está tu contenido final, listo para ver y descargar.', 'Here\'s your final content, ready to view and download.')
          : T('Aquí está tu contenido final, listo para ver.', 'Here\'s your final content, ready to view.')) }),
  ]));

  // Acceso rápido a "descargar todos" ARRIBA: el formulario de subida ocupa
  // toda la primera pantalla y dejaba el botón del mes fuera de vista.
  // (Se pinta después de cargar, cuando ya se sabe cuántos reels hay.)
  const atajoDl = el('div', { class: 'dlv-atajo' });
  rootEl.appendChild(atajoDl);
  if (staff) rootEl.appendChild(buildAddBar());

  if (loading) {
    rootEl.appendChild(el('div', { class: 'dlv-loading' }, [el('span', { class: 'spinner', 'aria-hidden': 'true' }), el('span', { class: 'muted', text: T('Cargando entregables…', 'Loading deliverables…') })]));
    return;
  }

  // OJO: el error va ANTES del vacío. Si falló la carga NO se dice "todavía no
  // hay contenido" (eso hacía que un bache de señal se leyera como "mi agencia
  // no me subió nada"); se dice que no se pudo cargar y se ofrece Reintentar.
  if (loadErr) {
    // Red vs servidor: api.js solo pone err.status cuando HUBO respuesta.
    // Sin esto, un 500 le decía "revisa tu internet" a alguien con internet
    // perfecto y lo mandaba a pelearse con su wifi.
    const esRed = loadErr.status === undefined || navigator.onLine === false;
    rootEl.appendChild(errorCard({
      title: T('No se pudo cargar tu contenido', "Couldn't load your content"),
      message: esRed
        ? T('Revisa tu conexión e intenta de nuevo. Tus entregables siguen ahí.',
            'Check your connection and try again. Your deliverables are still there.')
        : T('El servidor no está respondiendo. Inténtalo en un momento; tus entregables siguen ahí.',
            'The server is not responding. Try again in a moment; your deliverables are still there.'),
      onRetry: () => load(),
    }));
    return;
  }

  if (!items.length) {
    rootEl.appendChild(el('div', { class: 'dlv-empty' }, [
      el('div', { class: 'dlv-empty__ico' }, [icon('camera', 26)]),
      el('h3', { text: staff ? T('Aún no hay entregables', 'No deliverables yet') : T('Todavía no hay contenido', 'No content yet') }),
      el('p', { text: staff ? T('Arrastra un reel o agrega un carrusel arriba para empezar.', 'Drag a reel or add a carousel above to get started.') : T('En cuanto el equipo suba tu contenido, aparecerá aquí.', 'As soon as the team uploads your content, it will show up here.') }),
    ]));
    return;
  }

  // Agrupar por mes (desc) y NAVEGAR por píldoras: el área muestra SOLO el mes
  // activo (nada de apilar todos los meses). Default = el más reciente con contenido.
  const byMonth = new Map();
  for (const it of items) { if (!byMonth.has(it.month)) byMonth.set(it.month, []); byMonth.get(it.month).push(it); }
  const months = [...byMonth.keys()].sort().reverse();
  if (!months.includes(activeMonthNav)) activeMonthNav = months[0];
  if (months.length > 1) rootEl.appendChild(buildMonthBar(months, byMonth));

  const m = activeMonthNav;
  // Orden del CALENDARIO (Vianey, 1-oct-2026: "que no sea carrusel con
  // carrusel"): lo vinculado a una pieza va en la fecha de esa pieza, así
  // reels y carruseles se intercalan igual que en el feed. Lo que aún no
  // tiene pieza va al final, por nombre con orden natural (2 < 11 < 12), sin
  // importar cuándo se subió (re-subir el 11 no lo manda al final).
  const porNombre = (a, b) => String(a.title || '').localeCompare(String(b.title || ''), 'es', { numeric: true, sensitivity: 'base' });
  const fechaPieza = (it) => (it.piece && it.piece.date) || '';
  const list = byMonth.get(m).sort((a, b) => {
    const fa = fechaPieza(a), fb = fechaPieza(b);
    if (fa && fb && fa !== fb) return fa < fb ? -1 : 1;
    if (fa && !fb) return -1;
    if (!fa && fb) return 1;
    return porNombre(a, b);
  });
  const reels = list.filter((it) => it.type === 'reel' && it.video_url);
  // El atajo de arriba: mismo botón, para no tener que bajar a buscarlo.
  if (reels.length >= 2 && (!isClient() || descargasActivas())) {
    clear(atajoDl);
    atajoDl.appendChild(buildDownloadAllBtn(m, reels));
  }
  resetVideoObserver(); // limpia observaciones del mes anterior antes de re-observar
  const sec = el('section', { class: 'dlv-month-sec' }, [
    el('h2', { class: 'dlv-month-h' }, [
      el('span', { class: 'dlv-month-h__t', text: monthLabel(m) }),
      el('span', { class: 'dlv-month-h__n', text: String(list.length) }),
      (reels.length >= 2 && (!isClient() || descargasActivas())) ? buildDownloadAllBtn(m, reels) : null,
      // PDF editorial del mes (pedido de Vianey 2026-08-06): para clientas
      // que no le entienden a la tecnología — portada, una página por video
      // con su cuadro, carruseles con QR y cierre con el WhatsApp de IVAE.
      (!isClient() && list.length) ? buildPdfBtn(m, list) : null,
    ]),
    el('div', { class: 'dlv-grid' }, list.map((it) => buildItem(it, staff))),
  ]);
  rootEl.appendChild(sec);
}

// Barra de píldoras de meses (mismo patrón que la monthbar de "Meses"): nombre
// del mes + conteo; la activa resaltada. Tocar una cambia el mes visible.
function buildMonthBar(months, byMonth) {
  const bar = el('div', { class: 'dlv-monthbar', role: 'tablist', 'aria-label': T('Meses', 'Months') });
  for (const m of months) {
    const active = m === activeMonthNav;
    bar.appendChild(el('button', {
      class: 'dlv-monthpill' + (active ? ' is-active' : ''),
      type: 'button', role: 'tab', 'aria-selected': active ? 'true' : 'false',
      onclick: () => { if (activeMonthNav !== m) { activeMonthNav = m; render(); } },
    }, [
      el('span', { class: 'dlv-monthpill__lbl', text: monthTitle(m) }),
      el('span', { class: 'dlv-monthpill__n', text: String((byMonth.get(m) || []).length) }),
    ]));
  }
  return bar;
}

// Botón "Descargar todos" del mes activo (solo con 2+ reels ya procesados).
function buildDownloadAllBtn(month, reels) {
  const armed = dlAllCache.get(month); // móvil: el reel de turno ya está listo, falta el toque
  const pos = armed ? `${armed.index + 1}/${reels.length}` : '';
  const btn = el('button', {
    class: 'dlv-dl dlv-dlall' + (armed ? ' dlv-dl--ready' : ''), type: 'button',
    'aria-label': T('Descargar todos los reels del mes', 'Download all reels for this month'), disabled: dlAllBusy || null,
    onclick: (e) => downloadAllReels(month, reels, e.currentTarget),
  }, [icon('down', 15), el('span', { text: armed
    ? (armed.files && armed.files.length
        ? `${T('Toca para guardar los', 'Tap to save the')} ${armed.files.length}`
        : `${T('Toca para guardar', 'Tap to save')} ${pos}`)
    // Decir CUÁNTOS: "Descargar todos" no dice si son 2 o 18, y el botón se
    // confundía con el de un reel suelto.
    : `${T('Descargar los', 'Download all')} ${reels.length} ${T('reels', 'reels')}` })]);
  return btn;
}

// Botón "PDF del mes": arma el documento editorial con la voz de la marca.
let pdfBusy = false;
function buildPdfBtn(month, itemsDelMes) {
  return el('button', {
    class: 'dlv-dl dlv-pdf', type: 'button', disabled: pdfBusy || null,
    'aria-label': T('Descargar el PDF de entregables del mes', 'Download the month deliverables PDF'),
    title: T('Un PDF bonito con todos los videos y carruseles del mes, para mandar por WhatsApp', 'A polished PDF with the month deliverables'),
    onclick: async (e) => {
      if (pdfBusy) return;
      pdfBusy = true;
      const btn = e.currentTarget;
      const label = btn.querySelector('span');
      const antes = label ? label.textContent : '';
      try {
        const mod = await import('../lib/pdf-entregables.js?v=202612011355');
        // La voz de la marca vive en pdf-lienzo (compartida con el PDF de
        // Contenido); sin receta, cae al @instagram de la ficha del cliente.
        const { vozDeMarca } = await import('../lib/pdf-lienzo.js?v=202612011355');
        const { clients, activeClientId } = ctx.store.getState();
        const cliente = (clients || []).find((c) => c.id === activeClientId) || {};
        const voz = vozDeMarca(cliente);
        const res = await mod.generarPdfEntregables({
          month,
          items: itemsDelMes,
          clientId: activeClientId,
          marca: voz.marca,
          handle: voz.handle,
          onPaso: (msg) => { if (label) label.textContent = msg; },
        });
        toast(`${T('PDF listo:', 'PDF ready:')} ${res.paginas} ${T('páginas', 'pages')} · ${(res.bytes / 1048576).toFixed(1)} MB`, 'success');
      } catch (err) {
        toast((err && err.message) || T('No se pudo armar el PDF', 'Could not build the PDF'), 'error');
      } finally {
        pdfBusy = false;
        if (label) label.textContent = antes;
        render();
      }
    },
  }, [icon('archive', 15), el('span', { text: T('PDF del mes', 'Month PDF') })]);
}

export default {
  id: VIEW_ID,
  mount(host, c) {
    ctx = c;
    ensureCss();
    addMonth = ''; addMonthPicked = false;   // el default real sale de defaultAddMonth() al cargar
    rootEl = el('div', { class: 'dlv-root' });
    host.appendChild(rootEl);
    lastClientId = (ctx.store.getState().activeClientId) || null;
    unsubs.push(ctx.store.subscribe(['clients', 'activeClientId'], () => {
      const now = ctx.store.getState().activeClientId || null;
      if (now !== lastClientId) { lastClientId = now; activeMonthNav = ''; addMonth = ''; addMonthPicked = false; load(); } else { render(); }
    }));
    // Al VOLVER a la pantalla (cambiar de app, desbloquear el teléfono, tocar el
    // aviso "ya subí la nueva versión" estando YA en Entregables) se recarga la
    // lista. Sin esto, el cliente que dejó la app abierta se queda con el sello
    // ?v= viejo — el anti-caché funciona, pero nadie le pide la URL nueva — y
    // tiene que cerrar y reabrir la app para ver el video cambiado.
    const refreshOnReturn = () => {
      if (document.visibilityState !== 'visible') return;
      if (!rootEl || !ctx || busy || draining || loading || dlAllBusy) return;
      // NUNCA recargar con un archivo ARMADO esperando el 2º toque de "Guardar"
      // en el iPhone: load() suelta esos File y el video se volvería a bajar
      // entero. En iOS la hoja de Compartir hace perder y recuperar el foco.
      if (fileCache.size || dlAllCache.size) return;
      // Con la carga fallida la espera baja a 3 s: el que vuelve a la app tras
      // recuperar señal quiere su contenido ya, no seguir viendo el error.
      if (Date.now() - lastLoadAt < (loadErr ? 3000 : 15000)) return;
      load();
    };
    document.addEventListener('visibilitychange', refreshOnReturn);
    window.addEventListener('focus', refreshOnReturn);
    unsubs.push(() => document.removeEventListener('visibilitychange', refreshOnReturn));
    unsubs.push(() => window.removeEventListener('focus', refreshOnReturn));
    // Volvió la señal: si la última carga falló se reintenta SOLA. Antes había
    // que cerrar y reabrir la app para salir del estado vacío/erróneo.
    const retryOnOnline = () => {
      if (!rootEl || !ctx || !loadErr) return;
      if (busy || draining || loading || dlAllBusy) return;
      if (fileCache.size || dlAllCache.size) return;
      load();
    };
    window.addEventListener('online', retryOnOnline);
    unsubs.push(() => window.removeEventListener('online', retryOnOnline));
    render();
    load();
  },
  onParams() { load(); },
  unmount() {
    for (const u of unsubs) { try { u(); } catch { /* noop */ } }
    unsubs = [];
    resetVideoObserver();
    rootEl = null; ctx = null; items = []; loading = false; loadErr = null; busy = false;
    swapId = null; progressEls = null;
    activeMonthNav = ''; dlAllBusy = false; dlAllCache.clear(); fileCache.clear();
  },
};
