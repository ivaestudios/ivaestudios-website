// ============================================================================
// IVAE Marketing — PORTADA DEL REEL (1-dic-2026)
//
// Israel: "necesito poner portadas cuando se publique en Instagram".
// El publicador ya mandaba la portada a Instagram (cover_url, probada en vivo
// el 17-ago) cuando la pieza tenía un JPEG en R2 (marketing/portada/<id>.jpg),
// pero solo el editor VIEJO (app.js, que ya nadie abre) dejaba subirlo. Esta
// hoja la elige de dos formas:
//   · Del video: se mueve la barra, se ve el cuadro y "Usar este cuadro" lo
//     guarda como JPEG (el cuadro exacto) y su milisegundo en thumb_offset.
//     Si el navegador no deja copiar el cuadro, se guarda solo el milisegundo
//     y Instagram toma ese cuadro él mismo.
//   · Subir imagen: la de Canva (JPG o PNG), recortada al centro a 9:16 como
//     la recorta Instagram, para que lo que se ve aquí sea lo que sale.
// Las líneas punteadas marcan lo que se ve en la cuadrícula del perfil (3:4,
// al centro). "Quitar portada" regresa al primer cuadro del video.
//
// abrirPortada({ postId, offset, videoLocal, guardarOffset(ms|null), alCambiar({ portada, offset }) })
// ============================================================================

import { el, api, toast } from '../api.js?v=202612010220';
import { openSheet } from '../shell/sheet.js?v=202612010220';
import { icon } from '../shell/icons.js?v=202612010220';
import { T } from '../shell/i18n.js?v=202612010220';

// Tipos que NO llevan portada de reel: fotos, carruseles e historias.
const SIN_PORTADA = ['post', 'carrusel', 'historia', 'foto'];
export const llevaPortada = (p) => !!p && !SIN_PORTADA.includes(String(p.content_type || 'reel'));

const ANCHO = 1080;
const ALTO = 1920;
const CUADRO = 1 / 30;           // un cuadro, para los botones ‹ ›
const MAX_BYTES = 8 * 1024 * 1024; // el mismo tope del servidor

export function cssPortada() {
  const ya = [...document.querySelectorAll('link[rel="stylesheet"]')].some((l) => (l.getAttribute('href') || '').includes('/marketing/css/portada.css'));
  if (ya) return;
  document.head.appendChild(el('link', { rel: 'stylesheet', href: '/marketing/css/portada.css?v=202612010220' }));
}

// 2.4 s → "0:02.4"
export function fmtSeg(s) {
  const d = Math.round(Math.max(0, Number(s) || 0) * 10);
  const m = Math.floor(d / 600);
  const resto = d - m * 600;
  return `${m}:${String(Math.floor(resto / 10)).padStart(2, '0')}.${resto % 10}`;
}

// Lo que dice la fila de la pieza.
export function textoPortada({ portada, offset }) {
  const ms = offset == null || offset === '' ? null : Number(offset);
  const deVideo = ms != null && Number.isFinite(ms);
  if (portada && deVideo) return T(`Del video · ${fmtSeg(ms / 1000)}`, `From the video · ${fmtSeg(ms / 1000)}`);
  if (portada) return T('Imagen propia', 'Custom image');
  if (deVideo && ms > 0) return T(`Del video · ${fmtSeg(ms / 1000)}`, `From the video · ${fmtSeg(ms / 1000)}`);
  return T('Primer cuadro del video', 'First video frame');
}

