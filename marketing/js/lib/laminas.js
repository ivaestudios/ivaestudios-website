// ============================================================================
// IVAE Marketing — LÁMINAS PUBLICABLES de un carrusel (1-dic-2026)
//
// El reloj y "Publicar ahora" solo publican lo que hay en
// marketing/carrusel/<pieza>/N.jpg (y N.mp4 si la lámina es de video). Lo que
// se sube en "Subir" queda como ENTREGABLE (la tira, o un MP4 por lámina), así
// que al unirlo a su pieza aquí se cortan sus láminas y se dejan listas. Antes
// no existía: las 54 láminas de ADAGIO diciembre se cortaron a mano.
//
//   · Carrusel de imágenes: la tira se corta en N (numSlidesDeTira, el mismo
//     conteo que ve la app) a 1080 de ancho. Cada lámina se recorta 0.4 % por
//     lado (mínimo 3 px) y lo mismo a lo alto para no deformarla: en una tira
//     de 8000 px los bordes caen entre pixeles y sin eso quedaba un hilo de la
//     lámina vecina (ADAGIO, 1-dic: 38 láminas de 6 carruseles).
//   · Instagram por API solo acepta de 4:5 a 1.91:1: una lámina más alta se
//     recorta al centro a 4:5. Y solo publica 10: van las primeras 10.
//   · Carrusel de video: el JPEG de cada lámina es su cuadro al 85 % (lo que
//     publica Facebook, que sube fotos) y el MP4 se copia dentro del almacén.
//
// Cada archivo lleva el id del entregable (?origen=): si el entregable se
// suelta, se borra o cambia su archivo, el servidor quita sus láminas.
// ============================================================================
import { api } from '../api.js?v=202612021702';
import { T } from '../shell/i18n.js?v=202612021702';

export const MAX_LAMINAS = 10;   // lo que Instagram acepta por API en un carrusel
const ANCHO = 1080;
const RATIO_MIN = 0.8;           // 4:5
const RATIO_MAX = 1.91;
const CALIDAD = 0.92;            // la misma de la tira (componerTiras)

function lienzo(w, h) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}
function aJpeg(cv) {
  return new Promise((ok, mal) => cv.toBlob((b) => (b ? ok(b) : mal(new Error(T('El dispositivo no pudo crear la imagen.', 'The device could not create the image.')))), 'image/jpeg', CALIDAD));
}

async function bitmapDe(fuente) {
  if (typeof fuente === 'string') {
    const r = await fetch(fuente, { credentials: 'same-origin' });
    if (!r.ok) throw new Error(T('No se pudo leer la tira del carrusel.', 'Could not read the carousel strip.'));
    return createImageBitmap(await r.blob());
  }
  return createImageBitmap(fuente);
}

// Encaja el rectángulo (en pixeles enteros) en lo que Instagram acepta,
// recortando al centro lo que sobre. Solo se AVISA si el recorte se nota (más
// del 1 %): en una tira 4:5 de 8000 px el ajuste es de un pixel.
function encajar({ x, y, w, h }) {
  let recorto = false;
  if (w / h < RATIO_MIN) {
    const nh = Math.floor(w / RATIO_MIN);
    recorto = h - nh > h * 0.01;
    y += Math.floor((h - nh) / 2); h = nh;
  } else if (w / h > RATIO_MAX) {
    const nw = Math.floor(h * RATIO_MAX);
    recorto = w - nw > w * 0.01;
    x += Math.floor((w - nw) / 2); w = nw;
  }
  return { x, y, w, h, recorto };
}

