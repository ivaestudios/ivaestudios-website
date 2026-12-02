// ============================================================================
// IVAE Marketing v2 — Vista Inicio / Resumen (dashboard). Ruta: #/inicio
//
// - UN solo fetch: GET /api/marketing/dashboard?month=YYYY-MM[&client_id=]
//   (el agregador unico del backend v2, _dashboard.js). Cache de 60s por
//   querystring en este modulo; cualquier 'mutated' del store la invalida.
//   NOTA: services/stats.js (tal como quedo construido) envuelve el GET
//   /stats eliminado y no trae las mini-listas, asi que este modulo cachea
//   /dashboard directamente con el mismo patron (TTL 60s + invalidate).
// - Drill-down universal: cada contador / segmento / leyenda navega via
//   router con params de filtro en la URL (estado, desde, hasta, aprobacion,
//   plataforma). El shell vuelca TODOS los params a store.filters
//   (paramsToFilters), asi que el contrato es solo-URL: nada de sessionStorage
//   mkt.jump (la vista tabla nunca lo consumia y quedaba stale). Si la vista
//   destino aun no soporta un param (p. ej. aprobacion/plataforma en tabla),
//   matchFilters lo ignora y degrada a la vista sin filtro: nunca rompe.
// - Scope Cliente/Agencia (pref dashScope) + navegador de mes (siempre abre
//   en el mes actual: el dashboard responde "como vamos HOY").
// - Reprogramar atrasados: optimista (la fila sale al instante), PATCH via
//   store.patchPost (rollback + toast del store si falla), toast con
//   Deshacer y re-fetch silencioso en background.
// - Mobile-first 390px: una columna, contadores 2x2, targets >= 44px.
//   Los builders de DOM viven en dash-widgets.js (puros, sin estado).
//
// Contrato de vista: export default { id, mount(el, ctx), unmount(), onParams() }.
// ============================================================================

import { api, el, clear } from '../api.js?v=202612021212';
import { icon } from '../shell/icons.js?v=202612021212';
import { T } from '../shell/i18n.js?v=202612021212';
import {
  todayISO, addDaysISO, addMonths, parseISO, toISO,
  fmtMonthYear, fmtShort, fmtLong,
} from '../lib/dates.js?v=202612021212';
import * as W from './dash-widgets.js?v=202612021212';

const TTL_MS = 60000;
const HEX_RE = /^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

// Cache modulo-level: sobrevive a remounts (volver a Inicio es instantaneo).
const cache = new Map(); // querystring -> { at, data }

let ctx = null;
let rootEl = null;
let headEl = null;
let bodyEl = null;

// Header (parches quirurgicos, jamas se re-crea).
let scopeSeg = null;
let scopeClienteBtn = null;
let scopeAgenciaBtn = null;
let scopeNoteEl = null;
let refreshBtn = null;
let monthLabelEl = null;
let todayBtn = null;

let dmonth = '';            // 'YYYY-MM' del navegador de mes
let dataState = { data: null, loading: false, error: null };
let seq = 0;                // guard de carreras de fetch
let unsubs = [];
let offFns = [];
let visHandler = null;
let reloadTimer = 0;

// ── Helpers de estado ────────────────────────────────────────────────────────

function currentMonth() {
  return todayISO().slice(0, 7);
}

/**
 * Mes inicial de Inicio: HOY si tiene contenido (o si no hay datos aún);
 * si HOY está vacío, el mes con posts más cercano hacia adelante (o el
 * último con contenido). Evita aterrizar en un dashboard vacío cuando
 * todo el contenido vive en el mes siguiente.
 */
function initialMonth(c) {
  const today = currentMonth();
  try {
    const posts = (c.store.getState().posts || []).filter((p) => p.publish_date);
    if (!posts.length) return today;
    const months = [...new Set(posts.map((p) => String(p.publish_date).slice(0, 7)))].sort();
    if (months.includes(today)) return today;
    return months.find((m) => m > today) || months[months.length - 1];
  } catch {
    return today;
  }
}

