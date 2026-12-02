// ============================================================================
// IVAE Marketing — PORTADA DEL REEL (1-dic-2026)
//
// Israel: "necesito poner portadas cuando se publique en Instagram"; luego
// "es una foto aparte de portada" y "que tenga las dos opciones: o foto o
// cuadro". El publicador ya mandaba la portada a Instagram (cover_url,
// probada en vivo el 17-ago) cuando la pieza tenía un JPEG en R2
// (marketing/portada/<id>.jpg); faltaba dónde ponerla. Dos opciones:
//   · Foto (la primera): la portada diseñada aparte (Canva, JPG o PNG),
//     recortada al centro a 9:16 como la recorta Instagram, para que lo que
//     se ve aquí sea lo que sale. Con el botón o soltándola encima.
//   · Cuadro del video: se mueve la barra y "Usar este cuadro" lo guarda como
//     JPEG (el cuadro exacto) y su milisegundo en thumb_offset. Si el
//     navegador no deja copiar el cuadro, va solo el milisegundo e Instagram
//     toma ese cuadro él mismo. El video solo se baja al entrar aquí.
// Las líneas punteadas marcan lo que se ve en la cuadrícula del perfil (3:4,
// al centro). "Quitar portada" la borra: el reel sale con el primer cuadro.
//
// abrirPortada({ postId, offset, videoLocal, guardarOffset(ms|null), alCambiar({ portada, offset }) })
// ============================================================================

import { el, api, toast } from '../api.js?v=202612021212';
import { openSheet } from '../shell/sheet.js?v=202612021212';
import { icon } from '../shell/icons.js?v=202612021212';
import { T } from '../shell/i18n.js?v=202612021212';

// Tipos que NO llevan portada de reel: fotos, carruseles e historias.
const SIN_PORTADA = ['post', 'carrusel', 'historia', 'foto'];
export const llevaPortada = (p) => !!p && !SIN_PORTADA.includes(String(p.content_type || 'reel'));

const ANCHO = 1080;
const ALTO = 1920;
const CUADRO = 1 / 30;             // un cuadro, para los botones ‹ ›
const MAX_BYTES = 8 * 1024 * 1024; // el mismo tope del servidor
const TIPOS = 'image/jpeg,image/png,image/webp,image/heic,image/heif';

export function cssPortada() {
  const ya = [...document.querySelectorAll('link[rel="stylesheet"]')].some((l) => (l.getAttribute('href') || '').includes('/marketing/css/portada.css'));
  if (ya) return;
  document.head.appendChild(el('link', { rel: 'stylesheet', href: '/marketing/css/portada.css?v=202612021212' }));
}

// 8.07 s → "0:08.1"
function fmtSeg(s) {
  const d = Math.round(Math.max(0, Number(s) || 0) * 10);
  const m = Math.floor(d / 600);
  const resto = d - m * 600;
  return `${m}:${String(Math.floor(resto / 10)).padStart(2, '0')}.${resto % 10}`;
}

const numOffset = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

// Lo que dice la fila de la pieza.
export function textoPortada({ portada, offset }) {
  const ms = numOffset(offset);
  if (portada && ms != null) return T(`Cuadro · ${fmtSeg(ms / 1000)}`, `Frame · ${fmtSeg(ms / 1000)}`);
  if (portada) return T('Foto de portada', 'Cover photo');
  if (ms > 0) return T(`Cuadro · ${fmtSeg(ms / 1000)}`, `Frame · ${fmtSeg(ms / 1000)}`);
  return T('Sin portada', 'No cover');
}

