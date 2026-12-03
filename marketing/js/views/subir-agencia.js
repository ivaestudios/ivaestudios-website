// ============================================================================
// IVAE Marketing — "Subir" de la AGENCIA: el área ÚNICA donde se sube todo y
// queda en orden (1-dic-2026). Reemplaza a Entregables.
//
// Pedidos de la dueña (1-dic-2026):
//   · "Para las agencias es diferente: crean el calendario antes; cuando se sube
//     el contenido se tiene que sincronizar con el calendario. Si el video es de
//     una pieza, se unen. Si es contenido nuevo, se tiene que crear en el
//     calendario con su descripción, guion y todo. Y te tiene que avisar: estos
//     videos son nuevos y estos guiones no tienen video".
//   · "No quiero que ya exista el área de entregables. Necesito un área donde se
//     suba y se ponga todo en orden: ahorita varias marcas no están vinculadas".
// Es el diseño v3 que Vianey aprobó el 22-nov ("Subir videos que se colocan
// solos"). Calibrado el 1-dic con 60 videos reales ya vinculados: 63-70 % se
// unen solos y 0 mal colocados; el resto lo decide Claude o se pregunta.
//
// Qué se puede subir aquí:
//   · VIDEOS: el navegador saca audio y 4 fotos (lib/sincronizar.js) y el
//     servidor lo reconoce (POST /sincronizar/analizar).
//   · CARRUSELES: las páginas exportadas de Canva ("Diseño-1.png, Diseño-2.png…")
//     se unen en su tira con el mismo motor de siempre (views/entregables.js) y
//     se reconocen por sus fotos.
//   · CARRUSELES DE VIDEO (1-dic-2026, Israel: "tiene que funcionar como
//     Entregables pero mejor"): la tira de Canva (las láminas pegadas en un
//     video ancho, a veces con una parte después de otra) se reconoce por su
//     forma, se mide y se CORTA en un MP4 de 1080×1350 por lámina con el motor
//     de siempre (lib/cortador-video.js), sin copia ligera: nada se ve borroso.
//   · LO SUELTO del antiguo Entregables (sin pieza): "Ordenar" los reconoce y
//     los une a su pieza sin volver a subir nada.
// Resultado de cada uno: "auto" → se une solo · "nuevo" → se crea su pieza con
// guion y descripción · "duda" o "reemplazo" → se PREGUNTA. Nunca se pisa ni se
// coloca mal sin avisar. Arriba, el aviso de lo que pasó y de lo que falta.
// ============================================================================
import { el, toast, api, contentTypeLabel } from '../api.js?v=202612022110';
import * as store from '../shell/store.js?v=202612022110';
import { icon } from '../shell/icons.js?v=202612022110';
import { T, isEN } from '../shell/i18n.js?v=202612022110';
import { openSheet, confirmar } from '../shell/sheet.js?v=202612022110';
import { multipartUpload, screenVideoFiles, msgUnplayable, msgHevc, fileExt } from '../lib/video-upload.js?v=202612022110';
import { leerVideo, leerVideoUrl, fotosDeImagenes, fotosDeTira } from '../lib/sincronizar.js?v=202612022110';

// El motor de carruseles (unir páginas en su tira, contar slides) es el de
// Entregables: se carga solo cuando hace falta.
const motorCarrusel = () => import('./entregables.js?v=202612022110');
// El cortador de tiras de VIDEO (mide láminas, partes y huecos; corta con WebCodecs).
const motorVideo = () => import('../lib/cortador-video.js?v=202612022110');
// Las láminas PUBLICABLES del carrusel unido (lo que el reloj sube a Instagram y Facebook).
const motorLaminas = () => import('../lib/laminas.js?v=202612022110');
const EXT_IMAGEN = ['png', 'jpg', 'jpeg', 'webp', 'heic', 'heif'];
const esImagen = (f) => (f && typeof f.type === 'string' && f.type.startsWith('image/')) || EXT_IMAGEN.includes(fileExt(f && f.name));

// Una tanda por marca y mes: si se cierra la hoja, sigue trabajando y al volver
// a abrirla se ve cómo va.
const tandas = new Map();
let secuencia = 0;

function tandaDe(marcaId, mes) {
  const clave = `${marcaId}|${mes}`;
  if (!tandas.has(clave)) {
    tandas.set(clave, { clave, marcaId, mes, items: [], piezas: null, carruseles: null, sueltos: null, oyentes: new Set(), leyendo: false, cola: Promise.resolve() });
  }
  return tandas.get(clave);
}
function avisar(t) { for (const fn of t.oyentes) { try { fn(); } catch { /* noop */ } } }

// Estados terminales.
const TERMINA = new Set(['listo', 'error', 'deshecho']);
const ocupado = (it) => !TERMINA.has(it.estado) && it.estado !== 'pregunta';
const listaDe = (t, tipo) => (tipo === 'carrusel' ? t.carruseles : t.piezas) || [];

function fechaCorta(ymd) {
  if (!ymd) return T('sin fecha', 'no date');
  const d = new Date(`${String(ymd).slice(0, 10)}T12:00:00Z`);
  return d.toLocaleDateString(isEN ? 'en-US' : 'es-MX', { day: 'numeric', month: 'short', timeZone: 'UTC' }).replace('.', '');
}
function nombrePieza(c) {
  if (!c) return '';
  const titulo = String(c.titulo || T('Sin título', 'Untitled')).trim();
  // Si el título ya trae su tipo y número ("Carrusel 1 · …", "Reel 24 · …"), va tal cual.
  if (/^(reel|pauta|historia|tiktok|carrusel|trend|video|testimonio|post|partner)\b/i.test(titulo)) return `${titulo} · ${fechaCorta(c.fecha)}`;
  return `${contentTypeLabel(c.tipo || 'reel')}${c.numero ? ` ${c.numero}` : ''} · ${titulo} · ${fechaCorta(c.fecha)}`;
}
function mesDeHoy() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

async function cargarPiezas(t) {
  try {
    const r = await api.get(`/sincronizar/estado?client_id=${encodeURIComponent(t.marcaId)}&mes=${encodeURIComponent(t.mes)}`);
    t.piezas = (r && r.piezas) || [];
    t.carruseles = (r && r.carruseles) || [];
    t.sueltos = (r && r.sueltos) || [];
  } catch {
    t.piezas = t.piezas || [];
    t.carruseles = t.carruseles || [];
    t.sueltos = t.sueltos || [];
  }
  avisar(t);
}

// ── El trabajo: leer → reconocer → (crear) → subir o unir ────────────────────
function nuevoItem(datos) {
  return { id: ++secuencia, estado: 'en-fila', pct: 0, foto: null, resultado: null, destino: null, postId: null, accion: null, reemplaza: false, error: null, ...datos };
}
function nombreDeDiseno(f) {
  return String(f.name || '').normalize('NFC').replace(/\.[a-z0-9]+$/i, '').replace(/ \(\d{1,3}\)$/, '').replace(/[-_]\d{1,3}$/, '').trim() || T('Carrusel', 'Carousel');
}