function shiftMonthStr(month, delta) {
  const d = addMonths(parseISO(`${month}-01`), delta);
  return d ? toISO(d).slice(0, 7) : month;
}

/**
 * Alcance efectivo: con cliente 'todos' siempre Agencia; con un solo cliente
 * activo siempre Cliente; si no, manda la pref dashScope.
 */
function effectiveScope() {
  const st = ctx.store.getState();
  if (st.activeClientId === 'todos') return 'agencia';
  const activos = (st.clients || []).filter((c) => !c.archived);
  if (activos.length <= 1) return 'cliente';
  return ctx.prefs.get('dashScope', 'cliente') === 'agencia' ? 'agencia' : 'cliente';
}

function buildQuery() {
  const st = ctx.store.getState();
  const qs = new URLSearchParams();
  qs.set('month', dmonth);
  if (effectiveScope() === 'cliente' && st.activeClientId && st.activeClientId !== 'todos') {
    qs.set('client_id', st.activeClientId);
  }
  return qs.toString();
}

// ── Carga (cache 60s + dedupe por seq) ───────────────────────────────────────

function setSpin(b) {
  if (!refreshBtn) return;
  refreshBtn.setAttribute('aria-busy', b ? 'true' : 'false');
  refreshBtn.classList.toggle('is-busy', !!b);
}

async function load({ force = false, silent = false } = {}) {
  if (!rootEl || !ctx) return;
  const key = buildQuery();

  const hit = cache.get(key);
  if (!force && hit && Date.now() - hit.at < TTL_MS) {
    dataState = { data: hit.data, loading: false, error: null };
    renderBody();
    return;
  }

  const my = ++seq;
  dataState.loading = true;
  dataState.error = null;
  if (!silent || !dataState.data) renderBody();
  setSpin(true);

  try {
    const res = await api.get(`/dashboard?${key}`);
    if (my !== seq || !rootEl) return;
    cache.set(key, { at: Date.now(), data: res });
    dataState = { data: res, loading: false, error: null };
    renderBody();
  } catch (e) {
    if (my !== seq || !rootEl) return;
    dataState.loading = false;
    if (!(silent && dataState.data)) {
      dataState.error = (e && e.message) || T('No se pudo cargar el resumen.', "Couldn't load the summary.");
      dataState.data = null;
      renderBody();
    }
  } finally {
    if (my === seq) setSpin(false);
  }
}

/** Re-fetch silencioso en background (debounce) tras mutaciones propias. */
function scheduleSilentReload() {
  clearTimeout(reloadTimer);
  reloadTimer = setTimeout(() => {
    reloadTimer = 0;
    load({ force: true, silent: true });
  }, 700);
}

// ── Almacenamiento en R2 (SOLO alcance Agencia) ──────────────────────────────
// Fetch APARTE del payload de /dashboard: recorrer el bucket es lento y no
// tiene por que retrasar los contadores. El servidor guarda la medicion en
// mkt_kv y la recalcula a lo mucho cada 26 h, asi que esto casi siempre es una
// lectura de cache. Aqui se recuerda el ultimo resultado a nivel de modulo para
// que volver a Inicio pinte la barra al instante.
//
// UNA sola peticion a la vez (storagePending) y UN solo reintento automatico
// cada 5 min: renderBody() corre en cada visibilitychange y en cada
// posts:changed, asi que sin estos dos frenos un endpoint caido disparaba un
// recorrido del bucket cada vez que la dueña volvia a la pestaña.

let storageState = { data: null, loading: false, error: '' };
let storageCardEl = null;
let storagePending = null;   // peticion en vuelo (se reusa, no se duplica)
let storageFailedAt = 0;     // reloj del ultimo fallo, para el freno de 5 min
const STORAGE_RETRY_MS = 5 * 60 * 1000;

/** Reemplaza SOLO la card de almacenamiento (nunca re-pinta el resto). */
function paintStorage() {
  if (!storageCardEl || !storageCardEl.parentNode) return;
  const next = buildStorageCard();
  storageCardEl.replaceWith(next);
  storageCardEl = next;
}

