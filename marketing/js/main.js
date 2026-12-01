// ============================================================================
// IVAE Marketing v2 — Composition root (unico script de app.html).
//
// Importa el shell, registra TODAS las vistas como plugins lazy (import()
// dinamico: el modulo de una vista solo se descarga al navegar a ella) y
// arranca shell.boot().
//
// Cada modulo de vista cumple el contrato:
//   export default { mount(el, ctx), unmount?(), onParams?(params) }
//   (tambien se aceptan exports nombrados mount/unmount/onParams o `view`).
//
// Si un modulo aun no existe (los paquetes de vistas se construyen en
// paralelo), la vista degrada a un empty state con reintento: el shell
// completo sigue funcionando.
// ============================================================================

import * as shell from './shell/shell.js?v=202612010217';
import { el } from './api.js?v=202612010217';
import { icon } from './shell/icons.js?v=202612010217';
import { T } from './shell/i18n.js?v=202612010217';

function resolveImpl(mod) {
  if (!mod) return null;
  const cand = mod.default || mod.view || mod;
  return (cand && typeof cand.mount === 'function') ? cand : null;
}

/**
 * Registra una vista lazy: el primer mount importa el modulo y delega;
 * unmount/onParams se conectan tras la carga.
 */
function lazyView({ id, label, icon: iconName, loader }) {
  let impl = null;
  let pendingParams = null; // params llegados mientras el modulo descargaba

  const proxy = {
    id, label, icon: iconName,
    async mount(host, ctx) {
      pendingParams = null;
      // Skeleton de carga inmediato (la vista real lo reemplaza). Ademas es el
      // CENTINELA de vida de este mount: `host` es el #view permanente que el
      // router reusa para todas las vistas (host.isConnected siempre es true),
      // pero si el router desmonta esta vista mientras el modulo descarga,
      // unmountActive borra el skeleton junto con el resto de children.
      const skel = el('div', { class: 'view-loading' }, [
        el('span', { class: 'spinner', 'aria-hidden': 'true' }),
        el('span', { class: 'muted', text: `${T('Cargando', 'Loading')} ${label.toLowerCase()}` }),
      ]);
      host.appendChild(skel);
      let alive = false;
      try {
        const mod = await loader();
        impl = resolveImpl(mod);
        if (!impl) throw new Error('El modulo no expone mount()');
        alive = skel.isConnected;
        skel.remove();
        if (!alive) return; // se navego a otra vista mientras cargaba
        await impl.mount(host, ctx);
        if (pendingParams) {
          // Llegaron params nuevos durante la descarga (p.ej. #/post/A ->
          // #/post/B rapido): se entregan ya montada la vista.
          const p = pendingParams;
          pendingParams = null;
          try { impl.onParams?.(p); } catch (e) { console.error(`[main] onParams ${id}`, e); }
        }
      } catch (err) {
        console.error(`[main] vista ${id}`, err);
        if (skel.isConnected) { alive = true; skel.remove(); }
        if (!alive) return; // el router ya desmonto esta vista: no pintar nada
        host.appendChild(el('div', { class: 'empty view-missing' }, [
          el('div', { class: 'empty__icon' }, [icon('clock', 28)]),
          el('h3', { text: T('Esta vista aún no está lista', 'This view is not ready yet') }),
          el('p', { text: T('El módulo se está construyendo o no se pudo descargar. Intenta de nuevo en un momento.', 'The module is being built or could not be downloaded. Try again in a moment.') }),
          el('button', {
            class: 'btn btn-primary', type: 'button', text: T('Reintentar', 'Retry'),
            onclick: () => location.reload(),
          }),
        ]));
      }
    },
    unmount() {
      pendingParams = null;
      try { impl?.unmount?.(); } catch (e) { console.error(`[main] unmount ${id}`, e); }
    },
    onParams(params) {
      if (!impl) { pendingParams = params; return; } // aun descargando: se difiere
      try { impl.onParams?.(params); } catch (e) { console.error(`[main] onParams ${id}`, e); }
    },
  };
  return shell.registerView(proxy);
}

