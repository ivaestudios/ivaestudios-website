// ============================================================================
// IVAE Marketing — "Subir videos" de la AGENCIA: cada video se une solo a su
// pieza del calendario (1-dic-2026).
//
// Pedido de la dueña: "para las agencias es diferente: crean el calendario
// antes; cuando se sube el contenido se tiene que sincronizar con el
// calendario. Si el video es de una pieza, se unen. Si es contenido nuevo, se
// tiene que crear en el calendario con su descripción, guion y todo. Y te tiene
// que avisar: estos videos son nuevos y estos guiones no tienen video".
// Es el diseño v3 que Vianey aprobó el 22-nov ("Subir videos que se colocan
// solos"), validado ese día con 138 videos reales (133 bien, 0 mal).
//
// Cómo funciona: por cada video el navegador saca audio y 4 fotos
// (lib/sincronizar.js), el servidor lo reconoce (POST /sincronizar/analizar) y:
//   · "auto"      → se sube a su pieza (o a su entregable vinculado) solo.
//   · "nuevo"     → se crea su pieza con guion y descripción (POST
//                   /sincronizar/nueva) y luego se sube.
//   · "duda" o "reemplazo" → se PREGUNTA: nunca se pisa ni se coloca mal sin avisar.
// Arriba, el aviso: cuántos se unieron, cuáles son nuevos, cuáles faltan por
// confirmar y qué guiones del mes siguen sin video.
// ============================================================================
import { el, toast, api, contentTypeLabel } from '../api.js?v=202612010149';
import * as store from '../shell/store.js?v=202612010149';
import { icon } from '../shell/icons.js?v=202612010149';
import { T, isEN } from '../shell/i18n.js?v=202612010149';
import { openSheet, confirmar } from '../shell/sheet.js?v=202612010149';
import { multipartUpload, screenVideoFiles, msgUnplayable, msgHevc } from '../lib/video-upload.js?v=202612010149';
import { leerVideo } from '../lib/sincronizar.js?v=202612010149';

// Una tanda por marca y mes: si se cierra la hoja, sigue trabajando y al volver
// a abrirla se ve cómo va.
const tandas = new Map();
let secuencia = 0;

function tandaDe(marcaId, mes) {
  const clave = `${marcaId}|${mes}`;
  if (!tandas.has(clave)) {
    tandas.set(clave, { clave, marcaId, mes, items: [], piezas: null, oyentes: new Set(), leyendo: false, cola: Promise.resolve() });
  }
  return tandas.get(clave);
}
function avisar(t) { for (const fn of t.oyentes) { try { fn(); } catch { /* noop */ } } }

// Estados terminales de un video.
const TERMINA = new Set(['listo', 'error', 'deshecho']);
const ocupado = (it) => !TERMINA.has(it.estado) && it.estado !== 'pregunta';

function fechaCorta(ymd) {
  if (!ymd) return T('sin fecha', 'no date');
  const d = new Date(`${ymd}T12:00:00Z`);
  return d.toLocaleDateString(isEN ? 'en-US' : 'es-MX', { day: 'numeric', month: 'short', timeZone: 'UTC' }).replace('.', '');
}
function nombrePieza(c) {
  if (!c) return '';
  const tipo = contentTypeLabel(c.tipo || 'reel');
  return `${tipo}${c.numero ? ` ${c.numero}` : ''} · ${String(c.titulo || T('Sin título', 'Untitled')).replace(/^(reel|pauta|historia|tiktok)\s*[·:-]\s*/i, '')} · ${fechaCorta(c.fecha)}`;
}

async function cargarPiezas(t) {
  try {
    const r = await api.get(`/sincronizar/estado?client_id=${encodeURIComponent(t.marcaId)}&mes=${encodeURIComponent(t.mes)}`);
    t.piezas = (r && r.piezas) || [];
  } catch { t.piezas = t.piezas || []; }
  avisar(t);
}

