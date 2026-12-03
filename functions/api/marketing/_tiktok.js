// ============================================================================
// IVAE Marketing — TIKTOK (Login Kit + Content Posting API).
//
// Investigación 2026-08-17 (docs oficiales developers.tiktok.com):
//   · OAuth: tiktok.com/v2/auth/authorize (client_key, scopes por COMAS) →
//     code → open.tiktokapis.com/v2/oauth/token → access 24h + refresh 365d
//     CON ROTACIÓN (el refresh devuelto puede ser NUEVO: persistirlo siempre).
//   · Video: FILE_UPLOAD en un solo chunk (≤64MB) — así NO hace falta la
//     verificación de dominio. Carrusel de fotos: content/init SOLO acepta
//     PULL_FROM_URL → exige el dominio verificado (TXT en el DNS, checklist).
//   · creator_info/query es OBLIGATORIO antes de cada post: devuelve las
//     opciones de privacidad reales. App SIN auditar → todo sale SELF_ONLY.
//   · MODO AUTOMÁTICO: si la cuenta ofrece PUBLIC_TO_EVERYONE (app auditada)
//     → Direct Post público; si no → INBOX (borrador al buzón de TikTok, el
//     dueño lo publica con un tap; ventana de 24h). Se auto-mejora al pasar
//     la auditoría, sin tocar código.
//
// Env: TT_CLIENT_KEY, TT_CLIENT_SECRET. Sin ellos, aviso amable.
//
// MODO SANDBOX (2026-09-13): para grabar el video que TikTok exige en la
// revisión hay que demostrar la integración en el SANDBOX del portal, que
// tiene SU PROPIO par de llaves. En vez de pisar las de producción (que son
// irrecuperables si se pierden) el modo se enciende con el interruptor
// mkt_kv 'tt_modo_sandbox' = '1' y usa TT_SANDBOX_KEY / TT_SANDBOX_SECRET.
// ⚠️ Los tokens que una marca obtiene en sandbox NO sirven en producción: al
// apagar el modo hay que desconectar y reconectar la marca que se usó.
// ============================================================================

import { paginaConexion } from './_pagina-conexion.js';

const TT_AUTH = 'https://www.tiktok.com/v2/auth/authorize/';
const TT_API = 'https://open.tiktokapis.com/v2';
const TT_SCOPE = 'user.info.basic,video.publish,video.upload';

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
}
function html(body, status = 200) {
  return paginaConexion(body, status, { titulo: 'TikTok · IVAE Marketing' });
}
// Las llaves vigentes: sandbox mientras el interruptor esté encendido.
async function ttCreds(env) {
  let sandbox = false;
  try {
    const row = await env.DB.prepare("SELECT value FROM mkt_kv WHERE key = 'tt_modo_sandbox'").first();
    sandbox = !!(row && row.value === '1') && !!env.TT_SANDBOX_KEY && !!env.TT_SANDBOX_SECRET;
  } catch { sandbox = false; }
  return sandbox
    ? { key: env.TT_SANDBOX_KEY, secret: env.TT_SANDBOX_SECRET, sandbox: true }
    : { key: env.TT_CLIENT_KEY, secret: env.TT_CLIENT_SECRET, sandbox: false };
}

function rnd() {
  return [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
}
async function kvSet(env, k, v) {
  await env.DB.prepare('INSERT OR REPLACE INTO mkt_kv (key, value) VALUES (?, ?)').bind(k, v).run();
}
async function kvTake(env, k) {
  const row = await env.DB.prepare('SELECT value FROM mkt_kv WHERE key = ?').bind(k).first();
  if (row) await env.DB.prepare('DELETE FROM mkt_kv WHERE key = ?').bind(k).run();
  return row ? row.value : null;
}
const ttRedirectUri = (request) => new URL('/api/marketing/tt/callback', request.url).toString();
function esc(s) { return String(s == null ? '' : s).replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c])); }