function buildStorageCard() {
  return W.storageCard({
    storage: storageState.data,
    loading: storageState.loading,
    error: storageState.error,
    onRefresh: () => loadStorage({ force: true }),
  });
}

function loadStorage({ force = false } = {}) {
  // Ya hay una medicion en vuelo: se reusa. (Antes el candado era
  // storageState.loading, que unmount() soltaba con el fetch todavia corriendo:
  // Inicio -> Calendario -> Inicio disparaba un segundo recorrido del bucket.)
  if (storagePending) return storagePending;
  if (storageState.data && !force) return Promise.resolve();
  // Si fallo, NO reintentar solo antes de 5 min. El boton siempre puede.
  if (!force && storageState.error && Date.now() - storageFailedAt < STORAGE_RETRY_MS) {
    return Promise.resolve();
  }

  storageState = { ...storageState, loading: true, error: '' };
  paintStorage();

  storagePending = (async () => {
    try {
      // force -> ?refresh=1; el servidor igual lo limita a una medicion real
      // cada 10 min, para que picarle al boton no dispare recorridos del bucket.
      const res = await api.get(`/storage${force ? '?refresh=1' : ''}`);
      storageState = { data: res, loading: false, error: '' };
      storageFailedAt = 0;
      // El servidor devolvio la medicion anterior porque el piso de 10 min no
      // se ha cumplido. Sin decirlo, el boton repinta lo mismo y parece roto.
      if (force && res && res.throttled && ctx) {
        const mins = Math.max(1, Math.ceil((Number(res.retry_in_ms) || 0) / 60000));
        ctx.toast(
          `${T('La medición es reciente. Se puede volver a medir en', 'This measurement is recent. You can measure again in')} ${mins} min.`,
          { type: 'info' },
        );
      }
    } catch (e) {
      storageFailedAt = Date.now();
      storageState = {
        ...storageState,
        loading: false,
        error: (e && e.message) || T('No se pudo medir el almacenamiento.', "Couldn't measure storage."),
      };
    } finally {
      storagePending = null;
    }
    // paintStorage ya se protege sola: si la vista se desmonto, storageCardEl
    // es null y esto no hace nada. El estado si queda guardado para el proximo
    // montaje.
    paintStorage();
  })();

  return storagePending;
}

// ── Drill-down universal ─────────────────────────────────────────────────────

/**
 * Navega a otra vista con los filtros como params de URL. El shell convierte
 * todos los params (salvo cliente/id/tab/comment) en store.filters, asi que
 * la vista destino los lee de un solo lugar; los params que no reconoce los
 * ignora y degrada limpio a la vista sin ese filtro.
 */
function goJump(view, params = {}) {
  const st = ctx.store.getState();
  const cid = (dataState.data && dataState.data.scope === 'global') ? 'todos' : (st.activeClientId || null);
  const p = { ...params };
  if (cid) p.cliente = cid;
  ctx.router.navigate(view, p);
}

function jumpCounter(key) {
  const today = (dataState.data && dataState.data.today) || todayISO();
  if (key === 'aprobar') {
    goJump('tabla', { aprobacion: 'pending' });
  } else if (key === 'semana') {
    goJump('calendario', { desde: today, hasta: addDaysISO(today, 6) });
  } else if (key === 'atrasados') {
    goJump('tabla', { hasta: addDaysISO(today, -1) });
  } else {
    goJump('calendario');
  }
}

function jumpStatus(key) {
  // 'borrador' es un bucket de varios estados (idea/guion/grabacion/edicion):
  // abre el tablero completo en vez de filtrar por un estado inexistente.
  if (!key || key === W.OTROS_KEY || key === 'borrador') {
    goJump('tablero');
  } else {
    goJump('tablero', { estado: key });
  }
}

// ── Subtítulos de las tarjetas KPI (rango de la semana + desglose por tipo) ──

const MESES_CORTOS = T(
  ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'],
  ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
);