// Las URLs de la app se piden SIEMPRE al mismo origen que la página: así el
// cuadro del video se puede copiar a un lienzo (otro origen lo "mancha"). En
// producción es el mismo; en la copia local evita pedirle todo al sitio real.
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
    try { cv.toBlob((b) => (b ? resolve(b) : reject(new Error('sin imagen'))), 'image/jpeg', 0.92); } catch (e) { reject(e); }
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
    i.onerror = () => reject(new Error(T('No se pudo leer esa foto. Expórtala como JPG o PNG.', 'Could not read that photo. Export it as JPG or PNG.')));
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
  const offsetGuardado = numOffset(offset);
  let cerrada = false;
  let cargando = true;      // pidiendo lo que ya tiene la pieza
  let leyendo = false;      // preparando una foto recién elegida
  let ocupado = false;      // guardando
  let modo = 'foto';        // 'foto' | 'cuadro'
  let guardada = null;      // URL de la portada que ya tiene la pieza
  let nueva = null;         // foto elegida: { blob, url, recortada, usada }
  let videoUrl = null;
  let videoPuesto = false;  // el video solo se baja al entrar a "Cuadro"
  let dur = 0;
  let t = offsetGuardado != null && offsetGuardado >= 0 ? offsetGuardado / 1000 : 0;
  let movida = false;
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

      // ── Las dos opciones ──────────────────────────────────────────────────
      const bFoto = el('button', { type: 'button', class: 'pt-modo', 'aria-pressed': 'true' }, [icon('upload', 16), el('span', { text: T('Foto', 'Photo') })]);
      const bCuadro = el('button', { type: 'button', class: 'pt-modo', 'aria-pressed': 'false' }, [icon('play', 16), el('span', { text: T('Cuadro del video', 'Video frame') })]);
      const modos = el('div', { class: 'pt-modos', role: 'group', 'aria-label': T('De dónde sale la portada', 'Where the cover comes from') }, [bFoto, bCuadro]);

      // ── La vista 9:16 con las líneas del perfil ───────────────────────────
      const fi = el('input', { type: 'file', class: 'pt-file', accept: TIPOS, tabindex: '-1', 'aria-hidden': 'true' });
      const img = el('img', { class: 'pt-img', alt: T('Portada', 'Cover'), hidden: true });
      const vacio = el('button', { type: 'button', class: 'pt-vacio', hidden: true }, [
        el('span', { class: 'pt-vacio__ico' }, [icon('upload', 24)]),
        el('b', { text: T('Elegir foto de portada', 'Choose cover photo') }),
        el('span', { text: T('Vertical 9:16 · 1080 × 1920', 'Vertical 9:16 · 1080 × 1920') }),
      ]);
      const carga = el('div', { class: 'pt-carga' }, [el('span', { class: 'spinner' })]);
      const guia = el('div', { class: 'pt-guia', 'aria-hidden': 'true', hidden: true }, [el('span', { class: 'pt-guia__t', text: T('Perfil', 'Profile') })]);
      const vista = el('div', { class: 'pt-vista' }, [v, img, vacio, guia, carga, fi]);

      // Foto: cambiarla
      const txtElegir = el('span', { text: T('Cambiar foto', 'Change photo') });
      const bElegir = el('button', { type: 'button', class: 'btn pt-elegir' }, [icon('upload', 18), txtElegir]);
      const ctrlFoto = el('div', { class: 'pt-ctrl pt-ctrl--foto' }, [bElegir]);

      // Cuadro: la barra
      const menos = el('button', { type: 'button', class: 'pt-paso', 'aria-label': T('Un cuadro antes', 'One frame back') }, [icon('left', 20)]);
      const mas = el('button', { type: 'button', class: 'pt-paso', 'aria-label': T('Un cuadro después', 'One frame forward') }, [icon('right', 20)]);
      const barra = el('input', { type: 'range', class: 'pt-barra', min: '0', max: '1', step: '0.1', value: '0', 'aria-label': T('Segundo del video', 'Video second') });
      const tiempo = el('span', { class: 'pt-tiempo', text: fmtSeg(t) });
      const ctrlCuadro = el('div', { class: 'pt-ctrl' }, [menos, barra, mas, tiempo]);

      const nota = el('p', { class: 'pt-nota', role: 'status' });
      const pie = el('div', { class: 'sheet__footer pt-pie' });
      body.append(modos, vista, ctrlFoto, ctrlCuadro, nota, pie);

      function pintar() {
        const esFoto = modo === 'foto';
        bFoto.setAttribute('aria-pressed', esFoto ? 'true' : 'false');
        bCuadro.setAttribute('aria-pressed', esFoto ? 'false' : 'true');
        bCuadro.disabled = cargando || !videoUrl;
        bCuadro.title = !cargando && !videoUrl ? T('Primero sube el video de la pieza', 'Upload the piece video first') : '';
        bFoto.disabled = cargando;
        const src = esFoto ? (nueva ? nueva.url : guardada) : null;
        v.hidden = esFoto;
        img.hidden = !src;
        if (src && img.getAttribute('src') !== src) img.src = src;
        const ocupada = cargando || leyendo;
        vacio.hidden = !esFoto || !!src || ocupada;
        vista.classList.toggle('is-vacia', esFoto && !src && !ocupada);
        guia.hidden = esFoto ? !src : false;
        if (ocupada) carga.hidden = false;
        else if (esFoto) carga.hidden = true;
        ctrlFoto.hidden = !esFoto || !src || ocupada;
        ctrlCuadro.hidden = esFoto || cargando;

        nota.classList.remove('is-aviso');
        let txt = '';
        if (cargando) txt = '';
        else if (esFoto) {
          if (nueva && nueva.recortada) {
            txt = T('Tu foto no es vertical 9:16: Instagram usa el centro, como se ve aquí.', 'Your photo is not vertical 9:16: Instagram uses the center, as shown here.');
            nota.classList.add('is-aviso');
          } else if (nueva) txt = T('Así sale en Instagram.', 'This is how it goes out on Instagram.');
          else if (guardada) txt = T('Esta es la portada del reel.', 'This is the reel cover.');
          else txt = T('Sube la foto de portada que diseñaste, o elige un cuadro del video.', 'Upload the cover photo you designed, or pick a video frame.');
        } else {
          txt = guardada && offsetGuardado != null && !movida
            ? T('Esta es la portada del reel. Mueve la barra para elegir otro cuadro.', 'This is the reel cover. Move the bar to pick another frame.')
            : T('Mueve la barra hasta el cuadro que quieres.', 'Move the bar to the frame you want.');
        }
        if (!cargando && (src || !esFoto)) txt += ` ${T('Las líneas marcan lo que se ve en tu perfil.', 'The lines show what appears on your profile grid.')}`;
        nota.textContent = txt.trim();
        pintarPie();
      }

      function pintarPie() {
        const hayAlgo = !!guardada || (offsetGuardado != null && offsetGuardado > 0);
        const quitar = hayAlgo && !cargando
          ? el('button', { type: 'button', class: 'btn pt-quitar', text: T('Quitar portada', 'Remove cover'), disabled: ocupado, onclick: quitarTodo })
          : null;
        const esFoto = modo === 'foto';
        const puede = esFoto ? !!nueva : dur > 0;
        const cta = el('button', {
          type: 'button', class: 'btn btn-primary sheet-cta pt-cta', disabled: ocupado || leyendo || cargando || !puede,
          text: ocupado ? T('Guardando…', 'Saving…') : (esFoto ? T('Usar esta foto', 'Use this photo') : T('Usar este cuadro', 'Use this frame')),
          onclick: esFoto ? usarFoto : usarCuadro,
        });
        pie.replaceChildren(...[quitar, cta].filter(Boolean));
      }

      function irA(m) {
        if (ocupado || cargando || m === modo) return;
        if (m === 'cuadro' && !videoUrl) return;
        modo = m;
        if (m === 'cuadro') ponerVideo();
        pintar();
        if (m === 'cuadro') despertar();
      }
      bFoto.addEventListener('click', () => irA('foto'));
      bCuadro.addEventListener('click', () => irA('cuadro'));

      // ── Foto: el botón, la vista vacía o soltarla encima ──────────────────
      async function tomar(f) {
        if (!f || ocupado) return;
        if (f.type && !/^image\//.test(f.type)) {
          toast(T('Eso no es una foto. Usa JPG o PNG.', 'That is not a photo. Use JPG or PNG.'), 'error');
          return;
        }
        leyendo = true;
        modo = 'foto';
        pintar();
        try {
          const { fuente, w, h, limpiar } = await leerImagen(f);
          if (!w || !h) throw new Error(T('Esa foto está vacía.', 'That photo is empty.'));
          const { cv, recortada } = lienzo916(fuente, w, h);
          limpiar();
          const blob = await aJpeg(cv);
          if (blob.size > MAX_BYTES) throw new Error(T('La foto quedó muy pesada. Expórtala más ligera.', 'The photo is too heavy. Export a lighter one.'));
          if (nueva && !nueva.usada) URL.revokeObjectURL(nueva.url);
          nueva = { blob, url: URL.createObjectURL(blob), recortada, usada: false };
        } catch (e) {
          toast((e && e.message) || T('No se pudo leer esa foto. Expórtala como JPG o PNG.', 'Could not read that photo. Export it as JPG or PNG.'), 'error');
        } finally {
          leyendo = false;
          if (!cerrada) pintar();
        }
      }
      const abrirSelector = () => { if (!ocupado) fi.click(); };
      bElegir.addEventListener('click', abrirSelector);
      vacio.addEventListener('click', abrirSelector);
      fi.addEventListener('change', () => {
        const f = fi.files && fi.files[0];
        fi.value = '';
        tomar(f);
      });
      vista.addEventListener('dragover', (e) => { e.preventDefault(); vista.classList.add('is-encima'); });
      vista.addEventListener('dragleave', () => vista.classList.remove('is-encima'));
      vista.addEventListener('drop', (e) => {
        e.preventDefault();
        vista.classList.remove('is-encima');
        tomar(e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]);
      });

      // ── Cuadro: ir a un segundo, de uno en uno ────────────────────────────
      function ponerVideo() {
        if (videoPuesto || !videoUrl) return;
        videoPuesto = true;
        if (guardada && offsetGuardado != null) v.poster = guardada;
        carga.hidden = false;
        v.src = videoUrl;
        try { v.load(); } catch { /* noop */ }
        // Si a los 5 s no da señales (iOS ahorrando datos), se pide un toque.
        setTimeout(() => {
          if (cerrada || modo !== 'cuadro' || dur > 0) return;
          nota.textContent = T('Toca el video si no aparece.', 'Tap the video if it does not show.');
        }, 5000);
      }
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
        if (despierto || modo !== 'cuadro') return;
        despierto = true;
        if (v.readyState >= 2) return;
        try {
          const pr = v.play();
          if (pr && pr.then) pr.then(() => { v.pause(); ir(t); }).catch(() => {});
        } catch { /* noop */ }
      }
      vista.addEventListener('click', () => { if (modo === 'cuadro') despertar(); });
      v.addEventListener('loadedmetadata', () => {
        dur = Number.isFinite(v.duration) ? v.duration : 0;
        barra.max = String(Math.max(0.1, dur - 0.05));
        ir(t);
        pintarPie();
      });
      v.addEventListener('loadeddata', () => { if (modo === 'cuadro') carga.hidden = true; });
      v.addEventListener('seeked', () => {
        buscando = false;
        if (modo === 'cuadro') carga.hidden = true;
        if (pendiente != null) { const p = pendiente; pendiente = null; ir(p); }
      });
      v.addEventListener('error', () => {
        if (cerrada || !videoUrl) return;
        videoUrl = null;
        dur = 0;
        carga.hidden = true;
        modo = 'foto';
        toast(T('No se pudo cargar el video. Puedes subir la foto de portada.', 'The video could not load. You can upload the cover photo.'), 'error');
        pintar();
      });
      let notaMovida = false;
      const mover = (s) => {
        movida = true;
        despertar();
        ir(s);
        if (!notaMovida) { notaMovida = true; pintar(); }
      };
      barra.addEventListener('input', () => mover(Number(barra.value)));
      menos.addEventListener('click', () => mover(t - CUADRO));
      mas.addEventListener('click', () => mover(t + CUADRO));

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
      async function usarFoto() {
        if (ocupado || !nueva) return;
        ocupado = true;
        pintarPie();
        try {
          await subirPortada(postId, nueva.blob);
          await guardar(null);   // la foto manda; ningún segundo del video
          terminar({ portada: nueva.url, offset: null }, T('Portada lista: así sale en Instagram.', 'Cover ready: this is how it goes out on Instagram.'));
        } catch (e) { fallo(e); }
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
          cargando = false;
          // Abre en "Foto", salvo que la portada actual sea un cuadro del video.
          const esCuadro = (guardada && offsetGuardado != null) || (!guardada && offsetGuardado > 0);
          modo = esCuadro && videoUrl ? 'cuadro' : 'foto';
          if (modo === 'cuadro') ponerVideo();
          pintar();
        });
    },
  });
}