async function agregarArchivos(t, lista, ganchos) {
  const todos = [...(lista || [])];
  const imagenes = todos.filter(esImagen);
  const revision = await screenVideoFiles(todos.filter((f) => !esImagen(f)));
  if (revision.noVideo.length) toast(T(`${revision.noVideo.length === 1 ? 'Ese archivo no es video ni imagen' : `${revision.noVideo.length} archivos no son video ni imagen`}.`, 'Some files are not videos or images.'), 'error');
  if (revision.unplayable.length) toast(msgUnplayable(revision.unplayable), 'error', 8000);
  let ok = revision.ok;
  if (revision.hevc.length && !(await confirmar({ title: msgHevc(revision.hevc), accion: T('Subir de todos modos', 'Upload anyway') }))) {
    ok = ok.filter((f) => !revision.hevc.includes(f));
  }
  // ¿Alguno es un CARRUSEL DE VIDEO? Se reconoce como en Entregables: por la
  // forma (varias láminas de ancho) y, en la zona dudosa del 16:9, por las
  // costuras; si aun así hay duda, se pregunta.
  const tirasVideo = [];
  if (ok.length) {
    const motor = await motorCarrusel();
    const formas = await Promise.all(ok.map((f) => motor.medirVideo(f)));
    const cuantos = await Promise.all(ok.map((f, i) => motor.esTiraDeVideo(f, formas[i]).catch(() => 0)));
    for (let i = 0; i < ok.length; i++) {
      const m = formas[i];
      if (cuantos[i] < 2 || !m || m.w / m.h >= motor.SIN_DUDA) continue;
      // eslint-disable-next-line no-await-in-loop
      const esTira = await confirmar({
        title: T(`"${ok[i].name}" parece un carrusel de video de ${cuantos[i]} láminas. ¿Cómo lo subo?`, `"${ok[i].name}" looks like a ${cuantos[i]}-slide video carousel. How should I upload it?`),
        accion: T(`Como carrusel de ${cuantos[i]} láminas`, `As a ${cuantos[i]}-slide carousel`),
        cancelar: T('Como un video', 'As a single video'),
      });
      if (!esTira) cuantos[i] = 0;
    }
    tirasVideo.push(...ok.filter((f, i) => cuantos[i] >= 2));
    ok = ok.filter((f, i) => cuantos[i] < 2);
  }
  for (const f of ok) t.items.push(nuevoItem({ tipo: 'video', origen: 'archivo', file: f, nombre: f.name }));
  if (tirasVideo.length) {
    // "X.mp4" + "X (2).mp4" son partes de UN carrusel (misma regla que las imágenes).
    const { grupoDePaginasVideo } = await motorVideo();
    for (const grupo of grupoDePaginasVideo(tirasVideo)) {
      t.items.push(nuevoItem({ tipo: 'carrusel', origen: 'archivo', video: true, archivos: grupo, nombre: nombreDeDiseno(grupo[0]) }));
    }
  }
  if (imagenes.length) {
    // Las páginas de un mismo diseño ("Diseño-1.png, Diseño-2.png…") son UN carrusel.
    const { grupoDePaginas } = await motorCarrusel();
    for (const grupo of grupoDePaginas(imagenes)) {
      t.items.push(nuevoItem({ tipo: 'carrusel', origen: 'archivo', archivos: grupo, nombre: nombreDeDiseno(grupo[0]) }));
    }
  }
  avisar(t);
  procesar(t, ganchos);
}