// Los videos de la app se piden SIEMPRE al mismo origen que la página: así el
// cuadro se puede copiar a un lienzo (un video de otro origen lo "mancha").
export function mismoOrigen(u) {
  if (!u) return null;
  try {
    const x = new URL(u, location.href);
    if (x.protocol === 'blob:') return u;
    if (/^\/api\/marketing\//.test(x.pathname)) return location.origin + x.pathname + x.search;
    return x.href;
  } catch { return u; }
}

// Recorte al centro a 9:16 (lo mismo que hace Instagram con la portada) y
// máximo 1080 × 1920.
function lienzo916(fuente, w0, h0) {
  let sx = 0, sy = 0, sw = w0, sh = h0;
  const meta = 9 / 16;
  const r = w0 / h0;
  if (r > meta + 0.01) { sw = Math.round(h0 * meta); sx = Math.round((w0 - sw) / 2); }
  else if (r < meta - 0.01) { sh = Math.round(w0 / meta); sy = Math.round((h0 - sh) / 2); }
  const k = Math.min(1, ANCHO / sw, ALTO / sh);
  const w = Math.max(1, Math.round(sw * k));
  const h = Math.max(1, Math.round(sh * k));
  const cv = document.createElement('canvas');
  cv.width = w;
  cv.height = h;
  const g = cv.getContext('2d');
  g.fillStyle = '#000';
  g.fillRect(0, 0, w, h);
  g.drawImage(fuente, sx, sy, sw, sh, 0, 0, w, h);
  return { cv, recortada: sx > 0 || sy > 0 };
}

function aJpeg(cv) {
  return new Promise((resolve, reject) => {
    try { cv.toBlob((b) => (b ? resolve(b) : reject(new Error('sin cuadro'))), 'image/jpeg', 0.92); } catch (e) { reject(e); }
  });
}

async function leerImagen(file) {
  try {
    const b = await createImageBitmap(file, { imageOrientation: 'from-image' });
    return { fuente: b, w: b.width, h: b.height, limpiar: () => { try { b.close(); } catch { /* noop */ } } };
  } catch { /* Safari viejo o HEIC: se intenta con <img> */ }
  const url = URL.createObjectURL(file);
  const img = await new Promise((resolve, reject) => {
    const i = new Image();
    i.onload = () => resolve(i);
    i.onerror = () => reject(new Error(T('No se pudo leer esa imagen. Expórtala como JPG o PNG.', 'Could not read that image. Export it as JPG or PNG.')));
    i.src = url;
  });
  return { fuente: img, w: img.naturalWidth, h: img.naturalHeight, limpiar: () => URL.revokeObjectURL(url) };
}

async function subirPortada(postId, blob) {
  const res = await fetch(`/api/marketing/posts/${encodeURIComponent(postId)}/portada`, {
    method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'image/jpeg' }, body: blob,
  });
  const d = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(d.error || T('No se pudo guardar la portada.', 'Could not save the cover.'));
}

