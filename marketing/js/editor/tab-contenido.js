// ============================================================================
// IVAE Marketing v2 - Editor de post: tab Contenido.
//
// Filas etiqueta-valor de 48px tap-to-edit (patron Monday movil):
//   Estado / Aprobacion / Fecha / Plataforma / Tipo / Grabacion / Hecho por /
//   Pedir aprobacion al cliente / Inspiracion URL / Video URL / Notas del equipo
//   + una fila por persona segun note_labels del cliente (merge inmutable de
//   notes_people, mismo patron del backend).
//
// Cada commit de picker = guardado INSTANTANEO de UN campo (optimista via el
// motor de autosave del editor). Avisos contextuales:
//   - pausar la aprobacion con revision pendiente -> confirmacion
//   - cambiar tipo con checklist vacia -> toast accionable "Aplicar checklist"
//
// mount(host, ed) -> dispose()
// ============================================================================

import {
  el, api,
  statusBadge, approvalBadge, chip,
  fmtDate, avatar, isClientRole,
} from '../api.js?v=202612011954';
import { pickFrom } from '../shell/sheet.js?v=202612011954';
import * as store from '../shell/store.js?v=202612011954';
import * as checklistService from '../services/checklist.js?v=202612011954';
import { rowButton, rowSwitch, rowUrl, rowTextExpand, emptyValue } from './fields.js?v=202612011954';
import { openTikTokSheet, openYouTubeSheet, resumenTikTok, resumenYouTube, openYouTubeVideoSheet } from './canales.js?v=202612011954';
import { applyChecklistTemplate, contentTypeLabel } from './templates.js?v=202612011954';
import { T } from '../shell/i18n.js?v=202612011954';
import { abrirPortada, llevaPortada, textoPortada, cssPortada, mismoOrigen } from '../lib/portada.js?v=202612011954';