/** "1-7 jul" (o "28 jun-4 jul" si cruza de mes) para el subtítulo de Esta semana. */
function weekRangeLabel(today) {
  const a = parseISO(today);
  const b = parseISO(addDaysISO(today, 6));
  if (!a || !b) return '';
  if (a.getMonth() === b.getMonth()) {
    return `${a.getDate()}-${b.getDate()} ${MESES_CORTOS[b.getMonth()]}`;
  }
  return `${a.getDate()} ${MESES_CORTOS[a.getMonth()]}-${b.getDate()} ${MESES_CORTOS[b.getMonth()]}`;
}

/** "12 reels · 5 carruseles": desglose por tipo del mes en curso (desde el store). */
function typeBreakdownLabel() {
  try {
    const st = ctx.store.getState();
    const scopeCliente = effectiveScope() === 'cliente'
      && st.activeClientId && st.activeClientId !== 'todos';
    const reels = [];
    const carr = [];
    for (const p of st.posts || []) {
      if (scopeCliente && p.client_id !== st.activeClientId) continue;
      if (String(p.publish_date || '').slice(0, 7) !== dmonth) continue;
      if (p.content_type === 'reel') reels.push(p);
      else if (p.content_type === 'carrusel') carr.push(p);
    }
    const parts = [];
    if (reels.length) parts.push(`${reels.length} ${reels.length === 1 ? 'reel' : 'reels'}`);
    if (carr.length) parts.push(`${carr.length} ${carr.length === 1 ? T('carrusel', 'carousel') : T('carruseles', 'carousels')}`);
    return parts.join(' · ');
  } catch {
    return '';
  }
}

/** Tendencia de "Posts del mes": mes en curso vs mes anterior (desde el store).
 *  Devuelve {dir,pct} o null si no hay base previa (no inventar el dato). */
function monthDelta() {
  try {
    const st = ctx.store.getState();
    const scopeCliente = effectiveScope() === 'cliente'
      && st.activeClientId && st.activeClientId !== 'todos';
    const prevMonth = shiftMonthStr(dmonth, -1);
    let cur = 0;
    let prev = 0;
    for (const p of st.posts || []) {
      if (scopeCliente && p.client_id !== st.activeClientId) continue;
      const m = String(p.publish_date || '').slice(0, 7);
      if (m === dmonth) cur += 1;
      else if (m === prevMonth) prev += 1;
    }
    if (prev === 0) return null;
    const pct = Math.round(((cur - prev) / prev) * 100);
    return { dir: pct > 0 ? 'up' : pct < 0 ? 'down' : 'flat', pct };
  } catch {
    return null;
  }
}

function jumpPlatform(name) {
  if (!name || name === 'Otra') {
    goJump('tabla');
  } else {
    goJump('tabla', { plataforma: name });
  }
}

// ── Acciones ─────────────────────────────────────────────────────────────────

function openPost(item) {
  if (item && item.id) ctx.openEditor(item.id);
}

/** Reprogramar un atrasado: optimista + Deshacer + re-fetch en background. */
async function reschedule(item) {
  const v = await ctx.pickers.pickDate({
    current: item.publish_date || null,
    title: T('Reprogramar publicación', 'Reschedule post'),
    allowClear: false,
  });
  if (v == null || v === '') return;

  const prevDate = item.publish_date || null;
  const snapshot = dataState.data;

  // Optimista: la fila sale de Atrasados al instante.
  if (snapshot && snapshot.overdue) {
    const items = (snapshot.overdue.items || []).filter((p) => p.id !== item.id);
    dataState = {
      ...dataState,
      data: {
        ...snapshot,
        counters: {
          ...(snapshot.counters || {}),
          overdue: Math.max(0, (Number(snapshot.counters && snapshot.counters.overdue) || 1) - 1),
        },
        overdue: {
          count: Math.max(0, (Number(snapshot.overdue.count) || 1) - 1),
          items,
        },
      },
    };
    renderBody();
  }

  const res = await ctx.store.patchPost(item.id, { publish_date: v });
  if (!res) {
    // El store ya hizo rollback de posts + toast de error: restauramos la UI.
    dataState = { ...dataState, data: snapshot };
    renderBody();
    return;
  }

  ctx.toast(`${T('Reprogramado al', 'Rescheduled to')} ${fmtShort(v)}.`, {
    type: 'success',
    action: {
      label: T('Deshacer', 'Undo'),
      onAction: () => {
        ctx.store.patchPost(item.id, { publish_date: prevDate });
        scheduleSilentReload();
      },
    },
  });
  scheduleSilentReload();
}