// ── Registro de vistas (ids en espanol = rutas hash) ─────────────────────────
lazyView({ id: 'inicio', label: T('Inicio', 'Home'), icon: 'home', loader: () => import('./views/dashboard.js?v=202612010217') });
// Meses: la pantalla principal por marca (flujo Notion de la duena: secciones
// por mes desplegables + tabla con sus columnas + nueva linea inline).
lazyView({ id: 'meses', label: T('Calendario', 'Calendar'), icon: 'calendar', loader: () => import('./views/meses.js?v=202612010217') });
lazyView({ id: 'calendario', label: T('Cuadrícula', 'Grid'), icon: 'grip', loader: () => import('./calendar/index.js?v=202612010217') });
lazyView({ id: 'tablero', label: T('Tablero', 'Board'), icon: 'board', loader: () => import('./views/kanban.js?v=202612010217') });
lazyView({ id: 'tabla', label: T('Tabla', 'Table'), icon: 'table', loader: () => import('./views/table.js?v=202612010217') });
lazyView({ id: 'timeline', label: 'Timeline', icon: 'gantt', loader: () => import('./views/timeline.js?v=202612010217') });
lazyView({ id: 'carga', label: T('Carga', 'Workload'), icon: 'gauge', loader: () => import('./views/workload.js?v=202612010217') });
lazyView({ id: 'mi-trabajo', label: T('Mi trabajo', 'My work'), icon: 'briefcase', loader: () => import('./views/mywork.js?v=202612010217') });
lazyView({ id: 'automatizaciones', label: T('Automatizaciones', 'Automations'), icon: 'zap', loader: () => import('./views/automations.js?v=202612010217') });
// Métricas: panel de Instagram por periodo (semana/mes/3-6 meses/año/custom).
lazyView({ id: 'metricas', label: T('Métricas', 'Metrics'), icon: 'gauge', loader: () => import('./views/metricas.js?v=202612010217') });
// Asistente de IA para clientes (piloto 30-oct-2026): staff siempre; cliente si su marca lo tiene (me.asistente_ia).
lazyView({ id: 'asistente', label: T('Asistente', 'Assistant'), icon: 'sparkles', loader: () => import('./views/asistente.js?v=202612010217') });
// Bandeja: comentarios, mensajes (IG/Messenger/WhatsApp) y CRM por marca (solo staff).
lazyView({ id: 'bandeja', label: T('Bandeja', 'Inbox'), icon: 'inbox', loader: () => import('./views/bandeja.js?v=202612010217') });
// Conexiones: semáforo de redes por marca + botones de conectar (solo staff).
lazyView({ id: 'conexiones', label: T('Conexiones', 'Connections'), icon: 'link', loader: () => import('./views/conexiones.js?v=202612010217') });
// Pauta: anuncios pagados de la CASA (solo admin). Ver views/pauta.js.
lazyView({ id: 'pauta', label: T('Pauta', 'Ads'), icon: 'spark', loader: () => import('./views/pauta.js?v=202612010217') });
// Administración: pauta, leads por fuente, sesiones cerradas y ticket promedio de IVAE STUDIOS (solo admin).
lazyView({ id: 'administracion', label: T('Administración', 'Administration'), icon: 'gauge', loader: () => import('./views/administracion.js?v=202612010217') });
// Estudios: el padrón de IVAE Gallery (fotógrafos registrados, plan, pago, uso). Solo staff.
lazyView({ id: 'estudios', label: T('Estudios', 'Studios'), icon: 'users', loader: () => import('./views/estudios.js?v=202612010217') });
// Entregables: contenido final (reels + carruseles) que el cliente ve y descarga.
lazyView({ id: 'entregables', label: T('Entregables', 'Deliverables'), icon: 'archive', loader: () => import('./views/entregables.js?v=202612010217') });
// Feed: el perfil de Instagram como va a quedar (publicado + programado).
lazyView({ id: 'feed', label: T('Feed', 'Feed'), icon: 'grip', loader: () => import('./views/feed.js?v=202612010217') });
// Mi contenido: la vista SENCILLA del cliente (portadas, guion, aprobar y
// "Subir mi guion"). Pedido de Vianey 26-oct-2026.
lazyView({ id: 'contenido', label: T('Mi contenido', 'My content'), icon: 'grip', loader: () => import('./views/contenido.js?v=202612010217') });
// Feed de la agencia (22-nov-2026): la vista del cliente con los botones del equipo.
lazyView({ id: 'agencia', label: 'Feed', icon: 'grip', loader: () => import('./views/agencia.js?v=202612010217') });
// Calendario de la agencia (22-nov-2026): las piezas del mes en renglones por tipo.
lazyView({ id: 'plan', label: T('Calendario', 'Calendar'), icon: 'calendar', loader: () => import('./views/plan.js?v=202612010217') });
// Marca: el manual de identidad (PDF) que el cliente consulta y el staff sube.
lazyView({ id: 'marca', label: T('Marca', 'Brand'), icon: 'book', loader: () => import('./views/marca.js?v=202612010217') });
// Carrusel: cortador de tiras de carrusel en slides descargables (solo staff).
lazyView({ id: 'carrusel', label: T('Carrusel', 'Carousel'), icon: 'scissors', loader: () => import('./views/carrusel.js?v=202612010217') });
// Descargar: baja videos de IG/TikTok/Pinterest sin marca de agua (solo staff).
lazyView({ id: 'descargar', label: T('Descargar', 'Download'), icon: 'download', loader: () => import('./views/descargar.js?v=202612010217') });
// Video IA: genera clips con IA (fal.ai) y los anota por marca (solo staff).
lazyView({ id: 'video-ia', label: T('Video IA', 'AI video'), icon: 'spark', loader: () => import('./views/video-ia.js?v=202612010217') });

