// ============================================================================
// IVAE Marketing — Leer un video EN EL NAVEGADOR para reconocer de qué pieza es
// (Subir videos que se colocan solos, agencias, 1-dic-2026).
//
// Antes de subir nada, de cada video se saca:
//   · ~75 s de audio en WAV mono a 16 kHz (lo que Whisper necesita, ~2.4 MB),
//   · 4 fotos JPEG chiquitas repartidas en el video (para Claude, si hay duda),
//   · duración, ancho y alto (vertical = reel).
// Con WebCodecs (librería mediabunny, la misma de la versión ligera): solo lee
// los pedazos del archivo que necesita, así que un 4K de 2 GB no se carga
// completo en memoria. Si el navegador no puede decodificarlo (p. ej. HEVC en
// un Chrome sin soporte), se cae a un <video> para sacar fotos y medidas.
// ============================================================================
const LIB = '../vendor/mediabunny-1.66.0.min.js?v=202612011355';
const SEG_AUDIO = 75;
const RATE = 16000;
let libPromesa = null;
const cargarLib = () => (libPromesa = libPromesa || import(LIB));

/** Lee un video. Devuelve { duracion, ancho, alto, audio: Blob|null, fotos: Blob[] }. */
export async function leerVideo(file) {
  try {
    const r = await conMediabunny(file);
    if (r && (r.audio || r.fotos.length)) return r;
    const r2 = await conEtiqueta(file).catch(() => null);
    return r2 ? { ...r2, audio: r ? r.audio : null } : r;
  } catch {
    return conEtiqueta(file);
  }
}

/**
 * Lee un video que YA está en la app (un entregable suelto) sin bajarlo
 * completo: mediabunny pide solo los pedazos que necesita (Range).
 */
export async function leerVideoUrl(url) {
  try {
    const r = await conMediabunny(null, url);
    if (r && (r.audio || r.fotos.length)) return r;
  } catch { /* plan B abajo */ }
  return conEtiqueta(null, url);
}

/** Fotos para reconocer un carrusel: sus primeras páginas, chiquitas. */
export async function fotosDeImagenes(files, max = 4) {
  const out = [];
  for (const f of [...files].slice(0, max)) {
    try {
      // eslint-disable-next-line no-await-in-loop
      const bmp = await createImageBitmap(f);
      // eslint-disable-next-line no-await-in-loop
      const b = await achicar(bmp, 640);
      if (b) out.push(b);
    } catch { /* esa página no se pudo leer */ }
  }
  return out;
}

/** Fotos de un carrusel guardado como tira (todos los slides en una imagen). */
// `fuente`: la URL de la tira o la tira misma (Blob). El carrusel de VIDEO pasa
// el Blob: un fetch a blob: lo bloquea la CSP de la app (connect-src 'self').
export async function fotosDeTira(fuente, numSlides, max = 4) {
  let blob = fuente;
  if (typeof fuente === 'string') {
    const res = await fetch(fuente, { credentials: 'same-origin' });
    if (!res.ok) throw new Error('No se pudo leer el carrusel.');
    blob = await res.blob();
  }
  const bmp = await createImageBitmap(blob);
  const n = Math.max(1, numSlides(bmp.width, bmp.height));
  const ancho = bmp.width / n;
  const out = [];
  for (let i = 0; i < Math.min(n, max); i++) {
    const cv = document.createElement('canvas');
    const k = Math.min(1, 640 / Math.max(ancho, bmp.height));
    cv.width = Math.max(16, Math.round(ancho * k));
    cv.height = Math.max(16, Math.round(bmp.height * k));
    cv.getContext('2d').drawImage(bmp, Math.round(i * ancho), 0, Math.round(ancho), bmp.height, 0, 0, cv.width, cv.height);
    // eslint-disable-next-line no-await-in-loop
    const b = await aJpeg(cv);
    if (b) out.push(b);
  }
  return { fotos: out, slides: n };
}

async function achicar(bmp, lado) {
  const k = Math.min(1, lado / Math.max(bmp.width, bmp.height));
  const cv = document.createElement('canvas');
  cv.width = Math.max(16, Math.round(bmp.width * k));
  cv.height = Math.max(16, Math.round(bmp.height * k));
  cv.getContext('2d').drawImage(bmp, 0, 0, cv.width, cv.height);
  return aJpeg(cv);
}