/** Cliente destino para crear (el activo, o picker si estamos en 'todos'). */
async function resolveClientId() {
  const { activeClientId, clients } = ctx.store.getState();
  if (activeClientId && activeClientId !== 'todos') return activeClientId;
  const options = (clients || [])
    .filter((c) => !c.archived)
    .map((c) => ({
      value: c.id,
      label: c.name,
      color: HEX_RE.test(String(c.brand_color || '')) ? c.brand_color : 'var(--brand)',
    }));
  if (!options.length) {
    ctx.toast(T('No hay clientes activos para crear contenido.', 'No active clients to create content for.'), { type: 'error' });
    return null;
  }
  return ctx.sheet.pickFrom({ title: T('Para que cliente', 'For which client'), options });
}

/** Position sparse al final de la columna Idea de ese cliente. */
function nextIdeaPosition(clientId) {
  const { posts } = ctx.store.getState();
  let max = 0;
  let n = 0;
  for (const p of posts || []) {
    if (p.client_id !== clientId || (p.status || 'idea') !== 'idea') continue;
    n += 1;
    const pos = Number(p.position);
    if (!Number.isNaN(pos) && pos > max) max = pos;
  }
  return max ? max + 1000 : (n + 1) * 1000;
}

/** Alta rapida desde el FAB / empty states (titulo + fecha opcional). */
async function openQuickCreate() {
  const cid = await resolveClientId();
  if (!cid || !ctx) return;
  ctx.sheet.openSheet({
    title: T('Nuevo contenido', 'New content'),
    mode: 'form',
    build(body, close) {
      const input = el('input', {
        class: 'input', type: 'text', maxlength: '140',
        placeholder: T('Título del contenido', 'Content title'),
        'aria-label': T('Título del contenido', 'Content title'),
        autocomplete: 'off',
      });
      const dateInput = el('input', { class: 'input pk-date', type: 'date' });
      let busy = false;

      const createBtn = el('button', {
        class: 'btn btn-primary sheet-cta', type: 'button', text: T('Crear', 'Create'),
        onclick: () => submit(),
      });

      async function submit() {
        const title = input.value.trim();
        if (!title) { input.focus(); return; }
        if (busy) return;
        busy = true;
        createBtn.setAttribute('data-loading', 'true');
        const data = { client_id: cid, title, status: 'idea', position: nextIdeaPosition(cid) };
        if (dateInput.value) data.publish_date = dateInput.value;
        const post = await ctx.store.createPost(data); // toast de error en el store
        busy = false;
        createBtn.removeAttribute('data-loading');
        if (post) {
          close({ source: 'save' });
          ctx.toast(T('Contenido creado.', 'Content created.'), { type: 'success' });
          scheduleSilentReload();
        }
      }

      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); });

      body.append(
        el('div', { class: 'field' }, [el('label', { class: 'label', text: T('Título', 'Title') }), input]),
        el('div', { class: 'field' }, [
          el('label', { class: 'label', text: T('Fecha de publicación (opcional)', 'Publish date (optional)') }),
          dateInput,
        ]),
        el('div', { class: 'sheet__footer' }, [
          el('button', { class: 'btn', type: 'button', text: T('Cancelar', 'Cancel'), onclick: () => close({ source: 'cancel' }) }),
          createBtn,
        ]),
      );
      setTimeout(() => input.focus(), 60);
    },
  });
}

