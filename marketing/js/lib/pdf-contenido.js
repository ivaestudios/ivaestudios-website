// ============================================================================
// IVAE Marketing — PDF de CONTENIDO del mes (pedido de Vianey 2026-08-07:
// "uno para ellos igual pero para el contenido, por video con el guion y el
// link de inspo para que vean").
//
// Es el hermano PRE-PRODUCCIÓN del PDF de Entregables: mismo lenguaje móvil
// 9:16 de pdf-lienzo.js (canvas 2D, botones sólidos tocables, cero QR).
// Portada → ÍNDICE tocable → una o varias hojas por pieza con:
//  - el GUION en secciones (gancho / desarrollo / cierre) bien marcadas;
//  - lo que se DICE separado de lo que se HACE o sale EN PANTALLA;
//  - botón "Ver la inspiración" → inspo_url (solo si existe: sin botones
//    muertos);
//  - la fecha en que se publica.
// Cierra con el mismo camino feliz «Aprobado» por WhatsApp.
// ============================================================================

import { T } from '../shell/i18n.js?v=202612021212';
import { slidesFromPost } from '../editor/slides.js?v=202612021212';
import {
  W, TINTA, HUMO, FILETE, MX, CONT_W, PIE_TOP, NOTA,
  cargarFuentes, nuevaPagina, exportar, texto, anchoTexto, parrafo, regla,
  cab, pieDePagina, tituloSeccion, botonCanvas, pastilla,
  paginaPortadaBase, paginaCierreAprobado, labelDeMes, armarYDescargar, MESES_ES,
} from './pdf-lienzo.js?v=202612021212';

// Tipos de pieza que son VIDEO. Los CARRUSELES también entran (pedido
// 2026-08-07 "los carruseles también"): sus textos van POR SLIDE con
// slidesFromPost. Los POSTS de imagen entran desde 2026-10-06 (Israel:
// "no descarga los posts, solo los carruseles"): llevan gancho, la
// descripción de la imagen con sus textos, y el cierre.
const TIPOS_VIDEO = ['reel', 'tiktok', 'historia', 'informativo', 'pauta', 'tratamientos'];
const TIPOS_POST = ['post', 'foto'];
// Los TESTIMONIOS (tipo "Experiencia/Testimonial") son su propia familia:
// llevan TAG visible y van SIEMPRE al final del documento: el material lo
// comparte el cliente, no lo produce el estudio (pedido 2026-08-07).
const TIPOS_TESTIMONIO = ['experiencia'];

