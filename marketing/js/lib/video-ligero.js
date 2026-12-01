// ============================================================================
// IVAE Marketing · VERSIÓN LIGERA PARA VER un video (30-nov-2026)
//
// Pedido: "que no se trabe el video… que sea súper rápido". Medido ese día: los
// reels llegaban en 4K (2160×3840) a 20-31 Mbps y con el índice (moov) al FINAL
// del archivo. En un celular eso no alcanza a reproducirse sin pausas.
//
// Al terminar de subir un video (multipartUpload → programarLigero), ESTE
// navegador arma una copia de 1080p a ~3.5 Mbps con el índice al inicio y la
// sube junto al original. Con WebCodecs (librería mediabunny, vendor/): sin
// servidor de conversión ni costo. El ORIGINAL no se toca: es lo que se
// descarga, lo que va en el PDF y lo que se publica en las redes.
//
// Todo es "mejor esfuerzo": si el navegador no puede (sin WebCodecs, sin H.264,
// video muy largo), no pasa nada y se sigue viendo el original. Se arma una a la
// vez y en segundo plano: armar varias a la vez ahoga la compu y la red, y la
// subida del original nunca espera por esto.
// ============================================================================
import { toast } from '../api.js?v=202612011202';
import { T } from '../shell/i18n.js?v=202612011202';

const LADO_LARGO = 1920;              // 1080×1920 en vertical, 1920×1080 en horizontal
const BITRATE = 3_500_000;            // ~3.5 Mbps: lo que un celular baja sin pausas
const AUDIO = 128_000;
const YA_LIGERO_BPS = 6_000_000;      // a partir de aquí no vale la pena recomprimir
const TOPE = 90 * 1024 * 1024;        // el servidor acepta hasta 95 MB en un solo envío
const LIB = '../vendor/mediabunny-1.66.0.min.js?v=202612011202';

let libP = null;
const cola = [];
let trabajando = false;
let avisado = false;

export function puedeArmarLigero() {
  return typeof window !== 'undefined'
    && typeof window.VideoEncoder === 'function'
    && typeof window.VideoDecoder === 'function';
}

// Solo dos destinos: el video de un ENTREGABLE y el video subido DIRECTO a la
// pieza. Cualquier otra subida (slides de carrusel de video, etc.) se ignora.
function destino(base) {
  const m = String(base || '').match(/^\/(deliverables|posts)\/([a-f0-9]{16,64})\/video$/i);
  if (!m) return null;
  return m[1].toLowerCase() === 'deliverables' ? `/deliverables/${m[2]}/ligero` : `/posts/${m[2]}/video-ligero`;
}

// La llama multipartUpload al terminar de subir el ORIGINAL. No espera.
export function programarLigero(base, file) {
  const ruta = destino(base);
  if (!ruta || !file || !puedeArmarLigero()) return;
  cola.push({ ruta, file });
  if (!trabajando) drenar();
}

// El aviso sale UNA vez por tanda y solo cuando de verdad hay algo que armar
// (un video que ya es ligero no lo necesita y el aviso confundiría).
function avisarInicio() {
  if (avisado) return;
  avisado = true;
  try {
    toast(T('Preparando la versión rápida para ver el video. Deja esta pestaña abierta un momento.',
      'Preparing the fast playback version. Keep this tab open for a moment.'), 'info');
  } catch { /* noop */ }
}

async function drenar() {
  trabajando = true;
  let listos = 0;
  while (cola.length) {
    const { ruta, file } = cola.shift();
    try { if (await armarYSubir(ruta, file)) listos += 1; }
    catch (e) { console.warn('[video ligero]', (e && e.message) || e); }
  }
  trabajando = false;
  avisado = false;
  if (listos) {
    try {
      toast(listos > 1
        ? T(`${listos} videos ya se ven rápido ✓`, `${listos} videos now play fast ✓`)
        : T('El video ya se ve rápido ✓', 'The video now plays fast ✓'), 'success');
    } catch { /* noop */ }
  }
}

async function armarYSubir(ruta, file) {
  const blob = await armarLigero(file, avisarInicio);
  if (!blob) return false;
  // ?tam = candado: si el original cambió mientras se armaba, el servidor la rechaza.
  const r = await fetch(`/api/marketing${ruta}?tam=${encodeURIComponent(file.size)}`, {
    method: 'POST', credentials: 'same-origin',
    headers: { 'Content-Type': 'video/mp4' }, body: blob,
  });
  return r.ok;
}

