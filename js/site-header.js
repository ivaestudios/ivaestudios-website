/* Google Analytics 4: flujo "IVAE Studios" (G-PLL9HVDWGG, cuenta de Analytics
   vianeydmphoto). Vive aqui porque site-header.js lo cargan todas las paginas de
   fotografia; IVAE Marketing, la galeria y los paneles no lo cargan.
   Politica de privacidad 7.2: quien entra desde Europa (zona horaria Europe/* o
   islas atlanticas de la UE) ve un aviso y solo se mide si acepta; al resto se le
   mide desde la primera pagina y puede apagarlo con el boton
   [data-analytics-optout] de la politica. La eleccion queda en localStorage
   'ivae_analytics' = 'granted' | 'denied'. 2026-10-29. */
(function () {
  'use strict';

  var GA_ID = 'G-PLL9HVDWGG';
  var KEY = 'ivae_analytics';
  var host = location.hostname;
  if (host !== 'ivaestudios.com' && host !== 'www.ivaestudios.com') return;
  if (/^\/(gallery|admin)(\/|$)/.test(location.pathname)) return;

  var isES = location.pathname === '/es' || location.pathname.indexOf('/es/') === 0;
  var loaded = false;

  function getChoice() { try { return localStorage.getItem(KEY); } catch (e) { return null; } }
  function setChoice(v) { try { localStorage.setItem(KEY, v); } catch (e) { /* sin almacenamiento */ } }

  function inEurope() {
    try {
      var tz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
      return tz.indexOf('Europe/') === 0 || /^Atlantic\/(Canary|Madeira|Azores|Reykjavik|Faroe)$/.test(tz);
    } catch (e) { return false; }
  }

  function load() {
    if (loaded) return;
    loaded = true;
    window['ga-disable-' + GA_ID] = false;
    window.dataLayer = window.dataLayer || [];
    window.gtag = window.gtag || function () { window.dataLayer.push(arguments); };
    window.gtag('js', new Date());
    window.gtag('config', GA_ID, {
      allow_google_signals: false,
      allow_ad_personalization_signals: false,
      cookie_expires: 34128000 /* 13 meses */
    });
    var s = document.createElement('script');
    s.async = true;
    s.src = 'https://www.googletagmanager.com/gtag/js?id=' + GA_ID;
    document.head.appendChild(s);
  }

  /* Eventos propios: inquiry-send.js manda generate_lead con esto. */
  window.ivaeTrack = function (name, params) {
    if (loaded && window.gtag) window.gtag('event', name, params || {});
  };

  /* Clics de contacto: WhatsApp, llamada y correo. */
  document.addEventListener('click', function (e) {
    var a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
    if (!a) return;
    var href = a.getAttribute('href') || '';
    var name = /wa\.me|whatsapp\.com|^whatsapp:/i.test(href) ? 'contact_whatsapp'
      : /^tel:/i.test(href) ? 'contact_phone'
      : /^mailto:/i.test(href) ? 'contact_email' : '';
    if (name) window.ivaeTrack(name, { link_url: href.split('?')[0] });
  }, true);

  /* Boton de la politica de privacidad: apaga la medicion en este navegador. */
  document.addEventListener('click', function (e) {
    var b = e.target && e.target.closest ? e.target.closest('[data-analytics-optout]') : null;
    if (!b) return;
    e.preventDefault();
    setChoice('denied');
    window['ga-disable-' + GA_ID] = true;
    b.textContent = isES ? 'Listo: la analítica quedó apagada en este navegador.' : 'Done: analytics is now off in this browser.';
  });

  function banner() {
    var t = isES
      ? { msg: 'Usamos Google Analytics solo si aceptas, para saber qué páginas ayudan a planear una sesión.', yes: 'Aceptar', no: 'Rechazar', more: 'Privacidad', href: '/es/politica-de-privacidad#cookies', label: 'Aviso de analítica' }
      : { msg: 'We use Google Analytics only if you accept, to see which pages help people plan a session.', yes: 'Accept', no: 'Decline', more: 'Privacy', href: '/privacy-policy#cookies', label: 'Analytics notice' };
    var css = document.createElement('style');
    css.textContent =
      '.ivae-consent{position:fixed;left:12px;right:12px;bottom:calc(12px + env(safe-area-inset-bottom,0px));z-index:2147483000;max-width:560px;margin:0 auto;background:#fff;color:#1f3a5a;border:1px solid rgba(31,58,90,.22);box-shadow:0 8px 24px rgba(0,0,0,.12);padding:12px 14px;font-size:13px;line-height:1.45}' +
      '.ivae-consent p{margin:0 0 10px}.ivae-consent a{color:inherit;text-decoration:underline}' +
      '.ivae-consent-row{display:flex;gap:8px;align-items:center}' +
      '.ivae-consent button{font:inherit;font-size:13px;min-height:40px;padding:0 16px;cursor:pointer;border:1px solid #1f3a5a}' +
      '.ivae-consent .ivae-yes{background:#1f3a5a;color:#fff}.ivae-consent .ivae-no{background:#fff;color:#1f3a5a}' +
      '.ivae-consent .ivae-more{margin-left:auto}';
    document.head.appendChild(css);
    var box = document.createElement('div');
    box.className = 'ivae-consent';
    box.setAttribute('role', 'region');
    box.setAttribute('aria-label', t.label);
    var p = document.createElement('p');
    p.textContent = t.msg;
    var row = document.createElement('div');
    row.className = 'ivae-consent-row';
    var yes = document.createElement('button');
    yes.type = 'button'; yes.className = 'ivae-yes'; yes.textContent = t.yes;
    var no = document.createElement('button');
    no.type = 'button'; no.className = 'ivae-no'; no.textContent = t.no;
    var more = document.createElement('a');
    more.className = 'ivae-more'; more.href = t.href; more.textContent = t.more;
    row.appendChild(yes); row.appendChild(no); row.appendChild(more);
    box.appendChild(p); box.appendChild(row);
    document.body.appendChild(box);
    /* Si la pagina tiene una barra fija abajo (Reservar / WhatsApp en celular), el aviso va encima. */
    function lift() {
      var h = 0, vw = window.innerWidth, vh = window.innerHeight;
      var all = document.body.querySelectorAll('*');
      for (var i = 0; i < all.length; i++) {
        var el = all[i];
        if (el === box || box.contains(el)) continue;
        var cs = window.getComputedStyle(el);
        if (cs.position !== 'fixed' || cs.display === 'none' || cs.visibility === 'hidden') continue;
        var r = el.getBoundingClientRect();
        if (r.width > vw * 0.6 && r.height > 0 && r.height < vh * 0.3 && Math.abs(r.bottom - vh) < 4) h = Math.max(h, r.height);
      }
      box.style.bottom = 'calc(' + (h + 12) + 'px + env(safe-area-inset-bottom,0px))';
    }
    lift(); setTimeout(lift, 800); window.addEventListener('resize', lift);
    yes.addEventListener('click', function () { setChoice('granted'); box.remove(); load(); });
    no.addEventListener('click', function () { setChoice('denied'); box.remove(); });
  }

  var choice = getChoice();
  if (choice === 'denied') { window['ga-disable-' + GA_ID] = true; return; }
  if (choice === 'granted' || !inEurope()) { load(); return; }
  if (document.body) banner();
  else document.addEventListener('DOMContentLoaded', banner);
})();