// Lo suelto del antiguo Entregables: se reconoce y se une sin volver a subirlo.
function ordenarSueltos(t, ganchos, solo = null) {
  const yaEnFila = new Set(t.items.filter((x) => x.entregableId && x.estado !== 'deshecho').map((x) => x.entregableId));
  for (const s of (t.sueltos || [])) {
    if (yaEnFila.has(s.id) || (solo && s.id !== solo)) continue;
    if (s.tipo === 'video' && !s.tiene_video) continue;
    t.items.push(nuevoItem({
      tipo: s.tipo, origen: 'suelto', entregableId: s.id,
      nombre: s.titulo || (s.tipo === 'carrusel' ? T('Carrusel sin nombre', 'Untitled carousel') : T('Video sin nombre', 'Untitled video')),
      // Para dejar listas sus láminas al unirlo: MP4 por lámina, tira o video entero.
      laminasMp4: Number(s.laminas) || 0, tieneTira: !!s.tiene_tira, sueltoConVideo: !!s.tiene_video,
    }));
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

// Los <video> que se miden y se cortan viven AQUÍ, fuera de la hoja: la hoja se
// repinta seguido (y se puede cerrar) y un video que sale del documento se
// pausa, lo que dejaría la medida o el corte a medias. Y tiene que VERSE:
// Safari casi detiene un video diminuto o transparente (medido el 1-dic: 5 min
// en vez de 29 s, y la medida salía mal). Es una vista previa arriba de la hoja
// que de paso enseña qué se está cortando.
function hostMotor() {
  let h = document.getElementById('sa-motor');
  if (!h) {
    h = el('div', { id: 'sa-motor', class: 'sa-motor', role: 'status', 'aria-live': 'polite' }, [
      el('span', { class: 'sa-motor__t' }, [el('span', { class: 'spinner', 'aria-hidden': 'true' }), T('Carrusel de video: midiendo y cortando las láminas…', 'Video carousel: measuring and cutting the slides…')]),
      el('div', { class: 'sa-motor__vids', 'aria-hidden': 'true' }),
    ]);
    document.body.appendChild(h);
  }
  return h.querySelector('.sa-motor__vids');
}
function soltarVideos(it) {
  const paginas = it.paginas;
  it.paginas = null;
  if (!paginas) return;
  motorVideo().then((cv) => {
    for (const pg of paginas) { cv.soltarPagina(pg); try { pg.video.remove(); } catch { /* noop */ } }
    const h = document.getElementById('sa-motor');
    if (h && !h.querySelector('video')) h.remove();
  }).catch(() => { /* noop */ });
}

// Carrusel de VIDEO: se abre, se mide (láminas, partes una tras otra y huecos)
// y se saca la tira de cuadros de las láminas REALES. Con eso Claude reconoce de
// qué pieza es; el corte en MP4 se hace al subir, con las mismas páginas.
async function leerCarruselVideo(it) {
  const cv = await motorVideo();
  const motor = await motorCarrusel();
  soltarVideos(it);
  it.sinCorte = !cv.tieneWebCodecs();
  if (it.sinCorte) {
    // Navegador sin WebCodecs: no se puede cortar aquí. Sube la tira entera
    // (sin copia ligera) y el visor la parte en láminas, como antes.
    it.tiraVideo = await motor.cuadroDeTira(it.archivos[0], 900, 0.85);
    if (!it.tiraVideo) throw new Error(T('No se pudo leer el video.', 'Could not read the video.'));
  } else {
    const paginas = [];
    it.paginas = paginas;
    try {
      for (const f of it.archivos) {
        // eslint-disable-next-line no-await-in-loop
        const { video, url, dur } = await cv.cargarVideo(f);
        hostMotor().appendChild(video);
        paginas.push({ file: f, video, url, dur, cols: motor.numSlidesDeTira(video.videoWidth, video.videoHeight), rows: 1, durations: [], blancos: [] });
      }
      for (const pg of paginas) {
        // eslint-disable-next-line no-await-in-loop
        await cv.analizarPagina(pg, () => it.estado !== 'deshecho');
      }
      // Todas las láminas cambian a la vez sin dejar huecos: ¿otra parte o una sola animación?
      await motor.preguntarPartesDudosas(paginas);
      const reales = cv.slidesRealesDe(paginas);
      if (!reales.length) throw new Error(T('Ese video viene en blanco: no hay láminas que cortar.', 'That video is blank: there are no slides to cut.'));
      it.laminas = Math.min(reales.length, cv.MAX_SLIDES);
      // La línea de la lámina vecina (1-dic-2026): se mide una vez y se usa en
      // la tira y al cortar (mini zoom solo donde aparece).
      it.recortes = await cv.recortesDeSlides(paginas);
      it.tiraVideo = await cv.cuadroDeSlides(paginas, 0.85, 900, it.recortes);
      if (!it.tiraVideo) throw new Error(T('No se pudo sacar la tira del video.', 'Could not extract the strip from the video.'));
    } catch (e) { soltarVideos(it); throw e; }
  }
  const r = await fotosDeTira(it.tiraVideo, motor.numSlidesDeTira, 4);
  if (!it.laminas) it.laminas = r.slides;
  return { fotos: r.fotos, duracion: 0, ancho: 0, alto: 0, audio: null };
}

async function leerItem(it) {
  if (it.tipo === 'carrusel' && it.video) return leerCarruselVideo(it);
  if (it.tipo === 'carrusel') {
    if (it.origen === 'archivo') {
      const { componerTiras } = await motorCarrusel();
      const res = await componerTiras(it.archivos);
      if (!res || !res.tiras || !res.tiras.length) throw new Error(T('Las imágenes venían en blanco.', 'The images were blank.'));
      it.tiras = res.tiras;
      return { fotos: await fotosDeImagenes(it.archivos, 4), duracion: 0, ancho: 0, alto: 0, audio: null };
    }
    const { numSlidesDeTira } = await motorCarrusel();
    try {
      const r = await fotosDeTira(`/api/marketing/deliverables/${encodeURIComponent(it.entregableId)}/poster`, numSlidesDeTira, 4);
      return { fotos: r.fotos, duracion: 0, ancho: 0, alto: 0, audio: null };
    } catch { return { fotos: [], duracion: 0, ancho: 0, alto: 0, audio: null }; }
  }
  if (it.origen === 'archivo') return leerVideo(it.file);
  return leerVideoUrl(`/api/marketing/deliverables/${encodeURIComponent(it.entregableId)}/video`);
}

async function reconocer(t, it, ganchos) {
  try {
    it.estado = 'leyendo'; avisar(t);
    const datos = await leerItem(it);
    if (datos.fotos && datos.fotos[0]) it.foto = URL.createObjectURL(datos.fotos[0]);
    it.datos = { duracion: datos.duracion, ancho: datos.ancho, alto: datos.alto };
    it.estado = 'reconociendo'; avisar(t);
    const fd = new FormData();
    fd.append('client_id', t.marcaId);
    fd.append('mes', t.mes);
    fd.append('tipo', it.tipo);
    fd.append('nombre', it.nombre);
    fd.append('duracion', String(datos.duracion || 0));
    fd.append('ancho', String(datos.ancho || 0));
    fd.append('alto', String(datos.alto || 0));
    // Las piezas que ya tomó otro elemento de esta tanda: no se encima uno con otro.
    fd.append('ocupadas', JSON.stringify(t.items.filter((x) => x !== it && x.tipo === it.tipo && x.postId && x.estado !== 'deshecho').map((x) => x.postId)));
    if (datos.audio) fd.append('audio', datos.audio, 'audio.wav');
    (datos.fotos || []).slice(0, 4).forEach((b, i) => fd.append(`foto${i}`, b, `foto${i}.jpg`));
    const res = await fetch('/api/marketing/sincronizar/analizar', { method: 'POST', credentials: 'same-origin', body: fd });
    const r = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(r.error || T('No se pudo reconocer.', 'Could not recognize it.'));
    it.resultado = r;
    if (r.tipo === 'auto' && r.post_id) {
      elegir(t, it, (r.candidatos || []).find((c) => c.id === r.post_id) || { id: r.post_id, destino: r.destino }, ganchos, { reemplaza: !!r.reemplaza });
    } else if (r.tipo === 'nuevo') {
      crearYSubir(t, it, ganchos);
    } else {
      it.estado = 'pregunta';
      avisar(t);
    }
  } catch (e) {
    it.estado = 'error';
    it.error = (e && e.message) || T('No se pudo leer.', 'Could not read it.');
    avisar(t);
  }
}

// La persona (o el reconocimiento) eligió la pieza: se sube o se une ahí.
function elegir(t, it, cand, ganchos, { reemplaza = false } = {}) {
  it.postId = cand.id;
  it.pieza = cand;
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
      client_id: t.marcaId, mes: t.mes, nombre: it.nombre, tipo: it.tipo,
      transcripcion: r.transcripcion || '', lectura: r.lectura || null,
      duracion: it.datos && it.datos.duracion, ancho: it.datos && it.datos.ancho, alto: it.datos && it.datos.alto,
    }, { timeout: 120000 });
    if (!p || !p.post || !p.post.id) throw new Error(T('No se pudo crear la pieza.', 'Could not create the piece.'));
    store.upsertPost(p.post);
    it.postNuevo = p.post;
    it.iaError = p.ia && !p.ia.ok ? p.ia.error : null;
    if (ganchos && ganchos.alCambiar) ganchos.alCambiar({ postId: p.post.id });
    elegir(t, it, { id: p.post.id, titulo: p.post.title, tipo: p.post.content_type, fecha: p.post.publish_date, destino: { tipo: 'pieza', id: p.post.id }, tiene_video: false }, ganchos);
    cargarPiezas(t);
    if (it.iaError && hayLectura(r)) reintentarTexto(t, it);
  } catch (e) {
    it.estado = 'error';
    it.error = (e && e.message) || T('No se pudo crear la pieza.', 'Could not create the piece.');
    avisar(t);
  }
}

// SIN TEXTO (1-dic-2026): seis piezas de PRODUCTIONS subidas juntas quedaron sin
// guion, copy ni hashtags porque la IA falló justo al crearlas. Ahora se vuelve
// a pedir sola (a los 10, 30 y 60 s) con lo que la IA ya había leído; si aun
// así no sale, queda el botón "Escribir el texto".
const hayLectura = (r) => !!(r && ((r.lectura && (r.lectura.tema || r.lectura.texto_en_pantalla || r.lectura.transcripcion || (r.lectura.escenas || []).length)) || r.transcripcion));
async function reintentarTexto(t, it, manual = false) {
  if (it.texto === 'escribiendo') return;
  const postId = (it.postNuevo && it.postNuevo.id) || it.postId;
  if (!postId) return;
  it.texto = 'escribiendo';
  avisar(t);
  const r = it.resultado || {};
  const lectura = r.lectura || { transcripcion: r.transcripcion || '' };
  let ultimo = null;
  for (const ms of (manual ? [0] : [10000, 30000, 60000])) {
    // eslint-disable-next-line no-await-in-loop
    if (ms) await new Promise((ok) => setTimeout(ok, ms));
    if (it.estado === 'deshecho') { it.texto = null; return; }
    try {
      // eslint-disable-next-line no-await-in-loop
      const res = await api.post('/sincronizar/texto', { post_id: postId, nombre: it.nombre, lectura }, { timeout: 130000 });
      if (res && res.post) { store.upsertPost(res.post); it.postNuevo = res.post; }
      it.texto = 'listo';
      it.iaError = null;
      avisar(t);
      if (it.estado === 'listo') cargarPiezas(t);
      return;
    } catch (e) {
      ultimo = e;
      if (e && (e.status === 400 || e.status === 404)) break;   // no se arregla esperando
    }
  }
  it.texto = 'fallo';
  it.iaError = (ultimo && ultimo.message) || T('La IA no respondió.', 'The AI did not respond.');
  avisar(t);
}