// ── El trabajo: leer → reconocer → (crear) → subir ───────────────────────────
async function agregarArchivos(t, lista, ganchos) {
  const revision = await screenVideoFiles([...(lista || [])]);
  if (revision.noVideo.length) toast(T(`${revision.noVideo.length === 1 ? 'Ese archivo no es video' : `${revision.noVideo.length} archivos no son video`}.`, 'Some files are not videos.'), 'error');
  if (revision.unplayable.length) toast(msgUnplayable(revision.unplayable), 'error', 8000);
  let ok = revision.ok;
  if (revision.hevc.length && !(await confirmar({ title: msgHevc(revision.hevc), accion: T('Subir de todos modos', 'Upload anyway') }))) {
    ok = ok.filter((f) => !revision.hevc.includes(f));
  }
  for (const f of ok) {
    t.items.push({ id: ++secuencia, file: f, nombre: f.name, estado: 'en-fila', pct: 0, foto: null, resultado: null, destino: null, postId: null, accion: null, reemplaza: false, error: null });
  }
  avisar(t);
  procesar(t, ganchos);
}

async function procesar(t, ganchos) {
  if (t.leyendo) return;
  t.leyendo = true;
  try {
    for (;;) {
      const it = t.items.find((x) => x.estado === 'en-fila');
      if (!it) break;
      // eslint-disable-next-line no-await-in-loop
      await reconocer(t, it, ganchos);
    }
  } finally { t.leyendo = false; }
}

async function reconocer(t, it, ganchos) {
  try {
    it.estado = 'leyendo'; avisar(t);
    const datos = await leerVideo(it.file);
    if (datos.fotos && datos.fotos[0]) it.foto = URL.createObjectURL(datos.fotos[0]);
    it.datos = { duracion: datos.duracion, ancho: datos.ancho, alto: datos.alto };
    it.estado = 'reconociendo'; avisar(t);
    const fd = new FormData();
    fd.append('client_id', t.marcaId);
    fd.append('mes', t.mes);
    fd.append('nombre', it.nombre);
    fd.append('duracion', String(datos.duracion || 0));
    fd.append('ancho', String(datos.ancho || 0));
    fd.append('alto', String(datos.alto || 0));
    // Las piezas que ya tomó otro video de esta tanda: no se encima uno con otro.
    fd.append('ocupadas', JSON.stringify(t.items.filter((x) => x !== it && x.postId && x.estado !== 'deshecho').map((x) => x.postId)));
    if (datos.audio) fd.append('audio', datos.audio, 'audio.wav');
    (datos.fotos || []).slice(0, 4).forEach((b, i) => fd.append(`foto${i}`, b, `foto${i}.jpg`));
    const res = await fetch('/api/marketing/sincronizar/analizar', { method: 'POST', credentials: 'same-origin', body: fd });
    const r = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(r.error || T('No se pudo reconocer el video.', 'Could not recognize the video.'));
    it.resultado = r;
    if (r.tipo === 'auto' && r.post_id && r.destino) {
      elegir(t, it, r.candidatos.find((c) => c.id === r.post_id) || { id: r.post_id, destino: r.destino }, ganchos, { reemplaza: !!r.reemplaza });
    } else if (r.tipo === 'nuevo') {
      crearYSubir(t, it, ganchos);
    } else {
      it.estado = 'pregunta';
      avisar(t);
    }
  } catch (e) {
    it.estado = 'error';
    it.error = (e && e.message) || T('No se pudo leer el video.', 'Could not read the video.');
    avisar(t);
  }
}

// La persona (o el reconocimiento) eligió la pieza: se sube ahí.
function elegir(t, it, cand, ganchos, { reemplaza = false } = {}) {
  it.postId = cand.id;
  it.destino = cand.destino || { tipo: 'pieza', id: cand.id };
  it.accion = it.accion === 'nuevo' ? 'nuevo' : 'unido';
  it.reemplaza = reemplaza || !!cand.tiene_video;
  it.estado = 'en-cola';
  avisar(t);
  t.cola = t.cola.then(() => subir(t, it, ganchos)).catch(() => { /* cada uno maneja su error */ });
}

