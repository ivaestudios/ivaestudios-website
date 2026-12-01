// ============================================================================
// IVAE Marketing — SUBIR VIDEOS QUE SE COLOCAN SOLOS (agencias, 1-dic-2026).
//
// Pedido de la dueña (1-dic-2026), sobre el diseño v3 que Vianey aprobó el
// 22-nov: la agencia arma el calendario ANTES; cuando sube los videos del mes,
// cada uno debe unirse solo a su pieza. Si un video no es de ninguna pieza, se
// crea la pieza con su guion, descripción y hashtags. Al final la app avisa
// cuáles se unieron, cuáles son nuevos y qué guiones siguen sin video.
//
// Cómo reconoce cada video (la misma receta que el 22-nov acertó 133 de 138
// videos reales, 0 mal colocados):
//   1. El navegador saca ~75 s de audio y 4 fotos del video ANTES de subirlo.
//   2. Whisper (Workers AI, el mismo de las llamadas) pasa el audio a texto.
//   3. Ese texto + el nombre del archivo se comparan (TF-IDF) con el guion de
//      cada pieza de video del mes. Si una gana con claridad, se une sola.
//   4. Si hay duda, Claude mira las fotos, lo que se dice y las piezas del mes.
//      Si tampoco está seguro, la app PREGUNTA. Nunca coloca mal sin avisar.
// Este archivo no toca la base: [[path]].js decide y guarda.
// ============================================================================

export const TIPOS_VIDEO = ['reel', 'tiktok', 'historia', 'informativo', 'pauta', 'tratamientos', 'experiencia', 'video'];
const MODELO_WHISPER = '@cf/openai/whisper-large-v3-turbo';
const MODELO_CLAUDE = 'claude-opus-5-5';

// Palabras que no dicen nada del tema (y las de los nombres de archivo).
const VACIAS = new Set((
  'a al algo algun alguna algunas alguno algunos ante antes aqui asi aun aunque bajo bien cada casi como con contra cual cuales cuando de del desde donde dos el ella ellas ellos en entre era eran es esa esas ese eso esos esta estaba estan estar este esto estos estas fue fueron ha hace hacer han hasta hay la las le les lo los mas me mi mis muy nada ni no nos nosotros o os otra otras otro otros para pero poco por porque que quien se sea ser si sin sobre solo son su sus tambien te tiene tienen todo todos todas tu tus un una unas uno unos usted ustedes ya yo vez veces ahora hoy aqui alla eso esto pues bueno entonces tambien igual cosa cosas hola gracias '
  + 'the and for you your are with this that from have has was were will can our out not but all just get got its about into what when how who why which there their them they then than also more most very much such some any each other only own same here where we us he she his her him me my mine be been being do does did doing an of to in on at by as or if is it yes okay '
  + 'video videos reel reels final finales edit editado version mp4 mov img vid pxl clip copy copia nuevo nueva'
).split(/\s+/));

export function normalizar(t) {
  return String(t || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, ' ').trim();
}
// Palabras con contenido, con un recorte mínimo de plurales ("ajustes" = "ajuste").
export function tokens(t) {
  const out = [];
  for (let w of normalizar(t).split(' ')) {
    if (w.length < 3 || VACIAS.has(w) || /^\d+$/.test(w) || /^v\d+$/.test(w)) continue;
    if (w.length > 4 && w.endsWith('s')) w = w.slice(0, -1);
    out.push(w);
  }
  return out;
}