// Cierra la subida de las láminas. R2 a veces tarda un instante en ver la
// última que se subió (pasó el 1-dic con el karaoke): se reintenta antes de rendirse.
async function cerrarLaminas(id, count) {
  for (let i = 0; ; i++) {
    try {
      // eslint-disable-next-line no-await-in-loop
      return await api.post(`/deliverables/${encodeURIComponent(id)}/slides`, { count });
    } catch (e) {
      if (!(e && e.status === 409) || i >= 3) throw e;
      // eslint-disable-next-line no-await-in-loop
      await new Promise((ok) => setTimeout(ok, 1500 * (i + 1)));
    }
  }
}

// Carrusel de VIDEO → su entregable: un MP4 de 1080×1350 por lámina (H.264 + AAC,
// 30 fps, con SU tramo del audio), la tira de cuadros de poster y unido a su
// pieza. Sin WebCodecs sube la tira entera SIN copia ligera (nítida).
async function subirCarruselVideo(t, it) {
  const fecha = (it.pieza && it.pieza.fecha) || (it.postNuevo && it.postNuevo.publish_date) || '';
  const mes = fecha ? String(fecha).slice(0, 7) : (t.mes !== 'sin' ? t.mes : mesDeHoy());
  const motor = await motorCarrusel();
  let laminas = null;
  if (!it.sinCorte) {
    if (!it.paginas) throw new Error(T('Vuelve a elegir el video: se soltó antes de cortarlo.', 'Pick the video again: it was released before cutting.'));
    const cv = await motorVideo();
    laminas = await cv.cortarWebCodecs({ paginas: it.paginas, zoom: 100, recortes: it.recortes || null, sigueVivo: () => it.estado === 'subiendo', onProgress: (p) => progreso(t, it, p * 60) });
    if (!laminas || !laminas.length) throw new Error(T('No se pudieron cortar las láminas.', 'The slides could not be cut.'));
  }
  const creado = await api.post('/deliverables', { client_id: t.marcaId, month: mes, type: 'carrusel', title: it.nombre });
  if (!creado || !creado.id) throw new Error(T('No se pudo crear el carrusel.', 'Could not create the carousel.'));
  it.entregableCreado = creado.id;
  try {
    if (laminas) {
      for (let i = 0; i < laminas.length; i++) {
        // eslint-disable-next-line no-await-in-loop
        await motor.subirSlide(creado.id, i + 1, laminas[i].blob, (p) => progreso(t, it, 60 + ((i + p / 100) / laminas.length) * 35));
      }
      await cerrarLaminas(creado.id, laminas.length);
    } else {
      await multipartUpload(api, `/deliverables/${encodeURIComponent(creado.id)}/video`, it.archivos[0], (pct) => progreso(t, it, pct * 0.95), { ligero: false });
    }
  } catch (e) {
    try { await api.del(`/deliverables/${encodeURIComponent(creado.id)}`); } catch { /* quedó vacío */ }
    it.entregableCreado = null;
    throw e;
  }
  // La tira de cuadros (la ven el calendario, el PDF y la IA). Si falla, las
  // láminas ya son el entregable: solo se avisa.
  try {
    const fd = new FormData();
    fd.append('poster', it.tiraVideo, 'tira.jpg');
    const r = await fetch(`/api/marketing/deliverables/${encodeURIComponent(creado.id)}/poster`, { method: 'POST', credentials: 'same-origin', body: fd });
    if (!r.ok) throw new Error('poster');
  } catch {
    toast(T('Las láminas quedaron, pero la tira de cuadros no se pudo guardar.', 'The slides are in, but the frame strip could not be saved.'), 'info', 8000);
  }
  await api.post('/sincronizar/vincular', { entregable_id: creado.id, post_id: it.postId });
  // Los MP4 recién cortados se quedan a la mano para sacar el cuadro de cada
  // lámina publicable sin volver a bajarlos (se sueltan al terminar).
  it.mp4s = laminas ? laminas.map((l) => l.blob) : null;
  soltarVideos(it);
}

// La tira de un carrusel viaja como JPEG (≤ 8000 px de ancho) al poster de su entregable.
async function subirTira(id, tira) {
  const bmp = await createImageBitmap(tira);
  const k = Math.min(1, 8000 / bmp.width);
  const cv = document.createElement('canvas');
  cv.width = Math.round(bmp.width * k);
  cv.height = Math.round(bmp.height * k);
  cv.getContext('2d').drawImage(bmp, 0, 0, cv.width, cv.height);
  const blob = await new Promise((ok) => cv.toBlob(ok, 'image/jpeg', 0.9));
  if (!blob) throw new Error(T('La imagen es demasiado grande para este dispositivo.', 'The image is too large for this device.'));
  const fd = new FormData();
  fd.append('poster', blob, 'tira.jpg');
  const r = await fetch(`/api/marketing/deliverables/${encodeURIComponent(id)}/poster`, { method: 'POST', credentials: 'same-origin', body: fd });
  if (!r.ok) throw new Error(T('El carrusel no se pudo subir.', 'The carousel could not be uploaded.'));
}
async function subirCarrusel(t, it) {
  const fecha = (it.pieza && it.pieza.fecha) || (it.postNuevo && it.postNuevo.publish_date) || '';
  const mes = fecha ? String(fecha).slice(0, 7) : (t.mes !== 'sin' ? t.mes : mesDeHoy());
  const creado = await api.post('/deliverables', { client_id: t.marcaId, month: mes, type: 'carrusel', title: it.nombre });
  if (!creado || !creado.id) throw new Error(T('No se pudo crear el carrusel.', 'Could not create the carousel.'));
  it.entregableCreado = creado.id;
  try {
    await subirTira(creado.id, it.tiras[0]);
    if (it.tiras.length > 1) toast(T('El diseño trae más de 20 slides: se subieron los primeros 20 (lo máximo de Instagram).', 'The design has over 20 slides: the first 20 were uploaded (Instagram max).'), 'info', 8000);
  } catch (e) {
    try { await api.del(`/deliverables/${encodeURIComponent(creado.id)}`); } catch { /* quedó vacío */ }
    it.entregableCreado = null;
    throw e;
  }
  await api.post('/sincronizar/vincular', { entregable_id: creado.id, post_id: it.postId });
}

async function subir(t, it, ganchos) {
  if (it.estado !== 'en-cola') return;
  it.estado = 'subiendo';
  it.pct = 0;
  avisar(t);
  try {
    if (it.origen === 'suelto') {
      await api.post('/sincronizar/vincular', { entregable_id: it.entregableId, post_id: it.postId });
      if (t.sueltos) t.sueltos = t.sueltos.filter((s) => s.id !== it.entregableId);
      if (it.tipo === 'carrusel') await prepararPublicable(t, it);
      if (ganchos && ganchos.alCambiar) ganchos.alCambiar({ postId: it.postId, entregable: true });
    } else if (it.tipo === 'carrusel' && it.video) {
      await subirCarruselVideo(t, it);
      await prepararPublicable(t, it);
      if (ganchos && ganchos.alCambiar) ganchos.alCambiar({ postId: it.postId, entregable: true });
    } else if (it.tipo === 'carrusel') {
      await subirCarrusel(t, it);
      await prepararPublicable(t, it);
      if (ganchos && ganchos.alCambiar) ganchos.alCambiar({ postId: it.postId, entregable: true });
    } else {
      const base = it.destino.tipo === 'entregable'
        ? `/deliverables/${encodeURIComponent(it.destino.id)}/video`
        : `/posts/${encodeURIComponent(it.destino.id)}/video`;
      const r = await multipartUpload(api, base, it.file, (pct) => progreso(t, it, pct), it.destino.tipo === 'entregable' ? { ligero: true } : {});
      if (it.destino.tipo === 'pieza' && r && r.id) store.upsertPost(r);
      if (ganchos && ganchos.alCambiar) ganchos.alCambiar({ postId: it.postId, entregable: it.destino.tipo === 'entregable' });
    }
    it.estado = 'listo';
    it.pct = 100;
    const pz = listaDe(t, it.tipo).find((x) => x.id === it.postId);
    if (pz) pz.tiene_video = true;
  } catch (e) {
    it.estado = 'error';
    it.error = (e && e.message) || T('No se pudo subir.', 'Could not upload.');
  }
  avisar(t);
  // Ya no queda nada trabajando: se refresca el mes (números y qué falta) desde el servidor.
  if (!t.items.some(ocupado)) cargarPiezas(t);
}