export function mount(host, ed) {
  const { ctx } = ed;
  const rows = [];
  const root = el('div', { class: 'edtab edtab-contenido' });

  const post = () => ed.getPost();

  function addSection(title, children) {
    root.appendChild(el('div', { class: 'edsection' }, [
      title ? el('h3', { class: 'edsection__title', text: title }) : null,
      el('div', { class: 'edsection__rows' }, children),
    ]));
  }

  // ── Estado ─────────────────────────────────────────────────────────────────
  // Al CLIENTE la fila Estado le abre SU decisión (Aprobado / Modificar),
  // igual que en el calendario — nunca el flujo de producción del equipo.
  const rEstado = rowButton({
    label: T('Estado', 'Status'),
    render: (v) => v.appendChild(statusBadge(post().status)),
    onTap: async (anchor) => {
      if (isClientRole()) { await ed.openApprovalPicker(anchor); refreshAll(); return; }
      const next = await ctx.pickers.pickStatus({ current: post().status, anchor });
      if (next === null || next === post().status) return;
      ed.setField('status', next, { immediate: true });
      refreshAll();
    },
  });
  rEstado.el.dataset.row = 'estado'; // la visita guiada del cliente la señala

  // ── Aprobacion (solo staff; fuerza la decision del cliente) ───────────────
  // Marca SIN aprobación del cliente (Vianey, 30-sep-2026: "esa opción no me
  // sirve, quítala"): ni esta fila ni "Pedir aprobación" se pintan. Publicar
  // nunca dependió de la aprobación; solo sobraba el ruido.
  const marcaActual = ed.getClient();
  const aprobacionActiva = !(marcaActual && Number(marcaActual.approval_enabled) === 0);
  const rAprobacion = rowButton({
    label: T('Aprobación', 'Approval'),
    render: (v) => v.appendChild(approvalBadge(post().approval_state)),
    onTap: (anchor) => ed.openApprovalPicker(anchor).then(refreshAll),
  });

  // ── Fecha ──────────────────────────────────────────────────────────────────
  const rFecha = rowButton({
    label: T('Fecha de publicación', 'Publish date'),
    render: (v) => {
      const d = post().publish_date;
      if (d) v.appendChild(el('span', { class: 'edrow__date', text: fmtDate(d, { weekday: 'short', day: 'numeric', month: 'short' }) }));
      else v.appendChild(emptyValue(T('Sin fecha', 'No date')));
    },
    onTap: async (anchor) => {
      const next = await ctx.pickers.pickDate({ current: post().publish_date, anchor });
      if (next === null) return;
      ed.setField('publish_date', next || null, { immediate: true });
      refreshAll();
    },
  });

  // ── Hora (2026-09-24): sin hora el reloj no publica; antes no existía el campo.
  const rHora = rowButton({
    label: T('Hora de publicación', 'Publish time'),
    render: (v) => {
      const h = post().publish_time;
      if (h) v.appendChild(el('span', { class: 'edrow__date', text: `${String(h).slice(0, 5)} · Cancún` }));
      else v.appendChild(emptyValue(T('Sin hora', 'No time')));
    },
    onTap: async (anchor) => {
      const next = await ctx.pickers.pickTime({ current: post().publish_time, anchor });
      if (next === null) return;
      ed.setField('publish_time', next || null, { immediate: true });
      refreshAll();
    },
  });

  // ── Plataforma ─────────────────────────────────────────────────────────────
  const rPlataforma = rowButton({
    label: T('Plataforma', 'Platform'),
    render: (v) => {
      const p = post().platform;
      if (p) v.appendChild(el('span', { class: 'edrow__plain', text: p }));
      else v.appendChild(emptyValue(T('Sin plataforma', 'No platform')));
    },
    onTap: async (anchor) => {
      const next = await ctx.pickers.pickPlatform({ current: post().platform, anchor });
      if (next === null) return;
      ed.setField('platform', next, { immediate: true });
      refreshAll();
    },
  });

  // ── Tipo (al cambiar, ofrece checklist del tipo si esta vacia) ────────────
  const rTipo = rowButton({
    label: T('Tipo de contenido', 'Content type'),
    render: (v) => v.appendChild(chip(post().content_type)),
    onTap: async (anchor) => {
      const next = await ctx.pickers.pickType({ current: post().content_type, anchor });
      if (next === null || next === post().content_type) return;
      ed.setField('content_type', next, { immediate: true });
      refreshAll();
      offerChecklist(next);
    },
  });

  async function offerChecklist(type) {
    if (!checklistService.isAvailable()) return;
    const items = await checklistService.list(ed.postId);
    if (items.length) return;
    ctx.toast(T(`Checklist de ${contentTypeLabel(type)} disponible.`, `${contentTypeLabel(type)} checklist available.`), {
      type: 'info',
      action: {
        label: T('Aplicar', 'Apply'),
        onAction: () => {
          applyChecklistTemplate(ed.postId, type).then((n) => {
            if (n) ctx.toast(T(`${n} pasos agregados a la checklist.`, `${n} steps added to the checklist.`), { type: 'success' });
          });
        },
      },
    });
  }

  // ── Grabacion ──────────────────────────────────────────────────────────────
  const rGrabacion = rowButton({
    label: T('Grabación', 'Recording'),
    render: (v) => {
      const g = post().grabacion;
      if (g) v.appendChild(el('span', { class: 'edrow__plain', text: `G${g}` }));
      else v.appendChild(emptyValue(T('Sin prioridad', 'No priority')));
    },
    onTap: async (anchor) => {
      const cur = post().grabacion;
      const next = await pickFrom({
        title: T('Prioridad de grabación', 'Recording priority'),
        anchor,
        options: [
          { value: '', label: T('Sin prioridad', 'No priority'), current: !cur },
          ...[1, 2, 3, 4, 5].map((n) => ({
            value: n,
            label: `G${n}`,
            current: Number(cur) === n,
          })),
        ],
      });
      if (next === null) return;
      ed.setField('grabacion', next === '' ? null : next, { immediate: true });
      refreshAll();
    },
  });

  // ── Hecho por (staff + texto libre) ───────────────────────────────────────
  const rPersona = rowButton({
    label: T('Hecho por', 'Made by'),
    render: (v) => {
      const a = post().assignee;
      if (a) {
        v.appendChild(avatar(a, true));
        v.appendChild(el('span', { class: 'edrow__plain', text: a }));
      } else {
        v.appendChild(emptyValue(T('Sin responsable', 'Unassigned')));
      }
    },
    onTap: async (anchor) => {
      const users = await store.loadUsers();
      const res = await ctx.pickers.pickPerson({ current: post().assignee || '', users, anchor });
      if (res === null) return;
      // El server v2 acepta assignee_user_id (y copia name a assignee); el
      // backend viejo simplemente ignora la clave extra.
      ed.setField('assignee', res.name, { immediate: true });
      if (res.user_id !== undefined) ed.setField('assignee_user_id', res.user_id, { immediate: true });
      refreshAll();
    },
  });

  // ── Revision del cliente ──────────────────────────────────────────────────
  // OJO (auditoria 2026-07): el backend ya NO oculta posts del portal por
  // client_visible (el cliente ve TODO lo de su marca en list/get). El campo
  // solo gatea los avisos de revision al cliente y el conteo de pendientes
  // por aprobar, asi que el copy promete exactamente eso y no un ocultamiento
  // que no existe.
  const rVisible = rowSwitch({
    label: T('Pedir aprobación al cliente', 'Ask client for approval'),
    sub: T('Le avisa y lo cuenta como pendiente por aprobar', 'Notifies them and counts it as pending approval'),
    get: () => !!post().client_visible,
    onToggle: async (next) => {
      if (!next && post().approval_state === 'pending') {
        const sure = await pickFrom({
          title: T('Dejara de contar como pendiente', 'It will stop counting as pending'),
          options: [
            { value: 'si', label: T('Pausar la aprobación', 'Pause the approval'), sub: T('El cliente seguira viendo el post en su portal', 'The client will still see the post in their portal') },
            { value: 'no', label: T('Cancelar', 'Cancel'), current: true },
          ],
        });
        if (sure !== 'si') return false;
      }
      ed.setField('client_visible', next ? 1 : 0, { immediate: true });
      return true;
    },
  });

  // ── Programar con logos + Instagram por pieza (13-nov-2026) ───────────────
  // Vianey: "no me deja programar solamente TikTok, sí o sí me tengo que meter
  // Instagram". La fila abre la MISMA hoja del calendario (día, hora y un logo
  // por red); "Programar" otra vez actualiza y quita la red que se apagó.
  const nombresRedes = (p) => {
    const c = ed.getClient() || {};
    const igOn = c.ig_username && (p.also_instagram == null || Number(p.also_instagram) === 1);
    return [
      igOn ? 'Instagram' : null,
      Number(p.also_facebook) === 1 ? 'Facebook' : null,
      Number(p.also_tiktok) === 1 ? 'TikTok' : null,
      Number(p.also_youtube) === 1 ? 'YouTube' : null,
      Number(p.also_linkedin) === 1 ? 'LinkedIn' : null,
      Number(p.also_pinterest) === 1 ? 'Pinterest' : null,
    ].filter(Boolean);
  };
  const rProgramar = rowButton({
    label: T('Programar', 'Schedule'),
    render: (v) => {
      const p = post();
      const redesTxt = nombresRedes(p).join(' · ');
      if (p.status === 'programado' && p.publish_date && p.publish_time) {
        v.appendChild(el('span', { class: 'edrow__plain', text: `${fmtDate(p.publish_date, { weekday: 'short', day: 'numeric', month: 'short' })} · ${String(p.publish_time).slice(0, 5)}${redesTxt ? ' · ' + redesTxt : ''}` }));
      } else {
        v.appendChild(emptyValue(T('Elegir día, hora y redes', 'Pick day, time and networks')));
      }
    },
    onTap: async (anchor) => {
      const r = await ctx.pickers.pickSchedule({ post: post(), client: ed.getClient(), anchor, canProgram: true });
      if (!r || !r.fields) return;
      const p = post();
      const TEXTO = new Set(['publish_date', 'publish_time', 'platform', 'tt_options', 'yt_options']);
      let algo = false;
      for (const [k, v] of Object.entries(r.fields)) {
        const antes = p[k] == null ? null : p[k];
        const cambia = TEXTO.has(k)
          ? (antes || null) !== (v || null)
          : (antes == null ? null : Number(antes)) !== (v == null ? null : Number(v));
        if (cambia) { ed.setField(k, v); algo = true; }
      }
      // Todo viaja en UN solo guardado; el estado va al final.
      if (r.programar) { ed.setField('status', 'programado'); algo = true; }
      if (algo) await ed.flush();
      refreshAll();
    },
  });
  const rInstagram = rowSwitch({
    label: T('Publicar en Instagram', 'Publish on Instagram'),
    sub: T('Apágalo si esta pieza no va a Instagram (por ejemplo, solo TikTok)', 'Turn it off if this piece does not go to Instagram (for example, TikTok only)'),
    get: () => { const p = post(); return p.also_instagram == null ? true : Number(p.also_instagram) === 1; },
    onToggle: (next) => { ed.setField('also_instagram', next ? 1 : 0, { immediate: true }); refreshAll(); return true; },
  });

  // ── Portada del reel en Instagram (1-dic-2026) ───────────────────────────
  // Israel: "necesito poner portadas cuando se publique en Instagram". El
  // publicador ya la mandaba (cover_url); faltaba dónde ponerla: la FOTO de
  // portada aparte o un cuadro del video (lib/portada.js).
  const portada = { url: null, cargada: false, pidiendo: false };
  const igApagado = (p) => p.also_instagram != null && Number(p.also_instagram) === 0;
  function cargarPortada() {
    if (portada.cargada || portada.pidiendo || esCliente || !llevaPortada(post())) return;
    portada.pidiendo = true;
    api.get(`/posts/${encodeURIComponent(ed.postId)}/slides`)
      .then((r) => { portada.url = mismoOrigen(r && r.portada) || null; })
      .catch(() => { /* se queda "Primer cuadro" hasta abrir la hoja */ })
      .finally(() => { portada.pidiendo = false; portada.cargada = true; try { rPortada.refresh(); } catch { /* noop */ } });
  }
  const rPortada = rowButton({
    label: T('Portada en Instagram', 'Instagram cover'),
    render: (v) => {
      if (portada.url) v.appendChild(el('img', { class: 'pt-fila-mini', src: portada.url, alt: '' }));
      v.appendChild(el('span', { class: 'edrow__plain', text: portada.cargada ? textoPortada({ portada: portada.url, offset: post().thumb_offset }) : '…' }));
    },
    onTap: () => abrirPortada({
      postId: ed.postId,
      offset: post().thumb_offset,
      guardarOffset: (ms) => {
        const antes = post().thumb_offset == null ? null : Number(post().thumb_offset);
        if (antes === ms) return true;
        ed.setField('thumb_offset', ms);
        return ed.flush();
      },
      alCambiar: ({ portada: url }) => { portada.url = url || null; portada.cargada = true; rPortada.refresh(); },
    }),
  });

  // ── Tambien en Facebook (staff) ───────────────────────────────────────────
  // La pieza aprobada se publica a Instagram y, con este interruptor, TAMBIEN
  // a la pagina de Facebook conectada de la marca (Conexiones). El campo
  // also_facebook ya viajaba en el PATCH y el publicador del cron lo honra;
  // el editor nuevo simplemente no lo pintaba (2026-08-27, App Review pages).
  const rFacebook = rowSwitch({
    label: T('Publicar también en Facebook', 'Also publish on Facebook'),
    sub: T('Al publicarse, también sale en la página de Facebook conectada de la marca', "When it publishes, it also goes out on the brand's connected Facebook Page"),
    get: () => !!post().also_facebook,
    onToggle: (next) => { ed.setField('also_facebook', next ? 1 : 0, { immediate: true }); return true; },
  });

  // ── Tambien en TikTok y en YouTube (staff) ───────────────────────────────
  // 2026-09-13: el interruptor de TikTok existia en el editor VIEJO (que ya
  // nadie abre) y YouTube no existia en ninguna parte, asi que desde la app
  // solo se podia sumar Facebook. Los dos guardan ademas una decision humana
  // obligatoria (privacidad en TikTok; "contenido para ninos" en YouTube) que
  // vive en su hoja de opciones: por eso el interruptor la abre al encenderse.
  const rTikTok = rowSwitch({
    label: T('Publicar también en TikTok', 'Also publish on TikTok'),
    sub: T('Al publicarse, el video también sale en el TikTok conectado de la marca', "When it publishes, the video also goes out on the brand's connected TikTok"),
    get: () => !!post().also_tiktok,
    onToggle: (next) => {
      ed.setField('also_tiktok', next ? 1 : 0, { immediate: true });
      sincronizarCanales();
      if (next) openTikTokSheet(ed, { onSaved: () => { sincronizarCanales(); } });
      return true;
    },
  });
  const rTikTokOpts = rowButton({
    label: T('Opciones de TikTok', 'TikTok options'),
    render: (v) => v.appendChild(el('span', { text: resumenTikTok(post()) })),
    onTap: () => openTikTokSheet(ed, { onSaved: () => { sincronizarCanales(); } }),
  });

  const rYouTube = rowSwitch({
    label: T('Publicar también en YouTube', 'Also publish on YouTube'),
    sub: T('Solo piezas con video; los reels 9:16 salen como Short', 'Video pieces only; 9:16 reels go out as a Short'),
    get: () => !!post().also_youtube,
    onToggle: (next) => {
      ed.setField('also_youtube', next ? 1 : 0, { immediate: true });
      sincronizarCanales();
      if (next) openYouTubeSheet(ed, { onSaved: () => { sincronizarCanales(); } });
      return true;
    },
  });
  const rYouTubeOpts = rowButton({
    label: T('Opciones de YouTube', 'YouTube options'),
    render: (v) => v.appendChild(el('span', { text: resumenYouTube(post()) })),
    onTap: () => openYouTubeSheet(ed, { onSaved: () => { sincronizarCanales(); } }),
  });
  // Ya subido: la app lee el video DE VUELTA en el canal y ensena lo que
  // YouTube contesta (canal, privacidad, fecha) sin abrir YouTube Studio.
  const rYouTubeVideo = rowButton({
    label: T('El video en YouTube', 'The video on YouTube'),
    render: (v) => v.appendChild(el('span', { text: T('Ver lo que dice el canal', 'See what the channel says') })),
    onTap: () => openYouTubeVideoSheet(ed),
  });

  // ── Tambien en LinkedIn (staff) ───────────────────────────────────────────
  // 9-oct-2026: perfil de la persona o pagina de empresa de la marca. El
  // destino lo elige la persona (li_options.destino); sin pagina conectada
  // solo existe el perfil. LinkedIn no programa por API: lo manda el reloj.
  const cliLi = () => ed.getClient() || {};
  const destinoLi = () => { try { return (JSON.parse(post().li_options || '{}').destino) || 'perfil'; } catch { return 'perfil'; } };
  const rLinkedIn = rowSwitch({
    label: T('Publicar también en LinkedIn', 'Also publish on LinkedIn'),
    sub: T('Al publicarse, también sale en el LinkedIn conectado de la marca (perfil o página)', "When it publishes, it also goes out on the brand's connected LinkedIn (profile or Page)"),
    get: () => !!post().also_linkedin,
    onToggle: (next) => { ed.setField('also_linkedin', next ? 1 : 0, { immediate: true }); sincronizarCanales(); return true; },
  });
  const rLinkedInDest = rowButton({
    label: T('Destino en LinkedIn', 'LinkedIn destination'),
    render: (v) => {
      const c = cliLi();
      const d = destinoLi();
      v.appendChild(el('span', { text: d === 'pagina'
        ? `${T('Página', 'Page')} · ${c.li_org_name || ''}`
        : `${T('Perfil', 'Profile')} · ${c.li_person_name || T('persona conectada', 'connected person')}` }));
    },
    onTap: async (anchor) => {
      const c = cliLi();
      const cur = destinoLi();
      const next = await pickFrom({
        title: T('¿Dónde sale en LinkedIn?', 'Where does it go on LinkedIn?'),
        anchor,
        options: [
          { value: 'perfil', label: `${T('Perfil', 'Profile')} · ${c.li_person_name || T('persona conectada', 'connected person')}`, current: cur === 'perfil' },
          ...(c.li_org_name ? [{ value: 'pagina', label: `${T('Página', 'Page')} · ${c.li_org_name}`, current: cur === 'pagina' }] : []),
        ],
      });
      if (next === null || next === cur) return;
      ed.setField('li_options', JSON.stringify({ destino: next }), { immediate: true });
      sincronizarCanales();
    },
  });

  // ── Tambien en Pinterest (staff, 25-nov-2026) ─────────────────────────────
  // El pin va al tablero de la marca (Conexiones → Pinterest → Tablero).
  // Mientras Pinterest tenga la app en modo prueba no deja publicar pines
  // (25-nov-2026): el interruptor avisa y no se prende (sí se puede apagar).
  const pinEnPrueba = () => !!(ed.getClient() || {}).pin_en_prueba;
  const rPinterest = rowSwitch({
    label: T('Publicar también en Pinterest', 'Also publish on Pinterest'),
    sub: pinEnPrueba()
      ? T('En espera: Pinterest todavía no aprueba la app y no deja publicar pines', 'Awaiting approval: Pinterest has not approved the app yet and does not allow publishing Pins')
      : T('Al publicarse, también sale como pin en el tablero de la marca', "When it publishes, it also goes out as a pin on the brand's board"),
    get: () => !!post().also_pinterest,
    onToggle: (next) => {
      if (next && pinEnPrueba()) return false;
      ed.setField('also_pinterest', next ? 1 : 0, { immediate: true }); sincronizarCanales(); return true;
    },
  });

  // Si un canal extra falló, el equipo tiene que VERLO aquí: hasta ahora el
  // error solo vivía en la columna y en un aviso que se pierde en la lista.
  const avisoCanales = el('div', { class: 'alert alert--error', hidden: true });
  // Esperas que se resuelven solas (tope de 10 por canal de YouTube, límite
  // del día): van en azul, no en rojo, porque no hay nada que arreglar.
  const avisoEspera = el('div', { class: 'alert alert--info', hidden: true });
  const ES_ESPERA = /sube sola|vuelve a intentar sola|Se libera|^Pinterest: En espera/;

  // Las filas de opciones solo existen cuando su canal está encendido.
  function sincronizarCanales() {
    const p = post();
    rPortada.el.hidden = !llevaPortada(p) || igApagado(p);
    if (!rPortada.el.hidden && (ed.getClient() || {}).ig_username) cargarPortada();
    rTikTokOpts.el.hidden = !p.also_tiktok;
    rYouTubeOpts.el.hidden = !p.also_youtube;
    rYouTubeVideo.el.hidden = !p.yt_video_id;
    rLinkedInDest.el.hidden = !p.also_linkedin;
    try { rTikTokOpts.refresh(); rYouTubeOpts.refresh(); rYouTubeVideo.refresh(); rLinkedInDest.refresh(); } catch { /* noop */ }
    const fallos = [
      p.fb_error ? `Facebook: ${p.fb_error}` : null,
      p.tt_error ? `TikTok: ${p.tt_error}` : null,
      p.yt_error ? `YouTube: ${p.yt_error}` : null,
      p.li_error ? `LinkedIn: ${p.li_error}` : null,
      p.pin_error ? `Pinterest: ${p.pin_error}` : null,
    ].filter(Boolean);
    const esperas = fallos.filter((f) => ES_ESPERA.test(f));
    const errores = fallos.filter((f) => !ES_ESPERA.test(f));
    while (avisoCanales.firstChild) avisoCanales.removeChild(avisoCanales.firstChild);
    avisoCanales.hidden = !errores.length;
    for (const f of errores) avisoCanales.appendChild(el('div', { text: f }));
    while (avisoEspera.firstChild) avisoEspera.removeChild(avisoEspera.firstChild);
    avisoEspera.hidden = !esperas.length;
    for (const f of esperas) avisoEspera.appendChild(el('div', { text: f }));
  }

  // ── URLs ───────────────────────────────────────────────────────────────────
  const rInspo = rowUrl({
    label: T('Inspiración', 'Inspiration'),
    get: () => post().inspo_url,
    onSave: (v) => ed.setField('inspo_url', v || null, { immediate: true }),
  });
  const rVideo = rowUrl({
    label: 'Video',
    get: () => post().video_url,
    onSave: (v) => ed.setField('video_url', v || null, { immediate: true }),
  });

  // ── Notas ──────────────────────────────────────────────────────────────────
  const rNotas = rowTextExpand({
    label: T('Notas del equipo', 'Team notes'),
    get: () => post().notes_team,
    onSave: (v) => ed.setField('notes_team', v, { immediate: true }),
    placeholder: T('Notas internas del equipo (el cliente no las ve)', 'Internal team notes (the client does not see them)'),
  });

  // Filas dinamicas por persona segun note_labels del cliente activo.
  const client = ed.getClient();
  const noteLabels = (client && Array.isArray(client.note_labels)) ? client.note_labels : [];
  const personRows = noteLabels.map((person) => rowTextExpand({
    label: T(`Notas ${person}`, `Notes for ${person}`),
    get: () => {
      const np = post().notes_people;
      return (np && typeof np === 'object' && np[person]) || '';
    },
    onSave: (v) => {
      const cur = post().notes_people;
      const base = (cur && typeof cur === 'object') ? cur : {};
      const merged = { ...base, [person]: v };
      ed.setField('notes_people', merged, { immediate: true });
    },
    placeholder: T(`Pendientes o notas para ${person}`, `To-dos or notes for ${person}`),
  }));

  // ── Qué ve el CLIENTE ──────────────────────────────────────────────────────
  // Auditoría 2026-07-31: este tab no tenía NINGÚN gate de rol, así que el
  // cliente veía y podía tocar controles internos que las reglas de producto
  // prohíben — marcar "Publicado", cambiar niveles de Grabación, sobreescribir
  // a ciegas "Notas del equipo" (se le pintaban vacías), apagar "Pedir
  // aprobación", y un selector de personal que para él siempre da 403.
  // Al cliente le quedan: fecha, plataforma, tipo, enlaces y SU decisión de
  // aprobación (los mismos 2 botones que ya tiene en el calendario).
  const esCliente = isClientRole();

  rows.push(
    rEstado, rFecha, rHora, rPlataforma, rTipo, rInspo, rVideo,
    ...(esCliente ? [] : [...(aprobacionActiva ? [rAprobacion] : []), rGrabacion, rPersona, ...(aprobacionActiva ? [rVisible] : []), rProgramar, rInstagram, rPortada, rFacebook, rTikTok, rTikTokOpts, rYouTube, rYouTubeOpts, rYouTubeVideo, rLinkedIn, rLinkedInDest, rPinterest, rNotas, ...personRows]),
  );

  addSection(T('Flujo', 'Flow'), [rEstado.el, ...(esCliente || !aprobacionActiva ? [] : [rAprobacion.el]), rFecha.el, rHora.el]);
  addSection(T('Formato', 'Format'), [rPlataforma.el, rTipo.el, ...(esCliente ? [] : [rGrabacion.el, rPersona.el])]);
  if (!esCliente && aprobacionActiva) addSection(T('Cliente', 'Client'), [rVisible.el]);
  const igConectado = !!((ed.getClient() || {}).ig_username);
  if (!esCliente) { cssPortada(); addSection(T('Redes', 'Distribution'), [rProgramar.el, ...(igConectado ? [rInstagram.el, rPortada.el] : []), rFacebook.el, rTikTok.el, rTikTokOpts.el, rYouTube.el, rYouTubeOpts.el, rYouTubeVideo.el, rLinkedIn.el, rLinkedInDest.el, rPinterest.el, avisoEspera, avisoCanales]); }
  addSection(T('Enlaces', 'Links'), [rInspo.el, rVideo.el]);
  if (!esCliente) addSection(T('Notas', 'Notes'), [rNotas.el, ...personRows.map((r) => r.el)]);

  if (!esCliente) sincronizarCanales();

  function refreshAll() {
    for (const r of rows) { try { r.refresh(); } catch { /* noop */ } }
    if (!esCliente) sincronizarCanales();
    ed.refreshHeader();
  }

  // El snapshot puede cambiar por fuera (conflicto 409 resuelto, aprobacion).
  const offUpdated = store.on('post:updated', ({ id } = {}) => {
    if (id === ed.postId) refreshAll();
  });

  host.appendChild(root);

  return function dispose() {
    offUpdated();
  };
}