async function crearYSubir(t, it, ganchos) {
  it.estado = 'creando';
  it.accion = 'nuevo';
  avisar(t);
  try {
    const r = it.resultado || {};
    const p = await api.post('/sincronizar/nueva', {
      client_id: t.marcaId, mes: t.mes, nombre: it.nombre,
      transcripcion: r.transcripcion || '', lectura: r.lectura || null,
      duracion: it.datos && it.datos.duracion, ancho: it.datos && it.datos.ancho, alto: it.datos && it.datos.alto,
    }, { timeout: 120000 });
    if (!p || !p.post || !p.post.id) throw new Error(T('No se pudo crear la pieza.', 'Could not create the piece.'));
    store.upsertPost(p.post);
    it.postNuevo = p.post;
    it.iaError = p.ia && !p.ia.ok ? p.ia.error : null;
    if (t.piezas) t.piezas.push({ id: p.post.id, titulo: p.post.title, tipo: p.post.content_type, numero: null, fecha: p.post.publish_date, tiene_video: false, publicada: false, destino: { tipo: 'pieza', id: p.post.id }, nueva: true });
    if (ganchos && ganchos.alCambiar) ganchos.alCambiar({ postId: p.post.id });
    elegir(t, it, { id: p.post.id, destino: { tipo: 'pieza', id: p.post.id }, tiene_video: false }, ganchos);
    cargarPiezas(t);
  } catch (e) {
    it.estado = 'error';
    it.error = (e && e.message) || T('No se pudo crear la pieza.', 'Could not create the piece.');
    avisar(t);
  }
}

async function subir(t, it, ganchos) {
  if (it.estado !== 'en-cola') return;
  it.estado = 'subiendo';
  it.pct = 0;
  avisar(t);
  try {
    const base = it.destino.tipo === 'entregable'
      ? `/deliverables/${encodeURIComponent(it.destino.id)}/video`
      : `/posts/${encodeURIComponent(it.destino.id)}/video`;
    const r = await multipartUpload(api, base, it.file, (pct) => progreso(t, it, pct), it.destino.tipo === 'entregable' ? { ligero: true } : {});
    if (it.destino.tipo === 'pieza' && r && r.id) store.upsertPost(r);
    it.estado = 'listo';
    it.pct = 100;
    const pz = t.piezas && t.piezas.find((x) => x.id === it.postId);
    if (pz) pz.tiene_video = true;
    if (ganchos && ganchos.alCambiar) ganchos.alCambiar({ postId: it.postId, entregable: it.destino.tipo === 'entregable' });
  } catch (e) {
    it.estado = 'error';
    it.error = (e && e.message) || T('No se pudo subir el video.', 'Could not upload the video.');
  }
  avisar(t);
  // Ya no queda nada trabajando: se refresca el mes (números y qué falta) desde el servidor.
  if (!t.items.some(ocupado)) cargarPiezas(t);
}

function progreso(t, it, pct) {
  it.pct = Math.max(0, Math.min(99, Math.round(pct)));
  for (const n of document.querySelectorAll(`[data-sa-pct="${it.id}"]`)) n.textContent = T(`Subiendo · ${it.pct} %`, `Uploading · ${it.pct}%`);
  for (const n of document.querySelectorAll(`[data-sa-barra="${it.id}"]`)) n.style.width = `${it.pct}%`;
}

// Deshacer: quitar el video de la pieza (o borrar la pieza que se creó).
const sePuedeDeshacer = (it) => it.estado === 'listo' && !it.reemplaza && it.destino && it.destino.tipo === 'pieza';
async function deshacer(t, it, ganchos, boton) {
  const nueva = it.accion === 'nuevo';
  const ok = await confirmar({
    title: nueva
      ? T('¿Quitar este video y borrar la pieza que se creó?', 'Remove this video and delete the piece that was created?')
      : T('¿Quitar este video de la pieza?', 'Remove this video from the piece?'),
    accion: T('Sí, quitar', 'Yes, remove'),
    anchor: boton || null,
  });
  if (!ok) return false;
  try {
    const r = await api.del(`/posts/${encodeURIComponent(it.postId)}/video`);
    if (r && r.id) store.upsertPost(r);
    if (nueva) await store.removePost(it.postId);
    const pz = t.piezas && t.piezas.find((x) => x.id === it.postId);
    if (pz) { if (nueva) t.piezas = t.piezas.filter((x) => x.id !== it.postId); else pz.tiene_video = false; }
    if (ganchos && ganchos.alCambiar) ganchos.alCambiar({ postId: it.postId });
    it.estado = 'deshecho';
    avisar(t);
    return true;
  } catch (e) {
    toast((e && e.message) || T('No se pudo deshacer.', 'Could not undo.'), 'error');
    return false;
  }
}
// "Es de otra pieza" después de subir: se quita de donde quedó y se vuelve a preguntar.
async function cambiarDespues(t, it, ganchos, boton) {
  if (!(await deshacer(t, it, ganchos, boton))) return;
  it.estado = 'pregunta';
  it.postId = null;
  it.destino = null;
  it.accion = null;
  it.reemplaza = false;
  avisar(t);
}