// Devuelve un Blob MP4 (H.264 1080p, índice al inicio) o null si no se puede o
// no hace falta. alEmpezar() se llama justo antes de convertir de verdad.
export async function armarLigero(file, alEmpezar) {
  if (!puedeArmarLigero()) return null;
  libP = libP || import(LIB);
  const M = await libP;
  const info = await mirar(M, file);
  if (!info) return null;
  // Un original que YA es ligero (≤1080p, ≤6 Mbps, H.264) no se recomprime: solo
  // se le pone el índice al inicio. Recomprimirlo a 3.5 Mbps lo haría MÁS pesado
  // (medido el 30-nov: referencias de 5-6 MB salían de 35-45 MB).
  const mbps = (file.size * 8) / info.dur;
  const yaLigero = Math.max(info.w, info.h) <= LADO_LARGO && mbps <= YA_LIGERO_BPS && info.codec === 'avc';
  if (yaLigero) {
    // Ligero y con el índice al inicio: el original ya sirve tal cual.
    if (await indiceAlInicio(file)) return null;
    if (file.size > TOPE) return null;
    if (alEmpezar) alEmpezar();
    return convertir(M, file, info, false);
  }
  // ¿Cabe en el tope? Video + audio con 10 % de holgura. Un video largo (los de
  // YouTube) se queda con su original: no vale la pena una copia que no cabe.
  if ((((BITRATE + AUDIO) * info.dur) / 8) * 1.1 > TOPE) return null;
  if (alEmpezar) alEmpezar();
  const blob = await convertir(M, file, info, true);
  if (blob && blob.size <= file.size * 0.9) return blob;
  // No ahorró ni el 10 %: si el original es H.264, al menos el índice al inicio.
  if (info.codec !== 'avc' || file.size > TOPE || await indiceAlInicio(file)) return null;
  return convertir(M, file, info, false);
}

// ¿La caja 'moov' (el índice) va antes que 'mdat' (los datos)? Solo lee el inicio.
async function indiceAlInicio(file) {
  try {
    const b = new Uint8Array(await file.slice(0, 1 << 20).arrayBuffer());
    const dv = new DataView(b.buffer);
    let i = 0;
    while (i + 8 <= b.length) {
      let n = dv.getUint32(i);
      const tipo = String.fromCharCode(b[i + 4], b[i + 5], b[i + 6], b[i + 7]);
      if (tipo === 'moov') return true;
      if (tipo === 'mdat') return false;
      if (n === 1 && i + 16 <= b.length) n = Number(dv.getBigUint64(i + 8));
      if (n < 8) return false;
      i += n;
    }
  } catch { /* noop */ }
  return false;
}

async function mirar(M, file) {
  const input = new M.Input({ source: new M.BlobSource(file), formats: M.ALL_FORMATS });
  try {
    const vt = await input.getPrimaryVideoTrack();
    if (!vt) return null;
    const dur = await input.computeDuration();
    const at = await input.getPrimaryAudioTrack();
    const w = vt.displayWidth;
    const h = vt.displayHeight;
    if (!w || !h || !(dur > 0)) return null;
    return { w, h, dur, codec: vt.codec, conAudio: !!at };
  } finally {
    try { input.dispose(); } catch { /* noop */ }
  }
}

// recomprimir = false: copia el H.264 tal cual y solo reacomoda el índice.
async function convertir(M, file, info, recomprimir) {
  const input = new M.Input({ source: new M.BlobSource(file), formats: M.ALL_FORMATS });
  try {
    let video = {};
    if (recomprimir) {
      const esc = Math.min(1, LADO_LARGO / Math.max(info.w, info.h));
      const W = Math.max(2, Math.round((info.w * esc) / 2) * 2);
      const H = Math.max(2, Math.round((info.h * esc) / 2) * 2);
      if (!(await M.canEncodeVideo('avc', { width: W, height: H, bitrate: BITRATE }))) return null;
      video = {
        width: W, height: H, fit: 'contain', codec: 'avc',
        quality: new M.Quality({ bitrate: BITRATE, bitrateMode: 'variable' }),
        keyFrameInterval: 2, forceTranscode: true,
      };
    }
    const output = new M.Output({
      format: new M.Mp4OutputFormat({ fastStart: 'in-memory' }),
      target: new M.BufferTarget(),
    });
    const conv = await M.Conversion.init({
      input, output, showWarnings: false, video,
      // AAC se copia tal cual si el original ya lo trae (lo normal); si no, se codifica.
      audio: info.conAudio ? { codec: 'aac', quality: new M.Quality({ bitrate: AUDIO }) } : { discard: true },
    });
    if (!conv.isValid) return null;
    // Un video mudo no sirve para revisar: si el audio no pudo pasar, mejor nada.
    const tipos = (conv.discardedTracks || []).map((d) => d && d.track && d.track.type);
    if (tipos.includes('video') || (info.conAudio && tipos.includes('audio'))) return null;
    await conv.execute();
    const buf = output.target.buffer;
    if (!buf || buf.byteLength < 1024 || buf.byteLength > TOPE) return null;
    return new Blob([buf], { type: 'video/mp4' });
  } finally {
    try { input.dispose(); } catch { /* noop */ }
  }
}