/** Detalle de la racha: lista de los 14 dias con su conteo. */
function openStreakSheet() {
  const days = [...(((dataState.data || {}).activity || {}).days || [])].reverse();
  ctx.sheet.openSheet({
    title: T('Actividad de los últimos 14 días', 'Activity in the last 14 days'),
    mode: 'menu',
    build(body) {
      if (!days.length) {
        body.appendChild(el('p', { class: 'dash-sheet__empty', text: T('Sin datos de actividad todavia.', 'No activity data yet.') }));
        return;
      }
      const list = el('div', { class: 'dash-actlist' });
      for (const d of days) {
        const c = Number(d.count) || 0;
        list.appendChild(el('div', { class: 'dash-actrow' + (c > 0 ? ' has-activity' : '') }, [
          el('span', { class: 'dash-actrow__dot' }),
          el('span', { class: 'dash-actrow__day', text: fmtLong(d.date) }),
          el('span', {
            class: 'dash-actrow__count',
            text: c > 0 ? `${c} ${c === 1 ? T('acción', 'action') : T('acciones', 'actions')}` : T('Sin actividad', 'No activity'),
          }),
        ]));
      }
      body.appendChild(list);
    },
  });
}

/** Tap en una card de cliente (Agencia): drill-down natural a su resumen. */
function openClientCard(c) {
  if (!c || !c.id) return;
  ctx.prefs.set('dashScope', 'cliente');
  const st = ctx.store.getState();
  if (st.activeClientId === c.id) {
    updateHead();
    load();
  } else {
    // selectClient re-apunta la URL (la vista sigue siendo inicio) y dispara
    // nuestra suscripcion a activeClientId, que recarga el payload.
    ctx.selectClient(c.id);
  }
}

function setScope(scope) {
  ctx.prefs.set('dashScope', scope);
  updateHead();
  load();
}

function shiftMonth(delta) {
  dmonth = shiftMonthStr(dmonth, delta);
  updateHead();
  load();
}

// ── Header (se construye UNA vez; updateHead lo parchea) ─────────────────────

function buildHead() {
  scopeClienteBtn = el('button', {
    type: 'button', role: 'tab', text: T('Cliente', 'Client'),
    onclick: () => setScope('cliente'),
  });
  scopeAgenciaBtn = el('button', {
    type: 'button', role: 'tab', text: T('Agencia', 'Agency'),
    onclick: () => setScope('agencia'),
  });
  scopeSeg = el('div', {
    class: 'seg dash-scope', role: 'tablist', 'aria-label': T('Alcance del resumen', 'Summary scope'),
  }, [scopeClienteBtn, scopeAgenciaBtn]);

  scopeNoteEl = el('span', { class: 'dash-scopenote', hidden: true });

  refreshBtn = el('button', {
    class: 'dash-iconbtn', type: 'button', 'aria-label': T('Actualizar resumen', 'Refresh summary'),
    onclick: () => load({ force: true }),
  }, [icon('refresh', 20)]);

  monthLabelEl = el('h2', { class: 'dash-month__label', 'aria-live': 'polite' });
  todayBtn = el('button', {
    class: 'btn btn-sm dash-today', type: 'button', text: T('Este mes', 'This month'), hidden: true,
    onclick: () => { dmonth = currentMonth(); updateHead(); load(); },
  });

  headEl = el('div', { class: 'dash-head' }, [
    el('div', { class: 'dash-head__row' }, [
      scopeSeg,
      scopeNoteEl,
      el('span', { class: 'dash-spacer' }),
      refreshBtn,
    ]),
    el('div', { class: 'dash-head__row dash-head__row--month' }, [
      el('button', {
        class: 'dash-iconbtn', type: 'button', 'aria-label': T('Mes anterior', 'Previous month'),
        onclick: () => shiftMonth(-1),
      }, [icon('left', 20)]),
      monthLabelEl,
      el('button', {
        class: 'dash-iconbtn', type: 'button', 'aria-label': T('Mes siguiente', 'Next month'),
        onclick: () => shiftMonth(1),
      }, [icon('right', 20)]),
      todayBtn,
    ]),
  ]);
}