async function conMediabunny(file, url = null) {
  const M = await cargarLib();
  const source = url ? new M.UrlSource(url, { requestInit: { credentials: 'same-origin' } }) : new M.BlobSource(file);
  const input = new M.Input({ source, formats: M.ALL_FORMATS });
  const duracion = Number(await input.computeDuration()) || 0;
  const vt = await input.getPrimaryVideoTrack();
  const at = await input.getPrimaryAudioTrack();
  let ancho = 0;
  let alto = 0;
  const fotos = [];
  if (vt) {
    ancho = Number(vt.displayWidth) || 0;
    alto = Number(vt.displayHeight) || 0;
    try {
      if (await vt.canDecode()) {
        const largo = Math.max(ancho, alto) || 1;
        const k = Math.min(1, 480 / largo);
        const w = Math.max(16, Math.round((ancho || 480) * k));
        const sink = new M.CanvasSink(vt, { width: w, poolSize: 0 });
        const tiempos = [0.12, 0.38, 0.62, 0.88].map((f) => Math.max(0, Math.min(Math.max(0, duracion - 0.1), duracion * f)));
        for await (const envuelto of sink.canvasesAtTimestamps(tiempos)) {
          if (envuelto && envuelto.canvas) {
            const b = await aJpeg(envuelto.canvas);
            if (b) fotos.push(b);
          }
        }
      }
    } catch { /* sin fotos: se sigue con el audio */ }
  }
  let audio = null;
  if (at) {
    try {
      if (await at.canDecode()) {
        const fin = Math.min(duracion || SEG_AUDIO, SEG_AUDIO);
        const sink = new M.AudioBufferSink(at);
        const trozos = [];
        let rate = Number(at.sampleRate) || 48000;
        let total = 0;
        for await (const { buffer } of sink.buffers(0, fin)) {
          rate = buffer.sampleRate;
          const m = mono(buffer);
          trozos.push(m);
          total += m.length;
          if (total >= rate * SEG_AUDIO) break;
        }
        if (total > rate * 0.5) {
          const pcm = new Float32Array(Math.min(total, Math.ceil(rate * SEG_AUDIO)));
          let o = 0;
          for (const t of trozos) {
            const n = Math.min(t.length, pcm.length - o);
            if (n <= 0) break;
            pcm.set(t.subarray(0, n), o);
            o += n;
          }
          const a16 = await remuestrear(pcm, rate, RATE);
          audio = new Blob([wav(a16, RATE)], { type: 'audio/wav' });
        }
      }
    } catch { audio = null; }
  }
  return { duracion, ancho, alto, audio, fotos };
}

// Plan B: el <video> del navegador (fotos y medidas; sin audio).
function conEtiqueta(file, urlRemota = null) {
  return new Promise((resolve) => {
    const url = urlRemota || URL.createObjectURL(file);
    const v = document.createElement('video');
    v.muted = true;
    v.playsInline = true;
    v.preload = 'auto';
    const fin = (r) => { try { v.removeAttribute('src'); v.load(); } catch { /* noop */ } if (!urlRemota) URL.revokeObjectURL(url); resolve(r); };
    const vacio = { duracion: 0, ancho: 0, alto: 0, audio: null, fotos: [] };
    const tope = setTimeout(() => fin(vacio), 20000);
    v.onerror = () => { clearTimeout(tope); fin(vacio); };
    v.onloadedmetadata = async () => {
      const duracion = Number.isFinite(v.duration) ? v.duration : 0;
      const ancho = v.videoWidth || 0;
      const alto = v.videoHeight || 0;
      const fotos = [];
      const largo = Math.max(ancho, alto) || 1;
      const k = Math.min(1, 480 / largo);
      const cv = document.createElement('canvas');
      cv.width = Math.max(16, Math.round(ancho * k));
      cv.height = Math.max(16, Math.round(alto * k));
      const g = cv.getContext('2d');
      for (const f of [0.12, 0.38, 0.62, 0.88]) {
        try {
          // eslint-disable-next-line no-await-in-loop
          await new Promise((ok, mal) => {
            const t = setTimeout(() => mal(new Error('seek')), 5000);
            v.onseeked = () => { clearTimeout(t); ok(); };
            v.currentTime = Math.max(0, duracion * f);
          });
          g.drawImage(v, 0, 0, cv.width, cv.height);
          // eslint-disable-next-line no-await-in-loop
          const b = await aJpeg(cv);
          if (b) fotos.push(b);
        } catch { /* esa foto no salió */ }
      }
      clearTimeout(tope);
      fin({ duracion, ancho, alto, audio: null, fotos });
    };
    v.src = url;
  });
}

function aJpeg(canvas) {
  if (typeof canvas.convertToBlob === 'function') {
    return canvas.convertToBlob({ type: 'image/jpeg', quality: 0.72 }).catch(() => null);
  }
  return new Promise((r) => { try { canvas.toBlob((b) => r(b), 'image/jpeg', 0.72); } catch { r(null); } });
}

function mono(buffer) {
  const n = buffer.length;
  const canales = buffer.numberOfChannels || 1;
  if (canales === 1) return buffer.getChannelData(0).slice();
  const out = new Float32Array(n);
  for (let c = 0; c < canales; c++) {
    const d = buffer.getChannelData(c);
    for (let i = 0; i < n; i++) out[i] += d[i] / canales;
  }
  return out;
}

async function remuestrear(pcm, de, a) {
  if (de === a) return pcm;
  try {
    const largo = Math.max(1, Math.ceil(pcm.length * a / de));
    const ctx = new OfflineAudioContext(1, largo, a);
    const b = ctx.createBuffer(1, pcm.length, de);
    b.copyToChannel(pcm, 0);
    const src = ctx.createBufferSource();
    src.buffer = b;
    src.connect(ctx.destination);
    src.start();
    const r = await ctx.startRendering();
    return r.getChannelData(0);
  } catch {
    // Sin OfflineAudioContext: interpolación lineal (suficiente para voz).
    const largo = Math.floor(pcm.length * a / de);
    const out = new Float32Array(largo);
    const k = de / a;
    for (let i = 0; i < largo; i++) {
      const x = i * k;
      const j = Math.floor(x);
      const f = x - j;
      out[i] = (pcm[j] || 0) * (1 - f) + (pcm[j + 1] || 0) * f;
    }
    return out;
  }
}

function wav(muestras, rate) {
  const n = muestras.length;
  const buf = new ArrayBuffer(44 + n * 2);
  const v = new DataView(buf);
  const txt = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  txt(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); txt(8, 'WAVE');
  txt(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  txt(36, 'data'); v.setUint32(40, n * 2, true);
  let o = 44;
  for (let i = 0; i < n; i++, o += 2) {
    const s = Math.max(-1, Math.min(1, muestras[i]));
    v.setInt16(o, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return buf;
}