// GET /tt/login?client_id=… (staff) → OAuth de TikTok.
export async function handleTtLogin(request, env, session, url) {
  // Vianey 17-nov-2026: "añade la sección de conexiones para que cada cliente le pueda conectar su cuenta". Cualquier cliente conecta SU marca (se fuerza su client_id); desconectar sigue siendo del equipo.
  if (session.role === 'client' && !session.client_id) return json({ error: 'Forbidden' }, 403);
  const cred = await ttCreds(env);
  if (!cred.key || !cred.secret) {
    return json({ error: 'Falta configurar la app de TikTok (TT_CLIENT_KEY y TT_CLIENT_SECRET en Cloudflare Pages) — checklist paso 7.' }, 503);
  }
  const clientId = session.role === 'client' ? (session.client_id || '') : (url.searchParams.get('client_id') || '');
  const client = await env.DB.prepare('SELECT id FROM mkt_clients WHERE id = ?').bind(clientId).first();
  if (!client) return json({ error: 'Cliente no encontrado' }, 404);
  const nonce = rnd();
  await kvSet(env, `tt_state_${nonce}`, JSON.stringify({ c: clientId, t: Date.now() }));
  const p = new URLSearchParams({
    client_key: cred.key,
    scope: TT_SCOPE,
    response_type: 'code',
    redirect_uri: ttRedirectUri(request),
    state: nonce,
    // Que la pantalla de permisos se vea SIEMPRE, aunque la cuenta ya haya
    // autorizado antes: la persona tiene que ver a qué le está dando acceso
    // (y la revisión de TikTok quiere ver esa pantalla en el video).
    disable_auto_auth: '1',
  });
  return Response.redirect(`${TT_AUTH}?${p}`, 302);
}

// GET /tt/callback — code → tokens (access 24h + refresh 365d) → guardar.
export async function handleTtCallback(request, env, url) {
  const back = '/marketing/app#/conexiones';
  const code = url.searchParams.get('code');
  const state = url.searchParams.get('state') || '';
  const raw = await kvTake(env, `tt_state_${state}`);
  if (!code || !raw) return html(`<h1>Link inválido o caducado</h1><p>Vuelve a la app e intenta "Conectar TikTok" de nuevo.</p><a href="${back}">Volver a la app</a>`, 400);
  let st;
  try { st = JSON.parse(raw); } catch { return html('<h1>Estado corrupto</h1>', 400); }
  if (Date.now() - st.t > 10 * 60 * 1000) return html(`<h1>El intento caducó</h1><a href="${back}">Volver</a>`, 400);
  try {
    const cred = await ttCreds(env);
    const t = await (await fetch(`${TT_API}/oauth/token/`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_key: cred.key, client_secret: cred.secret,
        code, grant_type: 'authorization_code', redirect_uri: ttRedirectUri(request),
      }),
    })).json();
    if (!t.access_token || !t.open_id) throw new Error(t.error_description || t.error || 'sin token');
    let username = '';
    try {
      const me = await (await fetch(`${TT_API}/user/info/?fields=open_id,display_name`, {
        headers: { Authorization: `Bearer ${t.access_token}` },
      })).json();
      username = (me.data && me.data.user && me.data.user.display_name) || '';
    } catch { /* opcional */ }
    await env.DB.prepare(
      `UPDATE mkt_clients SET tt_open_id = ?, tt_username = ?, tt_access_token = ?, tt_refresh_token = ?,
       tt_access_expires_at = datetime('now', '+' || ? || ' seconds'),
       tt_refresh_expires_at = datetime('now', '+' || ? || ' seconds'), updated_at = datetime('now') WHERE id = ?`
    ).bind(t.open_id, username, t.access_token, t.refresh_token || null,
      Number(t.expires_in) || 86400, Number(t.refresh_expires_in) || 31536000, st.c).run();
    return html(`<h1>✅ TikTok conectado</h1><p>La marca quedó ligada a <b>${esc(username || t.open_id)}</b>. Las piezas con "también en TikTok" se publicarán ahí (o llegarán a su buzón de TikTok para publicar con un tap, mientras la app pasa la auditoría).</p><a href="${back}">Volver a la app</a>`);
  } catch (e) {
    return html(`<h1>No se pudo conectar</h1><p>${esc((e && e.message) || 'Error desconocido')}</p><a href="${back}">Volver a la app</a>`, 500);
  }
}