async function mostrarAlCliente(t, it) {
  // Ya revisada: deja de ser "Nueva" y el cliente la ve para aprobarla.
  const actual = (store.getState().posts || []).find((p) => p.id === it.postId) || it.postNuevo || {};
  const tags = (Array.isArray(actual.tags) ? actual.tags : []).filter((x) => x !== 'Nueva (IA)');
  const r = await store.patchPost(it.postId, { client_visible: 1, tags });
  if (r) { it.visible = true; toast(T('Listo: el cliente ya la ve para aprobarla.', 'Done: the client can now see it to approve it.'), 'success'); avisar(t); }
}

// ── La hoja ───────────────────────────────────────────────────────────────────
/**
 * Abre "Subir videos" del mes en la agencia.
 * @param {{ marcaId: string, mes: string, mesTexto: string, manual?: () => Node, alCambiar?: (x) => void }} o
 */
export function abrirSubidaAgencia({ marcaId, mes, mesTexto, manual, alCambiar }) {
  if (!marcaId || marcaId === 'todos') { toast(T('Elige una marca arriba.', 'Pick a brand at the top.'), 'error'); return; }
  asegurarCss();
  const t = tandaDe(marcaId, mes);
  const ganchos = { alCambiar };
  if (!t.piezas) cargarPiezas(t);
  let pintar = null;
  openSheet({
    title: T(`Subir videos · ${mesTexto}`, `Upload videos · ${mesTexto}`),
    mode: 'form',
    onClose: () => { if (pintar) t.oyentes.delete(pintar); },
    build(body) {
      body.classList.add('sa');
      const cont = el('div', { class: 'sa-cont' });
      body.append(cont);
      pintar = () => pintarHoja(t, cont, ganchos, manual);
      t.oyentes.add(pintar);
      pintar();
    },
  });
}

function pintarHoja(t, cont, ganchos, manual) {
  // Si la persona está eligiendo en una lista, no se le cambia la pantalla.
  const act = document.activeElement;
  if (act && cont.contains(act) && act.tagName === 'SELECT') { act.addEventListener('blur', () => pintarHoja(t, cont, ganchos, manual), { once: true }); return; }
  const nodos = [];
  const hay = t.items.length > 0;

  // Elegir videos (y soltarlos, en la compu).
  const input = el('input', { type: 'file', multiple: true, accept: 'video/*,.mov,.mp4,.m4v', class: 'sa-file' });
  input.addEventListener('change', () => { const fs = [...(input.files || [])]; input.value = ''; if (fs.length) agregarArchivos(t, fs, ganchos); });
  const zona = el('label', { class: `sa-drop${hay ? ' is-chica' : ''}` }, [
    el('span', { class: 'sa-drop__ico' }, [icon('upload', hay ? 20 : 26)]),
    el('span', { class: 'sa-drop__txt' }, [
      el('b', { text: hay ? T('Subir más videos', 'Upload more videos') : T('Elegir los videos del mes', 'Choose the month\'s videos') }),
      hay ? null : el('span', { text: T('Puedes elegir todos a la vez. Cada uno se une solo a su pieza; si alguno es nuevo, se crea su pieza con guion y descripción.', 'Pick them all at once. Each one joins its piece by itself; a new one gets its own piece with script and caption.') }),
    ]),
    input,
  ]);
  zona.addEventListener('dragover', (e) => { if (e.dataTransfer && [...(e.dataTransfer.types || [])].includes('Files')) { e.preventDefault(); zona.classList.add('is-encima'); } });
  zona.addEventListener('dragleave', (e) => { if (!zona.contains(e.relatedTarget)) zona.classList.remove('is-encima'); });
  zona.addEventListener('drop', (e) => { if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) { e.preventDefault(); zona.classList.remove('is-encima'); agregarArchivos(t, [...e.dataTransfer.files], ganchos); } });

  if (hay) nodos.push(aviso(t));
  nodos.push(zona);
  if (hay) nodos.push(el('ul', { class: 'sa-lista', 'aria-label': T('Videos', 'Videos') }, t.items.filter((x) => x.estado !== 'deshecho').map((it) => fila(t, it, ganchos))));
  else if (t.piezas) nodos.push(pendientesDelMes(t, true));

  if (typeof manual === 'function') {
    const det = el('details', { class: 'sa-manual', open: !!t.manualAbierto }, [el('summary', { text: T('O elige el video de cada pieza, uno por uno', 'Or choose each piece\'s video, one by one') })]);
    if (t.manualAbierto) det.append(manual());
    det.addEventListener('toggle', () => {
      t.manualAbierto = det.open;
      if (det.open && det.childElementCount === 1) det.append(manual());
    });
    nodos.push(det);
  }
  cont.replaceChildren(...nodos);
}

