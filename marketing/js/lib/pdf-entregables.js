// ============================================================================
// IVAE Marketing — PDF de ENTREGABLES del mes, PENSADO PARA iPHONE (pedido de
// Vianey 2026-08-07: "el pdf es para móvil en iPhone… nada de QR; cada
// carrusel como un post que se desliza, nítido y a tamaño").
//
// v5 canvas-directo: el motor de dibujo vive en pdf-lienzo.js (compartido con
// el PDF de Contenido) — ahí están las lecciones de Safari. Aquí solo quedan
// las páginas propias de Entregables:
//  - CARRUSEL = UN SLIDE POR PÁGINA a casi pantalla completa, con puntitos
//    tipo Instagram: deslizar el PDF ES deslizar el post.
//  - NITIDEZ: slides rebanados a resolución NATIVA de la tira.
//  - Cada video abre SOLO ese video (enlace público firmado); sin material
//    dice "en producción" SIN botón muerto.
//
// 2-dic-2026 · Israel: "en la sección del feed… una opción solo para agencias,
// que diga PDF y yo pueda descargar los entregables". Desde que la sección
// Entregables salió del menú, el PDF se arma desde el Feed de la agencia
// (views/contenido.js) con lo que el Feed enseña de cada pieza. Por eso cada
// elemento puede traer, además de lo de siempre:
//  - slides: fotos YA cortadas (láminas del carrusel o la foto de un post);
//  - slide_videos: carrusel de video sin fotos (un cuadro por lámina);
//  - video_ver: copia ligera del video, solo para sacar el cuadro;
//  - deep_link: la pieza en la app del cliente; type 'post' = una foto.
// Sin guiones largos en los textos fijos (regla de Vianey para entregables).
// ============================================================================

import { T } from '../shell/i18n.js?v=202612021702';
import {
  W, S, TINTA, HUMO, MX, CONT_W, PIE_TOP, NOTA,
  cargarFuentes, nuevaPagina, exportar, texto, textoRecortado,
  cab, pieDePagina, tituloSeccion, marquito, dibujarCover, botonCanvas,
  paginaPortadaBase, paginaCierreAprobado, labelDeMes, armarYDescargar,
} from './pdf-lienzo.js?v=202612021702';

// ── Cuadro del reel: poster del API o el fotograma MÁS NÍTIDO del video ─────
function nitidez(cx, w, h) {
  const d = cx.getImageData(0, 0, w, h).data;
  let e = 0;
  for (let y = 1; y < h - 1; y += 2) {
    for (let x = 1; x < w - 1; x += 2) {
      const i = (y * w + x) * 4;
      const g = d[i] * 0.3 + d[i + 1] * 0.59 + d[i + 2] * 0.11;
      const gx = (d[i + 4] * 0.3 + d[i + 5] * 0.59 + d[i + 6] * 0.11) - g;
      const gy = (d[i + w * 4] * 0.3 + d[i + w * 4 + 1] * 0.59 + d[i + w * 4 + 2] * 0.11) - g;
      e += gx * gx + gy * gy;
    }
  }
  return e;
}

// Devuelve algo DIBUJABLE (ImageBitmap o canvas) — nada de dataURLs
// intermedios: el drawImage directo conserva la nitidez.
async function imagenDeReel(item) {
  if (item.poster_url) {
    try {
      const r = await fetch(item.poster_url, { credentials: 'include' });
      if (r.ok) return await createImageBitmap(await r.blob());
    } catch { /* cae al fotograma */ }
  }
  // Para sacar el cuadro basta la copia ligera (si la hay): el original de un
  // reel pesa 100 MB o más y en el teléfono tardaba mucho en bajar entero.
  const fuente = item.video_ver || item.video_url;
  if (!fuente) return null;
  try {
    const r = await fetch(fuente, { credentials: 'include' });
    if (!r.ok) return null;
    const url = URL.createObjectURL(await r.blob());
    try {
      const v = document.createElement('video');
      v.muted = true; v.playsInline = true; v.preload = 'auto';
      v.src = url;
      await new Promise((ok, bad) => { v.onloadeddata = ok; v.onerror = () => bad(new Error('video')); });
      const dur = v.duration || 2;
      const buscar = (t) => new Promise((ok) => { v.onseeked = ok; setTimeout(ok, 1500); v.currentTime = t; });
      const candidatos = dur >= 2.2
        ? [0.12, 0.3, 0.5, 0.7].map((f) => Math.max(1.5, f * dur))
        : [dur / 2];
      const probeW = 240;
      const probeH = Math.max(2, Math.round(probeW * (v.videoHeight || 1920) / (v.videoWidth || 1080)));
      const probe = document.createElement('canvas');
      probe.width = probeW; probe.height = probeH;
      const pcx = probe.getContext('2d', { willReadFrequently: true });
      let mejorT = candidatos[0]; let mejorE = -1;
      for (const t of candidatos) {
        await buscar(t);
        pcx.drawImage(v, 0, 0, probeW, probeH);
        const e = nitidez(pcx, probeW, probeH);
        if (e > mejorE) { mejorE = e; mejorT = t; }
      }
      await buscar(mejorT);
      const cv = document.createElement('canvas');
      cv.width = v.videoWidth || 1080; cv.height = v.videoHeight || 1920;
      cv.getContext('2d').drawImage(v, 0, 0);
      return cv;
    } finally { URL.revokeObjectURL(url); }
  } catch { return null; }
}