// Token vigente para la marca: refresca si caduca en <10 min y PERSISTE la
// rotación del refresh token (regla dura de TikTok).
export async function tokenTikTokVigente(env, clientId) {
  const c = await env.DB.prepare(
    'SELECT tt_open_id, tt_access_token, tt_refresh_token, tt_access_expires_at FROM mkt_clients WHERE id = ?'
  ).bind(clientId).first();
  if (!c || !c.tt_access_token) throw new Error('La marca no tiene TikTok conectado (ficha del cliente → Conectar TikTok).');
  const vence = c.tt_access_expires_at ? Date.parse(c.tt_access_expires_at.replace(' ', 'T') + 'Z') : 0;
  if (vence && vence - Date.now() > 10 * 60 * 1000) return c.tt_access_token;
  if (!c.tt_refresh_token) throw new Error('El token de TikTok caducó y no hay refresh — reconecta la marca desde su ficha.');
  const cred = await ttCreds(env);
  const t = await (await fetch(`${TT_API}/oauth/token/`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_key: cred.key, client_secret: cred.secret,
      grant_type: 'refresh_token', refresh_token: c.tt_refresh_token,
    }),
  })).json();
  if (!t.access_token) throw new Error('TikTok no renovó el token — reconecta la marca desde su ficha. (' + (t.error_description || t.error || '') + ')');
  await env.DB.prepare(
    `UPDATE mkt_clients SET tt_access_token = ?, tt_refresh_token = ?,
     tt_access_expires_at = datetime('now', '+' || ? || ' seconds'), updated_at = datetime('now') WHERE id = ?`
  ).bind(t.access_token, t.refresh_token || c.tt_refresh_token, Number(t.expires_in) || 86400, clientId).run();
  return t.access_token;
}

// GET /tt/creator?client_id=… (staff) → los datos REALES de la cuenta para
// pintar la pantalla de publicación como TikTok exige (nickname visible,
// opciones de privacidad reales, interacciones deshabilitadas, duración máx).
export async function handleTtCreator(env, session, url) {
  if (session.role === 'client') return json({ error: 'Forbidden' }, 403);
  const clientId = url.searchParams.get('client_id') || '';
  try {
    const tok = await tokenTikTokVigente(env, clientId);
    const ci = await ttJson(`${TT_API}/post/publish/creator_info/query/`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json; charset=UTF-8' },
      body: '{}',
    });
    const d = ci.data || {};
    const auditRow = await env.DB.prepare("SELECT value FROM mkt_kv WHERE key = 'tt_app_auditada'").first();
    return json({
      conectado: true,
      auditada: !!(auditRow && auditRow.value === '1'),
      nickname: d.creator_nickname || '',
      username: d.creator_username || '',
      avatar: d.creator_avatar_url || '',
      privacy_level_options: d.privacy_level_options || [],
      comment_disabled: !!d.comment_disabled,
      duet_disabled: !!d.duet_disabled,
      stitch_disabled: !!d.stitch_disabled,
      max_video_post_duration_sec: d.max_video_post_duration_sec || null,
    });
  } catch (e) {
    return json({ conectado: false, error: (e && e.message) || 'Error' });
  }
}

async function ttJson(url, init) {
  const res = await fetch(url, init);
  const data = await res.json().catch(() => ({}));
  const err = data.error && data.error.code && data.error.code !== 'ok' ? data.error : null;
  if (!res.ok || err) {
    let msg = (err && (err.message || err.code)) || `HTTP ${res.status}`;
    if (/url_ownership_unverified/.test(msg)) msg = 'TikTok exige verificar el dominio ivaestudios.com en su portal (TXT en el DNS) para carruseles — checklist paso 7.';
    // Código real: unaudited_client_can_only_post_to_private_accounts. Mientras
    // TikTok no apruebe la app, el Direct Post solo entra en cuentas PRIVADAS.
    if (/integration guidelines|unaudited_client|private accounts/i.test(msg)) {
      const e2 = new Error('TikTok solo deja publicar DIRECTO a apps sin aprobar si la cuenta de TikTok está en PRIVADO (Ajustes → Privacidad → Cuenta privada). Mientras tanto el video va al BUZÓN de la cuenta.');
      e2.cuentaPublica = true; throw e2;
    }
    if (/spam_risk_too_many_posts|too_many_pending_share/.test(msg)) msg = 'TikTok frenó por límite de publicaciones del día en esta cuenta — reintentar mañana. (' + msg + ')';
    throw new Error(msg);
  }
  return data;
}