// Pinta el rectángulo a 1080 de ancho. Primero 1:1 en un lienzo aislado: así
// el escalado no puede arrastrar ni un pixel de la lámina vecina.
function aLamina(src, { x, y, w, h }) {
  const iso = lienzo(w, h);
  const ci = iso.getContext('2d');
  ci.fillStyle = '#fff';           // un PNG con transparencia no sale negro
  ci.fillRect(0, 0, w, h);
  ci.drawImage(src, x, y, w, h, 0, 0, w, h);
  let alto = Math.round((ANCHO * h) / w);
  // A un pixel o dos de un tamaño estándar (4:5 o cuadrado), se queda en el
  // estándar: 1080×1349 sale de bordes entre pixeles, no del diseño.
  for (const std of [1350, 1080]) if (Math.abs(alto - std) <= 3) alto = std;
  if (ANCHO / alto < RATIO_MIN) alto = Math.floor(ANCHO / RATIO_MIN);
  if (ANCHO / alto > RATIO_MAX) alto = Math.ceil(ANCHO / RATIO_MAX);
  const out = lienzo(ANCHO, alto);
  const co = out.getContext('2d');
  co.imageSmoothingEnabled = true;
  co.imageSmoothingQuality = 'high';
  co.drawImage(iso, 0, 0, w, h, 0, 0, ANCHO, alto);
  return { iso, out };
}
// El JPEG final; los lienzos se sueltan enseguida (Safari del teléfono tiene un
// tope de memoria para lienzos y diez láminas a la vez lo pueden pasar).
async function jpegDe({ iso, out }) {
  try { return await aJpeg(out); } finally {
    iso.width = 0; iso.height = 0;
    out.width = 0; out.height = 0;
  }
}

/**
 * Corta la tira de un carrusel de imágenes en sus láminas publicables.
 * @param {Blob|string} fuente  la tira (Blob) o su URL de la app
 * @param {(w:number,h:number)=>number} numSlides  cuántas láminas trae la tira
 * @returns {Promise<{ blobs: Blob[], total: number, recorto: boolean }>}
 */
export async function laminasDeTira(fuente, numSlides) {
  const bmp = await bitmapDe(fuente);
  try {
    const W = bmp.width, H = bmp.height;
    if (!W || !H) throw new Error(T('La tira del carrusel viene vacía.', 'The carousel strip is empty.'));
    const total = Math.max(1, Number(numSlides(W, H)) || 1);
    const n = Math.min(total, MAX_LAMINAS);
    const paso = W / total;
    const m = Math.max(3, Math.round(paso * 0.004));
    const blobs = [];
    let recorto = false;
    for (let i = 0; i < n; i++) {
      const x = Math.ceil(i * paso) + m;
      const w = Math.floor((i + 1) * paso) - m - x;
      // A lo alto, el mismo porcentaje que se quitó a lo ancho (centrado).
      const h = Math.min(H, Math.round(H * (w / paso)));
      const y = Math.floor((H - h) / 2);
      const r = encajar({ x, y, w, h });
      if (r.recorto) recorto = true;
      // eslint-disable-next-line no-await-in-loop
      blobs.push(await jpegDe(aLamina(bmp, r)));
    }
    return { blobs, total, recorto };
  } finally {
    try { bmp.close(); } catch { /* noop */ }
  }
}