// LÁMINAS PARA PUBLICAR (1-dic-2026). El reloj solo publica las láminas que la
// pieza tiene en su almacén (marketing/carrusel/<pieza>/N.jpg); el carrusel que
// se sube aquí queda como entregable. Al unirlo se cortan sus láminas y se dejan
// listas (lib/laminas.js). Si algo falla el carrusel YA quedó unido: solo se
// avisa en su renglón, con "Preparar para publicar" para volver a intentarlo.
async function prepararPublicable(t, it) {
  // Nunca tumba la subida: el carrusel ya quedó unido pase lo que pase aquí.
  try { await prepararPublicableYa(t, it); } catch (e) {
    it.publicable = { estado: 'error', error: (e && e.message) || T('No se pudieron preparar.', 'They could not be prepared.') };
    avisar(t);
  }
}
async function prepararPublicableYa(t, it) {
  if (it.tipo !== 'carrusel' || !it.postId) return;
  const entregableId = it.origen === 'suelto' ? it.entregableId : it.entregableCreado;
  if (!entregableId) return;
  const motor = await motorCarrusel();
  let fuente = null;
  if (it.origen === 'suelto') {
    if (it.laminasMp4 > 0) fuente = { videos: it.laminasMp4 };
    else if (it.sueltoConVideo) {
      it.publicable = { estado: 'no', razon: T('Este carrusel de video se subió entero, sin cortar en láminas: para publicarlo desde la app hay que subirlo de nuevo aquí.', 'This video carousel was uploaded whole, not cut into slides: upload it again here to publish it from the app.') };
    } else if (it.tieneTira) fuente = { tira: `/api/marketing/deliverables/${encodeURIComponent(entregableId)}/poster`, numSlides: motor.numSlidesDeTira };
    else it.publicable = { estado: 'no', razon: T('Este carrusel no tiene su tira (solo un enlace): para publicarlo desde la app hay que subirlo aquí.', 'This carousel has no strip (only a link): upload it here to publish it from the app.') };
  } else if (it.video) {
    if (it.sinCorte || !it.mp4s || !it.mp4s.length) {
      it.publicable = { estado: 'no', razon: T('Este navegador no pudo cortar el video en láminas: para publicarlo desde la app, súbelo desde Chrome.', 'This browser could not cut the video into slides: upload it from Chrome to publish it from the app.') };
    } else fuente = { videos: it.mp4s.length, blobs: it.mp4s };
  } else if (it.tiras && it.tiras[0]) {
    fuente = { tira: it.tiras[0], numSlides: motor.numSlidesDeTira };
  }
  if (!fuente) { avisar(t); return; }
  it.publicable = { estado: 'preparando', pct: 0 };
  avisar(t);
  try {
    const { prepararLaminas } = await motorLaminas();
    const r = await prepararLaminas({
      postId: it.postId, entregableId, ...fuente,
      onProgress: (p) => { if (it.publicable && it.publicable.estado === 'preparando') { it.publicable.pct = p; avisar(t); } },
    });
    it.publicable = { estado: 'listo', ...r };
    it.mp4s = null;
  } catch (e) {
    it.publicable = { estado: 'error', error: (e && e.message) || T('No se pudieron preparar.', 'They could not be prepared.') };
  }
  avisar(t);
}
function textoPublicable(p) {
  if (p.estado === 'listo') {
    let s = T(`Listo para publicar: ${p.laminas} ${p.laminas === 1 ? 'lámina' : 'láminas'}.`, `Ready to publish: ${p.laminas} slide${p.laminas === 1 ? '' : 's'}.`);
    if (p.total > p.laminas) s += T(` Instagram publica hasta 10: van las primeras 10 de ${p.total}.`, ` Instagram publishes up to 10: the first 10 of ${p.total} go.`);
    if (p.recorto) s += T(' Instagram no acepta láminas más altas que 4:5: se recortaron un poco arriba y abajo.', ' Instagram does not accept slides taller than 4:5: they were trimmed a little at the top and bottom.');
    return s;
  }
  if (p.estado === 'error') return T(`Se unió, pero sus láminas para publicar no quedaron: ${p.error}`, `Joined, but its slides for publishing are not ready: ${p.error}`);
  if (p.estado === 'no') return p.razon || '';
  return '';
}

function progreso(t, it, pct) {
  it.pct = Math.max(0, Math.min(99, Math.round(pct)));
  const txt = it.video ? T(`Cortando y subiendo las láminas · ${it.pct} %`, `Cutting and uploading the slides · ${it.pct}%`) : T(`Subiendo · ${it.pct} %`, `Uploading · ${it.pct}%`);
  for (const n of document.querySelectorAll(`[data-sa-pct="${it.id}"]`)) n.textContent = txt;
  for (const n of document.querySelectorAll(`[data-sa-barra="${it.id}"]`)) n.style.width = `${it.pct}%`;
}

// Deshacer: quitar lo que se unió (o borrar la pieza que se creó).
const sePuedeDeshacer = (it) => it.estado === 'listo' && !it.reemplaza
  && (it.origen === 'suelto' || it.tipo === 'carrusel' || (it.destino && it.destino.tipo === 'pieza'));
async function deshacer(t, it, ganchos, boton) {
  const nueva = it.accion === 'nuevo';
  const ok = await confirmar({
    title: nueva
      ? T('¿Quitarlo y borrar la pieza que se creó?', 'Remove it and delete the piece that was created?')
      : T('¿Quitarlo de esta pieza?', 'Remove it from this piece?'),
    accion: T('Sí, quitar', 'Yes, remove'),
    anchor: boton || null,
  });
  if (!ok) return false;
  try {
    if (it.origen === 'suelto') {
      await api.post('/sincronizar/vincular', { entregable_id: it.entregableId, post_id: null });
    } else if (it.tipo === 'carrusel') {
      if (it.entregableCreado) await api.del(`/deliverables/${encodeURIComponent(it.entregableCreado)}`);
    } else {
      const r = await api.del(`/posts/${encodeURIComponent(it.postId)}/video`);
      if (r && r.id) store.upsertPost(r);
    }
    if (nueva) await store.removePost(it.postId);
    if (ganchos && ganchos.alCambiar) ganchos.alCambiar({ postId: it.postId, entregable: it.origen === 'suelto' || it.tipo === 'carrusel' });
    // Sus láminas publicables las quita el servidor al soltar o borrar el carrusel.
    it.publicable = null;
    it.mp4s = null;
    it.estado = 'deshecho';
    soltarVideos(it);
    avisar(t);
    cargarPiezas(t);
    return true;
  } catch (e) {
    toast((e && e.message) || T('No se pudo deshacer.', 'Could not undo.'), 'error');
    return false;
  }
}
// "Es de otra pieza" después de unir: se quita de donde quedó y se vuelve a preguntar.
async function cambiarDespues(t, it, ganchos, boton) {
  if (!(await deshacer(t, it, ganchos, boton))) return;
  it.estado = 'pregunta';
  it.postId = null;
  it.pieza = null;
  it.destino = null;
  it.accion = null;
  it.reemplaza = false;
  it.entregableCreado = null;
  avisar(t);
}

