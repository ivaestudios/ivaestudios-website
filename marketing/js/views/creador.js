// ============================================================================
// IVAE Marketing — VERSIÓN DE CREADORES por secciones.
//
// Diseño aprobado por la dueña el 1-dic-2026 ("Así me gusta"). Lienzo:
// https://claude.ai/artifact/QQYy6FD6CHk3qJPRLB2VSE
// El pedido (30-nov-2026): los creadores graban ANTES de tener calendario, así
// que necesitan una sección donde subir todo y que cada pieza "desaparezca" de
// ahí cuando ya está lista para salir. Cuatro pestañas:
//   · Subir      → lo que ya grabó y aún no tiene día ni hora (videos y fotos).
//   · Programado → lo que ya tiene día y hora; lo publica el reloj de siempre.
//   · Publicado  → lo que ya salió, en cuadrícula como su perfil.
//   · Redes      → sus cuentas (Instagram, Facebook, TikTok, YouTube, LinkedIn).
//
// No hay tablas nuevas: son las MISMAS piezas (mkt_posts). Subir = piezas sin
// fecha que no están programadas ni publicadas. Al programar se les pone fecha,
// hora, redes y status 'programado', y el PROGRAMADOR del backend las publica
// igual que a todas (con sus candados contra duplicados). Por eso salen de
// Subir y aparecen en Programado. "Quitar de programado" las regresa a Subir.
//
// En la compu, Subir pinta cada video en UNA línea (como pidió Vianey el
// 22-nov-2026) para dejar listos varios de un jalón.
// TikTok y YouTube exigen decisiones de una persona (privacidad, contenido para
// niños): se piden con las MISMAS hojas del editor (editor/canales.js).
// ============================================================================
import { el, toast, api } from '../api.js?v=202612011145';
import * as store from '../shell/store.js?v=202612011145';
import { icon, iconMarca } from '../shell/icons.js?v=202612011145';
import { T, isEN } from '../shell/i18n.js?v=202612011145';
import { openSheet, confirmar } from '../shell/sheet.js?v=202612011145';
import { multipartUpload, screenVideoFiles, msgUnplayable, msgHevc, fileExt } from '../lib/video-upload.js?v=202612011145';
import { openTikTokSheet, openYouTubeSheet, resumenTikTok, resumenYouTube } from '../editor/canales.js?v=202612011145';
import { abrirPortada } from '../lib/portada.js?v=202612011145';

const SECCIONES = ['subir', 'programado', 'publicado', 'redes'];
// Lo que ya NO está en Subir.
const ESTADOS_FUERA = ['programado', 'publicando', 'publicado'];
// Horas sugeridas (hora de Cancún, la misma del reloj): 1:00 pm y 7:00 pm.
const SLOTS = ['13:00', '19:00'];
const EXT_FOTO = ['jpg', 'jpeg', 'png', 'heic', 'heif', 'webp'];
// Hashtags con acentos y ñ (#niñez, #educación).
const RE_TAG = /#[\p{L}\p{N}_]+/gu;
const MAX_TAGS = 5;

// Las redes que publica la app, con su interruptor por pieza en mkt_posts.
const REDES = [
  { k: 'ig', canal: 'instagram', campo: 'also_instagram', nombre: 'Instagram', corto: 'IG', login: 'ig', cuenta: (c) => (c.ig_username ? '@' + String(c.ig_username).replace(/^@/, '') : '') },
  { k: 'fb', canal: 'facebook', campo: 'also_facebook', nombre: 'Facebook', corto: 'FB', login: 'fb', cuenta: (c) => c.fb_page_name || '' },
  { k: 'tt', canal: 'tiktok', campo: 'also_tiktok', nombre: 'TikTok', corto: 'TT', login: 'tt', cuenta: (c) => (c.tt_username ? '@' + String(c.tt_username).replace(/^@/, '') : '') },
  // YouTube no publica fotos.
  { k: 'yt', canal: 'youtube', campo: 'also_youtube', nombre: 'YouTube', corto: 'YT', login: 'yt', soloVideo: true, cuenta: (c) => c.yt_channel_title || '' },
  { k: 'li', canal: 'linkedin', campo: 'also_linkedin', nombre: 'LinkedIn', corto: 'LI', login: 'li', cuenta: (c) => c.li_org_name || c.li_person_name || '' },
];
const ICONO_RED = { ig: 'instagram', fb: 'facebook', tt: 'tiktok', yt: 'youtube', li: 'linkedin' };

const TONOS = [['cercano', T('Cercano', 'Friendly')], ['profesional', T('Profesional', 'Professional')], ['divertido', T('Divertido', 'Fun')]];
const METAS = [['guardar', T('Guardarlo', 'Save it')], ['escribir', T('Escribirte', 'Message you')], ['comprar', T('Comprar', 'Buy')], ['seguir', T('Seguirte', 'Follow you')]];

// ── Estado del módulo ─────────────────────────────────────────────────────────
// Vive mientras la app esté abierta: una subida sigue aunque se cambie de pestaña.
let ctx = null;
let rootEl = null;
let seccion = 'subir';
let params = {};
let unsubs = [];
let observador = null;          // IntersectionObserver de las miniaturas
let componiendo = false;        // teclado con acentos a medio escribir: no repintar
let pintarPendiente = false;
let rafPintar = 0;
let filtroPublicado = 'todas';
let mqEscritorio = null;
const subidas = new Map();      // id -> { estado: 'subiendo'|'error'|'lista', pct, file, tipo: 'video'|'foto', url, error }
const medios = new Map();       // id -> Promise | { video, slides, portada }
const minis = new Map();        // id|clase -> nodo de miniatura (no se recarga en cada repintado)
const borradores = new Map();   // id -> lo que la persona va eligiendo antes de programar
const duraciones = new Map();   // id -> segundos
const portadas = new Map();     // id -> portada elegida en esta sesión (se ve antes que el video local)
let cola = Promise.resolve();   // las subidas van de una en una

// ── Utilidades ────────────────────────────────────────────────────────────────
const esEscritorio = () => window.matchMedia('(min-width: 1024px)').matches;
const st = () => store.getState();

function marca() {
  const s = st();
  if (!s.activeClientId || s.activeClientId === 'todos') return null;
  return (s.clients || []).find((c) => c.id === s.activeClientId) || null;
}
function piezas() {
  const m = marca();
  return m ? (st().posts || []).filter((p) => p.client_id === m.id) : [];
}
function pieza(id) { return (st().posts || []).find((p) => p.id === id) || null; }
const esFoto = (p) => !!p && (p.content_type === 'foto' || p.content_type === 'post');
const enSubir = (p) => !ESTADOS_FUERA.includes(p.status) && !p.publish_date && p.content_type !== 'carrusel';
const conectada = (r, c) => !!(c && r.cuenta(c));
function redesConectadas(p) {
  const c = marca();
  return REDES.filter((r) => conectada(r, c) && !(r.soloVideo && esFoto(p)));
}
function esImagen(f) {
  if (f && typeof f.type === 'string' && f.type.startsWith('image/')) return true;
  return EXT_FOTO.includes(fileExt(f && f.name));
}
function tituloDeArchivo(nombre) {
  const base = String(nombre || '').replace(/\.[^.]+$/, '').replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim();
  return (base || T('Video', 'Video')).slice(0, 90);
}
function fmtDur(s) {
  const t = Math.max(0, Math.round(Number(s) || 0));
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
}