export function abrirPortada({ postId, offset = null, videoLocal = null, guardarOffset, alCambiar } = {}) {
  if (!postId) return;
  cssPortada();
  const offsetGuardado = offset == null || offset === '' ? null : Number(offset);
  let cerrada = false;
  let ocupado = false;
  let modo = null;          // 'video' | 'imagen' (null = cargando)
  let guardada = null;      // URL de la portada que ya tiene la pieza
  let videoUrl = null;
  let dur = 0;
  let t = offsetGuardado != null && offsetGuardado >= 0 ? offsetGuardado / 1000 : 0;
  let movida = false;       // ya movió la barra (deja de ser "tu portada")
  let nueva = null;         // { blob, url, recortada, usada }
  let buscando = false;
  let pendiente = null;
  let despierto = false;
  let cerrar = () => {};

  const v = el('video', { class: 'pt-video', muted: true, playsinline: true, preload: 'auto', 'aria-hidden': 'true', tabindex: '-1' });
  v.muted = true;
  v.playsInline = true;
  v.setAttribute('webkit-playsinline', '');

  const guardar = async (ms) => {
    if (typeof guardarOffset !== 'function') return true;
    try { return !!(await guardarOffset(ms)); } catch { return false; }
  };

  openSheet({
    title: T('Portada del reel', 'Reel cover'),
    mode: 'form',
    onClose: () => {
      cerrada = true;
      try { v.pause(); v.removeAttribute('src'); v.load(); } catch { /* noop */ }
      if (nueva && !nueva.usada) URL.revokeObjectURL(nueva.url);
    },
    build(body, close) {
      cerrar = close;
      body.classList.add('pt');

      // ── De dónde sale ──────────────────────────────────────────────────────
      const bVideo = el('button', { type: 'button', class: 'pt-modo', 'aria-pressed': 'false' }, [icon('play', 16), el('span', { text: T('Del video', 'From the video') })]);
      const bImagen = el('button', { type: 'button', class: 'pt-modo', 'aria-pressed': 'false' }, [icon('upload', 16), el('span', { text: T('Subir imagen', 'Upload image') })]);
      const modos = el('div', { class: 'pt-modos', role: 'group', 'aria-label': T('De dónde sale la portada', 'Where the cover comes from') }, [bVideo, bImagen]);

      // ── La vista 9:16 con las líneas del perfil ───────────────────────────
      const img = el('img', { class: 'pt-img', alt: '', hidden: true });
      const vacio = el('div', { class: 'pt-vacio', hidden: true });
      const carga = el('div', { class: 'pt-carga' }, [el('span', { class: 'spinner' })]);
      const guia = el('div', { class: 'pt-guia', 'aria-hidden': 'true' }, [el('span', { class: 'pt-guia__t', text: T('Perfil', 'Profile') })]);
      const vista = el('div', { class: 'pt-vista', role: 'img', 'aria-label': T('Vista de la portada', 'Cover preview') }, [v, img, vacio, guia, carga]);
      vista.addEventListener('click', () => despertar());

      // ── Barra del video ───────────────────────────────────────────────────
      const menos = el('button', { type: 'button', class: 'pt-paso', 'aria-label': T('Un cuadro antes', 'One frame back') }, [icon('left', 20)]);
      const mas = el('button', { type: 'button', class: 'pt-paso', 'aria-label': T('Un cuadro después', 'One frame forward') }, [icon('right', 20)]);
      const barra = el('input', { type: 'range', class: 'pt-barra', min: '0', max: '1', step: '0.1', value: '0', 'aria-label': T('Segundo del video', 'Video second') });
      const tiempo = el('span', { class: 'pt-tiempo', text: fmtSeg(t) });
      const ctrlVideo = el('div', { class: 'pt-ctrl' }, [menos, barra, mas, tiempo]);

      // ── Subir imagen ──────────────────────────────────────────────────────
      const fi = el('input', { type: 'file', class: 'pt-file', accept: 'image/jpeg,image/png,image/webp,image/heic,image/heif', tabindex: '-1', 'aria-hidden': 'true' });
      const txtElegir = el('span', { text: T('Elegir imagen', 'Choose image') });
      const bElegir = el('button', { type: 'button', class: 'btn pt-elegir' }, [icon('upload', 18), txtElegir]);
      const ctrlImagen = el('div', { class: 'pt-ctrl pt-ctrl--img' }, [bElegir, fi]);

      const nota = el('p', { class: 'pt-nota', role: 'status' });
      const pie = el('div', { class: 'sheet__footer pt-pie' });
      body.append(modos, vista, ctrlVideo, ctrlImagen, nota, pie);

      function pintar() {
        bVideo.setAttribute('aria-pressed', modo === 'video' ? 'true' : 'false');
        bImagen.setAttribute('aria-pressed', modo === 'imagen' ? 'true' : 'false');
        bVideo.disabled = !videoUrl;
        bVideo.title = videoUrl ? '' : T('Primero sube el video de la pieza', 'Upload the piece video first');
        ctrlVideo.hidden = modo !== 'video';
        ctrlImagen.hidden = modo !== 'imagen';
        if (modo === 'video') {
          v.hidden = false;
          img.hidden = true;
          vacio.hidden = true;
        } else {
          v.hidden = true;
          const src = nueva ? nueva.url : guardada;
          img.hidden = !src;
          if (src && img.getAttribute('src') !== src) img.src = src;
          vacio.hidden = !!src || modo == null;
          vacio.textContent = T('Aquí se ve tu imagen. Mejor vertical 9:16 (1080 × 1920).', 'Your image shows here. Best vertical 9:16 (1080 × 1920).');
        }
        txtElegir.textContent = (nueva || guardada) ? T('Cambiar imagen', 'Change image') : T('Elegir imagen', 'Choose image');
        let txt = '';
        nota.classList.remove('is-aviso');
        if (modo === 'video') {
          txt = guardada && offsetGuardado != null && !movida
            ? T('Esta es tu portada. Mueve la barra para elegir otro cuadro.', 'This is your cover. Move the bar to pick another frame.')
            : T('Mueve la barra hasta el cuadro que quieres.', 'Move the bar to the frame you want.');
        } else if (modo === 'imagen') {
          if (nueva && nueva.recortada) {
            txt = T('Tu imagen no es vertical 9:16: Instagram usa el centro, como se ve aquí.', 'Your image is not vertical 9:16: Instagram uses the center, as shown here.');
            nota.classList.add('is-aviso');
          } else if (!nueva && guardada) {
            txt = T('Esta es tu portada.', 'This is your cover.');
          } else {
            txt = T('La de Canva va perfecto: JPG o PNG vertical.', 'A Canva export works great: vertical JPG or PNG.');
          }
        }
        if (modo) txt += ` ${T('Las líneas marcan lo que se ve en tu perfil.', 'The lines show what appears on your profile grid.')}`;
        nota.textContent = txt.trim();
        pintarPie();
      }

      function pintarPie() {
        const hayAlgo = !!guardada || (offsetGuardado != null && offsetGuardado > 0);
        const quitar = hayAlgo
          ? el('button', { type: 'button', class: 'btn pt-quitar', text: T('Quitar portada', 'Remove cover'), disabled: ocupado || modo == null, onclick: quitarTodo })
          : null;
        const esVideo = modo === 'video';
        const puede = esVideo ? dur > 0 : !!nueva;
        const cta = el('button', {
          type: 'button', class: 'btn btn-primary sheet-cta pt-cta', disabled: ocupado || !puede || modo == null,
          text: ocupado ? T('Guardando…', 'Saving…') : (esVideo ? T('Usar este cuadro', 'Use this frame') : T('Usar esta imagen', 'Use this image')),
          onclick: esVideo ? usarCuadro : usarImagen,
        });
        pie.replaceChildren(...[quitar, cta].filter(Boolean));
      }

      // ── El video: ir a un segundo, de uno en uno ──────────────────────────
      function ir(s) {
        const tope = dur > 0 ? Math.max(0, dur - 0.05) : Infinity;
        const x = Math.min(Math.max(0, Number(s) || 0), tope);
        t = x;
        tiempo.textContent = fmtSeg(x);
        barra.setAttribute('aria-valuetext', fmtSeg(x));
        if (Math.abs(Number(barra.value) - x) > 0.05) barra.value = String(x);
        if (!dur) return;
        if (buscando) { pendiente = x; return; }
        buscando = true;
        try { v.currentTime = x; } catch { buscando = false; }
      }
      // iOS a veces no baja cuadros hasta que alguien toca el video.
      function despertar() {
        if (despierto || modo !== 'video') return;
        despierto = true;
        if (v.readyState >= 2) return;
        try {
          const pr = v.play();
          if (pr && pr.then) pr.then(() => { v.pause(); ir(t); }).catch(() => {});
        } catch { /* noop */ }
      }
      v.addEventListener('loadedmetadata', () => {
        dur = Number.isFinite(v.duration) ? v.duration : 0;
        barra.max = String(Math.max(0.1, dur - 0.05));
        ir(t);
        pintarPie();
      });
      v.addEventListener('loadeddata', () => { carga.hidden = true; });
      v.addEventListener('seeked', () => {
        buscando = false;
        carga.hidden = true;
        if (pendiente != null) { const p = pendiente; pendiente = null; ir(p); }
      });
      v.addEventListener('error', () => {
        if (cerrada || !videoUrl) return;
        videoUrl = null;
        dur = 0;
        carga.hidden = true;
        if (modo === 'video') modo = 'imagen';
        toast(T('No se pudo cargar el video. Puedes subir una imagen.', 'The video could not load. You can upload an image.'), 'error');
        pintar();
      });
      barra.addEventListener('input', () => { movida = true; despertar(); ir(Number(barra.value)); pintarNotaSiCambia(); });
      menos.addEventListener('click', () => { movida = true; despertar(); ir(t - CUADRO); pintarNotaSiCambia(); });
      mas.addEventListener('click', () => { movida = true; despertar(); ir(t + CUADRO); pintarNotaSiCambia(); });
      let notaMovida = false;
      function pintarNotaSiCambia() { if (!notaMovida) { notaMovida = true; pintar(); } }

      // ── Botones de modo ───────────────────────────────────────────────────
      bVideo.addEventListener('click', () => { if (!videoUrl || ocupado) return; modo = 'video'; pintar(); despertar(); });
      bImagen.addEventListener('click', () => {
        if (ocupado) return;
        const yaHabia = modo === 'imagen';
        modo = 'imagen';
        pintar();
        // Sin imagen que enseñar, se abre directo el selector (un toque menos).
        if (!nueva && !(guardada && offsetGuardado == null) && !yaHabia) fi.click();
      });
      bElegir.addEventListener('click', () => { if (!ocupado) fi.click(); });
      fi.addEventListener('change', async () => {
        const f = fi.files && fi.files[0];
        fi.value = '';
        if (!f) return;
        carga.hidden = false;
        try {
          const { fuente, w, h, limpiar } = await leerImagen(f);
          if (!w || !h) throw new Error(T('Esa imagen está vacía.', 'That image is empty.'));
          const { cv, recortada } = lienzo916(fuente, w, h);
          limpiar();
          const blob = await aJpeg(cv);
          if (blob.size > MAX_BYTES) throw new Error(T('La imagen quedó muy pesada. Expórtala más ligera.', 'The image is too heavy. Export a lighter one.'));
          if (nueva && !nueva.usada) URL.revokeObjectURL(nueva.url);
          nueva = { blob, url: URL.createObjectURL(blob), recortada, usada: false };
          modo = 'imagen';
        } catch (e) {
          toast((e && e.message) || T('No se pudo leer esa imagen. Expórtala como JPG o PNG.', 'Could not read that image. Export it as JPG or PNG.'), 'error');
        } finally {
          carga.hidden = true;
          pintar();
        }
      });

      // ── Guardar ───────────────────────────────────────────────────────────
      function terminar(cambio, msg) {
        ocupado = false;
        if (nueva && cambio.portada === nueva.url) nueva.usada = true;
        try { if (typeof alCambiar === 'function') alCambiar(cambio); } catch (e) { console.error('[portada] alCambiar', e); }
        toast(msg, 'success');
        cerrar({ source: 'done' });
      }
      function fallo(e) {
        ocupado = false;
        pintarPie();
        toast((e && e.message) || T('No se pudo guardar la portada.', 'Could not save the cover.'), 'error');
      }
      async function esperarCuadro() {
        if (v.readyState >= 2 && !v.seeking) return true;
        return new Promise((resolve) => {
          let tm = 0;
          const fin = (ok) => { clearTimeout(tm); v.removeEventListener('seeked', on); v.removeEventListener('loadeddata', on); resolve(ok); };
          const on = () => { if (v.readyState >= 2 && !v.seeking) fin(true); };
          tm = setTimeout(() => fin(v.readyState >= 2), 8000);
          v.addEventListener('seeked', on);
          v.addEventListener('loadeddata', on);
        });
      }
      async function usarCuadro() {
        if (ocupado || !dur) return;
        ocupado = true;
        pintarPie();
        const ms = Math.round(t * 1000);
        try {
          let blob = null;
          try {
            if (await esperarCuadro() && v.videoWidth && v.videoHeight) {
              blob = await aJpeg(lienzo916(v, v.videoWidth, v.videoHeight).cv);
            }
          } catch { blob = null; } // lienzo "manchado" o sin cuadro: va solo el segundo
          if (blob) {
            await subirPortada(postId, blob);
            await guardar(ms);   // la imagen ya manda; el segundo es para volver aquí
            terminar({ portada: URL.createObjectURL(blob), offset: ms }, T('Portada lista: así sale en Instagram.', 'Cover ready: this is how it goes out on Instagram.'));
          } else {
            if (guardada) await api.del(`/posts/${encodeURIComponent(postId)}/portada`);
            if (!(await guardar(ms))) throw new Error(T('No se pudo guardar el cuadro.', 'Could not save the frame.'));
            terminar({ portada: null, offset: ms }, T('Listo: Instagram usará ese cuadro del video.', 'Done: Instagram will use that video frame.'));
          }
        } catch (e) { fallo(e); }
      }
      async function usarImagen() {
        if (ocupado || !nueva) return;
        ocupado = true;
        pintarPie();
        try {
          await subirPortada(postId, nueva.blob);
          await guardar(null);
          terminar({ portada: nueva.url, offset: null }, T('Portada lista: así sale en Instagram.', 'Cover ready: this is how it goes out on Instagram.'));
        } catch (e) { fallo(e); }
      }
      async function quitarTodo() {
        if (ocupado) return;
        ocupado = true;
        pintarPie();
        try {
          if (guardada) await api.del(`/posts/${encodeURIComponent(postId)}/portada`);
          if (!(await guardar(null)) && offsetGuardado) throw new Error(T('No se pudo quitar la portada.', 'Could not remove the cover.'));
          terminar({ portada: null, offset: null }, T('Sin portada: Instagram usará el primer cuadro del video.', 'No cover: Instagram will use the first video frame.'));
        } catch (e) { fallo(e); }
      }

      // ── Arranque: lo que ya tiene la pieza ────────────────────────────────
      pintar();
      api.get(`/posts/${encodeURIComponent(postId)}/slides`)
        .then((r) => {
          guardada = mismoOrigen(r && r.portada) || null;
          videoUrl = videoLocal || mismoOrigen(r && r.video);
        })
        .catch(() => { videoUrl = videoLocal || null; })
        .finally(() => {
          if (cerrada) return;
          // Una imagen propia se enseña como imagen; lo demás, en el video.
          modo = videoUrl && !(guardada && offsetGuardado == null) ? 'video' : 'imagen';
          if (videoUrl) {
            if (guardada && offsetGuardado != null) v.poster = guardada;
            v.src = videoUrl;
            try { v.load(); } catch { /* noop */ }
          }
          carga.hidden = modo !== 'video';
          pintar();
          // Si a los 5 s el video no da señales (iOS ahorrando datos), se pide un toque.
          setTimeout(() => {
            if (cerrada || modo !== 'video' || dur > 0 || !videoUrl) return;
            nota.textContent = T('Toca el video si no aparece.', 'Tap the video if it does not show.');
          }, 5000);
        });
    },
  });
}