async function mostrarAlCliente(t, it) {
  // Ya revisada: deja de ser "Nueva" y el cliente la ve para aprobarla.
  const actual = (store.getState().posts || []).find((p) => p.id === it.postId) || it.postNuevo || {};
  const tags = (Array.isArray(actual.tags) ? actual.tags : []).filter((x) => x !== 'Nueva (IA)');
  const r = await store.patchPost(it.postId, { client_visible: 1, tags });
  if (r) { it.visible = true; toast(T('Listo: el cliente ya la ve para aprobarla.', 'Done: the client can now see it to approve it.'), 'success'); avisar(t); }
}

async function borrarSuelto(t, s, boton) {
  const ok = await confirmar({
    title: T(`¿Borrar "${s.titulo || (s.tipo === 'carrusel' ? 'carrusel sin nombre' : 'video sin nombre')}"? No está en ninguna pieza y no se puede recuperar.`, 'Delete it? It is not in any piece and cannot be recovered.'),
    accion: T('Sí, borrar', 'Yes, delete'),
    anchor: boton || null,
  });
  if (!ok) return;
  try {
    await api.del(`/deliverables/${encodeURIComponent(s.id)}`);
    t.sueltos = (t.sueltos || []).filter((x) => x.id !== s.id);
    avisar(t);
  } catch (e) { toast((e && e.message) || T('No se pudo borrar.', 'Could not delete.'), 'error'); }
}

// ── La hoja ───────────────────────────────────────────────────────────────────
/**
 * Abre "Subir" del mes en la agencia.
 * @param {{ marcaId: string, mes: string, mesTexto: string, manual?: () => Node, alCambiar?: (x) => void }} o
 */