// ── Fechas (todo en hora de Cancún, igual que el reloj del backend) ─────────
function ahoraCancun() {
  const partes = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Cancun', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date());
  const g = (t) => (partes.find((x) => x.type === t) || {}).value || '00';
  return { fecha: `${g('year')}-${g('month')}-${g('day')}`, hora: `${g('hour')}:${g('minute')}` };
}
function sumarDias(fecha, n) {
  const d = new Date(`${fecha}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
const minutos = (h) => {
  const [a, b] = String(h || '0:0').split(':').map(Number);
  return (a || 0) * 60 + (b || 0);
};
function horaBonita(h) {
  const m = minutos(h);
  const hh = Math.floor(m / 60);
  const mm = String(m % 60).padStart(2, '0');
  return `${hh % 12 || 12}:${mm} ${hh >= 12 ? 'pm' : 'am'}`;
}
function fechaCorta(fecha) {
  const d = new Date(`${fecha}T12:00:00Z`);
  const loc = isEN ? 'en-US' : 'es-MX';
  const dia = d.toLocaleDateString(loc, { weekday: 'short', timeZone: 'UTC' }).replace('.', '');
  const mes = d.toLocaleDateString(loc, { month: 'short', timeZone: 'UTC' }).replace('.', '');
  return isEN ? `${dia} ${mes} ${d.getUTCDate()}` : `${dia} ${d.getUTCDate()} ${mes}`;
}
function fechaLarga(fecha) {
  const d = new Date(`${fecha}T12:00:00Z`);
  return d.toLocaleDateString(isEN ? 'en-US' : 'es-MX', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }).replace(',', '');
}
function diaBonito(fecha) {
  const hoy = ahoraCancun().fecha;
  if (fecha === hoy) return T('hoy', 'today');
  if (fecha === sumarDias(hoy, 1)) return T('mañana', 'tomorrow');
  return fechaCorta(fecha);
}
const cuandoBonito = (f, h) => `${diaBonito(f)} ${horaBonita(h)}`;

// La "mejor hora": el siguiente hueco de 1:00 pm o 7:00 pm que no choque (3 h)
// con lo ya programado. Es una sugerencia; la persona puede elegir otra.
function siguienteHueco(ocupadas, ahora) {
  for (let d = 0; d < 90; d++) {
    const fecha = sumarDias(ahora.fecha, d);
    for (const hora of SLOTS) {
      if (d === 0 && minutos(hora) < minutos(ahora.hora) + 45) continue;
      const choca = ocupadas.some((o) => o.fecha === fecha && Math.abs(minutos(o.hora) - minutos(hora)) < 180);
      if (!choca) return { fecha, hora };
    }
  }
  return { fecha: sumarDias(ahora.fecha, 1), hora: SLOTS[1] };
}
function ocupadasMenos(idFuera) {
  return piezas()
    .filter((p) => p.id !== idFuera && (p.status === 'programado' || p.status === 'publicando') && p.publish_date)
    .map((p) => ({ fecha: p.publish_date, hora: (p.publish_time || '11:00').slice(0, 5) }));
}
// Reparte la mejor hora entre las piezas de Subir, en el orden en que se ven,
// para que dos videos no queden sugeridos a la misma hora.
function sugerencias() {
  const ocupadas = ocupadasMenos(null);
  const ahora = ahoraCancun();
  const out = new Map();
  for (const p of listaSubir()) {
    const b = borradores.get(p.id);
    if (b && b.cuando !== 'mejor') continue;
    const s = siguienteHueco(ocupadas, ahora);
    out.set(p.id, s);
    ocupadas.push(s);
  }
  return out;
}
function sugerenciaPara(p) {
  if (enSubir(p)) {
    const s = sugerencias().get(p.id);
    if (s) return s;
  }
  return siguienteHueco(ocupadasMenos(p.id), ahoraCancun());
}
// {fecha, hora} en que saldría según lo elegido.
function cuandoDe(p, b) {
  if (b.cuando === 'ahora') return ahoraCancun();
  if (b.cuando === 'otra') {
    const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/.exec(b.fechaHora || '');
    return m ? { fecha: m[1], hora: m[2] } : null;
  }
  return sugerenciaPara(p);
}
function textoCuando(p, b) {
  if (b.cuando === 'ahora') return T('Ahora', 'Now');
  const c = cuandoDe(p, b);
  if (!c) return T('Falta elegir día y hora', 'Pick a day and time');
  return b.cuando === 'mejor' ? `${T('Mejor hora', 'Best time')} · ${cuandoBonito(c.fecha, c.hora)}` : cuandoBonito(c.fecha, c.hora);
}

// ── Texto y hashtags ──────────────────────────────────────────────────────────
const hashtagsDe = (t) => String(t || '').match(RE_TAG) || [];
function dejarCinco(t) {
  let n = 0;
  return String(t || '')
    .replace(RE_TAG, (m) => (++n <= MAX_TAGS ? m : ''))
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
// La descripción en UNA caja: el caption con sus hashtags. Si la pieza traía
// los hashtags aparte (calendario), se juntan al final.
function textoDe(p) {
  const cap = String(p.caption || '').trim();
  const tags = String(p.hashtags || '').trim();
  if (!tags) return cap;
  const primera = tags.split(/\s+/)[0];
  if (cap.includes(primera)) return cap;
  return cap ? `${cap}\n\n${tags}` : tags;
}

// ── Borrador: lo que se va eligiendo antes de programar ──────────────────────
function redesDe(p) {
  const conect = redesConectadas(p);
  const elegida = (r) => (r.k === 'ig'
    ? (p.also_instagram == null ? true : Number(p.also_instagram) === 1)
    : Number(p[r.campo]) === 1);
  const yaEligio = p.also_instagram != null || REDES.some((r) => r.k !== 'ig' && Number(p[r.campo]) === 1);
  // Pieza nueva: todas las redes conectadas ("publicar en todas").
  if (!yaEligio) return new Set(conect.map((r) => r.k));
  return new Set(conect.filter(elegida).map((r) => r.k));
}
function borrador(p) {
  let b = borradores.get(p.id);
  if (b) return b;
  b = { id: p.id, titulo: p.title || '', texto: textoDe(p), redes: redesDe(p), cuando: 'mejor', fechaHora: '' };
  if ((p.status === 'programado' || p.status === 'publicando') && p.publish_date) {
    b.cuando = 'otra';
    b.fechaHora = `${p.publish_date}T${(p.publish_time || '11:00').slice(0, 5)}`;
  }
  borradores.set(p.id, b);
  return b;
}
const mismasRedes = (a, b) => a.size === b.size && [...a].every((k) => b.has(k));
function cambiosDe(p, b) {
  const c = {};
  const titulo = b.titulo.trim();
  if (titulo && titulo !== (p.title || '')) c.title = titulo.slice(0, 120);
  const texto = b.texto.trim();
  if (texto !== textoDe(p).trim()) {
    c.caption = texto;
    c.hashtags = hashtagsDe(texto).join(' ');
  }
  if (!mismasRedes(b.redes, redesDe(p))) Object.assign(c, camposRedes(b.redes));
  return c;
}
function camposRedes(set) {
  const c = {};
  for (const r of REDES) c[r.campo] = set.has(r.k) ? 1 : 0;
  return c;
}
async function guardarBorrador(id) {
  const p = pieza(id);
  const b = borradores.get(id);
  if (!p || !b) return;
  const c = cambiosDe(p, b);
  if (!Object.keys(c).length) return;
  await store.patchPost(id, c);
}
function guardarPendientes() {
  for (const id of borradores.keys()) guardarBorrador(id);
}

// ── Lo que falta para poder programar ────────────────────────────────────────
function opciones(p, campo) {
  try { return p[campo] ? JSON.parse(p[campo]) : {}; } catch { return {}; }
}
const tiktokListo = (p) => !!opciones(p, 'tt_options').privacy_level;
const youtubeListo = (p) => opciones(p, 'yt_options').made_for_kids != null;
function medioListo(p) {
  const m = medios.get(p.id);
  return m && !(m instanceof Promise) ? m : null;
}
function tieneMedio(p) {
  const s = subidas.get(p.id);
  if (s && s.estado === 'lista') return true;
  if (esFoto(p)) {
    const m = medioListo(p);
    return !!(m && ((m.slides && m.slides.length) || m.portada));
  }
  return !!p.video_url;
}
function problemas(p, b) {
  const out = [];
  const s = subidas.get(p.id);
  if (s && s.estado === 'subiendo') out.push({ k: 'subiendo', txt: T('Espera a que termine de subir.', 'Wait for the upload to finish.') });
  else if (s && s.estado === 'error') out.push({ k: 'subida', txt: T('No se subió. Reinténtalo.', 'Upload failed. Try again.') });
  else if (!tieneMedio(p)) out.push({ k: 'medio', txt: esFoto(p) ? T('Falta la foto', 'Photo missing') : T('Falta el video', 'Video missing') });
  if (!b.texto.trim()) out.push({ k: 'texto', txt: T('Falta descripción', 'Description missing') });
  const n = hashtagsDe(b.texto).length;
  if (n > MAX_TAGS) out.push({ k: 'tags', txt: T(`Tiene ${n} hashtags: deja máximo 5`, `It has ${n} hashtags: keep 5 at most`) });
  if (!b.redes.size) out.push({ k: 'redes', txt: T('Elige al menos una red', 'Pick at least one network') });
  if (b.redes.has('tt') && !tiktokListo(p)) out.push({ k: 'tiktok', txt: T('TikTok: elige quién lo ve', 'TikTok: choose who can see it'), accion: () => abrirTikTok(p.id) });
  if (b.redes.has('yt') && !youtubeListo(p)) out.push({ k: 'youtube', txt: T('YouTube: di si es para niños', 'YouTube: say if it is made for kids'), accion: () => abrirYouTube(p.id) });
  if (b.cuando === 'otra') {
    const c = cuandoDe(p, b);
    const ahora = ahoraCancun();
    const pasada = !c || c.fecha < ahora.fecha || (c.fecha === ahora.fecha && minutos(c.hora) < minutos(ahora.hora) + 2);
    if (pasada) out.push({ k: 'fecha', txt: T('Elige un día y hora que no hayan pasado', 'Pick a day and time that has not passed') });
  }
  return out;
}
function nombresRedes(set) {
  const n = REDES.filter((r) => set.has(r.k)).map((r) => r.nombre);
  if (n.length <= 1) return n.join('');
  return `${n.slice(0, -1).join(', ')} ${T('y', 'and')} ${n[n.length - 1]}`;
}

// ── Miniaturas (video, foto o portada), con carga perezosa ───────────────────
function traerMedio(id) {
  const m = medios.get(id);
  if (m instanceof Promise) return m;
  if (m) return Promise.resolve(m);
  const pr = api.get(`/posts/${encodeURIComponent(id)}/slides`)
    .then((r) => {
      const v = { video: (r && r.video) || null, slides: (r && r.slides) || [], portada: (r && r.portada) || null };
      medios.set(id, v);
      return v;
    })
    .catch(() => { medios.delete(id); return null; });
  medios.set(id, pr);
  return pr;
}
function firmaMedio(p) {
  const s = subidas.get(p.id);
  return s && s.url ? `l:${s.url}` : `r:${p.video_url || ''}:${esFoto(p) ? 'f' : 'v'}`;
}
function mini(p, clase) {
  const key = `${p.id}|${clase}`;
  const firma = firmaMedio(p);
  const ya = minis.get(key);
  if (ya && ya.dataset.firma === firma) return ya;
  const dur = el('span', { class: 'cr-mini__dur', hidden: true });
  const n = el('span', { class: `cr-mini ${clase}`, dataset: { id: p.id, firma }, 'aria-hidden': 'true' }, [dur]);
  if (duraciones.has(p.id)) { dur.textContent = fmtDur(duraciones.get(p.id)); dur.hidden = false; }
  minis.set(key, n);
  return n;
}
function observarMinis() {
  if (!rootEl) return;
  const pend = rootEl.querySelectorAll('.cr-mini:not([data-lleno])');
  if (!('IntersectionObserver' in window)) { pend.forEach(llenarMini); return; }
  if (!observador) {
    observador = new IntersectionObserver((ents) => {
      for (const e of ents) if (e.isIntersecting) { observador.unobserve(e.target); llenarMini(e.target); }
    }, { rootMargin: '240px' });
  }
  pend.forEach((n) => observador.observe(n));
}
function llenarMini(n) {
  if (n.dataset.lleno) return;
  n.dataset.lleno = '1';
  const id = n.dataset.id;
  const s = subidas.get(id);
  if (portadas.get(id)) { ponerMedio(n, { img: portadas.get(id) }); return; }
  if (s && s.url) { ponerMedio(n, s.tipo === 'foto' ? { img: s.url } : { video: s.url }); return; }
  traerMedio(id).then((m) => {
    if (!m) { n.classList.add('is-vacio'); return; }
    if (m.portada) ponerMedio(n, { img: m.portada });
    else if (m.slides && m.slides[0]) ponerMedio(n, { img: m.slides[0] });
    else if (m.video) ponerMedio(n, { video: m.video });
    else n.classList.add('is-vacio');
    // Una foto ya subida cambia su estado ("Falta la foto" → lista).
    const p = pieza(id);
    if (p && esFoto(p)) pedirPintado();
  });
}
function ponerMedio(n, { img, video }) {
  const dur = n.querySelector('.cr-mini__dur');
  if (img) {
    n.prepend(el('img', { src: img, alt: '', decoding: 'async' }));
  } else if (video) {
    const v = el('video', { src: video.includes('#') ? video : `${video}#t=0.1`, muted: true, playsinline: true, preload: 'metadata', tabindex: '-1' });
    v.muted = true;
    v.addEventListener('loadedmetadata', () => {
      if (!Number.isFinite(v.duration)) return;
      duraciones.set(n.dataset.id, v.duration);
      if (dur) { dur.textContent = fmtDur(v.duration); dur.hidden = false; }
    }, { once: true });
    n.prepend(v);
  }
}

// Portada nueva o quitada: las miniaturas de esa pieza se vuelven a llenar.
function refrescarMinis(id) {
  for (const [key, n] of minis) {
    if (!key.startsWith(`${id}|`)) continue;
    n.querySelectorAll('img, video').forEach((x) => x.remove());
    delete n.dataset.lleno;
    n.classList.remove('is-vacio');
    llenarMini(n);
  }
}