// TikTok no respeta saltos de línea en el caption — se aplanan.
function captionTikTok(post, max = 2200) {
  const cap = String(post.caption || '').trim().replace(/\s*\n+\s*/g, ' · ');
  const tags = String(post.hashtags || '').trim();
  return (tags && !cap.includes(tags.split(/\s+/)[0]) ? `${cap} ${tags}` : cap).slice(0, max);
}

// El título de un carrusel de fotos SE VE en TikTok (en negritas, arriba del
// texto). El de la pieza es el nombre interno del calendario ("Carrusel · …",
// "Reel 3 · …", "… (USA)"): se publica sin esas etiquetas (2-dic-2026,
// REGENERIS). Tope de TikTok: 90; si no cabe, se corta en una palabra.
export function tituloTikTok(post) {
  const limpio = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  let t = limpio(post.title)
    .replace(/^(carrusel|carousel|reel|post|pauta|trend|historia|story|video|linkedin)(\s+seo)?(\s*\d+)?\s*[·:|—–-]\s*/i, '')
    .replace(/\s*\((usa|eeuu|ee\.?\s?uu\.?|en|es)\)$/i, '')
    .trim();
  if (!t) t = limpio(post.hook);
  if (t.length <= 90) return t;
  const corte = t.slice(0, 89);
  const espacio = corte.lastIndexOf(' ');
  return `${(espacio > 40 ? corte.slice(0, espacio) : corte).replace(/[\s,.;:·–-]+$/, '')}…`;
}

/**
 * Publica UNA pieza en el TikTok de su marca. Modo automático:
 * PUBLIC_TO_EVERYONE disponible → Direct Post público; si no → INBOX
 * (borrador al buzón). Video via FILE_UPLOAD (1 chunk); carrusel via
 * PULL_FROM_URL (exige dominio verificado). Devuelve { ttPostId, modo }.
 */
// POST /tt/disconnect { client_id } (staff) — desconectar la marca de TikTok.
// Vive AQUÍ, en la app (30-sep-2026, Vianey: "debería haber un botón de
// desconectar"): la revisión de TikTok también pide que el permiso se pueda
// retirar desde la propia app. Se REVOCA el token en TikTok y luego se limpia
// la fila; si la revocación falla, la limpieza local sigue pasando igual.
export async function handleTtDisconnect(request, env, session) {
  if (session.role === 'client') return json({ error: 'Forbidden' }, 403);
  let b; try { b = await request.json(); } catch { return json({ error: 'Invalid JSON body' }, 400); }
  const clientId = String(b.client_id || '');
  if (!clientId) return json({ error: 'Falta client_id' }, 400);
  const c = await env.DB.prepare('SELECT tt_access_token, tt_refresh_token FROM mkt_clients WHERE id = ?').bind(clientId).first();
  if (!c) return json({ error: 'Cliente no encontrado' }, 404);
  let revocado = false;
  const token = c.tt_access_token || c.tt_refresh_token;
  if (token) {
    try {
      const creds = await ttCreds(env);
      const r = await fetch(`${TT_API}/oauth/revoke/`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ client_key: creds.key || '', client_secret: creds.secret || '', token }),
      });
      revocado = r.ok;
    } catch { /* la limpieza local sigue pasando */ }
  }
  await env.DB.prepare(
    `UPDATE mkt_clients SET tt_open_id = NULL, tt_username = NULL, tt_access_token = NULL, tt_refresh_token = NULL,
     tt_access_expires_at = NULL, tt_refresh_expires_at = NULL, updated_at = datetime('now') WHERE id = ?`
  ).bind(clientId).run();
  return json({ ok: true, revocado });
}