// ── Carrusel de video: el cuadro de cada lámina ──────────────────────────────
// El <video> se mide dentro de un recuadro diminuto pero VISIBLE: Safari no
// pinta (ni decodifica a tiempo) un video que no está en la página.
function hostTemporal() {
  let h = document.getElementById('lam-host');
  if (!h) {
    h = document.createElement('div');
    h.id = 'lam-host';
    h.setAttribute('aria-hidden', 'true');
    Object.assign(h.style, {
      position: 'fixed', right: '0', bottom: '0', width: '24px', height: '30px',
      overflow: 'hidden', pointerEvents: 'none', zIndex: '1',
    });
    document.body.appendChild(h);
  }
  return h;
}
function esperar(v, evento, ms) {
  return new Promise((ok, mal) => {
    let fin = false;
    const listo = (err) => {
      if (fin) return;
      fin = true;
      clearTimeout(reloj);
      v.removeEventListener(evento, bien);
      v.removeEventListener('error', malo);
      if (err) mal(err); else ok();
    };
    const bien = () => listo(null);
    const malo = () => listo(new Error(T('El navegador no pudo leer el video de la lámina.', 'The browser could not read the slide video.')));
    const reloj = setTimeout(() => listo(new Error(T('El video de la lámina tardó demasiado en abrir.', 'The slide video took too long to open.'))), ms);
    v.addEventListener(evento, bien);
    v.addEventListener('error', malo);
  });
}
// ¿El lienzo quedó sin pintar? (Safari a veces dibuja nada si el cuadro no está listo.)
function sinPintar(cv) {
  try {
    const s = lienzo(8, 10);
    const cx = s.getContext('2d');
    cx.drawImage(cv, 0, 0, 8, 10);
    const d = cx.getImageData(0, 0, 8, 10).data;
    let suma = 0;
    for (let i = 0; i < d.length; i += 4) suma += d[i] + d[i + 1] + d[i + 2];
    // Todo negro puro o todo blanco puro del relleno = no se pintó el cuadro.
    return suma === 0 || suma === 255 * 3 * 80;
  } catch { return false; }
}

/**
 * El cuadro de una lámina de video al 85 % (el mismo punto de la tira de
 * cuadros: en una lámina animada el arranque puede salir a medias).
 * @param {Blob|string} fuente  el MP4 (Blob) o su URL de la app
 */
export async function cuadroDeVideo(fuente) {
  const v = document.createElement('video');
  v.muted = true;
  v.playsInline = true;
  v.preload = 'auto';
  Object.assign(v.style, { width: '24px', height: '30px' });
  const url = typeof fuente === 'string' ? fuente : URL.createObjectURL(fuente);
  hostTemporal().appendChild(v);
  try {
    const abierto = esperar(v, 'loadeddata', 30000);
    v.src = url;
    await abierto;
    const dur = Number.isFinite(v.duration) && v.duration > 0 ? v.duration : 3;
    const t = Math.max(0, Math.min(dur * 0.85, dur - 0.05));
    const buscar = async () => {
      const b = esperar(v, 'seeked', 10000);
      v.currentTime = t;
      await b;
    };
    await buscar();
    const W = v.videoWidth, H = v.videoHeight;
    if (!W || !H) throw new Error(T('El video de la lámina viene vacío.', 'The slide video is empty.'));
    const r = encajar({ x: 0, y: 0, w: W, h: H });
    let res = aLamina(v, r);
    if (sinPintar(res.iso)) {
      // Un empujón: reproducir un instante obliga a decodificar el cuadro.
      try { await v.play(); } catch { /* sin permiso de reproducir: se intenta igual */ }
      await new Promise((ok) => setTimeout(ok, 200));
      try { v.pause(); } catch { /* noop */ }
      await buscar();
      res.iso.width = 0; res.out.width = 0;
      res = aLamina(v, r);
      if (sinPintar(res.iso)) throw new Error(T('No se pudo sacar el cuadro de la lámina.', 'Could not take the slide frame.'));
    }
    return { blob: await jpegDe(res), recorto: r.recorto };
  } finally {
    try { v.pause(); } catch { /* noop */ }
    v.removeAttribute('src');
    try { v.load(); } catch { /* noop */ }
    v.remove();
    if (typeof fuente !== 'string') URL.revokeObjectURL(url);
    const h = document.getElementById('lam-host');
    if (h && !h.childElementCount) h.remove();
  }
}