// ── Portada del reel (1-dic-2026): "Editar portada": foto aparte o cuadro ────
function abrirPortadaDe(id) {
  const p = pieza(id);
  if (!p) return;
  const s = subidas.get(id);
  abrirPortada({
    postId: id,
    offset: p.thumb_offset,
    // Recién subido: el cuadro se elige del archivo local, sin volver a bajarlo.
    videoLocal: s && s.url && s.tipo !== 'foto' ? s.url : null,
    guardarOffset: async (ms) => {
      const ahora = pieza(id) || p;
      const antes = ahora.thumb_offset == null ? null : Number(ahora.thumb_offset);
      if (antes === ms) return true;
      return !!(await store.patchPost(id, { thumb_offset: ms }));
    },
    alCambiar: ({ portada }) => {
      if (portada) portadas.set(id, portada);
      else portadas.delete(id);
      medios.delete(id);   // la próxima vez se pide con la portada nueva
      refrescarMinis(id);
    },
  });
}

// ── Subir archivos ────────────────────────────────────────────────────────────
function inputArchivos(onPick) {
  const inp = el('input', {
    type: 'file', multiple: true, class: 'cr-file',
    accept: 'video/*,image/*,.mov,.mp4,.m4v,.heic,.heif',
  });
  inp.addEventListener('change', () => {
    const files = [...(inp.files || [])];
    inp.value = '';
    if (files.length) onPick(files);
  });
  return inp;
}
async function subirArchivos(lista) {
  const m = marca();
  if (!m) { toast(T('Elige tu marca arriba primero.', 'Pick your brand at the top first.'), 'error'); return; }
  const todos = [...(lista || [])];
  const fotos = todos.filter(esImagen);
  const revision = await screenVideoFiles(todos.filter((f) => !esImagen(f)));
  if (revision.noVideo.length) {
    toast(T(`${revision.noVideo.length === 1 ? 'Ese archivo no es video ni foto' : 'Esos archivos no son video ni foto'}: ${revision.noVideo.map((f) => f.name).slice(0, 3).join(', ')}.`,
      `${revision.noVideo.length === 1 ? 'That file is not' : 'Those files are not'} a video or photo.`), 'error', 6000);
  }
  if (revision.unplayable.length) toast(msgUnplayable(revision.unplayable), 'error', 8000);
  let videos = revision.ok;
  if (revision.hevc.length && !(await confirmar({ title: msgHevc(revision.hevc), accion: T('Subir de todos modos', 'Upload anyway') }))) {
    videos = videos.filter((f) => !revision.hevc.includes(f));
  }
  const archivos = [...videos.map((f) => ({ f, tipo: 'video' })), ...fotos.map((f) => ({ f, tipo: 'foto' }))];
  for (const { f, tipo } of archivos) {
    const creada = await store.createPost({
      client_id: m.id,
      title: tituloDeArchivo(f.name),
      content_type: tipo === 'video' ? 'reel' : 'foto',
      // Lo que sube un creador ya está terminado: nace aprobado (igual que sus entregables).
      status: 'aprobado',
    });
    if (!creada || !creada.id) break;   // el store ya avisó del error
    const url = URL.createObjectURL(f);
    subidas.set(creada.id, { estado: 'subiendo', pct: 0, file: f, tipo, url, error: null });
    if (tipo === 'video') leerDuracion(creada.id, url);
    encolar(creada.id);
  }
  pedirPintado();
}
function leerDuracion(id, url) {
  const v = document.createElement('video');
  v.preload = 'metadata';
  v.muted = true;
  v.onloadedmetadata = () => {
    if (Number.isFinite(v.duration)) duraciones.set(id, v.duration);
    v.removeAttribute('src');
    try { v.load(); } catch { /* noop */ }
    pedirPintado();
  };
  v.src = url;
}
function encolar(id) {
  cola = cola.then(() => subirUna(id)).catch(() => { /* cada subida maneja su error */ });
}
async function subirUna(id) {
  const s = subidas.get(id);
  if (!s || s.estado !== 'subiendo') return;
  try {
    if (s.tipo === 'video') {
      const r = await multipartUpload(api, `/posts/${encodeURIComponent(id)}/video`, s.file, (pct) => progreso(id, pct));
      if (r && r.id) store.upsertPost(r);
    } else {
      await subirFoto(id, s.file);
    }
    s.estado = 'lista';
    s.pct = 100;
    medios.delete(id);
  } catch (e) {
    s.estado = 'error';
    s.error = (e && e.message) || T('No se pudo subir.', 'Upload failed.');
  }
  pedirPintado();
}
function progreso(id, pct) {
  const s = subidas.get(id);
  if (!s) return;
  s.pct = Math.max(0, Math.min(99, Math.round(pct)));
  if (!rootEl) return;
  for (const n of rootEl.querySelectorAll(`[data-pct="${CSS.escape(id)}"]`)) n.textContent = T(`Subiendo · ${s.pct} %`, `Uploading · ${s.pct}%`);
  for (const n of rootEl.querySelectorAll(`[data-barra="${CSS.escape(id)}"]`)) {
    n.style.width = `${s.pct}%`;
    n.parentElement?.setAttribute('aria-valuenow', String(s.pct));
  }
}
function reintentar(id) {
  const s = subidas.get(id);
  if (!s || !s.file) return;
  s.estado = 'subiendo'; s.pct = 0; s.error = null;
  encolar(id);
  pedirPintado();
}
async function quitarPieza(id, boton) {
  const p = pieza(id);
  if (!p) return;
  const ok = await confirmar({
    title: T(`¿Quitar "${p.title}"? Se borra de la app (no de tus redes).`, `Remove "${p.title}"? It is deleted from the app (not from your networks).`),
    accion: T('Sí, quitar', 'Yes, remove'),
    anchor: boton || null,
  });
  if (!ok) return;
  if (await store.removePost(id)) {
    subidas.delete(id);
    borradores.delete(id);
    toast(T('Listo, se quitó.', 'Done, removed.'), 'success');
  }
}