function fechaCorta(publishDate) {
  const m = String(publishDate || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return '';
  const mes = (MESES_ES[parseInt(m[2], 10) - 1] || '').slice(0, 3).toUpperCase();
  return `${parseInt(m[3], 10)} ${mes}`;
}
const fechaBonita = (d) => (fechaCorta(d) ? `SE PUBLICA · ${fechaCorta(d)}` : '');

// ── Página de una pieza: PRIMERO la inspiración, DESPUÉS el guion ───────────
// (Pedido de Vianey: "primero ve el video de inspiración y luego ve el
// guion: sube el link de la inspo primero".)
//
// El guion se arma RENGLÓN POR RENGLÓN y fluye de una hoja a la siguiente
// (Vianey, 21-nov-2026, PDF de diciembre de MELISA: "está desordenado").
//  - si la pieza cabe en una hoja a 32, 30 o 28 px, va en una hoja;
//  - si no, el texto corre a 30 px y pasa a la siguiente hoja donde se acabe
//    el espacio, con "Desarrollo · continúa" arriba; nada se recorta;
//  - un renglón vacío deja aire entre párrafos;
//  - un renglón en MAYÚSCULAS ("FULL BODY", "CALENTAMIENTO · 3 min") es un
//    subtítulo.
// 25-nov-2026 (Vianey, mismo PDF: "hazlo mucho más ordenado, cuando lo
// descargo no se ve bien"):
//  - las INDICACIONES (renglón entre [corchetes] o (paréntesis), "En
//    pantalla: …", "Plano …", "B-roll: …", "(0-3 s) …") ya no se ven como
//    algo que se dice: van en cursiva gris con una raya a la izquierda, como
//    las acotaciones de un guion de cine. Antes solo se reconocía "( … )" y
//    los guiones nuevos usan "[ … ]": todo salía revuelto con el diálogo;
//  - GANCHO / DESARROLLO / CIERRE en tinta, con un filete arriba de cada
//    sección: el ojo ve las tres partes de un vistazo;
//  - el título largo ya no se corta con "…": baja a un segundo renglón;
//  - letra más grande (32/30 px, antes 30/27; 28 solo para no dejar un
//    cierre solo en otra hoja): se lee en el iPhone sin
//    hacer zoom;
//  - un ÍNDICE después de la portada; cada renglón se toca y lleva a su hoja.
const Y_TOP_BASE = 360;
const Y_LIMITE = PIE_TOP - 40;
const ALTO_INSPO = 12 + 32 + 132 + 236;   // rótulo + botón + nota + "DESPUÉS · LEE…"
const ALTO_ETIQUETA = 50;                 // etiqueta → su primer renglón
const RAYA_ARRIBA = 56;                   // filete → etiqueta de la sección
const AIRE_SECCION = 34;                  // fin de una sección → filete
const SUB_LH = 44;                        // renglón del título de la pieza
const SANGRIA_NOTA = 28;                  // la acotación va metida, con raya

const LETRAS = /[A-Za-zÁÉÍÓÚÜÑáéíóúüñ]/g;
function esSubtitulo(linea) {
  const t = linea.trim();
  if (!t || t.length > 100) return false;
  const cabeza = t.split(/\s·\s|\s\(|:/)[0];
  const letras = (cabeza.match(LETRAS) || []).join('');
  return letras.length >= 3 && letras === letras.toUpperCase();
}

// ¿Es una INDICACIÓN de producción (lo que se hace o sale en pantalla) y no
// algo que se dice? Devuelve el texto a mostrar (sin los corchetes) o null.
// OJO: "[Nombre]" o "[WhatsApp]" DENTRO de un renglón son huecos para llenar,
// no indicaciones: solo cuenta el renglón COMPLETO entre corchetes.
const PREFIJOS_NOTA = /^(en pantalla|texto en pantalla|b-?roll|toma|plano|miniatura)\b[^:]{0,40}[:,]/i;
function notaDe(linea) {
  const t = linea.trim();
  let m = t.match(/^\[(.+)\]\.?$/s);
  if (m && !/[[\]]/.test(m[1])) return m[1].trim();
  m = t.match(/^\((.+)\)\.?$/s);
  if (m && !/[()]/.test(m[1])) return m[1].trim();
  if (/^\(\s*\d+(?:[.,]\d+)?\s*(?:[-–]\s*\d+(?:[.,]\d+)?\s*)?(?:s|seg|min)\.?\s*\)/i.test(t)) return t;
  if (PREFIJOS_NOTA.test(t)) return t;
  return null;
}

// Corta un renglón en líneas que caben en `maxW` (sin dibujar).
function envolver(cx, str, o, maxW) {
  const lineas = [];
  let linea = '';
  for (const p of String(str).split(/\s+/).filter(Boolean)) {
    const cand = linea ? `${linea} ${p}` : p;
    if (anchoTexto(cx, cand, o) <= maxW || !linea) linea = cand;
    else { lineas.push(linea); linea = p; }
  }
  if (linea) lineas.push(linea);
  return lineas;
}

// Estilos de cada tipo de renglón (mismo papel de imprenta del lienzo).
const estiloTexto = (sz) => ({ x: MX, size: sz, peso: 300, color: TINTA, esp: 0 });
const ESTILO_ETIQUETA = { x: MX, size: 22, peso: 600, esp: 0.3, mayus: true, color: TINTA };
const ESTILO_CONTINUA = { x: MX, size: 22, peso: 500, esp: 0.3, mayus: true, color: HUMO };
const ESTILO_SUBTITULO = { x: MX, size: 23, peso: 700, esp: 0.12, mayus: true, color: TINTA };
const estiloNota = (sz) => ({ x: MX + SANGRIA_NOTA, size: sz + 4, peso: 500, cursiva: true, esp: 0, color: HUMO });
const ESTILO_SUB = { x: MX, size: 33, cursiva: true, color: HUMO };

// El título de la pieza en uno o dos renglones (nunca cortado a la mitad de
// una palabra; si ni en dos cabe, el segundo termina en "…").
function lineasSub(cx, sub) {
  if (!sub) return [];
  const l = envolver(cx, sub, ESTILO_SUB, CONT_W);
  if (l.length <= 2) return l;
  let dos = l.slice(1).join(' ');
  while (dos.length > 1 && anchoTexto(cx, `${dos}…`, ESTILO_SUB) > CONT_W) dos = dos.slice(0, -1);
  return [l[0], `${dos.trimEnd()}…`];
}

// Las secciones → una lista de renglones con su alto. `seccion` dice a qué
// sección pertenece cada renglón (para el "· continúa" de la hoja nueva).
function renglonesDe(cx, secciones, sz) {
  const lineH = Math.round(sz * 1.6);
  const out = [];
  let par = 0;   // número de párrafo: sus renglones no se dejan sueltos entre hojas
  secciones.forEach((s, i) => {
    if (i > 0) out.push({ k: 'aire', alto: AIRE_SECCION, seccion: s.etiqueta });
    out.push({ k: 'etiqueta', texto: s.etiqueta, raya: i > 0, seccion: s.etiqueta });
    let previo = 'etiqueta';
    for (const crudo of String(s.texto).split('\n')) {
      const linea = crudo.trim();
      if (!linea) {
        if (previo !== 'etiqueta' && previo !== 'hueco') out.push({ k: 'hueco', alto: Math.round(sz * 0.6), seccion: s.etiqueta });
        previo = 'hueco';
        continue;
      }
      const nota = notaDe(linea);
      if (nota) {
        // Acotación: cursiva gris, metida, con raya a la izquierda. Se separa
        // un poco del texto que se dice aunque no haya renglón vacío.
        const o = estiloNota(sz);
        const lh = Math.round(o.size * 1.42);
        const antes = (previo === 'texto' || previo === 'subtitulo') ? 12 : 0;
        const ls = envolver(cx, nota, o, CONT_W - SANGRIA_NOTA);
        par++;
        ls.forEach((l, j) => {
          const extra = j === 0 ? antes : 0;
          out.push({ k: 'nota', texto: l, alto: lh + extra, base: o.size + extra - 4, top: extra, par, seccion: s.etiqueta });
        });
        out[out.length - 1].alto += 10;
        previo = 'nota';
        continue;
      }
      if (esSubtitulo(linea)) {
        // Puede ocupar dos renglones ("BLOQUE 2 · FUERZA Y ESTABILIDAD · 5 min (…)").
        const arriba = previo === 'etiqueta' ? 0 : 20;
        envolver(cx, linea.toUpperCase(), ESTILO_SUBTITULO, CONT_W).forEach((l, j) => {
          const extra = j === 0 ? arriba : 0;
          out.push({ k: 'subtitulo', texto: l, alto: extra + 34, base: extra + 24, seccion: s.etiqueta });
        });
        out[out.length - 1].alto += 8;
        previo = 'subtitulo';
        continue;
      }
      par++;
      envolver(cx, linea, estiloTexto(sz), CONT_W).forEach((l) => {
        out.push({ k: 'texto', texto: l, alto: lineH, base: sz, par, seccion: s.etiqueta });
      });
      previo = 'texto';
    }
  });
  return out;
}

// Alto de una etiqueta según dónde caiga: con filete arriba solo si NO abre
// la hoja (arriba de la hoja ya está el filete del título).
const altoEtiqueta = (r, abreHoja) => (r.raya && !abreHoja ? RAYA_ARRIBA + ALTO_ETIQUETA : ALTO_ETIQUETA);

// Acomoda los renglones en hojas. Una etiqueta o un subtítulo nunca se queda
// solo al pie de una hoja: se va con su primer renglón. Y un párrafo nunca
// deja UN renglón suelto al pie ni UNO solo arriba de la hoja siguiente
// (25-nov: "ver cómo avanzas." abría sola la hoja 4 de MELISA).
function acomodar(renglones, yTop1, yTopN) {
  const paginas = [];
  let pag = []; let y = yTop1;
  const alto = (r) => (r.k === 'etiqueta' ? altoEtiqueta(r, !pag.length) : r.alto);
  const colocar = (r) => {
    const a = alto(r);
    pag.push({ ...r, y, conRaya: r.k === 'etiqueta' && r.raya && pag.length > 0 });
    y += a;
  };
  renglones.forEach((r, i) => {
    if ((r.k === 'aire' || r.k === 'hueco') && !pag.length) return;
    const sigue = renglones[i + 1];
    const junto = (r.k === 'etiqueta' || r.k === 'subtitulo') && sigue ? sigue.alto : 0;
    if (pag.length && y + alto(r) + junto > Y_LIMITE) {
      // ¿Qué se muda a la hoja nueva junto con este renglón?
      let mover = [];
      if (r.par != null) {
        let enPag = 0;
        for (let j = pag.length - 1; j >= 0 && pag[j].par === r.par; j--) enPag++;
        let restan = 0;
        for (let j = i; j < renglones.length && renglones[j].par === r.par; j++) restan++;
        // Ni un renglón solo al pie ni uno solo arriba: si el párrafo es corto
        // (3 renglones o menos) se muda completo.
        if (enPag === 1 || enPag + restan <= 3) mover = pag.splice(-enPag);
        else if (restan === 1) mover = pag.splice(-1);
      }
      // Lo que quedó colgando al pie (etiqueta o subtítulo) se va con su texto.
      while (pag.length && ['etiqueta', 'subtitulo', 'aire', 'hueco'].includes(pag[pag.length - 1].k)) {
        const ult = pag.pop();
        if (ult.k === 'etiqueta' || ult.k === 'subtitulo') mover.unshift(ult);
      }
      if (pag.length) paginas.push(pag);
      pag = []; y = yTopN;
      if (!mover.length && (r.k === 'aire' || r.k === 'hueco')) return;
      const primero = mover[0] || r;
      if (primero.k !== 'etiqueta') { pag.push({ k: 'etiqueta', texto: `${primero.seccion} · continúa`, continua: true, y, conRaya: false }); y += ALTO_ETIQUETA; }
      mover.forEach((m) => colocar(m.k === 'etiqueta' ? { ...m, raya: m.raya && pag.length > 0 } : m));
      if (r.k === 'aire' || r.k === 'hueco') return;
    }
    colocar(r);
  });
  if (pag.length) paginas.push(pag);
  return paginas;
}

// Dónde arranca el primer bloque de texto según el título, el TAG y la inspo.
function yTopDe(cx, { sub, tag, inspo }) {
  const dy = Math.max(0, lineasSub(cx, sub).length - 1) * SUB_LH;
  let yTop = Y_TOP_BASE + dy;
  if (tag) {
    const p = pastilla(cx, MX, 340 + dy, tag);
    yTop = 340 + dy + p.h + 54;
  }
  if (inspo) yTop += ALTO_INSPO;
  return yTop;
}

function planDe(opts) {
  const conTexto = (opts.secciones || []).filter((s) => s.texto);
  if (!conTexto.length) return { size: 32, paginas: [[]] };
  const { cx } = nuevaPagina();   // lienzo de medición, se descarta
  const yTop1 = yTopDe(cx, opts);
  const yTopN = yTopDe(cx, { sub: opts.sub, tag: opts.tag, inspo: null });
  // Una sola hoja si cabe a 32, 30 o 28 px (mejor letra un poquito más chica
  // que una hoja nueva con dos renglones del cierre); si no, corre a 30 px.
  for (const size of [32, 30, 28]) {
    const paginas = acomodar(renglonesDe(cx, conTexto, size), yTop1, yTopN);
    if (paginas.length === 1) return { size, paginas };
  }
  return { size: 30, paginas: acomodar(renglonesDe(cx, conTexto, 30), yTop1, yTopN) };
}
export function contarPaginasGuion(opts) { return planDe(opts).paginas.length; }

// Dibuja UNA hoja con los renglones que le tocan (ya acomodados).
function dibujarPaginaGuion({ marca, handle, mesLabel, titulo, etiqueta, sub, fecha, renglones, inspo, tag, pendiente, folio, total, size, sigue }) {
  const { cv, cx } = nuevaPagina();
  cab(cx, handle, marca);

  // Título: "VIDEO 1" + tipo a la derecha + el título real en 1 o 2 renglones.
  const subs = lineasSub(cx, sub);
  const dy = Math.max(0, subs.length - 1) * SUB_LH;
  texto(cx, titulo, { x: MX, y: 214, size: 46, peso: 300, esp: 0.16, mayus: true });
  texto(cx, etiqueta || 'guion', { x: W - MX, y: 212, size: 42, cursiva: true, color: 'rgba(23,23,27,.8)', alinear: 'right' });
  subs.forEach((l, i) => texto(cx, l, { ...ESTILO_SUB, y: 272 + i * SUB_LH }));
  regla(cx, W / 2, CONT_W, (subs.length ? 302 : 258) + dy);

  const links = [];
  let yTop = Y_TOP_BASE + dy;
  // TAG de la pieza (p.ej. TESTIMONIO): pastilla sólida bajo el filete.
  if (tag) {
    const p = pastilla(cx, MX, 340 + dy, tag);
    yTop = 340 + dy + p.h + 54;
  }
  // La fecha va a la derecha del primer renglón útil, discreta.
  if (fecha) texto(cx, fecha, { x: W - MX, y: (tag || inspo ? 372 : 360) + dy, size: 21, peso: 500, esp: 0.26, color: HUMO, alinear: 'right' });

  if (inspo) {
    const y0 = yTop + 12;
    texto(cx, 'PRIMERO · VE LA INSPIRACIÓN', { x: MX, y: y0, size: 21, peso: 500, esp: 0.3, color: HUMO });
    const b = botonCanvas(cx, y0 + 32, 'Ver la inspiración', true);
    texto(cx, 'Toca el botón: es el video de referencia de esta pieza.', { ...NOTA, size: 24, x: W / 2, y: y0 + 32 + 132 + 46 });
    links.push({ x: b.x, y: b.y - 14, w: b.w, h: b.h + 28, url: inspo });
    regla(cx, W / 2, CONT_W, y0 + 32 + 132 + 96);
    const lee = (etiqueta === 'carrusel' || etiqueta === 'post') ? 'DESPUÉS · LEE LOS TEXTOS' : 'DESPUÉS · LEE EL GUION';
    texto(cx, lee, { x: MX, y: y0 + 32 + 132 + 158, size: 21, peso: 500, esp: 0.3, color: HUMO });
  }

  if (renglones && renglones.length) {
    const sz = size || 30;
    for (const r of renglones) {
      if (r.k === 'etiqueta') {
        if (r.conRaya) regla(cx, W / 2, CONT_W, r.y);
        const yb = r.y + (r.conRaya ? RAYA_ARRIBA : 0);
        texto(cx, r.texto, { ...(r.continua ? ESTILO_CONTINUA : ESTILO_ETIQUETA), y: yb });
      } else if (r.k === 'subtitulo') texto(cx, r.texto, { ...ESTILO_SUBTITULO, y: r.y + r.base });
      else if (r.k === 'nota') {
        const o = estiloNota(sz);
        // La raya de la acotación: continua de renglón a renglón.
        cx.fillStyle = FILETE;
        cx.fillRect(MX + 2, r.y + (r.top || 0) + 4, 3, Math.round(o.size * 1.42));
        texto(cx, r.texto, { ...o, y: r.y + r.base });
      } else if (r.k === 'texto') texto(cx, r.texto, { ...estiloTexto(sz), y: r.y + r.base });
    }
    if (sigue) texto(cx, 'Sigue en la siguiente página →', { x: W - MX, y: PIE_TOP - 6, size: 21, peso: 500, esp: 0.26, color: HUMO, alinear: 'right' });
  } else if (pendiente) {
    // TESTIMONIO sin material: el guion va EN BLANCO a propósito; lo que
    // falta es el VIDEO, y lo manda el cliente. La página lo pide claro.
    const yVacio = Math.max(yTop + 200, 780);
    texto(cx, 'Pendiente de enviar', { x: W / 2, y: yVacio, size: 64, cursiva: true, alinear: 'center' });
    parrafo(cx, pendiente, { x: W / 2, y: yVacio + 86, size: 27, peso: 300, color: 'rgba(23,23,27,.72)', alinear: 'center' }, CONT_W - 60, 46);
  } else {
    const yVacio = inspo ? yTop + ALTO_INSPO + 260 : 760;
    texto(cx, 'Guion en preparación', { x: W / 2, y: yVacio, size: 64, cursiva: true, alinear: 'center' });
    texto(cx, 'Te lo compartimos en cuanto esté escrito.', { ...NOTA, x: W / 2, y: yVacio + 80 });
  }

  pieDePagina(cx, mesLabel, folio, total);
  return { dataUrl: exportar(cv), links };
}

// Una pieza → una o varias hojas (continuaciones sin repetir el botón de
// inspiración). `folio` es el de la primera.
function paginasGuion(opts) {
  const { size, paginas } = planDe(opts);
  return paginas.map((renglones, i) => dibujarPaginaGuion({
    ...opts,
    renglones,
    size,
    inspo: i === 0 ? opts.inspo : null,
    sigue: i < paginas.length - 1,
    folio: opts.folio + i,
  }));
}

// ── ÍNDICE: una fila por pieza, tocable, con su fecha y su página ───────────
const IDX_Y0 = 392;
const IDX_FILA = 128;
const IDX_GRUPO = 74;
const IDX_LH = 40;
const ESTILO_IDX_SUB = { x: MX, size: 31, cursiva: true, color: 'rgba(23,23,27,.82)' };
// El título de la pieza en el índice: hasta dos renglones (el segundo con "…"
// si de plano no cabe).
function lineasIndice(cx, sub) {
  if (!sub) return [];
  const l = envolver(cx, sub, ESTILO_IDX_SUB, CONT_W);
  if (l.length <= 2) return l;
  let dos = l.slice(1).join(' ');
  while (dos.length > 1 && anchoTexto(cx, `${dos}…`, ESTILO_IDX_SUB) > CONT_W) dos = dos.slice(0, -1);
  return [l[0], `${dos.trimEnd()}…`];
}
function filasIndice(items) {
  const { cx } = nuevaPagina();   // lienzo de medición, se descarta
  const filas = [];
  const familias = new Set(items.map((it) => it.familia));
  let ultima = null;
  items.forEach((it) => {
    if (familias.size > 1 && it.familia !== ultima) filas.push({ k: 'grupo', texto: it.grupo, alto: IDX_GRUPO });
    ultima = it.familia;
    const lineas = lineasIndice(cx, it.sub);
    filas.push({ k: 'pieza', it, lineas, alto: IDX_FILA + Math.max(0, lineas.length - 1) * IDX_LH });
  });
  // Repartir en hojas (un encabezado de grupo nunca queda solo al pie).
  const hojas = [[]];
  let y = IDX_Y0;
  filas.forEach((f, i) => {
    const sig = filas[i + 1];
    const junto = f.k === 'grupo' && sig ? sig.alto : 0;
    if (hojas[hojas.length - 1].length && y + f.alto + junto > Y_LIMITE) { hojas.push([]); y = IDX_Y0; }
    hojas[hojas.length - 1].push({ ...f, y });
    y += f.alto;
  });
  return hojas;
}
function paginaIndice({ marca, handle, mesLabel, filas, folio, total, continua }) {
  const { cv, cx } = nuevaPagina();
  cab(cx, handle, marca);
  tituloSeccion(cx, 'Índice', continua ? 'continúa' : 'del mes', 'Toca una pieza para ir directo a su página.');
  const links = [];
  filas.forEach((f) => {
    if (f.k === 'grupo') {
      texto(cx, f.texto, { x: MX, y: f.y + 34, size: 21, peso: 500, esp: 0.3, mayus: true, color: HUMO });
      return;
    }
    const { it } = f;
    texto(cx, it.titulo, { x: MX, y: f.y + 30, size: 22, peso: 600, esp: 0.26, mayus: true, color: TINTA });
    const der = [fechaCorta(it.publish_date), `PÁG. ${it.folio}`].filter(Boolean).join('   ·   ');
    texto(cx, der, { x: W - MX, y: f.y + 30, size: 21, peso: 500, esp: 0.22, color: HUMO, alinear: 'right' });
    (f.lineas || []).forEach((l, j) => texto(cx, l, { ...ESTILO_IDX_SUB, y: f.y + 76 + j * IDX_LH }));
    regla(cx, W / 2, CONT_W, f.y + f.alto - 22);
    links.push({ x: MX - 10, y: f.y - 4, w: CONT_W + 20, h: f.alto - 14, pagina: it.folio - 1 });
  });
  pieDePagina(cx, mesLabel, folio, total);
  return { dataUrl: exportar(cv), links };
}

/**
 * Genera y descarga el PDF de contenido del mes (videos con guion + inspo).
 * @param {{month:string, piezas:Array, marca:string, handle:string, onPaso?:Function}} opts
 */
export async function generarPdfContenido({ month, piezas, marca, handle, clientId, onPaso }) {
  const paso = (msg) => { try { onPaso && onPaso(msg); } catch { /* noop */ } };
  await cargarFuentes();
  const mesLabel = labelDeMes(month);

  // ORDEN: primero todos los VIDEOS, luego los CARRUSELES, luego los POSTS y
  // al FINAL los TESTIMONIOS (reglas de Vianey 2026-08-07: nada de intercalar
  // por fecha); dentro de cada familia sí manda la fecha de publicación.
  // Las piezas OCULTAS al cliente (client_visible = 0: copias solo para
  // YouTube o TikTok, piezas internas) no van: este PDF es para el cliente.
  const tipo = (p) => String(p.content_type || '').toLowerCase();
  const oculta = (p) => p.client_visible === 0 || p.client_visible === '0' || p.client_visible === false;
  const esVideo = (p) => TIPOS_VIDEO.includes(tipo(p));
  const esCarrusel = (p) => tipo(p) === 'carrusel';
  const esPost = (p) => TIPOS_POST.includes(tipo(p));
  const esTestimonio = (p) => TIPOS_TESTIMONIO.includes(tipo(p));
  const familiaDe = (p) => (esTestimonio(p) ? 3 : (esPost(p) ? 2 : (esCarrusel(p) ? 1 : 0)));
  const plan = (piezas || [])
    .filter((p) => !oculta(p))
    .filter((p) => esVideo(p) || esCarrusel(p) || esPost(p) || esTestimonio(p))
    .sort((a, b) => (familiaDe(a) - familiaDe(b))
      || String(a.publish_date || '9999').localeCompare(String(b.publish_date || '9999')));
  if (!plan.length) {
    // 2-dic-2026: en la Hoja del mes, un mes con piezas pero todas ocultas
    // (p. ej. pautas internas) decía "no tiene contenido" y confundía.
    const todasOcultas = (piezas || []).some(oculta);
    throw new Error(todasOcultas
      ? T('Las piezas de este mes están ocultas al cliente y el PDF solo lleva lo que él ve.', 'This month pieces are hidden from the client and the PDF only includes what they see.')
      : T('Este mes no tiene contenido planeado.', 'This month has no planned content.'));
  }
  const nVideos = plan.filter(esVideo).length;
  const nCarruseles = plan.filter(esCarrusel).length;
  const nPosts = plan.filter(esPost).length;
  const nTestimonios = plan.filter(esTestimonio).length;

  // 1) Qué lleva cada página (sin folio todavía).
  let iVideo = 0; let iCarrusel = 0; let iPost = 0; let iTestimonio = 0;
  const base = (p) => ({ marca, handle, mesLabel, sub: String(p.title || '').trim(), fecha: fechaBonita(p.publish_date), publish_date: p.publish_date, inspo: String(p.inspo_url || '').trim() || null });
  const ghc = (p) => ([
    { etiqueta: 'Gancho', texto: String(p.hook || '').trim() },
    { etiqueta: 'Desarrollo', texto: String(p.body || '').trim() },
    { etiqueta: 'Cierre', texto: String(p.cta || '').trim() },
  ]);
  const items = plan.map((p) => {
    if (esTestimonio(p)) {
      // TESTIMONIO: el material lo comparte el cliente. TAG visible, guion
      // vacío a propósito y el pedido explícito de enviarlo a IVAE.
      return { ...base(p), familia: 3, grupo: 'Testimonios', titulo: `Testimonio ${++iTestimonio}`, etiqueta: 'testimonio', tag: 'Testimonio', secciones: ghc(p),
        pendiente: 'Compártenos el video del testimonio por WhatsApp y nosotros lo editamos, le ponemos subtítulos y lo publicamos.' };
    }
    if (esCarrusel(p)) {
      // Los textos del carrusel van POR SLIDE (slidesFromPost: hook,
      // intermedios del body, cta): el mismo desglose del editor.
      const slides = slidesFromPost(p).map((s) => String(s || '').trim());
      const secciones = slides.map((s, i) => ({
        etiqueta: i === 0 ? 'Slide 1 · portada' : (i === slides.length - 1 ? `Slide ${slides.length} · cierre` : `Slide ${i + 1}`),
        texto: s,
      }));
      return { ...base(p), familia: 1, grupo: 'Carruseles', titulo: `Carrusel ${++iCarrusel}`, etiqueta: 'carrusel', secciones };
    }
    if (esPost(p)) {
      // POST de imagen: gancho, la imagen con sus textos (van en body) y cierre.
      return { ...base(p), familia: 2, grupo: 'Posts', titulo: `Post ${++iPost}`, etiqueta: 'post', secciones: [
        { etiqueta: 'Gancho', texto: String(p.hook || '').trim() },
        { etiqueta: 'Imagen y textos', texto: String(p.body || '').trim() },
        { etiqueta: 'Cierre', texto: String(p.cta || '').trim() },
      ] };
    }
    return { ...base(p), familia: 0, grupo: 'Videos', titulo: `Video ${++iVideo}`, etiqueta: 'guion', secciones: ghc(p) };
  });

  // 2) Cuántas páginas ocupa cada pieza y cuántas el índice → folios y total.
  const cuentas = items.map((it) => contarPaginasGuion(it));
  const hojasIndice = filasIndice(items);
  let siguiente = 2 + hojasIndice.length;
  items.forEach((it, i) => { it.folio = siguiente; siguiente += cuentas[i]; });
  const total = siguiente;   // + el cierre (es la última: folio = total)

  const paginas = [];
  paso(T('Armando la portada…', 'Building the cover…'));
  const resumen = [
    nVideos ? `${nVideos} ${nVideos === 1 ? 'VIDEO' : 'VIDEOS'}` : null,
    nCarruseles ? `${nCarruseles} ${nCarruseles === 1 ? 'CARRUSEL' : 'CARRUSELES'}` : null,
    nPosts ? `${nPosts} ${nPosts === 1 ? 'POST' : 'POSTS'}` : null,
    nTestimonios ? `${nTestimonios} ${nTestimonios === 1 ? 'TESTIMONIO' : 'TESTIMONIOS'}` : null,
  ].filter(Boolean).join('   ·   ');
  paginas.push(paginaPortadaBase({
    marca, handle, mesLabel, total, resumen,
    tituloCursiva: 'Contenido',
    lineas: ['El plan de tu contenido de este mes:', 'guiones e inspiración, antes de producir.'],
  }));

  // 3) Índice tocable.
  hojasIndice.forEach((filas, i) => paginas.push(paginaIndice({ marca, handle, mesLabel, filas, folio: 2 + i, total, continua: i > 0 })));

  // 4) Una o varias hojas por pieza.
  items.forEach((it, i) => {
    paso(T(`Pieza ${i + 1} de ${items.length}…`, `Piece ${i + 1} of ${items.length}…`));
    paginas.push(...paginasGuion({ ...it, total }));
  });

  paso(T('Cerrando el documento…', 'Closing the document…'));
  // Los testimonios que siguen sin material se recuerdan en el cierre: es lo
  // ÚNICO que el documento le pide al cliente.
  const faltan = plan.filter((p) => esTestimonio(p) && !String(p.hook || p.body || p.cta || '').trim()).length;
  paginas.push(paginaCierreAprobado({
    marca, handle, mesLabel, folio: total, total,
    lineas: faltan
      ? ['Ya viste el plan del mes.', '¿Grabamos así?', '',
        `Pendiente: envíanos ${faltan === 1 ? 'un testimonio' : `${faltan} testimonios`} en video.`]
      : ['Ya viste el plan del mes.', '¿Grabamos así?'],
  }));

  try { window.__pdfPaginas = paginas.map((p) => p.dataUrl); } catch { /* noop */ }

  const nombre = `${marca.replace(/\s+/g, '-')}_Contenido_${mesLabel.replace(/\s+/g, '-')}.pdf`;
  const blob = armarYDescargar(paginas, nombre);
  // 6-nov-2026: el MISMO PDF se guarda en el servidor para que el asistente de Israel lo pueda
  // mandar por WhatsApp ("pásame el PDF de contenido de Regeneris"), igual que el de Entregables.
  // Best-effort: la descarga ya ocurrió; si guardar falla, el PDF no se pierde.
  let guardado = false;
  if (clientId) {
    try {
      paso(T('Guardando el PDF para el asistente…', 'Saving the PDF for the assistant…'));
      const r = await fetch(`/api/marketing/contenido/pdf?client_id=${encodeURIComponent(clientId)}&month=${encodeURIComponent(month)}`, {
        method: 'PUT', credentials: 'include', headers: { 'Content-Type': 'application/pdf' }, body: blob,
      });
      guardado = r.ok;
    } catch { guardado = false; }
  }
  return { paginas: paginas.length, nombre, bytes: blob.size, guardado };
}