export function abrirSubidaAgencia({ marcaId, mes, mesTexto, manual, alCambiar }) {
  if (!marcaId || marcaId === 'todos') { toast(T('Elige una marca arriba.', 'Pick a brand at the top.'), 'error'); return; }
  asegurarCss();
  const t = tandaDe(marcaId, mes);
  const ganchos = { alCambiar };
  cargarPiezas(t);
  let pintar = null;
  openSheet({
    title: T(`Subir · ${mesTexto}`, `Upload · ${mesTexto}`),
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

  const input = el('input', { type: 'file', multiple: true, accept: 'video/*,image/*,.mov,.mp4,.m4v,.heic', class: 'sa-file' });
  input.addEventListener('change', () => { const fs = [...(input.files || [])]; input.value = ''; if (fs.length) agregarArchivos(t, fs, ganchos); });
  const zona = el('label', { class: `sa-drop${hay ? ' is-chica' : ''}` }, [
    el('span', { class: 'sa-drop__ico' }, [icon('upload', hay ? 20 : 26)]),
    el('span', { class: 'sa-drop__txt' }, [
      el('b', { text: hay ? T('Subir más', 'Upload more') : T('Elegir videos y carruseles del mes', 'Choose the month\'s videos and carousels') }),
      hay ? null : el('span', { text: T('Puedes elegir todo a la vez: videos y las imágenes de cada carrusel. Cada uno se une solo a su pieza; si alguno es nuevo, se crea su pieza con guion y descripción.', 'Pick everything at once: videos and each carousel\'s images. Each joins its piece by itself; a new one gets its own piece with script and caption.') }),
    ]),
    input,
  ]);
  zona.addEventListener('dragover', (e) => { if (e.dataTransfer && [...(e.dataTransfer.types || [])].includes('Files')) { e.preventDefault(); zona.classList.add('is-encima'); } });
  zona.addEventListener('dragleave', (e) => { if (!zona.contains(e.relatedTarget)) zona.classList.remove('is-encima'); });
  zona.addEventListener('drop', (e) => { if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) { e.preventDefault(); zona.classList.remove('is-encima'); agregarArchivos(t, [...e.dataTransfer.files], ganchos); } });

  if (hay) nodos.push(aviso(t));
  nodos.push(zona);
  const sueltos = seccionSueltos(t, ganchos);
  if (sueltos) nodos.push(sueltos);
  if (hay) nodos.push(el('ul', { class: 'sa-lista', 'aria-label': T('Lo que se está subiendo', 'What is being uploaded') }, t.items.filter((x) => x.estado !== 'deshecho').map((it) => fila(t, it, ganchos))));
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

// Lo que quedó suelto en el antiguo Entregables (sin pieza) de este mes.
function seccionSueltos(t, ganchos) {
  const enFila = new Set(t.items.filter((x) => x.entregableId && x.estado !== 'deshecho').map((x) => x.entregableId));
  const lista = (t.sueltos || []).filter((s) => !enFila.has(s.id));
  if (!lista.length) return null;
  const ordenables = lista.filter((s) => s.tipo === 'carrusel' || s.tiene_video);
  return el('section', { class: 'sa-sueltos' }, [
    el('div', { class: 'sa-sueltos__cab' }, [
      el('p', { class: 'sa-linea is-duda' }, [icon('info', 16), el('span', { text: T(`${lista.length} ${lista.length === 1 ? 'archivo de este mes está' : 'archivos de este mes están'} sin pieza (del antiguo Entregables).`, `${lista.length} file(s) of this month have no piece (from the old Deliverables).`) })]),
      ordenables.length ? el('button', { type: 'button', class: 'btn btn-primary sa-ordenar', text: T('Ordenar: unir cada uno a su pieza', 'Sort: join each to its piece'), onclick: () => ordenarSueltos(t, ganchos) }) : null,
    ]),
    el('ul', { class: 'sa-sueltos__lista' }, lista.map((s) => el('li', { class: 'sa-suelto' }, [
      icon(s.tipo === 'carrusel' ? 'copy' : 'play', 16),
      el('span', { class: 'sa-suelto__t', text: `${s.titulo || (s.tipo === 'carrusel' ? T('Carrusel sin nombre', 'Untitled carousel') : T('Video sin nombre', 'Untitled video'))} · ${fechaCorta(s.creado)}` }),
      (s.tiene_video || s.tiene_tira)
        ? el('a', { class: 'sa-btn is-suave', href: `/api/marketing/deliverables/${encodeURIComponent(s.id)}/${s.tipo === 'carrusel' ? 'poster' : 'video'}`, download: '', target: '_blank', rel: 'noopener', text: T('Descargar', 'Download') })
        : null,
      el('button', { type: 'button', class: 'sa-btn is-suave', text: T('Borrar', 'Delete'), onclick: (ev) => borrarSuelto(t, s, ev.currentTarget) }),
    ]))),
  ]);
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
    ? T(`Revisando ${vivos.length - trabajando} de ${vivos.length}…`, `Checking ${vivos.length - trabajando} of ${vivos.length}…`)
    : (preguntas.length ? T('Falta que confirmes', 'Waiting for you') : T(`Listo: ${vivos.length} ${vivos.length === 1 ? 'archivo' : 'archivos'}`, `Done: ${vivos.length} files`));
  const renglones = [];
  if (unidos.length) renglones.push(linea('ok', T(`${unidos.length} ${unidos.length === 1 ? 'se unió a su pieza' : 'se unieron a su pieza'}`, `${unidos.length} joined their piece`)));
  if (nuevos.length) {
    const ocultos = nuevos.filter((x) => !x.visible).length;
    const uno = nuevos.length === 1;
    const faltaTexto = nuevos.some((x) => x.texto === 'fallo' || x.texto === 'escribiendo' || (x.iaError && x.texto !== 'listo'));
    renglones.push(linea('nuevo', T(
      `${nuevos.length} ${uno ? 'es nuevo: ya está' : 'son nuevos: ya están'} en el calendario${faltaTexto ? '' : ' con guion y descripción'}.`
        + (ocultos ? (ocultos === 1 ? ' Revísalo: el cliente todavía no lo ve.' : ` Revísalos: el cliente todavía no ve ${ocultos === nuevos.length ? 'ninguno' : ocultos}.`) : ''),
      `${nuevos.length} new: already in the calendar with script and caption.${ocultos ? ' Review: the client cannot see them yet.' : ''}`,
    )));
  }
  const sinTexto = nuevos.filter((x) => x.texto === 'fallo').length;
  if (sinTexto) renglones.push(linea('error', T(`${sinTexto} ${sinTexto === 1 ? 'pieza nueva quedó' : 'piezas nuevas quedaron'} sin texto: toca "Escribir el texto".`, `${sinTexto} new piece(s) have no text yet: tap "Write the text".`)));
  if (preguntas.length) renglones.push(linea('duda', T(`${preguntas.length} por confirmar: dime de qué pieza ${preguntas.length === 1 ? 'es' : 'son'}`, `${preguntas.length} to confirm: tell me which piece`)));
  if (errores.length) renglones.push(linea('error', T(`${errores.length} no se ${errores.length === 1 ? 'pudo' : 'pudieron'} subir`, `${errores.length} could not be uploaded`)));
  const sinLaminas = vivos.filter((x) => x.estado === 'listo' && x.publicable && x.publicable.estado === 'error').length;
  if (sinLaminas) renglones.push(linea('error', T(`${sinLaminas} ${sinLaminas === 1 ? 'carrusel se unió pero no quedó listo' : 'carruseles se unieron pero no quedaron listos'} para publicar: toca "Preparar para publicar".`, `${sinLaminas} carousel(s) joined but are not ready to publish: tap "Prepare to publish".`)));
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
// Las piezas del mes que siguen sin su video o su carrusel (sin contar lo que está en camino).
function pendientesDelMes(t, solo) {
  const enCamino = new Set(t.items.filter((x) => x.postId && x.estado !== 'deshecho' && x.estado !== 'error').map((x) => x.postId));
  const todas = [...(t.piezas || []), ...(t.carruseles || [])];
  const faltan = todas.filter((p) => !p.tiene_video && !p.publicada && !enCamino.has(p.id));
  if (!faltan.length) {
    return todas.length
      ? linea('ok', T('Todas las piezas del mes tienen su video o carrusel.', 'Every piece of the month has its video or carousel.'))
      : el('p', { class: 'sa-nota', text: T('Este mes no tiene piezas de video ni carruseles: lo que subas se crea como pieza nueva.', 'This month has no video or carousel pieces: what you upload becomes a new piece.') });
  }
  const lista = el('ul', { class: 'sa-faltan' }, faltan.slice(0, 14).map((p) => el('li', { text: nombrePieza(p) })));
  const extra = faltan.length > 14 ? el('p', { class: 'sa-nota', text: T(`y ${faltan.length - 14} más`, `and ${faltan.length - 14} more`) }) : null;
  return el('div', { class: `sa-pendientes${solo ? ' is-solo' : ''}` }, [
    linea('falta', T(`${faltan.length} ${faltan.length === 1 ? 'pieza del mes sigue' : 'piezas del mes siguen'} sin su video o carrusel:`, `${faltan.length} ${faltan.length === 1 ? 'piece still has' : 'pieces still have'} no video or carousel:`)),
    lista, extra,
  ]);
}

function textoEstado(it, r) {
  const carr = it.tipo === 'carrusel';
  const nueva = it.accion === 'nuevo';
  switch (it.estado) {
    case 'en-fila': return T('En fila…', 'Queued…');
    case 'leyendo':
      if (carr && it.video) return T('Midiendo las láminas del video…', 'Measuring the video slides…');
      return carr ? T('Leyendo el carrusel…', 'Reading the carousel…') : T('Leyendo el video…', 'Reading the video…');
    case 'reconociendo': return carr ? T('Viendo de qué trata…', 'Looking at what it is about…') : T('Escuchando de qué trata…', 'Listening to what it is about…');
    case 'creando': return T('Es nuevo: escribiendo su guion y descripción…', 'New: writing its script and caption…');
    case 'en-cola': return T('Esperando su turno…', 'Waiting its turn…');
    case 'subiendo':
      if (it.publicable && it.publicable.estado === 'preparando') return T(`Preparando las láminas para publicar · ${it.publicable.pct || 0} %`, `Preparing the slides to publish · ${it.publicable.pct || 0}%`);
      if (it.origen === 'suelto') return T('Uniendo a su pieza…', 'Joining its piece…');
      if (carr && it.video) return T(`Cortando y subiendo las láminas · ${it.pct} %`, `Cutting and uploading the slides · ${it.pct}%`);
      return carr ? T('Subiendo el carrusel…', 'Uploading the carousel…') : T(`Subiendo · ${it.pct} %`, `Uploading · ${it.pct}%`);
    case 'listo':
      if (nueva) return T('Nuevo: se creó su pieza', 'New: its piece was created');
      return it.reemplaza ? T('Se unió y reemplazó lo anterior', 'Joined and replaced the previous one') : T('Se unió a su pieza', 'Joined its piece');
    case 'pregunta': return r.tipo === 'reemplazo' ? T('Esa pieza ya tenía su archivo. ¿Lo reemplazo?', 'That piece already had its file. Replace it?') : T('¿De cuál pieza es?', 'Which piece is it?');
    case 'error': return it.error || T('Algo falló', 'Something failed');
    default: return '';
  }
}

function fila(t, it, ganchos) {
  const r = it.resultado || {};
  const lista = listaDe(t, it.tipo);
  const cand = it.postId && (it.pieza || (r.candidatos || []).find((c) => c.id === it.postId) || lista.find((p) => p.id === it.postId));
  const nueva = it.accion === 'nuevo';
  const kids = [];
  const destino = nueva && it.postNuevo
    ? `${T('Nueva', 'New')}: ${it.postNuevo.title || ''} · ${fechaCorta(it.postNuevo.publish_date)}`
    : (cand ? nombrePieza(cand) : '');
  const etiqueta = it.origen === 'suelto' ? T(' · de Entregables', ' · from Deliverables')
    : (it.tipo === 'carrusel' && it.video ? T(` · carrusel de video${it.laminas ? ` de ${it.laminas} láminas` : ''}`, ` · video carousel${it.laminas ? ` of ${it.laminas} slides` : ''}`)
      : (it.tipo === 'carrusel' ? T(` · carrusel de ${it.archivos ? it.archivos.length : '?'} imágenes`, ` · carousel of ${it.archivos ? it.archivos.length : '?'} images`) : ''));
  const conBarra = it.estado === 'subiendo' && it.origen === 'archivo' && (it.tipo === 'video' || it.video);
  kids.push(el('b', { class: 'sa-nombre', text: `${it.nombre}${etiqueta}` }));
  if (destino && it.estado !== 'pregunta') kids.push(el('span', { class: 'sa-destino' }, [icon('right', 14), el('span', { text: destino })]));
  kids.push(el('span', { class: `sa-estado is-${it.estado}`, dataset: conBarra ? { saPct: String(it.id) } : {}, text: textoEstado(it, r) }));
  if (conBarra) kids.push(el('span', { class: 'sa-barra', 'aria-hidden': 'true' }, [el('span', { class: 'sa-barra__v', dataset: { saBarra: String(it.id) }, style: { width: `${it.pct}%` } })]));
  if (nueva && it.texto === 'escribiendo') kids.push(el('span', { class: 'sa-nota', text: T('La IA no alcanzó a la primera: escribiendo su guion, copy y hashtags otra vez…', 'The AI missed the first time: writing its script, caption and hashtags again…') }));
  else if (nueva && it.texto === 'fallo') kids.push(el('span', { class: 'sa-nota', text: T(`La IA no pudo escribir el texto (${it.iaError || 'sin respuesta'}).`, `The AI could not write the text (${it.iaError || 'no answer'}).`) }));
  else if (it.estado === 'listo' && nueva && it.iaError && it.texto !== 'listo') kids.push(el('span', { class: 'sa-nota', text: T(`La IA no alcanzó a escribir el guion: quedó con lo que se dice o se lee. (${it.iaError})`, `AI could not write the script: it kept what is said or read. (${it.iaError})`) }));
  // Las láminas para publicar del carrusel (listas, o por qué no).
  const pub = it.tipo === 'carrusel' && it.publicable;
  if (pub && pub.estado === 'preparando' && it.estado === 'listo') kids.push(el('span', { class: 'sa-nota', text: T(`Preparando las láminas para publicar · ${pub.pct || 0} %`, `Preparing the slides to publish · ${pub.pct || 0}%`) }));
  else if (pub && pub.estado !== 'preparando') kids.push(el('span', { class: `sa-nota sa-pub is-${pub.estado}`, text: textoPublicable(pub) }));

  // Preguntar: las piezas parecidas, "Es nuevo" y cualquier otra del mes.
  if (it.estado === 'pregunta') {
    if (r.razon) kids.push(el('span', { class: 'sa-nota', text: r.razon }));
    const opciones = el('div', { class: 'sa-opciones' });
    const vistos = new Set();
    const sugeridas = (r.candidatos || []).filter((c) => !c.publicada && (c.id === r.post_id || c.score >= 0.03)).slice(0, 3);
    // La más parecida va marcada aunque no alcance para unirse sola.
    const marcada = r.post_id || (sugeridas[0] && sugeridas[0].score >= 0.3 ? sugeridas[0].id : null);
    if (!sugeridas.length) kids.push(el('span', { class: 'sa-nota', text: T('No se parece a ninguna pieza del mes.', 'It does not look like any piece of the month.') }));
    for (const c of sugeridas) {
      vistos.add(c.id);
      const ocupadaPorOtro = t.items.some((x) => x !== it && x.postId === c.id && x.estado !== 'deshecho' && x.estado !== 'error');
      opciones.append(el('button', {
        type: 'button', class: `sa-op${c.id === marcada ? ' is-sugerida' : ''}`,
        onclick: () => elegir(t, it, c, ganchos, { reemplaza: c.tiene_video }),
      }, [
        el('span', { text: nombrePieza(c) }),
        c.tiene_video || ocupadaPorOtro ? el('small', { text: ocupadaPorOtro ? T('otro archivo de esta tanda ya está ahí: se reemplaza', 'another file of this batch is there: it will be replaced') : T('ya tiene su archivo: se reemplaza', 'already has its file: it will be replaced') }) : null,
      ]));
    }
    opciones.append(el('button', { type: 'button', class: 'sa-op is-nuevo', onclick: () => crearYSubir(t, it, ganchos) }, [el('span', { text: T('Es nuevo: crea su pieza', 'It is new: create its piece') })]));
    const otras = lista.filter((p) => !vistos.has(p.id) && !p.publicada);
    if (otras.length) {
      const sel = el('select', { class: 'select sa-otra', 'aria-label': T('Otra pieza del mes', 'Another piece of the month') }, [
        el('option', { value: '', text: T('Otra pieza del mes…', 'Another piece of the month…') }),
        ...otras.map((p) => el('option', { value: p.id, text: `${nombrePieza(p)}${p.tiene_video ? T(' (ya tiene su archivo)', ' (already has its file)') : ''}` })),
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
  if (it.estado === 'error' && (it.file || it.archivos || it.entregableId)) {
    acciones.push(el('button', {
      type: 'button', class: 'sa-btn', text: T('Reintentar', 'Retry'),
      onclick: () => {
        it.error = null;
        if (it.postId && !(it.video && !it.sinCorte && !it.paginas)) { it.estado = 'en-cola'; t.cola = t.cola.then(() => subir(t, it, ganchos)); } else { it.estado = 'en-fila'; procesar(t, ganchos); }
        avisar(t);
      },
    }));
  }
  if (nueva && it.texto === 'fallo') {
    acciones.push(el('button', { type: 'button', class: 'sa-btn', text: T('Escribir el texto', 'Write the text'), onclick: () => reintentarTexto(t, it, true) }));
  }
  if (it.estado === 'listo' && pub && pub.estado === 'error') {
    acciones.push(el('button', { type: 'button', class: 'sa-btn', text: T('Preparar para publicar', 'Prepare to publish'), onclick: () => prepararPublicable(t, it) }));
  }
  if (it.estado === 'listo' && nueva) {
    acciones.push(el('a', { class: 'sa-btn', href: `#/post/${encodeURIComponent(it.postId)}`, text: T('Revisar', 'Review') }));
    if (!it.visible) acciones.push(el('button', { type: 'button', class: 'sa-btn', text: T('Mostrar al cliente', 'Show to client'), onclick: () => mostrarAlCliente(t, it) }));
  }
  if (sePuedeDeshacer(it)) {
    acciones.push(el('button', { type: 'button', class: 'sa-btn is-suave', text: nueva ? T('Deshacer', 'Undo') : T('Es de otra pieza', 'Wrong piece'), onclick: (ev) => (nueva ? deshacer(t, it, ganchos, ev.currentTarget) : cambiarDespues(t, it, ganchos, ev.currentTarget)) }));
  }
  return el('li', { class: `sa-item is-${it.estado}` }, [
    el('span', { class: 'sa-foto', 'aria-hidden': 'true' }, it.foto ? [el('img', { src: it.foto, alt: '' })] : [icon(it.tipo === 'carrusel' ? 'copy' : 'play', 18)]),
    el('div', { class: 'sa-txt' }, kids),
    acciones.length ? el('div', { class: 'sa-acc' }, acciones) : null,
  ]);
}

function asegurarCss() {
  const ya = [...document.querySelectorAll('link[rel="stylesheet"]')].some((l) => (l.getAttribute('href') || '').includes('/marketing/css/subir-agencia.css'));
  if (ya) return;
  document.head.appendChild(el('link', { rel: 'stylesheet', href: '/marketing/css/subir-agencia.css?v=202612022110' }));
}

// Avisar antes de cerrar la pestaña con algo a medias.
window.addEventListener('beforeunload', (e) => {
  for (const t of tandas.values()) {
    if (t.items.some((x) => ['leyendo', 'reconociendo', 'creando', 'en-cola', 'subiendo'].includes(x.estado)
      || (x.publicable && x.publicable.estado === 'preparando'))) { e.preventDefault(); e.returnValue = ''; return; }
  }
});