// VERSIÓN DE CREADORES por secciones (aprobada por la dueña el 1-dic-2026):
// Subir · Programado · Publicado · Redes. Un solo módulo; cada pestaña es la
// misma vista con su sección.
const creador = (seccion) => () => import('./views/creador.js?v=202612010217').then((m) => ({ default: m.vista(seccion) }));
lazyView({ id: 'subir', label: T('Subir', 'Upload'), icon: 'upload', loader: creador('subir') });
lazyView({ id: 'programado', label: T('Programado', 'Scheduled'), icon: 'calendar', loader: creador('programado') });
lazyView({ id: 'publicado', label: T('Publicado', 'Published'), icon: 'grid', loader: creador('publicado') });
lazyView({ id: 'redes', label: T('Redes', 'Networks'), icon: 'link', loader: creador('redes') });

// Detalle de post (#/post/:id): el deep-link que usan busqueda y avisos.
lazyView({ id: 'post', label: T('Contenido', 'Content'), icon: 'edit', loader: () => import('./editor/editor.js?v=202612010217') });

// ── Arranque ─────────────────────────────────────────────────────────────────
shell.boot();

// ── Service worker dedicado (scope /marketing/): cache-first para assets
// inmutables (?v=STAMP) y network-first para el HTML. El literal de stamp es
// el MISMO de los imports de arriba: el sed del deploy lo bumpea parejo, y una
// URL nueva de sw.js = SW nuevo por deploy (skipWaiting + claim + limpieza).
// Se registra tras load para no competir con la descarga del arranque.
if ('serviceWorker' in navigator) {
  const registerSw = () => {
    navigator.serviceWorker
      .register('/marketing/sw.js?v=202612010217', { scope: '/marketing/' })
      .catch(() => { /* p.ej. modo privado sin SW: la app funciona igual */ });
  };
  if (document.readyState === 'complete') registerSw();
  else window.addEventListener('load', registerSw, { once: true });

  // Tocar un aviso del telefono con la app YA abierta: el SW enfoca esa
  // pestana y manda aqui el destino, para que la app navegue sin recargar.
  navigator.serviceWorker.addEventListener('message', (ev) => {
    const d = ev && ev.data;
    if (!d || d.type !== 'ir' || !d.link) return;
    try {
      const u = new URL(d.link, location.origin);
      if (u.origin !== location.origin) return;   // jamas a otro sitio
      if (u.pathname.startsWith('/marketing/')) {
        if (u.hash && u.pathname === location.pathname) location.hash = u.hash;
        else location.href = u.pathname + u.search + u.hash;
      }
    } catch { /* link raro: no se navega */ }
  });
}