function updateHead() {
  if (!headEl || !ctx) return;
  const st = ctx.store.getState();
  const activos = (st.clients || []).filter((c) => !c.archived);
  const isTodos = st.activeClientId === 'todos';
  const showToggle = !isTodos && activos.length > 1;
  const cur = (st.clients || []).find((c) => c.id === st.activeClientId) || null;

  scopeSeg.hidden = !showToggle;
  scopeNoteEl.hidden = showToggle;
  scopeNoteEl.textContent = isTodos ? T('Todos los clientes', 'All clients') : (cur ? cur.name : T('Resumen', 'Summary'));

  scopeClienteBtn.textContent = cur ? cur.name : T('Cliente', 'Client');
  const scope = effectiveScope();
  scopeClienteBtn.classList.toggle('is-active', scope === 'cliente');
  scopeClienteBtn.setAttribute('aria-selected', scope === 'cliente' ? 'true' : 'false');
  scopeAgenciaBtn.classList.toggle('is-active', scope === 'agencia');
  scopeAgenciaBtn.setAttribute('aria-selected', scope === 'agencia' ? 'true' : 'false');

  monthLabelEl.textContent = fmtMonthYear(`${dmonth}-01`);
  todayBtn.hidden = dmonth === currentMonth();
}

// ── Render del cuerpo (replaceChildren del body, nunca del header) ───────────

function renderBody() {
  if (!bodyEl) return;
  clear(bodyEl);

  const data = dataState.data;
  if (!data) {
    if (dataState.loading) { bodyEl.appendChild(W.dashSkeleton()); return; }
    if (dataState.error) {
      bodyEl.appendChild(W.errorCard({
        message: dataState.error,
        onRetry: () => load({ force: true }),
      }));
    }
    return;
  }

  const global = data.scope === 'global';
  bodyEl.classList.toggle('dash-body--global', global);
  const today = data.today || todayISO();
  const counters = data.counters || {};
  const approvals = data.approvals || { count: 0, items: [] };
  const week = data.week || { count: 0, items: [] };
  const overdue = data.overdue || { count: 0, items: [] };
  const activity = data.activity || { streak: 0, days: [] };
  const pipelineTotal = (data.pipeline || []).reduce((a, r) => a + (Number(r.count) || 0), 0);

  // Vacio total del cliente: empty global con CTA crear.
  const isEmpty = !global
    && pipelineTotal === 0
    && !(Number(counters.monthTotal) || 0)
    && !(Number(counters.noDate) || 0)
    && !(Number(counters.pending) || 0)
    && !(Number(counters.overdue) || 0);
  if (isEmpty) {
    bodyEl.appendChild(W.emptyMonth({ onCreate: openQuickCreate }));
    return;
  }

  // 1) Contadores 2x2 (siempre). Subtítulos como el diseño: rango de la semana
  //    en "Esta semana" y desglose reels/carruseles en "Posts del mes".
  bodyEl.appendChild(W.countersGrid({
    counters,
    weekRange: weekRangeLabel(today),
    typeBreakdown: typeBreakdownLabel(),
    monthDelta: monthDelta(),
    onJump: jumpCounter,
  }));

  if (global) {
    // Agencia: cards por cliente (el server ya las ordena por urgencia).
    bodyEl.appendChild(W.clientsSection({
      clients: data.clients || [],
      onOpen: openClientCard,
    }));
    // Barra de almacenamiento: SOLO en el panel de Agencia (lo ve el equipo).
    // El endpoint es staff-only; un cliente ni siquiera puede llegar a esta
    // vista, pero el alcance global tampoco existe para su rol.
    // Es el bucket de IVAE (incluye la galería): solo la casa (2-dic-2026).
    if ((ctx && ctx.store && (ctx.store.getState().me || {}).es_casa) !== false) {
      storageCardEl = buildStorageCard();
      bodyEl.appendChild(storageCardEl);
      loadStorage(); // no-op si ya hay medicion en memoria
    }
  } else {
    // Cliente: pipeline + mini-listas.
    bodyEl.appendChild(W.pipelineCard({
      pipeline: data.pipeline || [],
      onStatusTap: jumpStatus,
    }));
    bodyEl.appendChild(W.approvalsCard({
      count: Number(approvals.count) || 0,
      items: approvals.items || [],
      onOpen: openPost,
      onSeeAll: () => jumpCounter('aprobar'),
    }));
    bodyEl.appendChild(W.weekCard({
      count: Number(week.count) || 0,
      items: week.items || [],
      today,
      onOpen: openPost,
      onSeeAll: () => jumpCounter('semana'),
      onCreate: openQuickCreate,
    }));
    if ((Number(overdue.count) || 0) > 0) {
      bodyEl.appendChild(W.overdueCard({
        count: Number(overdue.count) || 0,
        items: overdue.items || [],
        today,
        onOpen: openPost,
        onReschedule: reschedule,
        onSeeAll: () => jumpCounter('atrasados'),
      }));
    }
  }

  // Donut + racha (en ambos alcances). Plataformas base SIEMPRE visibles
  // (Instagram/TikTok/Facebook), aunque vayan en 0, como el diseño.
  bodyEl.appendChild(W.donutCard({
    platforms: W.normalizePlatforms(data.platforms || [], { base: ['Instagram', 'TikTok', 'Facebook'] }),
    monthLabel: fmtMonthYear(`${dmonth}-01`),
    onPlatformTap: jumpPlatform,
  }));
  bodyEl.appendChild(W.streakCard({
    streak: Number(activity.streak) || 0,
    days: activity.days || [],
    onDetails: openStreakSheet,
  }));
}