// Duración (s) de un MP4 leyendo su caja 'mvhd' (sin librerías). null si no se encuentra.
export function duracionMp4(buf) {
  const b = new Uint8Array(buf);
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  for (let i = 4; i < b.length - 32; i++) {
    if (b[i] !== 0x6d || b[i + 1] !== 0x76 || b[i + 2] !== 0x68 || b[i + 3] !== 0x64) continue; // 'mvhd'
    const v = b[i + 4];
    if (v === 0) { const ts = dv.getUint32(i + 16); const du = dv.getUint32(i + 20); return ts ? du / ts : null; }
    if (v === 1) { const ts = dv.getUint32(i + 24); const du = Number(dv.getBigUint64(i + 28)); return ts ? du / ts : null; }
    return null;
  }
  return null;
}

export async function publicarEnTikTok(env, { clientId, post, videoUrl, slides, onPublishId = null }) {
  const tok = await tokenTikTokVigente(env, clientId);
  const auth = { Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json; charset=UTF-8' };

  // 1) creator_info: SIEMPRE primero (regla de TikTok) — trae las privacidades reales.
  const ci = await ttJson(`${TT_API}/post/publish/creator_info/query/`, { method: 'POST', headers: auth, body: '{}' });
  const opciones = (ci.data && ci.data.privacy_level_options) || [];
  // TRAMPA REPORTADA (bundle.social): antes de la auditoría, creator_info a
  // veces LISTA PUBLIC_TO_EVERYONE y aun así el post cae SELF_ONLY en
  // silencio. El modo directo solo se enciende cuando la auditoría esté
  // APROBADA DE VERDAD: interruptor mkt_kv 'tt_app_auditada' = '1' (se
  // prende una sola vez, a mano, cuando TikTok apruebe). Mientras: INBOX —
  // el video llega al buzón de la marca y se publica con un tap, sin
  // obligar a nadie a poner su cuenta en privado.
  const auditRow = await env.DB.prepare("SELECT value FROM mkt_kv WHERE key = 'tt_app_auditada'").first();
  const auditada = !!(auditRow && auditRow.value === '1');
  const publico = auditada && opciones.includes('PUBLIC_TO_EVERYONE');

  // Lo que el humano eligió en la pantalla de la app (guidelines de TikTok:
  // la privacidad la elige el usuario y las interacciones nacen apagadas).
  let elec = {};
  try { elec = post.tt_options ? JSON.parse(post.tt_options) : {}; } catch { elec = {}; }
  // Sin elección explícita del humano NO hay Direct Post (regla de TikTok:
  // "no default value"): si falta, la pieza cae al buzón para que la persona
  // decida en la app de TikTok. Jamás inventamos una privacidad.
  let privacidad = opciones.includes(elec.privacy_level) ? elec.privacy_level : null;
  // SIN AUDITORÍA (30-sep-2026): TikTok sí permite Direct Post a clientes no
  // auditados, pero SOLO como SELF_ONLY (privado, lo ve la cuenta). Eso es lo
  // que la revisión quiere ver en el demo: el video EN EL PERFIL, no en el
  // buzón. Vianey hizo el flujo entero y "no se publicó nada" porque caía al
  // buzón. Cuando aprueben (tt_app_auditada = 1) manda la elección humana.
  let privado = false;
  if (!auditada && opciones.includes('SELF_ONLY')) { privacidad = 'SELF_ONLY'; privado = true; }
  // El contenido de marca (patrocinado) NO puede ser privado (regla de TikTok):
  // sin auditoría eso no se puede publicar directo → va al buzón, donde la
  // persona lo declara y lo publica desde la app de TikTok.
  if (elec.brand_content && privacidad === 'SELF_ONLY') { privacidad = null; privado = false; }
  const directo = (publico || privado) && !!privacidad;
  const modoDirecto = privado ? 'privado' : 'directo';

  // CARRUSEL de fotos → content/init (solo PULL_FROM_URL).
  if (slides && slides.length >= 2) {
    const body = {
      media_type: 'PHOTO',
      post_mode: publico ? 'DIRECT_POST' : 'MEDIA_UPLOAD',
      post_info: {
        title: tituloTikTok(post),
        description: captionTikTok(post, 4000),
        // Vianey 8-nov-2026: "un carrusel con sonido". TikTok le pone solo un
        // sonido recomendado a los carruseles de fotos (si no, salen mudos).
        auto_add_music: true,
        ...(directo ? { privacy_level: privacidad } : {}),
        ...(elec.allow_comment === false ? { disable_comment: true } : {}),
        ...(directo && elec.brand_content ? { brand_content_toggle: true } : {}),
        ...(directo && elec.brand_organic ? { brand_organic_toggle: true } : {}),
      },
      source_info: { source: 'PULL_FROM_URL', photo_images: slides.slice(0, 35), photo_cover_index: 0 },
    };
    const r = await ttJson(`${TT_API}/post/publish/content/init/`, { method: 'POST', headers: auth, body: JSON.stringify(body) });
    return { ttPostId: r.data && r.data.publish_id, modo: directo ? modoDirecto : 'buzon' };
  }

  // REEL/VIDEO. Dos caminos (13-nov-2026):
  //   · ≤64MB → FILE_UPLOAD en 1 chunk, como siempre.
  //   · >64MB → PULL_FROM_URL: TikTok baja el video DIRECTO de nuestra URL
  //     firmada. Los 4K de Entregables pesan 100-140MB y el Worker no puede
  //     cargarlos en memoria (tope 128MB); el dominio ivaestudios.com está
  //     verificado en el portal de TikTok (TXT en el DNS, el mismo que ya usa
  //     el carrusel), así que TikTok acepta bajarlo de aquí.
  if (!videoUrl) throw new Error('La pieza no tiene video para TikTok.');
  const UN_CHUNK = 64 * 1024 * 1024;
  const maxSeg = Number(ci.data && ci.data.max_video_post_duration_sec) || 0;
  const revisarDuracion = (durSeg) => {
    // Lecturas absurdas (un 'mvhd' casual dentro de los datos) no cuentan.
    if (!maxSeg || !durSeg || !Number.isFinite(durSeg) || durSeg > 36000) return;
    if (durSeg > maxSeg + 0.5) {
      const f = (x) => `${Math.floor(Math.round(x) / 60)}:${String(Math.round(x) % 60).padStart(2, '0')}`;
      throw new Error(`El video dura ${f(durSeg)} y esta cuenta de TikTok acepta hasta ${f(maxSeg)}. Hay que recortarlo.`);
    }
  };

  const vid = await fetch(videoUrl);
  if (!vid.ok) throw new Error('No se pudo leer el video del almacén (' + vid.status + ').');
  const tam = Number(vid.headers.get('content-length')) || 0;
  const grande = tam > UN_CHUNK;
  let bytes = null;
  let source;
  if (grande) {
    try { await vid.body.cancel(); } catch { /* sin cuerpo pendiente */ }
    if (!/^https:\/\/ivaestudios\.com\//.test(videoUrl)) {
      throw new Error('El video pasa de 64MB y no vive en el almacén de la app: súbelo a Entregables y vincúlalo a la pieza.');
    }
    // Duración: en los videos de cámara o de edición el índice (moov) va al
    // FINAL del archivo; si no está ahí, se busca al principio. Sin dato, sigue.
    for (const rango of ['bytes=-4194304', 'bytes=0-1048575']) {
      try {
        const trozo = await fetch(videoUrl, { headers: { Range: rango } });
        if (trozo.status !== 206) { try { await trozo.body.cancel(); } catch { /* noop */ } continue; }
        const dur = duracionMp4(await trozo.arrayBuffer());
        if (dur) { revisarDuracion(dur); break; }
      } catch (eDur) {
        if (eDur && /Hay que recortarlo/.test(eDur.message || '')) throw eDur;
      }
    }
    source = { source: 'PULL_FROM_URL', video_url: videoUrl };
  } else {
    bytes = await vid.arrayBuffer();
    if (bytes.byteLength > UN_CHUNK) throw new Error('El video pasa de 64MB — comprimirlo para TikTok.');
    revisarDuracion(duracionMp4(bytes));
    source = { source: 'FILE_UPLOAD', video_size: bytes.byteLength, chunk_size: bytes.byteLength, total_chunk_count: 1 };
  }

  let modoFinal = directo ? modoDirecto : 'buzon';
  const initBuzon = () => ttJson(`${TT_API}/post/publish/inbox/video/init/`, {
    method: 'POST', headers: auth,
    body: JSON.stringify({ source_info: source }),
  });
  let init;
  if (directo) {
    try {
      init = await ttJson(`${TT_API}/post/publish/video/init/`, {
        method: 'POST', headers: auth,
        body: JSON.stringify({
          post_info: {
            privacy_level: privacidad,
            title: captionTikTok(post),
            // Privado (sin auditoría): las interacciones van apagadas sí o sí.
            disable_comment: privado ? true : (elec.allow_comment ? false : true),
            disable_duet: privado || (ci.data && ci.data.duet_disabled) || !elec.allow_duet,
            disable_stitch: privado || (ci.data && ci.data.stitch_disabled) || !elec.allow_stitch,
            ...(elec.brand_content ? { brand_content_toggle: true } : {}),
            ...(elec.brand_organic ? { brand_organic_toggle: true } : {}),
          },
          source_info: source,
        }),
      });
    } catch (e) {
      // Cuenta pública + app sin aprobar: no se pierde la publicación, se va
      // al buzón (y la actividad dice por qué). Cualquier otro error sí sube.
      if (!(e && e.cuentaPublica)) throw e;
      init = await initBuzon();
      modoFinal = 'buzon-por-cuenta-publica';
    }
  } else {
    init = await initBuzon();
  }
  const publishId = init.data && init.data.publish_id;
  if (!publishId) throw new Error('TikTok no devolvió el destino de subida.');

  if (!grande) {
    const uploadUrl = init.data && init.data.upload_url;
    if (!uploadUrl) throw new Error('TikTok no devolvió el destino de subida.');
    const up = await fetch(uploadUrl, {
      method: 'PUT',
      headers: {
        'Content-Type': 'video/mp4',
        'Content-Length': String(bytes.byteLength),
        'Content-Range': `bytes 0-${bytes.byteLength - 1}/${bytes.byteLength}`,
      },
      body: bytes,
    });
    if (!up.ok) throw new Error('TikTok no aceptó la subida del video (HTTP ' + up.status + ').');
  }

  // Desde aquí TikTok YA tiene la publicación: el id se guarda de inmediato,
  // así un reloj cortado a media espera no la vuelve a mandar (duplicado).
  if (onPublishId) { try { await onPublishId(publishId); } catch { /* best effort */ } }

  // Poll del estado hasta completar (o quedar en el buzón). Con PULL_FROM_URL
  // TikTok primero baja el archivo: más paciencia. Un tropiezo al preguntar
  // NO es un fallo de la publicación (ya va en camino): se deja de preguntar.
  const vueltas = grande ? 30 : 18;
  for (let i = 0; i < vueltas; i++) {
    await new Promise((r) => setTimeout(r, 5000));
    let st;
    try {
      st = await ttJson(`${TT_API}/post/publish/status/fetch/`, {
        method: 'POST', headers: auth, body: JSON.stringify({ publish_id: publishId }),
      });
    } catch { break; }
    const s = st.data && st.data.status;
    if (s === 'PUBLISH_COMPLETE' || s === 'SEND_TO_USER_INBOX') break;
    if (s === 'FAILED') {
      const eF = new Error('TikTok no pudo procesar el video: ' + ((st.data && st.data.fail_reason) || 'sin motivo'));
      eF.ttFallo = true;
      throw eF;
    }
  }
  return { ttPostId: publishId, modo: modoFinal };
}