// Fotos: JPEG real (lo único que acepta el publicador), máx. 2048 px y entre
// 4:5 y 1.91:1, que es lo que Instagram deja publicar por API. Una foto vertical
// de teléfono (3:4) se recorta al centro a 4:5, como lo hace la app de Instagram.
async function subirFoto(id, file) {
  const jpg = await aJpeg(file);
  const res = await fetch(`/api/marketing/posts/${encodeURIComponent(id)}/slides?n=1`, {
    method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'image/jpeg' }, body: jpg,
  });
  const d = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(d.error || T('No se pudo subir la foto.', 'Could not upload the photo.'));
}
function cargarImagen(file) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(T('No se pudo leer esa foto. Expórtala como JPG y vuelve a subirla.', 'Could not read that photo. Export it as JPG and upload it again.')));
    img.src = URL.createObjectURL(file);
  });
}
async function aJpeg(file) {
  let fuente = null;
  try { fuente = await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch { fuente = null; }
  if (!fuente) fuente = await cargarImagen(file);
  const w0 = fuente.width || fuente.naturalWidth;
  const h0 = fuente.height || fuente.naturalHeight;
  if (!w0 || !h0) throw new Error(T('Esa foto está vacía.', 'That photo is empty.'));
  // Recorte al centro si se sale de 4:5 (vertical) o de 1.91:1 (horizontal).
  let sx = 0, sy = 0, sw = w0, sh = h0;
  const ratio = w0 / h0;
  if (ratio < 0.8) { sh = Math.round(w0 / 0.8); sy = Math.round((h0 - sh) / 2); }
  else if (ratio > 1.91) { sw = Math.round(h0 * 1.91); sx = Math.round((w0 - sw) / 2); }
  const k = Math.min(1, 2048 / Math.max(sw, sh));
  const w = Math.round(sw * k);
  const h = Math.round(sh * k);
  const cv = document.createElement('canvas');
  cv.width = w; cv.height = h;
  const g = cv.getContext('2d');
  g.fillStyle = '#ffffff';
  g.fillRect(0, 0, w, h);
  g.drawImage(fuente, sx, sy, sw, sh, 0, 0, w, h);
  const blob = await new Promise((r) => cv.toBlob(r, 'image/jpeg', 0.9));
  if (!blob) throw new Error(T('No se pudo preparar la foto.', 'Could not prepare the photo.'));
  return blob;
}

// Soltar archivos encima de la sección (compu).
function aceptarSoltar(nodo) {
  nodo.addEventListener('dragover', (e) => {
    if (!e.dataTransfer || ![...(e.dataTransfer.types || [])].includes('Files')) return;
    e.preventDefault();
    nodo.classList.add('is-encima');
  });
  nodo.addEventListener('dragleave', (e) => { if (!nodo.contains(e.relatedTarget)) nodo.classList.remove('is-encima'); });
  nodo.addEventListener('drop', (e) => {
    if (!e.dataTransfer || !e.dataTransfer.files || !e.dataTransfer.files.length) return;
    e.preventDefault();
    nodo.classList.remove('is-encima');
    subirArchivos([...e.dataTransfer.files]);
  });
}

// ── Programar / publicar ──────────────────────────────────────────────────────
async function asegurarMedio(p) {
  if (esFoto(p) && !medioListo(p) && !(subidas.get(p.id) || {}).estado) await traerMedio(p.id);
}
// Devuelve true si la pieza quedó programada (o publicada con "Ahora").
async function programar(id, { navegar = true, aviso = true } = {}) {
  const p = pieza(id);
  if (!p) return false;
  const b = borrador(p);
  await asegurarMedio(p);
  const probs = problemas(p, b);
  if (probs.length) {
    const conAccion = probs.find((x) => x.accion);
    if (conAccion) conAccion.accion();
    else toast(probs[0].txt, 'error');
    return false;
  }
  const c = cuandoDe(p, b);
  const texto = b.texto.trim();
  const cambios = {
    title: (b.titulo.trim() || p.title || '').slice(0, 120),
    caption: texto,
    hashtags: hashtagsDe(texto).join(' '),
    ...camposRedes(b.redes),
    publish_date: c.fecha,
    publish_time: c.hora,
    status: 'programado',
  };
  const r = await store.patchPost(id, cambios);
  if (!r) return false;
  if (b.cuando === 'ahora') return publicarYa(id, b, { navegar });
  borradores.delete(id);
  if (navegar && ctx) ctx.router.navigate('programado', { ...(marca() ? { cliente: marca().id } : {}), recien: id });
  else if (aviso) toast(T(`Programado: sale ${cuandoBonito(c.fecha, c.hora)}.`, `Scheduled: goes out ${cuandoBonito(c.fecha, c.hora)}.`), 'success');
  return true;
}
// "Ahora": primero queda programada para este minuto (si la petición se corta,
// el reloj la termina) y luego se publica con la misma máquina de "Publicar ahora".
async function publicarYa(id, b, { navegar = true } = {}) {
  const canales = REDES.filter((r) => b.redes.has(r.k)).map((r) => r.canal);
  toast(T('Publicando… puede tardar hasta 2 minutos.', 'Publishing… it can take up to 2 minutes.'), 'info', 6000);
  let r = null;
  try {
    r = await api.post(`/posts/${encodeURIComponent(id)}/publicar`, { canales }, { timeout: 240000 });
  } catch (e) {
    if (e && e.status === 409) {
      toast(T('Ya se está publicando. En un momento aparece en Publicado.', 'It is already being published. It will show in Published shortly.'), 'info', 6000);
    } else {
      const motivo = limpiarError(e && e.message) || 'error';
      toast(T(`No salió todavía: ${motivo}. Quedó en Programado y el reloj lo vuelve a intentar.`, `Not out yet: ${motivo}. It stayed in Scheduled and the clock will retry.`), 'error', 9000);
    }
    borradores.delete(id);
    store.loadPosts();
    if (navegar && ctx) ctx.router.navigate('programado', marca() ? { cliente: marca().id } : {});
    return true;
  }
  const salio = [];
  const fallo = [];
  if (r && r.media_id) salio.push('Instagram');
  for (const [k, nombre] of [['fb', 'Facebook'], ['tt', 'TikTok'], ['yt', 'YouTube'], ['li', 'LinkedIn']]) {
    const x = r && r[k];
    if (!x) continue;
    if (x.ok || x.pendiente) salio.push(nombre); else fallo.push(nombre);
  }
  borradores.delete(id);
  await store.loadPosts();
  if (salio.length && !fallo.length) {
    toast(T(`Publicado en ${salio.join(', ')}.`, `Published on ${salio.join(', ')}.`), 'success', 6000);
    if (navegar && ctx) ctx.router.navigate('publicado', marca() ? { cliente: marca().id } : {});
  } else if (salio.length) {
    toast(T(`Salió en ${salio.join(', ')}. Falló en ${fallo.join(', ')}: lo ves en Programado.`, `Out on ${salio.join(', ')}. Failed on ${fallo.join(', ')}.`), 'error', 9000);
  } else {
    toast(T('No se pudo publicar. Quedó en Programado con el motivo.', 'Could not publish. It stayed in Scheduled with the reason.'), 'error', 9000);
    if (navegar && ctx) ctx.router.navigate('programado', marca() ? { cliente: marca().id } : {});
  }
  return true;
}
async function quitarDeProgramado(id) {
  const ok = await store.patchPost(id, { status: 'aprobado', publish_date: null, publish_time: null });
  if (!ok) return false;
  borradores.delete(id);
  toast(T('Regresó a Subir.', 'Back in Upload.'), 'success');
  return true;
}

// TikTok y YouTube: las hojas del editor, con un "editor" mínimo encima de la pieza.
function editorDe(id) {
  return {
    postId: id,
    getPost: () => pieza(id) || {},
    setField: (campo, valor) => store.patchPost(id, { [campo]: valor }),
  };
}
const abrirTikTok = (id, onSaved) => openTikTokSheet(editorDe(id), { onSaved });
const abrirYouTube = (id, onSaved) => openYouTubeSheet(editorDe(id), { onSaved });

// ── Piezas UI compartidas ─────────────────────────────────────────────────────
function cabecera(titulo, lado) {
  return el('header', { class: 'cr-head' }, [
    el('h1', { class: 'cr-title', text: titulo }),
    lado ? el('span', { class: 'cr-head__lado', text: lado }) : null,
  ]);
}
function chip({ texto, activo, onClick, aria, deshabilitado = false, clase = '' }) {
  return el('button', {
    type: 'button', class: `cr-chip${activo ? ' is-on' : ''}${clase ? ` ${clase}` : ''}`,
    'aria-pressed': activo ? 'true' : 'false', 'aria-label': aria || null,
    disabled: deshabilitado, onclick: onClick,
  }, texto);
}
function contadorTags(texto) {
  const n = hashtagsDe(texto).length;
  const clase = n > MAX_TAGS ? 'is-pasa' : (n === 0 ? 'is-cero' : 'is-ok');
  const txt = n === 0 ? T('Sin hashtags', 'No hashtags') : T(`${n} de 5 hashtags`, `${n} of 5 hashtags`);
  return { clase, txt, pasa: n > MAX_TAGS };
}
function botonIA(id, alUsar, clase = '') {
  return el('button', { type: 'button', class: `cr-ia-btn ${clase}`, onclick: () => abrirIA(id, alUsar) }, [icon('sparkles', 16), T('Escribir con IA', 'Write with AI')]);
}
function irA(vista, extra = {}) {
  if (!ctx) return;
  const m = marca();
  ctx.router.navigate(vista, { ...(m ? { cliente: m.id } : {}), ...extra });
}

// ── SUBIR ─────────────────────────────────────────────────────────────────────
function listaSubir() {
  return piezas().filter(enSubir).sort((a, b) => {
    const sa = subidas.get(a.id); const sb = subidas.get(b.id);
    const ua = sa && sa.estado !== 'lista' ? 1 : 0;
    const ub = sb && sb.estado !== 'lista' ? 1 : 0;
    if (ua !== ub) return ub - ua;
    return String(b.created_at || '').localeCompare(String(a.created_at || ''));
  });
}
function estadoDe(p, b) {
  const s = subidas.get(p.id);
  if (s && s.estado === 'subiendo') return { k: 'subiendo', txt: T(`Subiendo · ${s.pct} %`, `Uploading · ${s.pct}%`) };
  if (s && s.estado === 'error') return { k: 'error', txt: `${T('No se subió', 'Upload failed')}: ${s.error}` };
  const probs = problemas(p, b);
  if (!probs.length) return { k: 'listo', txt: `${nombresRedes(b.redes)} · ${textoCuando(p, b)}` };
  return { k: 'falta', txt: probs[0].txt };
}
function construirSubir(cont) {
  const lista = listaSubir();
  if (!lista.length) { primeraVez(cont); return; }
  cont.append(cabecera(T('Subir', 'Upload'), T(`${lista.length} por publicar`, `${lista.length} to publish`)));
  if (esEscritorio()) { lineas(cont, lista); return; }
  const mas = el('label', { class: 'cr-mas' }, [icon('plus', 20), el('span', { text: T('Subir más videos o fotos', 'Upload more videos or photos') }), inputArchivos(subirArchivos)]);
  cont.append(mas, el('ul', { class: 'cr-cards', 'aria-label': T('Por publicar', 'To publish') }, lista.map(tarjeta)));
  cont.append(el('p', { class: 'cr-nota' }, [icon('info', 16), T('Cuando programas un video, sale de esta lista y lo ves en Programado.', 'When you schedule a video, it leaves this list and shows in Scheduled.')]));
}
function primeraVez(cont) {
  const m = marca();
  cont.append(
    el('header', { class: 'cr-head cr-head--col' }, [
      el('h1', { class: 'cr-title', text: T('Subir', 'Upload') }),
      el('p', { class: 'cr-sub', text: T('Sube tu contenido primero. Después eliges dónde y cuándo sale.', 'Upload your content first. Then choose where and when it goes out.') }),
    ]),
  );
  const zona = el('label', { class: 'cr-drop' }, [
    el('span', { class: 'cr-drop__ico' }, [icon('upload', 28)]),
    el('b', { class: 'cr-drop__t', text: esEscritorio() ? T('Arrastra aquí tus videos y fotos', 'Drag your videos and photos here') : T('Elige tus videos y fotos', 'Choose your videos and photos') }),
    el('span', { class: 'cr-drop__s', text: T('Puedes elegir muchos a la vez. Se guardan en calidad original.', 'You can pick many at once. They are kept in original quality.') }),
    esEscritorio() ? el('span', { class: 'btn cr-drop__btn', text: T('Elegir archivos', 'Choose files') }) : null,
    inputArchivos(subirArchivos),
  ]);
  aceptarSoltar(zona);
  const pasos = [
    [T('Sube todo de una vez', 'Upload everything at once'), T('Lo que ya grabaste, aunque no tengas calendario.', 'What you already shot, even without a calendar.')],
    [T('Ponle descripción y redes', 'Add a description and networks'), T('La IA te ayuda con el texto y 5 hashtags.', 'AI helps you with the text and 5 hashtags.')],
    [T('Prográmalo y olvídate', 'Schedule it and forget it'), T('Sale solo a su hora y pasa a Programado.', 'It goes out on time and moves to Scheduled.')],
  ];
  cont.append(
    zona,
    el('ol', { class: 'cr-pasos' }, pasos.map(([t, s], i) => el('li', {}, [
      el('span', { class: 'cr-pasos__n', text: String(i + 1) }),
      el('span', { class: 'cr-pasos__txt' }, [el('b', { text: t }), el('span', { text: s })]),
    ]))),
    el('p', { class: 'cr-planear' }, [
      T('¿Prefieres planear primero? ', 'Prefer to plan first? '),
      el('a', { href: `#/plan${m ? `?cliente=${encodeURIComponent(m.id)}` : ''}`, text: T('Abre tu calendario', 'Open your calendar') }),
    ]),
  );
}
function tarjeta(p) {
  const b = borrador(p);
  const e = estadoDe(p, b);
  const s = subidas.get(p.id);
  const abrir = () => abrirPublicar(p.id);
  let accion = null;
  if (e.k === 'error') {
    accion = s && s.file
      ? el('button', { type: 'button', class: 'cr-btn', text: T('Reintentar', 'Retry'), onclick: () => reintentar(p.id) })
      : el('button', { type: 'button', class: 'cr-btn', text: T('Quitar', 'Remove'), onclick: (ev) => quitarPieza(p.id, ev.currentTarget) });
  } else if (e.k === 'listo') {
    accion = el('button', { type: 'button', class: 'cr-btn cr-btn--pri', text: T('Programar', 'Schedule'), onclick: abrir });
  } else if (e.k === 'falta') {
    accion = el('button', { type: 'button', class: 'cr-btn', text: T('Completar y publicar', 'Complete and publish'), onclick: abrir });
  }
  const estado = e.k === 'falta'
    ? el('span', { class: 'cr-pill', text: e.txt })
    : el('span', { class: `cr-card__e is-${e.k}`, dataset: e.k === 'subiendo' ? { pct: p.id } : {}, text: e.txt });
  return el('li', { class: `cr-card is-${e.k}`, dataset: { id: p.id } }, [
    el('button', { type: 'button', class: 'cr-card__mini', onclick: abrir, 'aria-label': T(`Abrir ${p.title}`, `Open ${p.title}`), disabled: e.k === 'subiendo' }, [mini(p, 'cr-mini--card')]),
    el('div', { class: 'cr-card__txt' }, [
      el('b', { class: 'cr-card__t', text: b.titulo || p.title || T('Sin título', 'Untitled') }),
      estado,
      e.k === 'subiendo' ? barra(p.id, s.pct, p.title) : null,
      accion,
    ]),
  ]);
}
function barra(id, pct, titulo) {
  return el('span', {
    class: 'cr-barra', role: 'progressbar', 'aria-label': T(`Subiendo ${titulo}`, `Uploading ${titulo}`),
    'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(pct),
  }, [el('span', { class: 'cr-barra__v', dataset: { barra: id }, style: { width: `${pct}%` } })]);
}

// En la compu: cada video en UNA línea, con todo lo necesario para programarlo.
function lineas(cont, lista) {
  const zona = el('label', { class: 'cr-drop cr-drop--fila' }, [
    el('span', { class: 'cr-drop__ico' }, [icon('upload', 22)]),
    el('b', { class: 'cr-drop__t', text: T('Arrastra aquí todos tus videos y fotos', 'Drag all your videos and photos here') }),
    el('span', { class: 'btn cr-drop__btn', text: T('Elegir archivos', 'Choose files') }),
    inputArchivos(subirArchivos),
  ]);
  aceptarSoltar(zona);
  cont.append(zona, el('ul', { class: 'cr-lineas', 'aria-label': T('Por publicar', 'To publish') }, lista.map(linea)));
  const listas = lista.filter((p) => !problemas(p, borrador(p)).length);
  cont.append(el('div', { class: 'cr-lineas__pie' }, [
    el('p', { class: 'cr-nota' }, [icon('info', 16), T('Al programar, el video sale de esta lista y lo ves en Programado.', 'Once scheduled, the video leaves this list and shows in Scheduled.')]),
    el('button', {
      type: 'button', class: 'btn btn-primary cr-todas', disabled: !listas.length,
      text: T(`Programar los que están listos (${listas.length})`, `Schedule the ready ones (${listas.length})`),
      onclick: (ev) => programarListos(listas.map((p) => p.id), ev.currentTarget),
    }),
  ]));
}
async function programarListos(ids, boton) {
  boton.disabled = true;
  let n = 0;
  for (const id of ids) {
    // eslint-disable-next-line no-await-in-loop
    if (await programar(id, { navegar: false, aviso: false })) n++;
  }
  toast(T(`${n} ${n === 1 ? 'pieza programada' : 'piezas programadas'}. Las ves en Programado.`, `${n} scheduled. See them in Scheduled.`), 'success', 6000);
  pedirPintado();
}
function linea(p) {
  const b = borrador(p);
  const e = estadoDe(p, b);
  const s = subidas.get(p.id);
  const conect = redesConectadas(p);
  const probs = e.k === 'subiendo' || e.k === 'error' ? [] : problemas(p, b);

  const titulo = el('input', {
    type: 'text', class: 'input cr-l__titulo', value: b.titulo, maxlength: '120',
    'aria-label': T('Título', 'Title'), dataset: { foco: `t:${p.id}` },
  });
  titulo.addEventListener('input', () => { b.titulo = titulo.value; });
  titulo.addEventListener('change', () => guardarBorrador(p.id));

  const cuenta = el('span', { class: 'cr-tags' });
  const cinco = el('button', { type: 'button', class: 'cr-cinco', text: T('Dejar solo 5', 'Keep only 5') });
  const desc = el('textarea', {
    class: 'textarea cr-l__desc', rows: '2', 'aria-label': T('Descripción', 'Description'),
    placeholder: T('Escribe la descripción o pídesela a la IA', 'Write the description or ask the AI'),
    dataset: { foco: `d:${p.id}` },
  });
  desc.value = b.texto;
  const pintarCuenta = () => {
    const c = contadorTags(desc.value);
    cuenta.className = `cr-tags ${c.clase}`;
    cuenta.textContent = c.txt;
    cinco.hidden = !c.pasa;
  };
  desc.addEventListener('input', () => { b.texto = desc.value; pintarCuenta(); });
  desc.addEventListener('change', () => guardarBorrador(p.id));
  cinco.addEventListener('click', () => { b.texto = dejarCinco(desc.value); desc.value = b.texto; pintarCuenta(); guardarBorrador(p.id); });
  pintarCuenta();

  const redes = el('div', { class: 'cr-l__redes', role: 'group', 'aria-label': T('Redes', 'Networks') });
  if (!conect.length) {
    redes.append(el('a', { class: 'cr-link', href: '#/redes', text: T('Conecta tus redes', 'Connect your networks'), onclick: (ev) => { ev.preventDefault(); irA('redes'); } }));
  } else {
    const todas = conect.every((r) => b.redes.has(r.k));
    redes.append(chip({
      texto: T('Todas', 'All'), activo: todas,
      onClick: () => { b.redes = todas ? new Set() : new Set(conect.map((r) => r.k)); guardarBorrador(p.id); pedirPintado(); },
    }));
    for (const r of conect) {
      redes.append(chip({
        texto: r.corto, aria: r.nombre, activo: b.redes.has(r.k), clase: 'cr-chip--red',
        onClick: () => { if (b.redes.has(r.k)) b.redes.delete(r.k); else b.redes.add(r.k); guardarBorrador(p.id); pedirPintado(); },
      }));
    }
  }

  const sel = el('select', { class: 'select cr-l__cuando', 'aria-label': T('Cuándo', 'When'), dataset: { foco: `c:${p.id}` } }, [
    el('option', { value: 'mejor', text: `${T('Mejor hora', 'Best time')} · ${(() => { const c = sugerenciaPara(p); return cuandoBonito(c.fecha, c.hora); })()}` }),
    el('option', { value: 'ahora', text: T('Ahora', 'Now') }),
    el('option', { value: 'otra', text: T('Elegir día y hora', 'Pick day and time') }),
  ]);
  sel.value = b.cuando;
  sel.addEventListener('change', () => {
    b.cuando = sel.value;
    if (b.cuando === 'otra' && !b.fechaHora) { const c = sugerenciaPara(p); b.fechaHora = `${c.fecha}T${c.hora}`; }
    pedirPintado();
  });
  const fecha = b.cuando === 'otra' ? campoFecha(b, `f:${p.id}`) : null;

  const listo = !probs.length && e.k !== 'subiendo' && e.k !== 'error';
  let boton;
  if (e.k === 'error') {
    boton = s && s.file
      ? el('button', { type: 'button', class: 'btn', text: T('Reintentar', 'Retry'), onclick: () => reintentar(p.id) })
      : el('button', { type: 'button', class: 'btn', text: T('Quitar', 'Remove'), onclick: (ev) => quitarPieza(p.id, ev.currentTarget) });
  } else {
    boton = el('button', {
      type: 'button', class: `btn${listo ? ' btn-primary' : ''}`, disabled: e.k === 'subiendo',
      text: b.cuando === 'ahora' ? T('Publicar ahora', 'Publish now') : T('Programar', 'Schedule'),
      onclick: async (ev) => {
        const btn = ev.currentTarget;
        btn.disabled = true;
        const ok = await programar(p.id, { navegar: false });
        if (!ok) btn.disabled = false;
        pedirPintado();
      },
    });
  }

  const avisos = probs.length ? el('div', { class: 'cr-l__avisos' }, probs.slice(0, 3).map((x) => (x.accion
    ? el('button', { type: 'button', class: 'cr-aviso is-accion', onclick: x.accion }, [x.txt, ' ', el('span', { class: 'cr-aviso__ir', text: T('Elegir', 'Choose') })])
    : el('span', { class: 'cr-aviso', text: x.txt })))) : null;

  return el('li', { class: `cr-linea is-${e.k}`, dataset: { id: p.id } }, [
    el('button', { type: 'button', class: 'cr-l__mini', onclick: () => abrirPublicar(p.id), 'aria-label': T(`Abrir ${p.title}`, `Open ${p.title}`) }, [mini(p, 'cr-mini--linea')]),
    el('div', { class: 'cr-l__col cr-l__col--titulo' }, [
      el('span', { class: 'cr-l__lbl', text: T('Título', 'Title') }),
      titulo,
      e.k === 'subiendo'
        ? el('span', { class: 'cr-l__meta' }, [el('span', { dataset: { pct: p.id }, text: e.txt }), barra(p.id, s.pct, p.title)])
        : (e.k === 'error' ? el('span', { class: 'cr-l__meta is-error', text: e.txt }) : null),
    ]),
    el('div', { class: 'cr-l__col cr-l__col--desc' }, [
      el('span', { class: 'cr-l__lbl', text: T('Descripción', 'Description') }),
      desc,
      el('div', { class: 'cr-l__fila' }, [cuenta, cinco, botonIA(p.id, (txt) => { b.texto = txt; guardarBorrador(p.id); pedirPintado(); }, 'is-chico')]),
    ]),
    el('div', { class: 'cr-l__col' }, [el('span', { class: 'cr-l__lbl', text: T('Redes', 'Networks') }), redes]),
    el('div', { class: 'cr-l__col cr-l__col--cuando' }, [el('span', { class: 'cr-l__lbl', text: T('Cuándo', 'When') }), sel, fecha]),
    el('div', { class: 'cr-l__acc' }, [
      boton,
      el('button', { type: 'button', class: 'cr-l__quitar', 'aria-label': T(`Quitar ${p.title}`, `Remove ${p.title}`), title: T('Quitar', 'Remove'), onclick: (ev) => quitarPieza(p.id, ev.currentTarget) }, [icon('trash', 18)]),
    ]),
    avisos,
  ]);
}
function campoFecha(b, foco) {
  const ahora = ahoraCancun();
  const inp = el('input', {
    type: 'datetime-local', class: 'input cr-fecha', value: b.fechaHora || '', min: `${ahora.fecha}T${ahora.hora}`,
    'aria-label': T('Día y hora (hora de Cancún)', 'Day and time (Cancun time)'), dataset: { foco },
  });
  inp.addEventListener('change', () => { b.fechaHora = inp.value; pedirPintado(); });
  return el('span', { class: 'cr-fecha__wrap' }, [inp, el('span', { class: 'cr-fecha__tz', text: T('Hora de Cancún', 'Cancun time') })]);
}

// ── Hoja "Publicar" (teléfono y compu) ───────────────────────────────────────
function abrirPublicar(id) {
  const p0 = pieza(id);
  if (!p0) return;
  const b = borrador(p0);
  const programada = p0.status === 'programado' || p0.status === 'publicando';
  let ocupado = false;
  let offStore = null;
  openSheet({
    title: programada ? T('Cambiar', 'Change') : T('Publicar', 'Publish'),
    mode: 'form',
    onClose: () => {
      if (offStore) offStore();
      if (!ocupado && pieza(id)) guardarBorrador(id);
      pedirPintado();
    },
    build(body, close) {
      body.classList.add('cr-pub');
      const p = () => pieza(id) || p0;
      const s = subidas.get(id);

      // Video + título
      const titulo = el('input', { id: `cr-t-${id}`, type: 'text', class: 'input', value: b.titulo, maxlength: '120' });
      titulo.addEventListener('input', () => { b.titulo = titulo.value; });
      const dur = duraciones.get(id);
      const meta = [dur ? fmtDur(dur) : null, esFoto(p0) ? T('foto', 'photo') : T('video', 'video'), T('original guardado', 'original kept')].filter(Boolean).join(' · ');
      // En un video, la miniatura ES el botón de la portada (como en Instagram).
      const cara = esFoto(p0)
        ? mini(p0, 'cr-mini--pub')
        : el('button', { type: 'button', class: 'cr-pub__cover', onclick: () => abrirPortadaDe(id) }, [
          mini(p0, 'cr-mini--pub'),
          el('span', { class: 'cr-pub__cover-t', text: T('Editar portada', 'Edit cover') }),
        ]);
      const arriba = el('div', { class: 'cr-pub__arriba' }, [
        cara,
        el('div', { class: 'cr-pub__campos' }, [
          el('label', { class: 'cr-lbl', for: `cr-t-${id}`, text: T('Título', 'Title') }),
          titulo,
          el('span', { class: 'cr-pub__meta', text: s && s.estado === 'subiendo' ? T(`Subiendo · ${s.pct} %`, `Uploading · ${s.pct}%`) : meta }),
        ]),
      ]);

      // Descripción + hashtags + IA
      const cuenta = el('span', { class: 'cr-tags' });
      const cinco = el('button', { type: 'button', class: 'cr-cinco', text: T('Dejar solo 5', 'Keep only 5') });
      const desc = el('textarea', {
        id: `cr-d-${id}`, class: 'textarea cr-pub__desc', rows: '4',
        placeholder: T('Escribe de qué trata y qué quieres que hagan. Máximo 5 hashtags.', 'Write what it is about and what you want people to do. 5 hashtags max.'),
      });
      desc.value = b.texto;
      const pintarCuenta = () => {
        const c = contadorTags(desc.value);
        cuenta.className = `cr-tags ${c.clase}`;
        cuenta.textContent = c.txt;
        cinco.hidden = !c.pasa;
      };
      desc.addEventListener('input', () => { b.texto = desc.value; pintarCuenta(); pintarPie(); });
      cinco.addEventListener('click', () => { b.texto = dejarCinco(desc.value); desc.value = b.texto; pintarCuenta(); pintarPie(); });
      pintarCuenta();
      const bloqueDesc = el('div', { class: 'cr-pub__bloque' }, [
        el('div', { class: 'cr-pub__fila' }, [el('label', { class: 'cr-lbl', for: `cr-d-${id}`, text: T('Descripción', 'Description') }), cuenta]),
        desc,
        el('div', { class: 'cr-pub__fila cr-pub__fila--izq' }, [
          botonIA(id, (txt) => { b.texto = txt; desc.value = txt; pintarCuenta(); pintarPie(); }),
          cinco,
        ]),
      ]);

      const cajaRedes = el('fieldset', { class: 'cr-pub__bloque cr-pub__set' });
      const cajaCanales = el('div', { class: 'cr-pub__canales' });
      const cajaCuando = el('fieldset', { class: 'cr-pub__bloque cr-pub__set' });
      const avisos = el('div', { class: 'cr-pub__avisos', role: 'alert' });

      function pintarRedes() {
        cajaRedes.replaceChildren(el('legend', { class: 'cr-lbl', text: T('Dónde se publica', 'Where it goes out') }));
        const conect = redesConectadas(p());
        const fila = el('div', { class: 'cr-chips' });
        if (conect.length) {
          const todas = conect.every((r) => b.redes.has(r.k));
          fila.append(chip({ texto: T('Todas', 'All'), activo: todas, onClick: () => { b.redes = todas ? new Set() : new Set(conect.map((r) => r.k)); pintarRedes(); pintarCanales(); pintarPie(); } }));
          for (const r of conect) {
            fila.append(chip({
              texto: [iconMarca(ICONO_RED[r.k], 16), r.nombre].filter(Boolean), activo: b.redes.has(r.k),
              onClick: () => { if (b.redes.has(r.k)) b.redes.delete(r.k); else b.redes.add(r.k); pintarRedes(); pintarCanales(); pintarPie(); },
            }));
          }
        }
        cajaRedes.append(fila);
        const c = marca();
        const faltan = REDES.filter((r) => !conectada(r, c) && !(r.soloVideo && esFoto(p())));
        if (faltan.length) {
          cajaRedes.append(el('p', { class: 'cr-pub__falta' }, [
            conect.length
              ? T(`${faltan.map((r) => r.nombre).join(', ')}: sin conectar. `, `${faltan.map((r) => r.nombre).join(', ')}: not connected. `)
              : T('Aún no conectas ninguna red. ', 'You have not connected any network yet. '),
            el('a', { href: '#/redes', text: T('Conectar', 'Connect'), onclick: (ev) => { ev.preventDefault(); close({ source: 'done' }); irA('redes'); } }),
          ]));
        }
      }
      // TikTok y YouTube piden su decisión aquí mismo.
      function pintarCanales() {
        cajaCanales.replaceChildren();
        const actual = p();
        const filaCanal = (nombre, resumen, listo, abrir) => el('div', { class: `cr-canal${listo ? '' : ' is-falta'}` }, [
          iconMarca(nombre === 'TikTok' ? 'tiktok' : 'youtube', 18),
          el('span', { class: 'cr-canal__txt' }, [el('b', { text: nombre }), el('span', { text: resumen })]),
          el('button', { type: 'button', class: 'cr-btn', text: listo ? T('Cambiar', 'Change') : T('Elegir', 'Choose'), onclick: abrir }),
        ]);
        if (b.redes.has('tt')) cajaCanales.append(filaCanal('TikTok', resumenTikTok(actual), tiktokListo(actual), () => abrirTikTok(id, () => { pintarCanales(); pintarPie(); })));
        if (b.redes.has('yt')) cajaCanales.append(filaCanal('YouTube', resumenYouTube(actual), youtubeListo(actual), () => abrirYouTube(id, () => { pintarCanales(); pintarPie(); })));
        cajaCanales.hidden = !cajaCanales.childElementCount;
      }
      function pintarCuando() {
        cajaCuando.replaceChildren(el('legend', { class: 'cr-lbl', text: T('Cuándo', 'When') }));
        const sug = sugerenciaPara(p());
        const ops = [
          ['ahora', T('Ahora', 'Now'), T('sale en un minuto', 'goes out in a minute')],
          ['mejor', `${T('Mejor hora', 'Best time')} · ${cuandoBonito(sug.fecha, sug.hora)}`, T('sugerida', 'suggested')],
          ['otra', T('Elegir día y hora', 'Pick day and time'), ''],
        ];
        const lista = el('div', { class: 'cr-cuando' });
        for (const [k, txt, pista] of ops) {
          lista.append(el('button', {
            type: 'button', class: `cr-cuando__op${b.cuando === k ? ' is-on' : ''}`, 'aria-pressed': b.cuando === k ? 'true' : 'false',
            onclick: () => {
              b.cuando = k;
              if (k === 'otra' && !b.fechaHora) b.fechaHora = `${sug.fecha}T${sug.hora}`;
              pintarCuando(); pintarPie();
            },
          }, [el('span', { text: txt }), pista ? el('span', { class: 'cr-cuando__pista', text: pista }) : null]));
        }
        cajaCuando.append(lista);
        if (b.cuando === 'otra') {
          const campo = campoFecha(b, `pf:${id}`);
          campo.querySelector('input').addEventListener('change', () => pintarPie());
          cajaCuando.append(campo);
        }
      }

      const pie = el('div', { class: 'sheet__footer cr-pub__pie' });
      function pintarPie() {
        const actual = p();
        const publicando = actual.status === 'publicando';
        const cta = el('button', { type: 'button', class: 'btn btn-primary sheet-cta cr-pub__cta', disabled: publicando || ocupado });
        let texto;
        if (publicando) texto = T('Se está publicando…', 'Publishing…');
        else if (b.cuando === 'ahora') texto = T('Publicar ahora', 'Publish now');
        else {
          const c = cuandoDe(actual, b);
          texto = programada
            ? T('Guardar cambios', 'Save changes')
            : (c ? `${T('Programar', 'Schedule')} · ${cuandoBonito(c.fecha, c.hora)}` : T('Programar', 'Schedule'));
        }
        cta.textContent = texto;
        cta.addEventListener('click', async () => {
          if (ocupado) return;
          const ahoraP = p();
          await asegurarMedio(ahoraP);
          const probs = problemas(ahoraP, b);
          avisos.replaceChildren(...probs.map((x) => (x.accion
            ? el('button', { type: 'button', class: 'cr-aviso is-accion', onclick: x.accion }, [x.txt, ' ', el('span', { class: 'cr-aviso__ir', text: T('Elegir', 'Choose') })])
            : el('span', { class: 'cr-aviso', text: x.txt }))));
          if (probs.length) {
            const solo = probs.length === 1 && probs[0].accion;
            if (solo) solo();
            return;
          }
          ocupado = true;
          cta.disabled = true;
          cta.textContent = b.cuando === 'ahora' ? T('Publicando… (hasta 2 min)', 'Publishing… (up to 2 min)') : T('Programando…', 'Scheduling…');
          // "Ahora" lleva a Publicado si salió, o a Programado con el motivo si no.
          const ahora = b.cuando === 'ahora';
          const ok = await programar(id, { navegar: ahora, aviso: ahora });
          if (!ok) { ocupado = false; pintarPie(); return; }
          close({ source: 'done' });
          if (!ahora) irA('programado', { recien: id });
        });
        const quitar = programada && !publicando
          ? el('button', {
            type: 'button', class: 'btn', text: T('Quitar de programado', 'Unschedule'),
            onclick: async () => {
              ocupado = true;
              if (await quitarDeProgramado(id)) { close({ source: 'done' }); irA('subir'); } else ocupado = false;
            },
          })
          : null;
        pie.replaceChildren(...[quitar, cta].filter(Boolean));
      }

      pintarRedes(); pintarCanales(); pintarCuando(); pintarPie();
      body.append(arriba, bloqueDesc, cajaRedes, cajaCanales, cajaCuando, avisos, pie);
      // Las hojas de TikTok/YouTube guardan en la pieza: se refleja aquí.
      offStore = store.subscribe(['posts'], () => { pintarCanales(); pintarPie(); });
      requestAnimationFrame(() => {
        const nodo = body.querySelector('.cr-mini:not([data-lleno])');
        if (nodo) llenarMini(nodo);
      });
    },
  });
}

// ── Hoja "Escribir con IA" ───────────────────────────────────────────────────
function abrirIA(id, alUsar) {
  const p = pieza(id);
  if (!p) return;
  let tono = 'cercano';
  let meta = 'guardar';
  let propuesta = null;
  let cargando = false;
  const tituloIA = String(p.title || '').trim();
  const generico = /^(img|dsc|mov|vid|pxl|video|reel|clip|foto|photo)[\s_-]*\d[\d\s_-]*$/i.test(tituloIA) || /whatsapp/i.test(tituloIA);
  openSheet({
    title: T('Escribir con IA', 'Write with AI'),
    mode: 'form',
    build(body, close) {
      body.classList.add('cr-ia');
      const tema = el('textarea', { id: `cr-ia-${id}`, class: 'textarea', rows: '3', placeholder: T('Ej.: 3 ajustes de postura que puedes hacer en tu escritorio', 'E.g.: 3 posture tweaks you can do at your desk') });
      tema.value = generico ? '' : (p.title || '');
      const tonos = el('div', { class: 'cr-chips', role: 'group', 'aria-label': T('Tono', 'Tone') });
      const metas = el('div', { class: 'cr-chips', role: 'group', 'aria-label': T('Qué quieres que hagan', 'What you want them to do') });
      const resultado = el('div', { class: 'cr-ia__res', 'aria-live': 'polite' });
      const error = el('p', { class: 'cr-ia__error', role: 'alert' });
      const pie = el('div', { class: 'sheet__footer cr-ia__pie' });

      function pintarChips() {
        tonos.replaceChildren(...TONOS.map(([k, t]) => chip({ texto: t, activo: tono === k, onClick: () => { tono = k; pintarChips(); } })));
        metas.replaceChildren(...METAS.map(([k, t]) => chip({ texto: t, activo: meta === k, onClick: () => { meta = k; pintarChips(); } })));
      }
      function pintarRes() {
        resultado.replaceChildren();
        if (!propuesta) { resultado.hidden = true; return; }
        resultado.hidden = false;
        resultado.append(
          el('div', { class: 'cr-pub__fila' }, [el('b', { class: 'cr-lbl', text: T('Así quedaría', 'It would look like this') }), el('span', { class: 'cr-tags is-ok', text: T(`${propuesta.hashtags.length} de 5 hashtags`, `${propuesta.hashtags.length} of 5 hashtags`) })]),
          el('p', { class: 'cr-ia__cap', text: propuesta.caption }),
          el('p', { class: 'cr-ia__tags', text: propuesta.hashtags.join(' ') }),
        );
      }
      async function escribir() {
        if (cargando) return;
        const t = tema.value.trim();
        if (t.length < 3) { error.textContent = T('Cuéntame en una frase de qué trata.', 'Tell me in one sentence what it is about.'); tema.focus(); return; }
        error.textContent = '';
        cargando = true;
        pintarPie();
        try {
          const r = await api.post(`/posts/${encodeURIComponent(id)}/ia-descripcion`, { tema: t, tono, meta }, { timeout: 120000 });
          const tags = (Array.isArray(r && r.hashtags) ? r.hashtags : []).slice(0, MAX_TAGS);
          propuesta = { caption: String((r && r.caption) || '').trim(), hashtags: tags };
          if (!propuesta.caption) throw new Error(T('La IA no devolvió texto. Intenta otra vez.', 'The AI returned no text. Try again.'));
        } catch (e) {
          error.textContent = (e && e.message) || T('No se pudo escribir. Intenta otra vez.', 'Could not write it. Try again.');
        } finally {
          cargando = false;
          pintarRes();
          pintarPie();
        }
      }
      function pintarPie() {
        const botones = [];
        if (propuesta) {
          botones.push(el('button', { type: 'button', class: 'btn', disabled: cargando, text: cargando ? T('Escribiendo…', 'Writing…') : T('Otra versión', 'Another version'), onclick: escribir }));
          botones.push(el('button', {
            type: 'button', class: 'btn btn-primary sheet-cta', disabled: cargando, text: T('Usar esta descripción', 'Use this description'),
            onclick: () => {
              const txt = `${propuesta.caption}\n\n${propuesta.hashtags.join(' ')}`.trim();
              close({ source: 'done' });
              if (alUsar) alUsar(txt);
            },
          }));
        } else {
          botones.push(el('button', { type: 'button', class: 'btn', text: T('Cancelar', 'Cancel'), onclick: () => close({ source: 'cancel' }) }));
          botones.push(el('button', { type: 'button', class: 'btn btn-primary sheet-cta', disabled: cargando, text: cargando ? T('Escribiendo…', 'Writing…') : T('Escribir', 'Write'), onclick: escribir }));
        }
        pie.replaceChildren(...botones);
      }
      pintarChips(); pintarRes(); pintarPie();
      body.append(
        el('p', { class: 'cr-sub', text: T('Tres preguntas y te propongo la descripción con 5 hashtags.', 'Three questions and I will suggest the description with 5 hashtags.') }),
        el('label', { class: 'cr-lbl', for: `cr-ia-${id}`, text: T('1 · ¿De qué trata el video?', '1 · What is the video about?') }),
        tema,
        el('span', { class: 'cr-lbl', text: T('2 · ¿Qué tono?', '2 · Which tone?') }),
        tonos,
        el('span', { class: 'cr-lbl', text: T('3 · ¿Qué quieres que haga quien lo vea?', '3 · What should viewers do?') }),
        metas,
        error,
        resultado,
        pie,
      );
    },
  });
}

// ── PROGRAMADO ────────────────────────────────────────────────────────────────
// Los mensajes del publicador hablan de "su ficha" (lenguaje de agencia): para
// el creador eso es la sección Redes. Y sin guiones largos.
function limpiarError(e) {
  return String(e || '').replace(/\s*—\s*/g, ': ').replace(/desde su ficha( de la marca| del cliente)?/gi, 'en Redes').replace(/[.\s]+$/, '');
}
function errorDe(p) {
  return limpiarError(p.publish_error || p.fb_error || p.tt_error || p.yt_error || p.li_error || '');
}
function redesDePieza(p) {
  const set = new Set();
  const c = marca();
  for (const r of REDES) {
    const on = r.k === 'ig' ? (p.also_instagram == null ? conectada(r, c) : Number(p.also_instagram) === 1) : Number(p[r.campo]) === 1;
    if (on) set.add(r.k);
  }
  return set;
}
function construirProgramado(cont) {
  const lista = piezas()
    .filter((p) => p.status === 'programado' || p.status === 'publicando')
    .sort((a, b) => `${a.publish_date || '9999'} ${a.publish_time || '23:59'}`.localeCompare(`${b.publish_date || '9999'} ${b.publish_time || '23:59'}`));
  cont.append(cabecera(T('Programado', 'Scheduled'), lista.length ? T(`${lista.length} ${lista.length === 1 ? 'programado' : 'programados'}`, `${lista.length} scheduled`) : null));
  const recien = params.recien ? lista.find((p) => p.id === params.recien) : null;
  if (recien) {
    cont.append(el('p', { class: 'cr-ok', role: 'status' }, [
      icon('check', 18),
      el('span', {}, [el('b', { text: recien.title }), T(` sale ${cuandoBonito(recien.publish_date, recien.publish_time || '11:00')}. Ya no está en Subir.`, ` goes out ${cuandoBonito(recien.publish_date, recien.publish_time || '11:00')}. It left Upload.`)]),
    ]));
  }
  // Tira de la semana (lunes a domingo), con punto en los días que tienen algo.
  const hoy = ahoraCancun().fecha;
  const dow = (new Date(`${hoy}T12:00:00Z`).getUTCDay() + 6) % 7;
  const lunes = sumarDias(hoy, -dow);
  const conAlgo = new Set(lista.map((p) => p.publish_date));
  const loc = isEN ? 'en-US' : 'es-MX';
  cont.append(el('div', { class: 'cr-semana', role: 'group', 'aria-label': T('Esta semana', 'This week') }, Array.from({ length: 7 }, (_, i) => {
    const f = sumarDias(lunes, i);
    const d = new Date(`${f}T12:00:00Z`);
    const nombre = d.toLocaleDateString(loc, { weekday: 'short', timeZone: 'UTC' }).replace('.', '');
    return el('button', {
      type: 'button', class: `cr-dia${f === hoy ? ' is-hoy' : ''}${conAlgo.has(f) ? ' is-algo' : ''}`, 'aria-current': f === hoy ? 'date' : null,
      'aria-label': `${fechaLarga(f)}${conAlgo.has(f) ? T(', con publicaciones', ', with posts') : ''}`,
      onclick: () => { const g = rootEl && rootEl.querySelector(`[data-dia="${f}"]`); if (g) g.scrollIntoView({ behavior: 'smooth', block: 'start' }); },
    }, [el('span', { class: 'cr-dia__n', text: nombre }), el('span', { class: 'cr-dia__num', text: String(d.getUTCDate()) }), el('span', { class: 'cr-dia__punto', 'aria-hidden': 'true' })]);
  })));
  if (!lista.length) {
    cont.append(el('div', { class: 'cr-vacio' }, [
      el('p', { class: 'cr-vacio__t', text: T('Nada programado todavía.', 'Nothing scheduled yet.') }),
      el('p', { class: 'cr-sub', text: T('Ve a Subir, elige un video y prográmalo. Aquí lo verás con su día y hora.', 'Go to Upload, pick a video and schedule it. You will see it here with its day and time.') }),
      el('button', { type: 'button', class: 'btn btn-primary', text: T('Ir a Subir', 'Go to Upload'), onclick: () => irA('subir') }),
    ]));
    return;
  }
  const grupos = new Map();
  for (const p of lista) {
    const f = p.publish_date || '';
    if (!grupos.has(f)) grupos.set(f, []);
    grupos.get(f).push(p);
  }
  for (const [f, items] of grupos) {
    let titulo;
    if (!f) titulo = T('SIN FECHA', 'NO DATE');
    else if (f < hoy) titulo = `${T('SE ATRASÓ', 'OVERDUE')} · ${fechaLarga(f).toUpperCase()}`;
    else if (f === hoy) titulo = `${T('HOY', 'TODAY')} · ${fechaLarga(f).toUpperCase()}`;
    else if (f === sumarDias(hoy, 1)) titulo = `${T('MAÑANA', 'TOMORROW')} · ${fechaLarga(f).toUpperCase()}`;
    else titulo = fechaLarga(f).toUpperCase();
    cont.append(el('section', { class: 'cr-grupo', dataset: { dia: f }, 'aria-label': titulo }, [
      el('h2', { class: 'cr-grupo__t', text: titulo }),
      ...items.map(itemProgramado),
    ]));
  }
}
function itemProgramado(p) {
  const err = errorDe(p);
  const publicando = p.status === 'publicando';
  const atorada = Number(p.publish_attempts || 0) >= 5;
  const redes = nombresRedes(redesDePieza(p)) || T('Sin redes', 'No networks');
  return el('div', { class: `cr-prog${err ? ' is-error' : ''}` }, [
    el('button', { type: 'button', class: 'cr-prog__mini', onclick: () => abrirPublicar(p.id), 'aria-label': T(`Cambiar ${p.title}`, `Change ${p.title}`), disabled: publicando }, [mini(p, 'cr-mini--prog')]),
    el('div', { class: 'cr-prog__txt' }, [
      el('b', { class: 'cr-prog__t', text: p.title || T('Sin título', 'Untitled') }),
      el('span', { class: 'cr-prog__s', text: `${horaBonita(p.publish_time || '11:00')} · ${redes}` }),
      publicando ? el('span', { class: 'cr-prog__e is-pub', text: T('Publicándose ahora…', 'Publishing now…') }) : null,
      !publicando && err ? el('span', { class: 'cr-prog__e', text: `${atorada ? T('Se detuvo tras 5 intentos', 'Stopped after 5 tries') : T('No salió', 'Did not go out')}: ${err}` }) : null,
    ]),
    publicando ? null : el('div', { class: 'cr-prog__acc' }, [
      err && /reconect|caduc|venci|expir|permis/i.test(err)
        ? el('button', { type: 'button', class: 'cr-btn cr-btn--aviso', text: T('Ir a Redes', 'Go to Networks'), onclick: () => irA('redes') })
        : null,
      el('button', { type: 'button', class: 'cr-btn', text: T('Cambiar', 'Change'), onclick: () => abrirPublicar(p.id) }),
    ]),
  ]);
}

// ── PUBLICADO ─────────────────────────────────────────────────────────────────
function redesPublicadas(p) {
  const out = [];
  if (p.published_media_id) out.push('ig');
  if (p.fb_post_id) out.push('fb');
  if (p.tt_post_id) out.push('tt');
  if (p.yt_video_id) out.push('yt');
  if (p.li_post_id) out.push('li');
  return out;
}
function construirPublicado(cont) {
  const lista = piezas()
    .filter((p) => p.status === 'publicado')
    .sort((a, b) => `${b.publish_date || ''} ${b.publish_time || ''}`.localeCompare(`${a.publish_date || ''} ${a.publish_time || ''}`));
  cont.append(cabecera(T('Publicado', 'Published'), lista.length ? T(`${lista.length} en total`, `${lista.length} total`) : null));
  if (!lista.length) {
    cont.append(el('div', { class: 'cr-vacio' }, [
      el('p', { class: 'cr-vacio__t', text: T('Aquí verás lo que ya salió.', 'What already went out shows here.') }),
      el('p', { class: 'cr-sub', text: T('Cuando una pieza se publica, pasa sola de Programado a esta cuadrícula.', 'When a piece is published, it moves from Scheduled to this grid by itself.') }),
    ]));
    return;
  }
  const presentes = REDES.filter((r) => lista.some((p) => redesPublicadas(p).includes(r.k)));
  if (filtroPublicado !== 'todas' && !presentes.some((r) => r.k === filtroPublicado)) filtroPublicado = 'todas';
  if (presentes.length > 1) {
    cont.append(el('div', { class: 'cr-chips', role: 'group', 'aria-label': T('Filtrar por red', 'Filter by network') }, [
      chip({ texto: T('Todas', 'All'), activo: filtroPublicado === 'todas', onClick: () => { filtroPublicado = 'todas'; pedirPintado(); } }),
      ...presentes.map((r) => chip({ texto: r.nombre, activo: filtroPublicado === r.k, onClick: () => { filtroPublicado = r.k; pedirPintado(); } })),
    ]));
  }
  const vis = filtroPublicado === 'todas' ? lista : lista.filter((p) => redesPublicadas(p).includes(filtroPublicado));
  cont.append(el('ul', { class: 'cr-grid', 'aria-label': T('Lo que ya salió', 'What went out') }, vis.map((p) => {
    const redes = redesPublicadas(p);
    const etiqueta = redes.length ? REDES.filter((r) => redes.includes(r.k)).map((r) => r.corto).join(' · ') : '';
    return el('li', { class: 'cr-tile' }, [
      el('a', { href: `#/post/${encodeURIComponent(p.id)}`, class: 'cr-tile__a', 'aria-label': `${p.title}${p.publish_date ? `, ${fechaCorta(p.publish_date)}` : ''}` }, [
        mini(p, 'cr-mini--tile'),
        el('span', { class: 'cr-tile__pie' }, [
          etiqueta ? el('span', { text: etiqueta }) : null,
          p.publish_date ? el('span', { text: fechaCorta(p.publish_date) }) : null,
        ]),
      ]),
    ]);
  })));
  cont.append(el('p', { class: 'cr-nota' }, [icon('info', 16), T('Toca una para ver sus detalles y en qué redes salió.', 'Tap one to see its details and where it went out.')]));
}

// ── REDES ─────────────────────────────────────────────────────────────────────
async function conectar(kind, clientId) {
  const url = `/api/marketing/${kind}/login?client_id=${encodeURIComponent(clientId)}${isEN ? '&lang=en' : ''}`;
  try {
    const r = await fetch(url, { credentials: 'include', redirect: 'manual' });
    if (r.status === 503) { toast(T('Esa red todavía no está lista en la app. Escríbenos y la activamos.', 'That network is not ready in the app yet. Message us and we will turn it on.'), 'error'); return; }
  } catch { /* sin red: que lo intente el navegador */ }
  window.location.href = url;
}
function construirRedes(cont) {
  const c = marca();
  const conect = REDES.filter((r) => conectada(r, c));
  cont.append(cabecera(T('Mis redes', 'My networks'), T(`${conect.length} de ${REDES.length} conectadas`, `${conect.length} of ${REDES.length} connected`)));
  cont.append(el('p', { class: 'cr-sub', text: T('Conecta tus cuentas una vez. La app publica por ti a la hora que elijas.', 'Connect your accounts once. The app posts for you at the time you choose.') }));
  const fallas = (c && c.conexion_falla) || {};
  cont.append(el('ul', { class: 'cr-redes', 'aria-label': T('Redes', 'Networks') }, REDES.map((r) => {
    const cuenta = r.cuenta(c);
    const falla = cuenta && fallas[r.k];
    let lado;
    if (falla) lado = el('button', { type: 'button', class: 'cr-btn cr-btn--aviso', text: T('Reconectar', 'Reconnect'), onclick: () => conectar(r.login, c.id) });
    else if (cuenta) lado = el('span', { class: 'cr-red__ok' }, [icon('check', 18), T('Lista', 'Ready')]);
    else lado = el('button', { type: 'button', class: 'cr-btn', text: T('Conectar', 'Connect'), onclick: () => conectar(r.login, c.id) });
    return el('li', { class: `cr-red${cuenta ? ' is-on' : ''}` }, [
      el('span', { class: 'cr-red__ico' }, [iconMarca(ICONO_RED[r.k], 22) || icon('link', 20)]),
      el('span', { class: 'cr-red__txt' }, [
        el('b', { text: r.nombre }),
        el('span', { text: falla ? T('Se venció el permiso: vuelve a conectarla.', 'Permission expired: connect it again.') : (cuenta || T('Sin conectar', 'Not connected')) }),
      ]),
      lado,
    ]);
  })));
  cont.append(
    el('p', { class: 'cr-nota' }, [icon('lock', 16), T('Tu contraseña nunca pasa por aquí: cada red te pide permiso en su propia página.', 'Your password never goes through here: each network asks for permission on its own page.')]),
    el('p', { class: 'cr-planear' }, [
      el('a', { href: '#/conexiones', text: T('Más opciones (desconectar, tablero de Pinterest)', 'More options (disconnect, Pinterest board)'), onclick: (ev) => { ev.preventDefault(); irA('conexiones'); } }),
    ]),
  );
}

// ── Pintado ───────────────────────────────────────────────────────────────────
const CONSTRUIR = { subir: construirSubir, programado: construirProgramado, publicado: construirPublicado, redes: construirRedes };

function pedirPintado() {
  if (rafPintar) return;
  rafPintar = requestAnimationFrame(() => { rafPintar = 0; pintar(); });
}
function pintar() {
  if (!rootEl) return;
  if (componiendo) { pintarPendiente = true; return; }
  // La compu edita en línea: el repintado no debe tirar lo que se está escribiendo.
  const act = document.activeElement;
  const clave = act && rootEl.contains(act) && act.dataset ? act.dataset.foco : null;
  const sel = clave && typeof act.selectionStart === 'number' ? [act.selectionStart, act.selectionEnd] : null;
  const nuevo = el('div', { class: 'cr-wrap' });
  if (!marca()) {
    nuevo.append(el('div', { class: 'cr-vacio' }, [el('p', { class: 'cr-sub', text: T('Elige tu marca arriba para ver esta sección.', 'Pick your brand at the top to see this section.') })]));
  } else if (st().loading && !(st().posts || []).length && seccion !== 'redes') {
    nuevo.append(el('div', { class: 'cr-cargando' }, [el('span', { class: 'spinner', 'aria-hidden': 'true' }), el('span', { class: 'muted', text: T('Cargando…', 'Loading…') })]));
  } else {
    try { CONSTRUIR[seccion](nuevo); } catch (e) {
      console.error('[creador]', e);
      nuevo.append(el('p', { class: 'cr-sub', text: T('Algo falló al pintar esta sección. Recarga la página.', 'Something failed drawing this section. Reload the page.') }));
    }
  }
  rootEl.replaceChildren(nuevo);
  rootEl.dataset.seccion = seccion;
  if (clave) {
    const n = rootEl.querySelector(`[data-foco="${CSS.escape(clave)}"]`);
    if (n) {
      n.focus({ preventScroll: true });
      if (sel && typeof n.setSelectionRange === 'function') { try { n.setSelectionRange(sel[0], sel[1]); } catch { /* select/fecha */ } }
    }
  }
  observarMinis();
}

function asegurarCss() {
  const ya = [...document.querySelectorAll('link[rel="stylesheet"]')].some((l) => (l.getAttribute('href') || '').includes('/marketing/css/creador.css'));
  if (ya) return;
  document.head.appendChild(el('link', { rel: 'stylesheet', href: '/marketing/css/creador.css?v=202612011145' }));
}

// Avisar antes de cerrar la pestaña con una subida a medias.
window.addEventListener('beforeunload', (e) => {
  if ([...subidas.values()].some((s) => s.estado === 'subiendo')) { e.preventDefault(); e.returnValue = ''; }
});
document.addEventListener('compositionstart', () => { componiendo = true; });
document.addEventListener('compositionend', () => {
  componiendo = false;
  if (pintarPendiente) { pintarPendiente = false; pedirPintado(); }
});
document.addEventListener('focusout', () => {
  if (!componiendo) return;
  componiendo = false;
  if (pintarPendiente) { pintarPendiente = false; pedirPintado(); }
});

/** Una de las cuatro secciones como vista del router. */
export function vista(nombre) {
  const sec = SECCIONES.includes(nombre) ? nombre : 'subir';
  return {
    id: sec,
    mount(host, c) {
      ctx = c;
      seccion = sec;
      params = (c && c.params) || {};
      asegurarCss();
      rootEl = el('div', { class: 'cr-root', dataset: { seccion: sec } });
      host.appendChild(rootEl);
      unsubs.push(store.subscribe(['posts', 'clients', 'activeClientId', 'loading'], pedirPintado));
      mqEscritorio = window.matchMedia('(min-width: 1024px)');
      const alCambiar = () => pedirPintado();
      mqEscritorio.addEventListener?.('change', alCambiar);
      unsubs.push(() => mqEscritorio.removeEventListener?.('change', alCambiar));
      // En la compu se guarda al salir de un campo; también al ocultar la pestaña.
      const alOcultar = () => { if (document.visibilityState === 'hidden') guardarPendientes(); };
      document.addEventListener('visibilitychange', alOcultar);
      unsubs.push(() => document.removeEventListener('visibilitychange', alOcultar));
      pintar();
    },
    onParams(p) {
      params = p || {};
      pedirPintado();
    },
    unmount() {
      guardarPendientes();
      for (const u of unsubs) { try { u(); } catch { /* noop */ } }
      unsubs = [];
      if (observador) { observador.disconnect(); observador = null; }
      if (rafPintar) { cancelAnimationFrame(rafPintar); rafPintar = 0; }
      rootEl = null;
      ctx = null;
    },
  };
}