// El aviso de arriba: lo que pasó y lo que falta.
function aviso(t) {
  const vivos = t.items.filter((x) => x.estado !== 'deshecho');
  const trabajando = vivos.filter(ocupado).length;
  const unidos = vivos.filter((x) => x.estado === 'listo' && x.accion === 'unido');
  const nuevos = vivos.filter((x) => x.accion === 'nuevo' && x.postNuevo && x.estado !== 'error');
  const preguntas = vivos.filter((x) => x.estado === 'pregunta');
  const errores = vivos.filter((x) => x.estado === 'error');
  const titulo = trabajando
    ? T(`Revisando ${vivos.length - trabajando} de ${vivos.length} videos…`, `Checking ${vivos.length - trabajando} of ${vivos.length} videos…`)
    : (preguntas.length ? T('Falta que confirmes', 'Waiting for you') : T(`Listo: ${vivos.length} ${vivos.length === 1 ? 'video' : 'videos'}`, `Done: ${vivos.length} videos`));
  const renglones = [];
  if (unidos.length) renglones.push(linea('ok', T(`${unidos.length} ${unidos.length === 1 ? 'se unió a su pieza' : 'se unieron a su pieza'}`, `${unidos.length} joined their piece`)));
  if (nuevos.length) {
    const ocultos = nuevos.filter((x) => !x.visible).length;
    const uno = nuevos.length === 1;
    renglones.push(linea('nuevo', T(
      `${nuevos.length} ${uno ? 'es nuevo: ya está' : 'son nuevos: ya están'} en el calendario con guion y descripción.`
        + (ocultos ? (ocultos === 1 ? ' Revísalo: el cliente todavía no lo ve.' : ` Revísalos: el cliente todavía no ve ${ocultos === nuevos.length ? 'ninguno' : ocultos}.`) : ''),
      `${nuevos.length} new: already in the calendar with script and caption.${ocultos ? ' Review: the client cannot see them yet.' : ''}`,
    )));
  }
  if (preguntas.length) renglones.push(linea('duda', T(`${preguntas.length} por confirmar: dime de qué pieza ${preguntas.length === 1 ? 'es' : 'son'}`, `${preguntas.length} to confirm: tell me which piece`)));
  if (errores.length) renglones.push(linea('error', T(`${errores.length} no se ${errores.length === 1 ? 'pudo' : 'pudieron'} subir`, `${errores.length} could not be uploaded`)));
  const caja = el('section', { class: `sa-aviso${trabajando ? ' is-trabajando' : ''}`, role: 'status', 'aria-live': 'polite' }, [
    el('b', { class: 'sa-aviso__t' }, [trabajando ? el('span', { class: 'spinner', 'aria-hidden': 'true' }) : icon(preguntas.length ? 'info' : 'check', 18), titulo]),
    ...renglones,
  ]);
  if (t.piezas) caja.append(pendientesDelMes(t, false));
  return caja;
}
function linea(k, texto) {
  const ico = { ok: 'check', nuevo: 'plus', duda: 'info', error: 'warning', falta: 'clock' }[k];
  return el('p', { class: `sa-linea is-${k}` }, [icon(ico, 16), el('span', { text: texto })]);
}
// Los guiones del mes que siguen sin video (sin contar los que están subiendo).
function pendientesDelMes(t, solo) {
  const enCamino = new Set(t.items.filter((x) => x.postId && x.estado !== 'deshecho' && x.estado !== 'error').map((x) => x.postId));
  const faltan = (t.piezas || []).filter((p) => !p.tiene_video && !p.publicada && !enCamino.has(p.id));
  if (!faltan.length) {
    return (t.piezas || []).length
      ? linea('ok', T('Todos los guiones del mes tienen video.', 'Every script of the month has its video.'))
      : el('p', { class: 'sa-nota', text: T('Este mes no tiene piezas de video: cada video que subas se crea como pieza nueva.', 'This month has no video pieces: every video you upload becomes a new piece.') });
  }
  const lista = el('ul', { class: 'sa-faltan' }, faltan.slice(0, 12).map((p) => el('li', { text: nombrePieza(p) })));
  const extra = faltan.length > 12 ? el('p', { class: 'sa-nota', text: T(`y ${faltan.length - 12} más`, `and ${faltan.length - 12} more`) }) : null;
  return el('div', { class: `sa-pendientes${solo ? ' is-solo' : ''}` }, [
    linea('falta', T(`${faltan.length} ${faltan.length === 1 ? 'guion del mes sigue' : 'guiones del mes siguen'} sin video:`, `${faltan.length} ${faltan.length === 1 ? 'script still has' : 'scripts still have'} no video:`)),
    lista, extra,
  ]);
}