/* IVAE Studios — Single source of truth for the site header.
   Injects the canonical header on every page. EN + ES aware.
   Replaces any existing <header id="siteHeader"> in the DOM with this version. */
(function () {
  'use strict';

  var path = location.pathname.replace(/\/$/, '') || '/';
  var isES = path.indexOf('/es/') === 0 || path === '/es';

  // Reciprocal map for the language switcher
  var enFromEs = {
    '/es': '/',
    '/es/fotografo-familiar-destino-mexico': '/destination-family-photographer-mexico',
    '/es/fotografo-parejas-destino-mexico': '/destination-couples-photographer-mexico',
    '/es/fotografo-bodas-playa-del-carmen': '/playa-del-carmen-wedding-photographer',
    '/es/fotografo-familiar-playa-del-carmen': '/playa-del-carmen-family-photographer',
    '/es/fotografo-economico-cancun': '/affordable-photographer-cancun',
    '/es/sesion-de-fotos-atardecer-cancun': '/sunset-photoshoot-cancun',
    '/es/fotografo-vacaciones-cancun': '/vacation-photographer-cancun',
    '/es/fotografo-propuesta-tulum': '/tulum-proposal-photographer',
    '/es/fotografo-propuesta-playa-del-carmen': '/playa-del-carmen-proposal-photographer',
    '/es/fotografo-propuesta-isla-mujeres': '/isla-mujeres-proposal-photographer',
    '/es/fotografo-propuesta-riviera-maya': '/riviera-maya-proposal-photographer',
    '/es/fotografo-bodas-lujo-cancun': '/luxury-wedding-photographer-cancun',
    '/es/fotografo-bodas-isla-mujeres': '/isla-mujeres-wedding-photographer',
    '/es/fotografo-bodas-riviera-maya': '/riviera-maya-wedding-photographer',
    '/es/fotografo-parejas-isla-mujeres': '/isla-mujeres-couples-photographer',
    '/es/fotografo-familiar-puerto-morelos': '/puerto-morelos-family-photographer',
    '/es/sesion-de-fotos-playa-cancun': '/cancun-beach-photographer',
    '/es/fotografo-zona-hotelera-cancun': '/cancun-hotel-zone-photographer',
    '/es/paquetes-sesion-fotos-pareja-cancun': '/cancun-couples-photoshoot-packages',
    '/es/fotografo-compromiso-riviera-maya': '/riviera-maya-engagement-photographer',
    '/es/fotos-embarazo-riviera-maya': '/riviera-maya-maternity-photographer',
    '/es/fotografo-parejas-riviera-maya': '/riviera-maya-couples-photographer',
    '/es/hoteles-cancun-fotografo-externo-reglas': '/cancun-resorts-outside-photographer-policy',
    '/es/fotografo-familiar-tulum': '/tulum-family-photographer',
    '/es/fotografo-familiar-isla-mujeres': '/isla-mujeres-family-photographer',
    '/es/comparativa/mejor-fotografo-familiar-cancun': '/comparison/best-family-photographer-cancun',
    '/es/fotografo-parejas-playa-del-carmen': '/playa-del-carmen-couples-photographer',
    '/es/fotografo-bodas-tulum': '/tulum-wedding-photographer',
    '/es/fotografo-parejas-tulum': '/tulum-couples-photographer',
    '/es/fotografo-bodas-san-miguel-de-allende': '/san-miguel-de-allende-wedding-photographer',
    '/es/fotografo-parejas-san-miguel-de-allende': '/san-miguel-de-allende-couples-photographer',
    '/es/fotografo-bodas-valle-de-bravo': '/valle-de-bravo-wedding-photographer',
    '/es/fotografo-bodas-puerto-vallarta': '/puerto-vallarta-wedding-photographer',
    '/es/fotografo-familiar-puerto-vallarta': '/puerto-vallarta-family-photographer',
    '/es/fotografo-parejas-puerto-vallarta': '/puerto-vallarta-couples-photographer',
    '/es/fotografo-bodas-oaxaca': '/oaxaca-wedding-photographer',
    '/es/fotografo-bodas-merida': '/merida-wedding-photographer',
    '/es/fotografo-familiar-merida': '/merida-family-photographer',
    '/es/fotografo-bodas-ciudad-de-mexico': '/mexico-city-wedding-photographer',
    '/es/fotografo-familiar-ciudad-de-mexico': '/mexico-city-family-photographer',
    '/es/fotografo-bodas-guadalajara': '/guadalajara-wedding-photographer',
    '/es/acerca-de': '/about',
    '/es/fotos-familiares-lujo-cancun': '/luxury-family-photos-cancun',
    '/es/paquetes-sesion-fotos-cancun': '/cancun-family-photoshoot-packages',
    '/es/fotografia-parejas-mexico': '/couples-photography-mexico',
    '/es/editorial-de-lujo': '/luxury-editorial',
    '/es/fotografo-bodas-destino-mexico': '/luxury-weddings',
    '/es/blog': '/blog',
    '/es/marca': '/brand',
    '/es/politica-de-privacidad': '/privacy-policy',
    '/es/declaracion-accesibilidad': '/accessibility-statement',
    '/es/vianey-diaz': '/vianey-diaz',
    '/es/manejo-redes-sociales': '/social-media-management',
    '/es/redes-sociales-hoteles-lujo-mexico': '/social-media-luxury-hotels-mexico',
    '/es/redes-sociales-restaurantes-cancun': '/social-media-restaurants-cancun',
    '/es/redes-sociales-spa-wellness-mexico': '/social-media-spa-wellness-mexico',
    '/es/redes-sociales-clinica-dental-mexico': '/social-media-dental-clinic-mexico',
    '/es/agencia-tiktok-hoteles-mexico': '/tiktok-agency-hotels-mexico',
    '/es/marketing-politico-quintana-roo': '/political-marketing-quintana-roo',
    '/es/manejo-instagram-cancun': '/instagram-management-cancun'
  };
  var esFromEn = {};
  Object.keys(enFromEs).forEach(function (k) { esFromEn[enFromEs[k]] = k; });

  var enHref = isES ? (enFromEs[path] || '/') : (path || '/');
  var esHref = isES ? (path || '/es/') : (esFromEn[path] || '/es/');

  // Make sure trailing slashes match site convention
  if (enHref === '/es') enHref = '/es/';

  var labels = isES ? {
    home: 'Inicio', about: 'Acerca', services: 'Servicios', blog: 'Diario',
    gallery: 'Galería',
    cta: 'Comenzar Consulta', menuOpen: 'Abrir navegación', langGroup: 'Idioma'
  } : {
    home: 'Home', about: 'About', services: 'Services', blog: 'Journal',
    gallery: 'Gallery',
    cta: 'Begin Inquiry', menuOpen: 'Open navigation', langGroup: 'Language'
  };
  // Client gallery portal (gallery.ivaestudios.com) — same link both languages.
  var galleryHref = 'https://gallery.ivaestudios.com/';

  var homeHref = isES ? '/es/' : '/';
  var aboutHref = isES ? '/es/acerca-de' : '/about';
  var blogHref = isES ? '/es/blog' : '/blog';

  var enActive = !isES ? ' class="is-active" aria-current="page"' : '';
  var esActive = isES ? ' class="is-active" aria-current="page"' : '';

  // Service URLs (EN + ES) for the mobile nav drawer
  var weddingsHref = isES ? '/es/fotografo-bodas-destino-mexico' : '/destination-wedding-photographer-mexico';
  var familyHref = isES ? '/es/fotos-familiares-lujo-cancun' : '/luxury-family-photos-cancun';
  var couplesHref = isES ? '/es/fotografia-parejas-mexico' : '/couples-photography-mexico';
  var editorialHref = isES ? '/es/editorial-de-lujo' : '/luxury-editorial';
  var marketingHref = isES ? '/es/manejo-redes-sociales' : '/social-media-management';

  var serviceLabels = isES ? {
    weddings: 'Bodas', family: 'Familia', couples: 'Parejas', editorial: 'Editorial', marketing: 'Marketing'
  } : {
    weddings: 'Weddings', family: 'Family', couples: 'Couples', editorial: 'Editorial', marketing: 'Marketing'
  };

  // Destination pages (EN + ES) for the mobile nav drawer
  var destItems = [
    { en: '/destination-family-photographer-mexico', es: '/es/fotografo-familiar-destino-mexico', enL: 'Across Mexico \u00b7 Families', esL: 'Todo M\u00e9xico \u00b7 Familias' },
    { en: '/destination-couples-photographer-mexico', es: '/es/fotografo-parejas-destino-mexico', enL: 'Across Mexico \u00b7 Couples', esL: 'Todo M\u00e9xico \u00b7 Parejas' },
    { en: '/cancun-wedding-photographer', es: '/es/fotografo-bodas-cancun', enL: 'Cancun \u00b7 Weddings', esL: 'Canc\u00fan \u00b7 Bodas' },
    { en: '/playa-mujeres-wedding-photographer', es: '/es/fotografo-bodas-playa-mujeres', enL: 'Playa Mujeres', esL: 'Playa Mujeres' },
    { en: '/playa-del-carmen-wedding-photographer', es: '/es/fotografo-bodas-playa-del-carmen', enL: 'Playa del Carmen', esL: 'Playa del Carmen' },
    { en: '/tulum-wedding-photographer', es: '/es/fotografo-bodas-tulum', enL: 'Tulum', esL: 'Tulum' },
    { en: '/san-miguel-de-allende-wedding-photographer', es: '/es/fotografo-bodas-san-miguel-de-allende', enL: 'San Miguel de Allende', esL: 'San Miguel de Allende' },
    { en: '/valle-de-bravo-wedding-photographer', es: '/es/fotografo-bodas-valle-de-bravo', enL: 'Valle de Bravo', esL: 'Valle de Bravo' },
    { en: '/puerto-vallarta-wedding-photographer', es: '/es/fotografo-bodas-puerto-vallarta', enL: 'Puerto Vallarta', esL: 'Puerto Vallarta' },
    { en: '/oaxaca-wedding-photographer', es: '/es/fotografo-bodas-oaxaca', enL: 'Oaxaca', esL: 'Oaxaca' },
    { en: '/merida-wedding-photographer', es: '/es/fotografo-bodas-merida', enL: 'M\u00e9rida', esL: 'M\u00e9rida' },
    { en: '/mexico-city-wedding-photographer', es: '/es/fotografo-bodas-ciudad-de-mexico', enL: 'Mexico City', esL: 'Ciudad de M\u00e9xico' },
    { en: '/guadalajara-wedding-photographer', es: '/es/fotografo-bodas-guadalajara', enL: 'Guadalajara', esL: 'Guadalajara' }
  ];
  var destLabel = isES ? 'Destinos' : 'Destinations';
  var destLinks = destItems.map(function (d) {
    return '<a href="' + (isES ? d.es : d.en) + '" class="m-nav-sublink">' + (isES ? d.esL : d.enL) + '</a>';
  }).join('');

  var headerHTML = ''
    + '<header class="site-header" id="siteHeader" role="banner" data-injected="true">'
    +   '<a href="' + homeHref + '" class="h-logo" aria-label="IVAE Studios"><img class="lg-navy" src="/images/logo-ivae-h-navy.png" alt="IVAE Studios" decoding="async"/><img class="lg-cream" src="/images/logo-ivae-h-cream.png" alt="IVAE Studios" aria-hidden="true" decoding="async"/></a>'
    +   '<nav aria-label="Primary">'
    +     '<ul class="h-nav">'
    +       '<li><a href="' + homeHref + '">' + labels.home + '</a></li>'
    +       '<li><a href="' + aboutHref + '">' + labels.about + '</a></li>'
    +       '<li><a href="#services">' + labels.services + '</a></li>'
    +       '<li><a href="' + blogHref + '">' + labels.blog + '</a></li>'
    +       '<li><a href="' + galleryHref + '">' + labels.gallery + '</a></li>'
    +     '</ul>'
    +   '</nav>'
    +   '<div class="lang-switch" role="group" aria-label="' + labels.langGroup + '">'
    +     '<a href="' + enHref + '" data-lang-switch="en" hreflang="en" lang="en"' + enActive + '>EN</a>'
    +     '<span class="lang-sep" aria-hidden="true">|</span>'
    +     '<a href="' + esHref + '" data-lang-switch="es" hreflang="es" lang="es"' + esActive + '>ES</a>'
    +   '</div>'
    +   '<a href="#inquiry" class="h-cta">'
    +     labels.cta
    +     '<svg fill="none" stroke="currentColor" stroke-width="1.4" viewBox="0 0 24 24" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" d="M17.25 8.25L21 12m0 0l-3.75 3.75M21 12H3"/></svg>'
    +   '</a>'
    +   '<button class="h-burger" id="hBurger" type="button" aria-expanded="false" aria-controls="mNav" aria-label="' + labels.menuOpen + '"><span></span><span></span><span></span></button>'
    + '</header>'
    // Mobile navigation drawer — full-screen on mobile, slides in from right
    + '<nav class="m-nav" id="mNav" aria-label="Mobile navigation" aria-hidden="true">'
    +   '<button class="m-nav-close" id="mNavClose" type="button" aria-label="' + (isES ? 'Cerrar navegación' : 'Close navigation') + '">'
    +     '<svg fill="none" stroke="currentColor" stroke-width="1.5" viewBox="0 0 24 24" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" d="M6 18L18 6M6 6l12 12"/></svg>'
    +   '</button>'
    +   '<div class="m-nav-inner">'
    +     '<a href="' + homeHref + '" class="m-nav-link">' + labels.home + '</a>'
    +     '<a href="' + aboutHref + '" class="m-nav-link">' + labels.about + '</a>'
    +     '<div class="m-nav-section">'
    +       '<div class="m-nav-section-label">' + labels.services + '</div>'
    +       '<a href="' + weddingsHref + '" class="m-nav-sublink">' + serviceLabels.weddings + '</a>'
    +       '<a href="' + familyHref + '" class="m-nav-sublink">' + serviceLabels.family + '</a>'
    +       '<a href="' + couplesHref + '" class="m-nav-sublink">' + serviceLabels.couples + '</a>'
    +       '<a href="' + editorialHref + '" class="m-nav-sublink">' + serviceLabels.editorial + '</a>'
    +       '<a href="' + marketingHref + '" class="m-nav-sublink m-nav-sublink--accent">' + serviceLabels.marketing + ' <span class="m-nav-pill">NEW</span></a>'
    +     '</div>'
    +     '<div class="m-nav-section">'
    +       '<div class="m-nav-section-label">' + destLabel + '</div>'
    +       destLinks
    +     '</div>'
    +     '<a href="' + blogHref + '" class="m-nav-link">' + labels.blog + '</a>'
    +     '<a href="' + galleryHref + '" class="m-nav-link">' + labels.gallery + '</a>'
    +     '<div class="m-nav-lang">'
    +       '<a href="' + enHref + '" data-lang-switch="en" hreflang="en"' + enActive + '>EN</a>'
    +       '<span aria-hidden="true">·</span>'
    +       '<a href="' + esHref + '" data-lang-switch="es" hreflang="es"' + esActive + '>ES</a>'
    +     '</div>'
    +     '<a href="#inquiry" class="m-nav-cta">' + labels.cta + '</a>'
    +   '</div>'
    + '</nav>'
    + '<div class="m-nav-scrim" id="mNavScrim" aria-hidden="true"></div>';

  function inject() {
    // Remove any pre-existing mobile-nav DOM so the canonical injection
    // below never produces duplicate IDs (#mNav / #mNavScrim). Pages that
    // shipped a static <nav id="mNav"> would otherwise leave a ghost
    // drawer behind that swallows getElementById lookups and breaks the
    // burger toggle.
    var staleMNav = document.getElementById('mNav');
    if (staleMNav) staleMNav.parentNode.removeChild(staleMNav);
    var staleScrim = document.getElementById('mNavScrim');
    if (staleScrim) staleScrim.parentNode.removeChild(staleScrim);

    var existing = document.getElementById('siteHeader');
    if (existing) {
      // Replace inline static header with the canonical one
      existing.outerHTML = headerHTML;
    } else if (document.body) {
      // No static header on the page — inject at body top
      document.body.insertAdjacentHTML('afterbegin', headerHTML);
    } else {
      // body not ready yet — defer
      document.addEventListener('DOMContentLoaded', inject, { once: true });
      return;
    }

    // Mark active page in nav
    var here = path === '/es' ? '/es/' : (path || '/');
    var navLinks = document.querySelectorAll('#siteHeader .h-nav a');
    navLinks.forEach(function (a) {
      var href = a.getAttribute('href') || '';
      var hrefNorm = href.replace(/\/$/, '') || '/';
      var hereNorm = here.replace(/\/$/, '') || '/';
      if (hrefNorm === hereNorm && href.indexOf('#') === -1) {
        a.classList.add('is-active');
        a.setAttribute('aria-current', 'page');
      }
    });

    // Wire burger toggle — opens mobile nav drawer
    var burger = document.getElementById('hBurger');
    var mNav = document.getElementById('mNav');
    var mNavScrim = document.getElementById('mNavScrim');
    var mNavClose = document.getElementById('mNavClose');

    function setNavOpen(open) {
      if (burger) burger.setAttribute('aria-expanded', open ? 'true' : 'false');
      if (mNav) {
        mNav.classList.toggle('is-open', open);
        mNav.setAttribute('aria-hidden', open ? 'false' : 'true');
      }
      if (mNavScrim) mNavScrim.classList.toggle('is-open', open);
      document.body.style.overflow = open ? 'hidden' : '';
    }

    if (burger) {
      burger.addEventListener('click', function () {
        var open = burger.getAttribute('aria-expanded') === 'true';
        setNavOpen(!open);
      });
    }
    if (mNavClose) mNavClose.addEventListener('click', function () { setNavOpen(false); });
    if (mNavScrim) mNavScrim.addEventListener('click', function () { setNavOpen(false); });

    // Close on Escape key
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && mNav && mNav.classList.contains('is-open')) {
        setNavOpen(false);
      }
    });

    // Close drawer when a nav link is clicked
    document.querySelectorAll('#mNav a').forEach(function (link) {
      link.addEventListener('click', function () { setNavOpen(false); });
    });

    // Scrolled class on header for scroll effects
    var header = document.getElementById('siteHeader');
    if (header) {
      /* Marca de que ESTE script está vivo: solo entonces el CSS se atreve
         a esconder el botón flotante en la portada. Si el script falla,
         el botón se queda visible como siempre. */
      document.documentElement.classList.add('ivae-fab-auto');
      var lastScrolled = false, lastHero = false;
      var onScroll = function () {
        var y = window.pageYOffset || document.documentElement.scrollTop;
        var scrolled = y > 40;
        if (scrolled !== lastScrolled) {
          header.classList.toggle('scrolled', scrolled);
          lastScrolled = scrolled;
        }
        /* El botón flotante de WhatsApp no debe pararse encima del titular
           del hero: aparece cuando la visitante ya pasó la primera pantalla. */
        var fuera = y > (window.innerHeight * 0.62);
        if (fuera !== lastHero) {
          document.documentElement.classList.toggle('ivae-paso-hero', fuera);
          lastHero = fuera;
        }
      };
      onScroll();
      window.addEventListener('scroll', onScroll, { passive: true });
    }

    // Resolve the primary CTA target. Most interior pages (venues, legal,
    // author, blog posts) have no in-page #inquiry section, so the gold
    // "Begin Inquiry"/"Comenzar Consulta" button would scroll nowhere. Fall
    // back to the studio's canonical consultation email when no #inquiry
    // anchor exists on the page; keep the smooth-scroll on pages that have it.
    // Las páginas no usan todas el mismo id para su bloque de consulta:
    // la home tiene #dossier y #ivm-inquire, las pilar #inquiry, y las
    // interiores (venues, legales, autor, posts) no tienen ninguno. Antes
    // solo se miraba #inquiry, así que en la home el botón habría caído al
    // correo teniendo su sección de consulta ahí mismo. Se busca el primer
    // ancla que EXISTA y solo entonces se cae al correo.
    var anclasCTA = ['inquiry', 'ivm-inquire', 'dossier'];
    var destinoCTA = null;
    for (var iA = 0; iA < anclasCTA.length; iA++) {
      if (document.getElementById(anclasCTA[iA])) { destinoCTA = '#' + anclasCTA[iA]; break; }
    }
    if (destinoCTA !== '#inquiry') {
      var hrefCTA = destinoCTA || 'mailto:info@ivaestudios.com';
      document.querySelectorAll('#siteHeader .h-cta, #mNav .m-nav-cta').forEach(function (a) {
        a.setAttribute('href', hrefCTA);
      });
    }

    // Notify dependent scripts (e.g., services-dropdown-v2.js) that the
    // header is in the DOM and they can hydrate now.
    document.dispatchEvent(new CustomEvent('site-header:ready'));
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', inject, { once: true });
  } else {
    inject();
  }
})();