// ── La tira del carrusel → slides a resolución NATIVA ───────────────────────
// El número de slides se elige probando cada n (1..20): gana el que deje el
// slide más cerca de un formato real de IG; en empate geométrico gana 4:5,
// luego 1:1. (Mismo algoritmo que el visor de entregables.js — cambiarlos
// JUNTOS.)
const RATIOS_IG = [
  { r: 4 / 5, p: 0 }, { r: 1, p: 1 }, { r: 3 / 4, p: 2 }, { r: 9 / 16, p: 3 },
];
function numSlidesDeTira(w, h) {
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

async function slidesDeTira(posterUrl) {
  const r = await fetch(posterUrl, { credentials: 'include' });
  if (!r.ok) throw new Error('tira');
  const bmp = await createImageBitmap(await r.blob());
  const n = numSlidesDeTira(bmp.width, bmp.height);
  const sw = bmp.width / n;
  const out = [];
  for (let i = 0; i < n; i++) {
    const cv = document.createElement('canvas');
    cv.width = Math.round(sw);
    cv.height = bmp.height;
    // Origen clavado al ancho real: en el ÚLTIMO slide i*sw+sw puede pasarse
    // del borde por flotante y WebKit no dibuja nada (misma trampa que cover).
    const sx = Math.min(i * sw, bmp.width - 1);
    const anchoSrc = Math.min(sw, bmp.width - sx);
    cv.getContext('2d').drawImage(bmp, sx, 0, anchoSrc, bmp.height, 0, 0, cv.width, cv.height);
    out.push(cv);
  }
  return { slides: out, ratio: sw / bmp.height };
}

// ── Fotos ya cortadas (las láminas que se publican, o la foto de un post) ────
async function cargarImagen(url) {
  const r = await fetch(url, { credentials: 'include' });
  if (!r.ok) throw new Error('imagen');
  return await createImageBitmap(await r.blob());
}

// ── Páginas propias de Entregables ──────────────────────────────────────────
const REEL = { top: 336, w: 640 };
const REEL_ALTO = Math.round(REEL.w * 16 / 9);          // 1138

function paginaReel({ marca, handle, mesLabel, titulo, sub, imagen, deepLink, enProduccion, folio, total }) {
  const { cv, cx } = nuevaPagina();
  cab(cx, handle, marca);
  tituloSeccion(cx, titulo, 'video', sub);
  // El cuadro va vertical (9:16) como siempre. Un video horizontal o cuadrado
  // (los de YouTube de MELISA) lleva un cuadro de SU forma, centrado en el
  // mismo espacio: recortado a vertical solo quedaba una franja del centro.
  const r = imagen ? (imagen.width || imagen.videoWidth || 1) / (imagen.height || imagen.videoHeight || 1) : 0;
  const ancho = r > 0.6;
  const iw = ancho ? Math.round(Math.min(CONT_W - 28, REEL_ALTO * r)) : REEL.w;
  const ih = ancho ? Math.round(iw / r) : REEL_ALTO;
  const fx = Math.round((W - iw - 28) / 2);
  const fy = REEL.top + Math.round((REEL_ALTO - ih) / 2);
  const interior = marquito(cx, fx, fy, iw + 28, ih + 28);
  cx.fillStyle = '#EDEAE3';
  cx.fillRect(interior.x, interior.y, interior.w, interior.h);
  if (imagen) {
    dibujarCover(cx, imagen, interior);
  } else if (!enProduccion) {
    // Hay video pero no se pudo sacar su cuadro: decir "en producción" con el
    // botón de verlo justo abajo se contradecía.
    texto(cx, 'Toca el botón de abajo', { x: W / 2, y: REEL.top + REEL_ALTO / 2 - 8, size: 30, peso: 300, color: HUMO, alinear: 'center' });
    texto(cx, 'para ver este video.', { x: W / 2, y: REEL.top + REEL_ALTO / 2 + 46, size: 30, peso: 300, color: HUMO, alinear: 'center' });
  } else {
    texto(cx, 'Este video está en producción.', { x: W / 2, y: REEL.top + REEL_ALTO / 2 - 8, size: 30, peso: 300, color: HUMO, alinear: 'center' });
    texto(cx, 'Te lo enviamos en cuanto esté listo.', { x: W / 2, y: REEL.top + REEL_ALTO / 2 + 46, size: 30, peso: 300, color: HUMO, alinear: 'center' });
  }
  const yAcceso = REEL.top + REEL_ALTO + 28 + 56;
  const links = [];
  if (enProduccion) {
    texto(cx, 'EN PRODUCCIÓN', { x: W / 2, y: yAcceso + 40, size: 25, peso: 500, esp: 0.2, alinear: 'center' });
  } else {
    const b = botonCanvas(cx, yAcceso, 'Ver este video', true);
    texto(cx, 'Toca el botón y el video se abre solo.', { ...NOTA, x: W / 2, y: yAcceso + 132 + 52 });
    links.push({ x: b.x, y: b.y - 14, w: b.w, h: b.h + 28, url: deepLink });
    links.push({ x: fx, y: fy, w: iw + 28, h: ih + 28, url: deepLink });
  }
  pieDePagina(cx, mesLabel, folio, total);
  return { dataUrl: exportar(cv), links };
}

// UN SLIDE POR PÁGINA, casi a sangre, con puntitos tipo Instagram: deslizar
// las páginas del PDF = deslizar el carrusel (pedido literal de Vianey).
function paginaSlide({ marca, handle, mesLabel, titulo, sub, slide, ratio, k, n, link, folio, total, etiqueta = 'carrusel' }) {
  const { cv, cx } = nuevaPagina();
  cab(cx, handle, marca);
  tituloSeccion(cx, titulo, etiqueta, sub);
  const maxW = 1000; const maxH = 1300;
  const w = Math.min(maxW, Math.round(maxH * ratio));
  const h = Math.round(w / ratio);
  const conNota = k === 1 && n > 1;
  const extra = 118 + (conNota ? 50 : 0);
  const zona = PIE_TOP - 336;
  const y0 = 336 + Math.max(0, Math.round((zona - (h + 28 + extra)) / 2));
  const fx = (W - w - 28) / 2;
  const interior = marquito(cx, fx, y0, w + 28, h + 28);
  if (slide) {
    cx.drawImage(slide, interior.x, interior.y, interior.w, interior.h);
  } else {
    // La lámina no se pudo bajar: se dice, y el conteo "SLIDE k DE n" no cambia.
    cx.fillStyle = '#EDEAE3';
    cx.fillRect(interior.x, interior.y, interior.w, interior.h);
    texto(cx, 'Esta lámina no se pudo cargar.', { ...NOTA, color: HUMO, x: W / 2, y: interior.y + interior.h / 2 });
  }
  let y = y0 + h + 28 + 52;
  if (n > 1) {
    const paso = 26; const r = 6.5;
    const x0 = W / 2 - ((n - 1) * paso) / 2;
    for (let i = 1; i <= n; i++) {
      cx.beginPath();
      cx.arc(x0 + (i - 1) * paso, y, r, 0, Math.PI * 2);
      cx.fillStyle = i === k ? TINTA : 'rgba(23,23,27,.22)';
      cx.fill();
    }
    y += 46;
    texto(cx, `SLIDE ${k} DE ${n}`, { x: W / 2, y, size: 21, peso: 500, esp: 0.26, color: HUMO, alinear: 'center' });
    y += 50;
  }
  if (conNota) texto(cx, 'Desliza: así verás el carrusel en Instagram.', { ...NOTA, x: W / 2, y });
  if (n === 1) texto(cx, 'Así se publicará esta imagen. Solo revísala.', { ...NOTA, x: W / 2, y: y0 + h + 28 + 56 });
  pieDePagina(cx, mesLabel, folio, total);
  const links = link ? [{ x: fx, y: y0, w: w + 28, h: h + 28, url: link }] : [];
  return { dataUrl: exportar(cv), links };
}

// Sin tira (legado, solo link): botón sólido, sin QR. También es la salida de
// una lámina o foto que no se pudo bajar al armar el PDF.
function paginaCarruselLink({ marca, handle, mesLabel, titulo, sub, link, folio, total, etiqueta = 'carrusel' }) {
  const { cv, cx } = nuevaPagina();
  cab(cx, handle, marca);
  tituloSeccion(cx, titulo, etiqueta, sub);
  const BTN_Y = 900;
  const esPost = etiqueta === 'post';
  texto(cx, 'Listo para revisar', { x: W / 2, y: BTN_Y - 170, size: 76, cursiva: true, alinear: 'center' });
  const b = botonCanvas(cx, BTN_Y, esPost ? 'Ver la publicación' : 'Ver el carrusel', true);
  texto(cx, esPost ? 'Toca el botón y se abre sola. Ahí se ve la imagen.' : 'Toca el botón y se abre solo. Ahí se ve el carrusel completo.', { ...NOTA, x: W / 2, y: BTN_Y + 132 + 52 });
  texto(cx, 'Si el botón no abre, escribe esto en tu navegador:', { ...NOTA, size: 23, x: W / 2, y: BTN_Y + 132 + 148 });
  const corto = String(link || '').replace(/^https?:\/\//, '').replace(/\/$/, '');
  textoRecortado(cx, corto, { x: W / 2, y: BTN_Y + 132 + 198, size: 26, peso: 500, esp: 0.08, alinear: 'center' }, CONT_W);
  pieDePagina(cx, mesLabel, folio, total);
  return { dataUrl: exportar(cv), links: [{ x: b.x, y: b.y - 14, w: b.w, h: b.h + 28, url: link }] };
}

/**
 * Genera y descarga el PDF del mes.
 * @param {{month:string, items:Array, marca:string, handle:string, clientId:string, onPaso?:Function}} opts
 */
// Cuántas láminas saldrán de una tira (se baja, se mide y se suelta: las
// láminas de verdad se cortan hasta dibujar SU carrusel).
async function contarTira(url) {
  const r = await fetch(url, { credentials: 'include' });
  if (!r.ok) throw new Error('tira');
  const bmp = await createImageBitmap(await r.blob());
  const n = numSlidesDeTira(bmp.width, bmp.height);
  try { bmp.close(); } catch { /* noop */ }
  return n;
}
const soltar = (img) => { try { if (img && typeof img.close === 'function') img.close(); } catch { /* noop */ } };

export async function generarPdfEntregables({ month, items, marca, handle, clientId, onPaso }) {
  const paso = (msg) => { try { onPaso && onPaso(msg); } catch { /* noop */ } };
  await cargarFuentes();
  const mesLabel = labelDeMes(month);
  const reels = items.filter((x) => x.type === 'reel');
  // Primero los carruseles y luego las fotos sueltas (cada familia junta).
  const carruseles = items.filter((x) => x.type !== 'reel' && x.type !== 'post');
  const posts = items.filter((x) => x.type === 'post');
  const otros = [...carruseles, ...posts];
  // La app del cliente ya no tiene Entregables: el enlace va a SU feed.
  const deepLink = `https://ivaestudios.com/marketing/app#/contenido?cliente=${encodeURIComponent(clientId || '')}`;

  // Cuántas páginas lleva cada carrusel (para el folio "n / total"). Las fotos
  // se bajan hasta dibujar su página, una por una: un mes con 50 láminas en la
  // memoria del iPhone a la vez podía tumbar Safari.
  paso(T('Leyendo los carruseles…', 'Reading the carousels…'));
  const conteos = await Promise.all(otros.map(async (it) => {
    if (it.slides && it.slides.length) return it.slides.length;
    if (it.slide_videos && it.slide_videos.length) return it.slide_videos.length;
    if (!it.poster_url) return 0;
    try { return await contarTira(it.poster_url); } catch { return 0; }
  }));
  const total = 2 + reels.length + conteos.reduce((s, n) => s + (n || 1), 0);

  const paginas = [];
  paso(T('Armando la portada…', 'Building the cover…'));
  const resumen = [
    reels.length ? `${reels.length} ${reels.length === 1 ? 'VIDEO' : 'VIDEOS'}` : null,
    carruseles.length ? `${carruseles.length} ${carruseles.length === 1 ? 'CARRUSEL' : 'CARRUSELES'}` : null,
    posts.length ? `${posts.length} ${posts.length === 1 ? 'POST' : 'POSTS'}` : null,
  ].filter(Boolean).join('   ·   ');
  paginas.push(paginaPortadaBase({
    marca, handle, mesLabel, total, resumen,
    tituloCursiva: 'Entregables',
    lineas: ['El contenido de tus redes de este mes,', 'listo para revisar.'],
  }));

  let folio = 1;
  for (let i = 0; i < reels.length; i++) {
    const it = reels[i];
    paso(T(`Video ${i + 1} de ${reels.length}…`, `Video ${i + 1} of ${reels.length}…`));
    const imagen = await imagenDeReel(it);
    const pieza = it.piece || null;
    const aLaPieza = it.deep_link || deepLink;
    const linkVideo = it.public_video_url || (it.video_url ? aLaPieza : null);
    paginas.push(paginaReel({
      marca, handle, mesLabel,
      titulo: `Video ${i + 1}`,
      sub: (pieza && pieza.title) || it.title || '',
      imagen,
      deepLink: linkVideo || aLaPieza,
      enProduccion: !imagen && !linkVideo,
      folio: ++folio, total,
    }));
    soltar(imagen);
  }

  for (let i = 0; i < otros.length; i++) {
    const it = otros[i];
    const esPost = it.type === 'post';
    const num = esPost ? i - carruseles.length + 1 : i + 1;
    paso(esPost
      ? T(`Post ${num} de ${posts.length}…`, `Post ${num} of ${posts.length}…`)
      : T(`Carrusel ${num} de ${carruseles.length}…`, `Carousel ${num} of ${carruseles.length}…`));
    const etiqueta = esPost ? 'post' : 'carrusel';
    const base = {
      marca, handle, mesLabel, etiqueta,
      titulo: `${esPost ? 'Post' : 'Carrusel'} ${num}`,
      sub: (it.piece && it.piece.title) || it.title || '',
    };
    const n = conteos[i];
    if (!n) {
      paginas.push(paginaCarruselLink({ ...base, link: it.link || it.deep_link || deepLink, folio: ++folio, total }));
      continue;
    }
    // La tira se corta completa (n láminas); las fotos sueltas y los videos se
    // bajan de uno en uno, justo antes de su página.
    let tira = null;
    if (!(it.slides && it.slides.length) && !(it.slide_videos && it.slide_videos.length)) {
      try { tira = await slidesDeTira(it.poster_url); } catch { tira = null; }
    }
    let ratio = (tira && tira.ratio) || 0.8;
    for (let k = 1; k <= n; k++) {
      let slide = null;
      if (tira) slide = tira.slides[k - 1] || null;
      else if (it.slides && it.slides.length) { try { slide = await cargarImagen(it.slides[k - 1]); } catch { slide = null; } }
      else slide = await imagenDeReel({ video_url: it.slide_videos[k - 1] });
      if (slide && !tira) ratio = (slide.width || 1) / (slide.height || 1);
      paginas.push(paginaSlide({
        ...base, slide, ratio, k, n,
        link: it.link || '', folio: ++folio, total,
      }));
      if (!tira) soltar(slide);
    }
  }

  paso(T('Cerrando el documento…', 'Closing the document…'));
  paginas.push(paginaCierreAprobado({
    marca, handle, mesLabel, folio: total, total,
    lineas: ['Ya viste todo el contenido del mes.', '¿Cómo lo dejamos?'],
  }));

  // Telemetría para el laboratorio de jueces (misma filosofía que __cargLayout).
  try { window.__pdfPaginas = paginas.map((p) => p.dataUrl); } catch { /* noop */ }

  const nombre = `${marca.replace(/\s+/g, '-')}_Entregables_${mesLabel.replace(/\s+/g, '-')}.pdf`;
  const blob = armarYDescargar(paginas, nombre);
  // 31/10/2026: el MISMO PDF se guarda en el servidor para que el asistente de Israel lo pueda
  // mandar por WhatsApp ("pásame el PDF de entregables de Melisa"). Best-effort: la descarga
  // ya ocurrió; si guardar falla, el PDF no se pierde.
  let guardado = false;
  try {
    paso(T('Guardando el PDF para el asistente…', 'Saving the PDF for the assistant…'));
    const r = await fetch(`/api/marketing/entregables/pdf?client_id=${encodeURIComponent(clientId)}&month=${encodeURIComponent(month)}`, {
      method: 'PUT', credentials: 'include', headers: { 'Content-Type': 'application/pdf' }, body: blob,
    });
    guardado = r.ok;
  } catch { guardado = false; }
  return { paginas: paginas.length, nombre, bytes: blob.size, guardado };
}