function fila(t, it, ganchos) {
  const r = it.resultado || {};
  const cand = it.postId && ((r.candidatos || []).find((c) => c.id === it.postId) || (t.piezas || []).find((p) => p.id === it.postId));
  const nueva = it.accion === 'nuevo';
  const kids = [];
  let estadoTxt = '';
  let clase = it.estado;
  switch (it.estado) {
    case 'en-fila': estadoTxt = T('En fila…', 'Queued…'); break;
    case 'leyendo': estadoTxt = T('Leyendo el video…', 'Reading the video…'); break;
    case 'reconociendo': estadoTxt = T('Escuchando de qué trata…', 'Listening to what it is about…'); break;
    case 'creando': estadoTxt = T('Es nuevo: escribiendo su guion y descripción…', 'New: writing its script and caption…'); break;
    case 'en-cola': estadoTxt = T('Esperando para subir…', 'Waiting to upload…'); break;
    case 'subiendo': estadoTxt = T(`Subiendo · ${it.pct} %`, `Uploading · ${it.pct}%`); break;
    case 'listo': estadoTxt = nueva ? T('Nuevo: se creó su pieza', 'New: its piece was created') : (it.reemplaza ? T('Se unió y reemplazó el video anterior', 'Joined and replaced the previous video') : T('Se unió a su pieza', 'Joined its piece')); break;
    case 'pregunta': estadoTxt = r.tipo === 'reemplazo' ? T('Esa pieza ya tenía video. ¿Lo reemplazo?', 'That piece already had a video. Replace it?') : T('¿De cuál pieza es?', 'Which piece is it?'); break;
    case 'error': estadoTxt = it.error || T('Algo falló', 'Something failed'); break;
    default: estadoTxt = '';
  }
  const destino = nueva && it.postNuevo
    ? `${T('Nueva', 'New')}: ${it.postNuevo.title || ''} · ${fechaCorta(it.postNuevo.publish_date)}`
    : (cand ? nombrePieza(cand) : '');
  kids.push(el('b', { class: 'sa-nombre', text: it.nombre }));
  if (destino && it.estado !== 'pregunta') kids.push(el('span', { class: 'sa-destino' }, [icon('right', 14), el('span', { text: destino })]));
  kids.push(el('span', { class: `sa-estado is-${clase}`, dataset: it.estado === 'subiendo' ? { saPct: String(it.id) } : {}, text: estadoTxt }));
  if (it.estado === 'subiendo') kids.push(el('span', { class: 'sa-barra', 'aria-hidden': 'true' }, [el('span', { class: 'sa-barra__v', dataset: { saBarra: String(it.id) }, style: { width: `${it.pct}%` } })]));
  if (it.estado === 'listo' && nueva && it.iaError) kids.push(el('span', { class: 'sa-nota', text: T(`La IA no alcanzó a escribir el guion: quedó con lo que se dice en el video. (${it.iaError})`, `AI could not write the script: it kept what is said in the video. (${it.iaError})`) }));

  // Preguntar: las piezas más parecidas, "Es nuevo" y cualquier otra del mes.
  if (it.estado === 'pregunta') {
    if (r.razon) kids.push(el('span', { class: 'sa-nota', text: r.razon }));
    const opciones = el('div', { class: 'sa-opciones' });
    const vistos = new Set();
    const sugeridas = (r.candidatos || []).filter((c) => !c.publicada && (c.id === r.post_id || c.score >= 0.03)).slice(0, 3);
    if (!sugeridas.length) kids.push(el('span', { class: 'sa-nota', text: T('No se parece a ningún guion del mes.', 'It does not look like any script of the month.') }));
    for (const c of sugeridas) {
      vistos.add(c.id);
      const ocupadaPorOtro = t.items.some((x) => x !== it && x.postId === c.id && x.estado !== 'deshecho' && x.estado !== 'error');
      opciones.append(el('button', {
        type: 'button', class: `sa-op${c.id === r.post_id ? ' is-sugerida' : ''}`,
        onclick: () => elegir(t, it, c, ganchos, { reemplaza: c.tiene_video }),
      }, [
        el('span', { text: nombrePieza(c) }),
        c.tiene_video || ocupadaPorOtro ? el('small', { text: ocupadaPorOtro ? T('otro video de esta tanda ya está ahí: se reemplaza', 'another video of this batch is there: it will be replaced') : T('ya tiene video: se reemplaza', 'has a video: it will be replaced') }) : null,
      ]));
    }
    opciones.append(el('button', { type: 'button', class: 'sa-op is-nuevo', onclick: () => crearYSubir(t, it, ganchos) }, [el('span', { text: T('Es nuevo: crea su pieza', 'It is new: create its piece') })]));
    const otras = (t.piezas || []).filter((p) => !vistos.has(p.id) && !p.publicada);
    if (otras.length) {
      const sel = el('select', { class: 'select sa-otra', 'aria-label': T('Otra pieza del mes', 'Another piece of the month') }, [
        el('option', { value: '', text: T('Otra pieza del mes…', 'Another piece of the month…') }),
        ...otras.map((p) => el('option', { value: p.id, text: `${nombrePieza(p)}${p.tiene_video ? T(' (ya tiene video)', ' (has a video)') : ''}` })),
      ]);
      sel.addEventListener('change', () => {
        const p = otras.find((x) => x.id === sel.value);
        if (p) elegir(t, it, p, ganchos, { reemplaza: p.tiene_video });
      });
      opciones.append(sel);
    }
    kids.push(opciones);
  }

  const acciones = [];
  if (it.estado === 'error' && it.file) {
    acciones.push(el('button', {
      type: 'button', class: 'sa-btn', text: T('Reintentar', 'Retry'),
      onclick: () => {
        it.error = null;
        if (it.destino) { it.estado = 'en-cola'; t.cola = t.cola.then(() => subir(t, it, ganchos)); } else { it.estado = 'en-fila'; procesar(t, ganchos); }
        avisar(t);
      },
    }));
  }
  if (it.estado === 'listo' && nueva) {
    acciones.push(el('a', { class: 'sa-btn', href: `#/post/${encodeURIComponent(it.postId)}`, text: T('Revisar', 'Review') }));
    if (!it.visible) acciones.push(el('button', { type: 'button', class: 'sa-btn', text: T('Mostrar al cliente', 'Show to client'), onclick: () => mostrarAlCliente(t, it) }));
  }
  if (sePuedeDeshacer(it)) {
    acciones.push(el('button', { type: 'button', class: 'sa-btn is-suave', text: nueva ? T('Deshacer', 'Undo') : T('Es de otra pieza', 'Wrong piece'), onclick: (ev) => (nueva ? deshacer(t, it, ganchos, ev.currentTarget) : cambiarDespues(t, it, ganchos, ev.currentTarget)) }));
  }
  return el('li', { class: `sa-item is-${clase}` }, [
    el('span', { class: 'sa-foto', 'aria-hidden': 'true' }, it.foto ? [el('img', { src: it.foto, alt: '' })] : [icon('play', 18)]),
    el('div', { class: 'sa-txt' }, kids),
    acciones.length ? el('div', { class: 'sa-acc' }, acciones) : null,
  ]);
}

function asegurarCss() {
  const ya = [...document.querySelectorAll('link[rel="stylesheet"]')].some((l) => (l.getAttribute('href') || '').includes('/marketing/css/subir-agencia.css'));
  if (ya) return;
  document.head.appendChild(el('link', { rel: 'stylesheet', href: '/marketing/css/subir-agencia.css?v=202612010149' }));
}

// Avisar antes de cerrar la pestaña con videos a medias.
window.addEventListener('beforeunload', (e) => {
  for (const t of tandas.values()) {
    if (t.items.some((x) => ['leyendo', 'reconociendo', 'creando', 'en-cola', 'subiendo'].includes(x.estado))) { e.preventDefault(); e.returnValue = ''; return; }
  }
});