// ── Subida ───────────────────────────────────────────────────────────────────
async function subirJpeg(postId, n, blob, origen) {
  const url = `/api/marketing/posts/${encodeURIComponent(postId)}/slides?n=${n}&origen=${encodeURIComponent(origen)}`;
  let ultimo = null;
  for (let i = 0; i < 2; i++) {
    let r = null;
    try {
      // eslint-disable-next-line no-await-in-loop
      r = await fetch(url, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'image/jpeg' }, body: blob });
    } catch {
      ultimo = new Error(T(`Se cortó la conexión subiendo la lámina ${n}.`, `Connection dropped while uploading slide ${n}.`));
      continue;
    }
    if (r.ok) return;
    // eslint-disable-next-line no-await-in-loop
    const d = await r.json().catch(() => ({}));
    ultimo = new Error(d.error || T(`No se pudo subir la lámina ${n}.`, `Could not upload slide ${n}.`));
    if (r.status < 500) break;
  }
  throw ultimo;
}
async function postConReintento(path, body) {
  try {
    return await api.post(path, body, { timeout: 120000 });
  } catch (e) {
    if (!(e && (e.esRed || e.status >= 500))) throw e;
    await new Promise((ok) => setTimeout(ok, 1200));
    return api.post(path, body, { timeout: 120000 });
  }
}
// R2 a veces tarda un instante en ver la última lámina subida: se reintenta.
async function cerrar(postId, count) {
  for (let i = 0; ; i++) {
    try {
      // eslint-disable-next-line no-await-in-loop
      return await api.post(`/posts/${encodeURIComponent(postId)}/slides/cerrar`, { count });
    } catch (e) {
      if (!(e && (e.status === 409 || e.esRed || e.status >= 500)) || i >= 3) throw e;
      // eslint-disable-next-line no-await-in-loop
      await new Promise((ok) => setTimeout(ok, 1500 * (i + 1)));
    }
  }
}

/**
 * Corta y sube las láminas PUBLICABLES del carrusel ya unido a su pieza.
 *   · De imágenes: { tira, numSlides } (la tira en Blob o su URL).
 *   · De video:    { videos } (cuántas láminas MP4 tiene el entregable) y, si
 *                  se acaban de cortar, { blobs } para no volver a bajarlas.
 * @returns {Promise<{ laminas: number, total: number, recorto: boolean }>}
 */
export async function prepararLaminas({ postId, entregableId, tira = null, numSlides = null, videos = 0, blobs = null, onProgress = null }) {
  if (!postId || !entregableId) throw new Error(T('Falta la pieza o el carrusel.', 'The piece or the carousel is missing.'));
  const avance = (x) => { if (onProgress) { try { onProgress(Math.max(0, Math.min(100, Math.round(x)))); } catch { /* noop */ } } };
  const base = `/posts/${encodeURIComponent(postId)}/slides`;
  if (videos > 0) {
    const total = videos;
    const n = Math.min(total, MAX_LAMINAS);
    let recorto = false;
    for (let i = 1; i <= n; i++) {
      const fuente = (blobs && blobs[i - 1]) || `/api/marketing/deliverables/${encodeURIComponent(entregableId)}/slide/${i}`;
      // eslint-disable-next-line no-await-in-loop
      const c = await cuadroDeVideo(fuente);
      if (c.recorto) recorto = true;
      // El JPEG primero: subirlo borra el MP4 de esa lámina.
      // eslint-disable-next-line no-await-in-loop
      await subirJpeg(postId, i, c.blob, entregableId);
      // eslint-disable-next-line no-await-in-loop
      await postConReintento(`${base}/video`, { entregable_id: entregableId, n: i });
      avance((i / n) * 95);
    }
    await cerrar(postId, n);
    avance(100);
    return { laminas: n, total, recorto };
  }
  if (!tira || typeof numSlides !== 'function') throw new Error(T('Este carrusel no tiene su tira.', 'This carousel has no strip.'));
  const { blobs: jpgs, total, recorto } = await laminasDeTira(tira, numSlides);
  avance(30);
  for (let i = 0; i < jpgs.length; i++) {
    // eslint-disable-next-line no-await-in-loop
    await subirJpeg(postId, i + 1, jpgs[i], entregableId);
    avance(30 + ((i + 1) / jpgs.length) * 65);
  }
  await cerrar(postId, jpgs.length);
  avance(100);
  return { laminas: jpgs.length, total, recorto };
}