// ── Contrato de vista ────────────────────────────────────────────────────────

export default {
  id: 'inicio',

  mount(host, c) {
    ctx = c;
    dmonth = initialMonth(c); // HOY, o el mes con contenido más cercano si HOY está vacío
    dataState = { data: null, loading: false, error: null };

    buildHead();
    bodyEl = el('div', { class: 'dash-body' });
    rootEl = el('div', { class: 'dash-root' }, [headEl, bodyEl]);
    host.appendChild(rootEl);

    ctx.setFab({ label: T('Nuevo', 'New'), onTap: () => openQuickCreate() });

    // Cualquier mutacion propia invalida el cache; un posts:changed re-fetcha
    // en background (debounced) para que los numeros nunca queden viejos.
    offFns.push(ctx.store.on('mutated', () => cache.clear()));
    offFns.push(ctx.store.on('posts:changed', () => scheduleSilentReload()));

    unsubs.push(ctx.store.subscribe(['clients'], () => updateHead()));
    unsubs.push(ctx.store.subscribe(['activeClientId'], () => {
      updateHead();
      load({ silent: true });
    }));

    visHandler = () => {
      if (document.visibilityState === 'visible') load({ silent: true });
    };
    document.addEventListener('visibilitychange', visHandler);

    updateHead();
    load();
  },

  onParams() {
    // Inicio no usa params de ruta; el cambio de ?cliente= ya lo maneja el
    // shell (onBeforeMount) y nuestra suscripcion a activeClientId.
  },

  unmount() {
    seq += 1; // cancela cualquier fetch en vuelo (no pintara)
    // La medicion en si (storageState) SI se conserva entre montajes: es cara
    // y el servidor la cachea 26 h. Solo se suelta el NODO: la peticion en
    // vuelo se deja correr y ella sola apaga `loading` al terminar. Marcarlo
    // aqui soltaba el candado con el fetch vivo y el siguiente montaje disparaba
    // un segundo recorrido del bucket.
    storageCardEl = null;
    clearTimeout(reloadTimer);
    reloadTimer = 0;
    if (visHandler) {
      document.removeEventListener('visibilitychange', visHandler);
      visHandler = null;
    }
    for (const u of unsubs) { try { u(); } catch { /* noop */ } }
    unsubs = [];
    for (const f of offFns) { try { f(); } catch { /* noop */ } }
    offFns = [];
    rootEl = null;
    headEl = null;
    bodyEl = null;
    scopeSeg = null;
    scopeClienteBtn = null;
    scopeAgenciaBtn = null;
    scopeNoteEl = null;
    refreshBtn = null;
    monthLabelEl = null;
    todayBtn = null;
    ctx = null;
  },
};