// El texto con el que se compara cada pieza: título y gancho pesan doble.
export function textoDePieza(p) {
  const tags = String(p.hashtags || '').replace(/#/g, ' ');
  return [p.title, p.title, p.hook, p.hook, p.body, p.cta, p.caption, tags].filter(Boolean).join(' \n ');
}

// TF-IDF con coseno: qué tanto se parece lo que se dice en el video al guion de
// cada pieza. Devuelve [{id, score}] de mayor a menor.
export function puntuar(consulta, docs) {
  const tokDocs = docs.map((d) => tokens(d.texto));
  const N = docs.length;
  const df = new Map();
  for (const tk of tokDocs) for (const w of new Set(tk)) df.set(w, (df.get(w) || 0) + 1);
  const idf = (w) => Math.log((N + 1) / ((df.get(w) || 0) + 1)) + 1;
  const vector = (tk) => {
    const tf = new Map();
    for (const w of tk) tf.set(w, (tf.get(w) || 0) + 1);
    const v = new Map();
    let norma = 0;
    for (const [w, c] of tf) {
      const x = (1 + Math.log(c)) * idf(w);
      v.set(w, x);
      norma += x * x;
    }
    return { v, norma: Math.sqrt(norma) || 1 };
  };
  const q = vector(tokens(consulta));
  return docs.map((d, i) => {
    const dv = vector(tokDocs[i]);
    let dot = 0;
    for (const [w, x] of q.v) { const y = dv.v.get(w); if (y) dot += x * y; }
    return { id: d.id, score: dot / (q.norma * dv.norma) };
  }).sort((a, b) => b.score - a.score);
}

// "PAUTA 2 V3", "reel_4", "Historia 3 final" → { tipo, numero } para la
// numeración de la Hoja del mes (Pauta 2 aquí es PAUTA 2 allá).
const TIPO_POR_PALABRA = {
  reel: 'reel', reels: 'reel', pauta: 'pauta', pautas: 'pauta', anuncio: 'pauta', ad: 'pauta',
  historia: 'historia', historias: 'historia', story: 'historia', stories: 'historia', hist: 'historia',
  tiktok: 'tiktok', informativo: 'informativo', info: 'informativo', testimonio: 'experiencia',
  testimonios: 'experiencia', experiencia: 'experiencia', tratamiento: 'tratamientos', tratamientos: 'tratamientos',
};
export function pistaDeNombre(nombre) {
  const t = normalizar(String(nombre || '').replace(/\.[a-z0-9]{2,4}$/i, ''));
  const m = /\b([a-z]+)\s*(\d{1,2})\b/.exec(t);
  if (!m || !TIPO_POR_PALABRA[m[1]]) return null;
  return { tipo: TIPO_POR_PALABRA[m[1]], numero: Number(m[2]) };
}
export function nombreLegible(nombre) {
  return String(nombre || '').replace(/\.[a-z0-9]{2,4}$/i, '').replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim();
}

// ── Whisper (Workers AI) ─────────────────────────────────────────────────────
function b64(bytes) {
  const a = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let out = '';
  for (let i = 0; i < a.length; i += 0x8000) out += String.fromCharCode.apply(null, a.subarray(i, i + 0x8000));
  return btoa(out);
}
// Lo que Whisper "oye" cuando solo hay música (alucinaciones típicas).
const ALUCINACIONES = /suscr[ií]b|gracias por ver|subt[ií]tulos|amara\.org|thanks for watching|thank you for watching|please subscribe/i;
export async function transcribir(env, wavBytes) {
  if (!env.AI || !wavBytes || wavBytes.byteLength < 2000) return { texto: '', idioma: null };
  const r = await env.AI.run(MODELO_WHISPER, { audio: b64(wavBytes) });
  let texto = String((r && r.text) || '').replace(/\s+/g, ' ').trim();
  if (ALUCINACIONES.test(texto) && texto.length < 80) texto = '';
  return { texto, idioma: (r && r.transcription_info && r.transcription_info.language) || null };
}

// ── Claude: cuando el texto no alcanza para decidir ─────────────────────────
const ESQUEMA_IDENTIFICAR = {
  type: 'object',
  properties: {
    pieza: { type: 'string', description: 'El código (P1, P2…) de la pieza a la que pertenece el video, o cadena vacía si no es de ninguna.' },
    seguridad: { type: 'string', enum: ['alta', 'media', 'baja'] },
    razon: { type: 'string', description: 'Una frase: qué te hizo decidir.' },
    texto_en_pantalla: { type: 'string', description: 'Los textos sobreimpresos que se leen en las fotos, en orden (cadena vacía si no hay).' },
    tema: { type: 'string', description: 'De qué trata el video, en una frase.' },
    escenas: { type: 'string', description: 'Qué se ve, en 1 a 3 frases cortas.' },
    personas: { type: 'string', description: 'Quién aparece (p. ej. "una doctora habla a cámara"), sin inventar nombres.' },
    idioma: { type: 'string', description: 'es, en u otro.' },
  },
  required: ['pieza', 'seguridad', 'razon', 'texto_en_pantalla', 'tema', 'escenas', 'personas', 'idioma'],
  additionalProperties: false,
};

const SISTEMA_IDENTIFICAR = `Trabajas en una agencia de marketing. La agencia ya planeó el mes de una marca: cada pieza tiene su guion. Ahora subió un video terminado y hay que saber a qué pieza pertenece.

Te doy: 4 fotos del video (en orden), lo que se dice en el video (transcripción automática, puede tener errores o venir vacía si solo hay música), el nombre del archivo, su duración y forma, y la lista de piezas del mes con su código (P1, P2…).

Decide:
- Si el video corresponde a una pieza, da su código. "alta" solo si lo que se dice o se lee en pantalla coincide claramente con ESE guion y no con otro. Si dos piezas se parecen mucho (una versión corta y una larga, una historia y un reel del mismo tema, un repost), usa "media".
- Si el video no corresponde a ninguna pieza, deja "pieza" vacía: "alta" si estás seguro de que es contenido nuevo, "baja" si no puedes saberlo (por ejemplo, solo música y fotos que no dicen nada).
- No adivines: equivocarte de pieza es peor que preguntar.
Además describe el video (texto en pantalla, tema, escenas, personas e idioma): sirve para escribirle su guion si es nuevo.`;

/**
 * Pregunta a Claude de qué pieza es un video. `fotos` = [Uint8Array JPEG].
 * Devuelve { pieza (id real o null), seguridad, razon, lectura }.
 */
export async function identificarConClaude(env, { fotos, transcripcion, nombre, duracion, orientacion, candidatos, marca }) {
  if (!env.ANTHROPIC_API_KEY) throw new Error('Falta la llave de Claude (ANTHROPIC_API_KEY).');
  const codigos = new Map();
  const lineas = candidatos.map((p, i) => {
    const cod = `P${i + 1}`;
    codigos.set(cod, p.id);
    const fecha = p.publish_date ? ` · ${p.publish_date}` : '';
    const guion = [p.hook, p.body, p.cta].filter(Boolean).join(' / ').replace(/\s+/g, ' ').slice(0, 700);
    const cap = String(p.caption || '').replace(/\s+/g, ' ').slice(0, 220);
    return `${cod} · ${p.content_type || 'reel'} ${p.numero || ''}${fecha} · "${String(p.title || '').slice(0, 90)}"\n   Guion: ${guion || '(sin guion)'}${cap ? `\n   Caption: ${cap}` : ''}`;
  });
  const contenido = [];
  for (const f of (fotos || []).slice(0, 4)) {
    contenido.push({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: b64(f) } });
  }
  contenido.push({
    type: 'text',
    text: [
      `MARCA: ${marca || ''}`,
      `ARCHIVO: ${nombre || '(sin nombre)'} · ${duracion ? `${Math.round(duracion)} s` : 'duración desconocida'} · ${orientacion || ''}`,
      `LO QUE SE DICE (transcripción): ${transcripcion ? transcripcion.slice(0, 3500) : '(nada: solo música o silencio)'}`,
      `PIEZAS DEL MES:\n${lineas.join('\n') || '(el mes no tiene piezas de video)'}`,
    ].join('\n\n'),
  });
  const cuerpo = {
    model: MODELO_CLAUDE,
    max_tokens: 8000,
    system: SISTEMA_IDENTIFICAR,
    messages: [{ role: 'user', content: contenido }],
    output_config: { effort: 'medium', format: { type: 'json_schema', schema: ESQUEMA_IDENTIFICAR } },
    fallbacks: 'default',
  };
  let ultimo = null;
  for (let intento = 0; intento < 2; intento++) {
    if (intento) await new Promise((r) => setTimeout(r, 1200));
    let res, data;
    try {
      res = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
          'x-api-key': env.ANTHROPIC_API_KEY,
          'anthropic-version': '2023-06-01',
          'anthropic-beta': 'server-side-fallback-2026-07-01',
          'content-type': 'application/json',
        },
        body: JSON.stringify(cuerpo),
        signal: AbortSignal.timeout(90000),
      });
      data = await res.json().catch(() => ({}));
    } catch (e) { ultimo = new Error('No se pudo hablar con la IA: ' + ((e && e.message) || 'sin respuesta')); continue; }
    if (!res.ok) {
      ultimo = new Error('La IA respondió ' + res.status + ': ' + ((data.error && data.error.message) || ''));
      if (res.status >= 400 && res.status < 500 && res.status !== 429) break;
      continue;
    }
    if (data.stop_reason === 'refusal') throw new Error('La IA no pudo revisar este video.');
    const bloque = (data.content || []).find((c) => c.type === 'text' && c.text);
    let t = null;
    try { t = bloque ? JSON.parse(bloque.text) : null; } catch { t = null; }
    if (!t) { ultimo = new Error('La IA no entregó su respuesta.'); continue; }
    const pieza = codigos.get(String(t.pieza || '').trim().toUpperCase()) || null;
    return {
      pieza,
      seguridad: ['alta', 'media', 'baja'].includes(t.seguridad) ? t.seguridad : 'baja',
      razon: String(t.razon || '').slice(0, 300),
      lectura: {
        transcripcion: transcripcion || '',
        texto_en_pantalla: String(t.texto_en_pantalla || '').slice(0, 1500),
        escenas: [{ segundo: 0, que_pasa: String(t.escenas || '').slice(0, 600) }],
        tema: String(t.tema || '').slice(0, 300),
        idioma: String(t.idioma || '').slice(0, 10),
        personas: String(t.personas || '').slice(0, 200),
      },
    };
  }
  throw ultimo || new Error('La IA no respondió.');
}
