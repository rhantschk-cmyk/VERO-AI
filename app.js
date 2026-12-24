/* ==========================================================================
   VERO AI — Magma Studios frontend (vanilla JS, zero dependencies)
   Talks same-origin to the Go backend:
     POST /api/login · POST /api/logout · GET /api/models
     POST /api/chat  · POST /api/image  · POST /api/say
   ========================================================================== */

(function () {
  'use strict';

  /* ------------------------------------------------------------------------
     Constants & tiny helpers
     ------------------------------------------------------------------------ */

  const CHAT_MAX_BYTES = 16000;
  const PROMPT_MAX_BYTES = 4000;
  const VOICE_MAX_BYTES = 4000;
  const MAX_MEDIA_BYTES = 16 * 1024 * 1024;
  const PROBE_TIMEOUT_MS = 7000;
  const REQUEST_TIMEOUT_MS = 95000;

  const KEY = {
    lang: 'vero.lang',
    chats: 'vero.chats.v1',
    active: 'vero.activeChat.v1',
    model: 'vero.model',
    session: 'vero.session.v1'
  };

  const FALLBACK_MODELS = [
    { id: 'MagmaStudios/VERO-Mini-V5', name: 'VERO-Mini-V5' },
    { id: 'MagmaStudios/VERO-Coder-V2', name: 'VERO-Coder-V2' },
    { id: 'MagmaStudios/VERO-Mini-V3', name: 'VERO-Mini-V3' },
    { id: 'MagmaStudios/VERO-Mini-V4-Expanded', name: 'VERO-Mini-V4-Expanded' }
  ];

  // Verified against the live Space (GET https://lkonshu-vero-3-0-models.hf.space/api/models,
  // version 3.9.3) and its own model blurbs. The Go gateway only forwards {id, name} from
  // GET /api/models, so this table decorates those ids with real size, kind and badges.
  // IDs that are not in this table are shown as plain chat models without a badge.
  const MODEL_META = {
    'MagmaStudios/VERO-Mini-V5': {
      label: 'VERO-Mini-V5', size: '8B', kind: 'chat', badge: 'chat',
      blurb: {
        en: 'Most capable Mini: 8B, trained on math, code and bilingual chat.',
        es: 'El Mini más capaz: 8B, entrenado con matemáticas, código y chat bilingüe.'
      }
    },
    'MagmaStudios/VERO-Coder-V2': {
      label: 'VERO-Coder-V2', size: '8B', kind: 'chat', badge: 'code',
      blurb: {
        en: 'Code model: complete web apps, React, Python and APIs · 64.63% on HumanEval.',
        es: 'El de código: apps web completas, React, Python y APIs · 64,63 % en HumanEval.'
      }
    },
    'MagmaStudios/VERO-Mini-V4-Expanded': {
      label: 'VERO-Mini-V4-Expanded', size: '3B', kind: 'chat', badge: 'chat',
      blurb: {
        en: 'Better-organised answers and more context.',
        es: 'Respuestas mejor organizadas y más contexto.'
      }
    },
    'MagmaStudios/VERO-Mini-V3': {
      label: 'VERO-Mini-V3', size: '1.5B', kind: 'chat', badge: 'fast',
      blurb: {
        en: 'The smallest of the family: fast, direct and great for short questions.',
        es: 'El pequeño de la casa: rápido, directo y muy bueno para dudas cortas.'
      }
    },
    'MagmaStudios/VERO-Flare': {
      label: 'VERO-Flare', size: 'fotorrealismo · LoRA', kind: 'image', badge: 'image',
      blurb: {
        en: 'Image model (POST /api/image) · photorealistic LoRA.',
        es: 'Modelo de imagen (POST /api/image) · LoRA de fotorrealismo.'
      }
    },
    'MagmaStudios/VERO-Voice': {
      label: 'VERO-Voice', size: 'español + inglés · LoRA', kind: 'voice', badge: 'voice',
      blurb: {
        en: 'Voice model (POST /api/say) · Spanish and English.',
        es: 'Modelo de voz (POST /api/say) · español e inglés.'
      }
    }
  };

  const MODEL_ID_RE = /^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)?$/;

  const VOICE_LANGS = ['es', 'en'];
  const IMAGE_STEPS = { min: 1, max: 10, def: 6 };
  const IMAGE_SIZES = [512, 768];
  const IMAGE_SIZE_DEF = 768

  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));

  function uid() {
    try {
      if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    } catch (_) { /* ignore */ }
    return 'id-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
  }

  function byteLength(str) {
    try { return new TextEncoder().encode(str).length; } catch (_) {
      return unescape(encodeURIComponent(str)).length;
    }
  }

  function sleep(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }

  function clampInt(n, min, max, fallback) {
    const v = Math.round(Number(n));
    if (!Number.isFinite(v)) return fallback;
    return Math.min(max, Math.max(min, v));
  }

  const storage = {
    get(key, fallback) {
      try { const v = localStorage.getItem(key); return v == null ? (fallback == null ? null : fallback) : v; }
      catch (_) { return fallback == null ? null : fallback; }
    },
    set(key, val) {
      try { localStorage.setItem(key, String(val)); return true; } catch (_) { return false; }
    },
    remove(key) { try { localStorage.removeItem(key); } catch (_) { /* ignore */ } }
  };

  const sessStore = {
    get(key) { try { return sessionStorage.getItem(key); } catch (_) { return null; } },
    set(key, val) { try { sessionStorage.setItem(key, String(val)); } catch (_) { /* ignore */ } },
    remove(key) { try { sessionStorage.removeItem(key); } catch (_) { /* ignore */ } }
  };

  /* ------------------------------------------------------------------------
     Translations (ES / EN)
     ------------------------------------------------------------------------ */

  const STR = {
    'brand.sub': ['by Magma Studios', 'por Magma Studios'],

    'conn.checking': ['Checking…', 'Comprobando…'],
    'conn.signedIn': ['Signed in', 'Sesión iniciada'],
    'conn.signedOut': ['Signed out', 'Sin sesión'],
    'conn.notConnected': ['Not connected', 'Sin conexión'],
    'conn.demo': ['Demo preview', 'Vista previa demo'],
    'conn.notConnectedBody': [
      'Not connected to the VERO backend. Start the Go server on this origin, or turn on Demo preview to explore.',
      'No hay conexión con el backend de VERO. Inicia el servidor Go en este origen o activa la Vista previa demo para explorar.'
    ],
    'conn.demoActive': [
      'Demo preview is on — responses are simulated locally and clearly labeled.',
      'La vista previa demo está activa: las respuestas se simulan localmente y van marcadas.'
    ],

    'sidebar.close': ['Close menu', 'Cerrar menú'],
    'sidebar.menu': ['Open menu', 'Abrir menú'],
    'sidebar.newChat': ['New conversation', 'Nueva conversación'],
    'sidebar.conversations': ['Conversations', 'Conversaciones'],
    'sidebar.clearAll': ['Clear all', 'Borrar todo'],
    'sidebar.localNote': ['History stays on this device.', 'El historial se queda en este dispositivo.'],
    'sidebar.empty': ['No conversations yet. Start one and it will appear here.', 'Aún no hay conversaciones. Empieza una y aparecerá aquí.'],
    'sidebar.deleteChat': ['Delete conversation', 'Eliminar conversación'],

    'nav.chat': ['Chat', 'Chat'],
    'nav.images': ['Images', 'Imágenes'],
    'nav.voice': ['Voice', 'Voz'],

    'chat.eyebrow': ['VERO AI · Magma Studios', 'VERO AI · Magma Studios'],
    'chat.heroTitle': ['Where ideas catch fire.', 'Donde las ideas prenden.'],
    'chat.heroSub': [
      "A calm space to think out loud, powered by the VERO models through the team's secure backend.",
      'Un espacio tranquilo para pensar en voz alta, con los modelos VERO a través del backend seguro del equipo.'
    ],
    'chat.suggest1.title': ['Make it clear', 'Hazlo claro'],
    'chat.suggest1.text': ['Explain a hard idea in simple words', 'Explica una idea difícil con palabras sencillas'],
    'chat.suggest2.title': ['Find a shape', 'Dale forma'],
    'chat.suggest2.text': ['Turn a rough idea into a step-by-step plan', 'Convierte una idea suelta en un plan paso a paso'],
    'chat.suggest3.title': ['Open it up', 'Ábrelo'],
    'chat.suggest3.text': ['Brainstorm creative directions for a project', 'Genera ideas creativas para un proyecto'],
    'chat.inputLabel': ['Message VERO', 'Mensaje para VERO'],
    'chat.placeholder': ['Message VERO…', 'Escríbele a VERO…'],
    'chat.model': ['Model', 'Modelo'],
    'chat.model.loading': ['Loading models…', 'Cargando modelos…'],
    'chat.model.signIn': ['Sign in to load models', 'Inicia sesión para cargar modelos'],
    'chat.model.offline': ['Connect to load models', 'Conéctate para cargar modelos'],
    'chat.model.none': ['No models available', 'No hay modelos disponibles'],
    'chat.search': ['Web search', 'Búsqueda web'],
    'chat.send': ['Send message', 'Enviar mensaje'],
    'chat.hint': ['Enter to send · Shift+Enter for a new line', 'Enter para enviar · Shift+Enter para nueva línea'],
    'chat.privacy': [
      'Prompts are not stored by the Go backend; history stays on this device.',
      'El backend en Go no guarda tus prompts; el historial se queda en este dispositivo.'
    ],
    'chat.you': ['You', 'Tú'],
    'chat.newTitle': ['New conversation', 'Nueva conversación'],
    'chat.deleted': ['Conversation deleted', 'Conversación eliminada'],
    'chat.cleared': ['All conversations cleared', 'Historial borrado'],
    'chat.deleteTitle': ['Delete conversation?', '¿Eliminar conversación?'],
    'chat.deleteBody': ['This removes the conversation from this device.', 'Se borrará esta conversación de este dispositivo.'],
    'chat.clearTitle': ['Clear all conversations?', '¿Borrar todas las conversaciones?'],
    'chat.clearBody': ['All local chat history on this device will be removed.', 'Se borrará todo el historial local de este dispositivo.'],
    'chat.deleteConfirm': ['Delete', 'Eliminar'],
    'chat.clearConfirm': ['Clear all', 'Borrar todo'],
    'chat.copy': ['Copy message', 'Copiar mensaje'],
    'chat.copied': ['Copied', 'Copiado'],
    'chat.copyCode': ['Copy', 'Copiar'],
    'chat.codeCopied': ['Copied', 'Copiado'],
    'chat.codeLabel': ['code', 'código'],
    'chat.thinking': ['VERO is thinking…', 'VERO está pensando…'],
    'chat.sources': ['Sources', 'Fuentes'],
    'chat.retry': ['Try again', 'Reintentar'],
    'chat.signInNeeded': ['Sign in to chat with VERO.', 'Inicia sesión para chatear con VERO.'],
    'chat.demoBadge': ['Simulated preview — not a live model response', 'Vista previa simulada — no es una respuesta real del modelo'],
    'chat.tooLong': ['Message is over the 16,000-byte limit.', 'El mensaje supera el límite de 16,000 bytes.'],
    'chat.modelRequired': ['Choose a model first.', 'Elige un modelo primero.'],

    'time.justNow': ['just now', 'ahora'],
    'time.minAgo': ['{n} min ago', 'hace {n} min'],
    'time.hAgo': ['{n} h ago', 'hace {n} h'],

    'img.eyebrow': ['Image studio', 'Estudio de imágenes'],
    'img.title': ['Paint with words.', 'Pinta con palabras.'],
    'img.sub': ['Describe what you want to see and VERO will paint it.', 'Describe lo que quieres ver y VERO lo pintará.'],
    'img.promptLabel': ['Prompt', 'Prompt'],
    'img.placeholder': [
      'A lone ember drifting through an obsidian canyon, cinematic light…',
      'Una brasa solitaria flotando por un cañón de obsidiana, luz cinematográfica…'
    ],
    'img.steps': ['Steps', 'Pasos'],
    'img.size': ['Size', 'Tamaño'],
    'img.sizeHint': ['Pixels (square)', 'Píxeles (cuadrado)'],
    'img.seed': ['Seed', 'Semilla'],
    'img.seedHint': ['Signed 16-bit · −32768 to 32767', 'Entero de 16 bits · −32768 a 32767'],
    'img.randomSeed': ['Random seed', 'Semilla aleatoria'],
    'img.generate': ['Generate image', 'Generar imagen'],
    'img.generating': ['Painting…', 'Pintando…'],
    'img.preview': ['Preview', 'Vista previa'],
    'img.download': ['Download', 'Descargar'],
    'img.idle': ['Your image will appear here.', 'Tu imagen aparecerá aquí.'],
    'img.demoBadge': ['Simulated preview — no model was called', 'Vista previa simulada — no se llamó a ningún modelo'],
    'img.raw': ['Raw response', 'Respuesta original'],
    'img.recent': ['Recent in this session', 'Recientes en esta sesión'],
    'img.promptRequired': ['Write a prompt first.', 'Escribe un prompt primero.'],
    'img.tooLong': ['Prompt is over the 4,000-byte limit.', 'El prompt supera el límite de 4,000 bytes.'],
    'img.seedInvalid': ['Seed must be a whole number between -32768 and 32767.', 'La semilla debe ser un entero entre -32768 y 32767.'],
    'img.returnedNoImage': [
      'The model replied, but no image was found in the response.',
      'El modelo respondió, pero no se encontró ninguna imagen en la respuesta.'
    ],
    'img.loadFailed': ["Couldn't load the image returned by the model.", 'No se pudo cargar la imagen devuelta por el modelo.'],
    'img.metaSteps': ['{n} steps', '{n} pasos'],
    'img.metaSeed': ['seed {n}', 'semilla {n}'],
    'img.demoChip': ['simulated', 'simulada'],
    'img.recentItem': ['View image {n}', 'Ver imagen {n}'],

    'voice.eyebrow': ['Voice', 'Voz'],
    'voice.title': ['Give your words a voice.', 'Dale voz a tus palabras.'],
    'voice.sub': ["Turn text into speech with the team's voice model.", 'Convierte texto en voz con el modelo de voz del equipo.'],
    'voice.textLabel': ['Text', 'Texto'],
    'voice.placeholder': ['Type something for VERO to say…', 'Escribe algo para que VERO lo diga…'],
    'voice.language': ['Language', 'Idioma'],
    'voice.speak': ['Generate speech', 'Generar voz'],
    'voice.generating': ['Voicing…', 'Generando voz…'],
    'voice.player': ['Player', 'Reproductor'],
    'voice.download': ['Download audio', 'Descargar audio'],
    'voice.idle': ['Your audio will appear here.', 'Tu audio aparecerá aquí.'],
    'voice.demoBadge': ['Simulated preview — a short test tone, not speech', 'Vista previa simulada — un tono de prueba, no es voz'],
    'voice.raw': ['Raw response', 'Respuesta original'],
    'voice.textRequired': ['Write some text first.', 'Escribe algo de texto primero.'],
    'voice.tooLong': ['Text is over the 4,000-byte limit.', 'El texto supera el límite de 4,000 bytes.'],
    'voice.returnedNoAudio': [
      'The model replied, but no audio was found in the response.',
      'El modelo respondió, pero no se encontró audio en la respuesta.'
    ],
    'voice.metaLang': ['lang: {lang}', 'idioma: {lang}'],
    'voice.demoChip': ['simulated', 'simulada'],
    'voice.langAuto': ['Auto detect', 'Detección automática'],

    'login.title': ['Sign in to VERO', 'Inicia sesión en VERO'],
    'login.sub': ['Use the account your team provisioned.', 'Usa la cuenta que tu equipo creó.'],
    'login.username': ['Username', 'Usuario'],
    'login.password': ['Password', 'Contraseña'],
    'login.show': ['Show password', 'Mostrar contraseña'],
    'login.hide': ['Hide password', 'Ocultar contraseña'],
    'login.submit': ['Sign in', 'Iniciar sesión'],
    'login.submitting': ['Signing in…', 'Iniciando sesión…'],
    'login.note': [
      'Accounts are created by the team with the CLI — there is no public registration. Passwords must be at least 15 characters.',
      'Las cuentas las crea el equipo con la CLI: no hay registro público. La contraseña debe tener al menos 15 caracteres.'
    ],
    'login.close': ['Close', 'Cerrar'],
    'login.errInvalid': ['Incorrect username or password.', 'Usuario o contraseña incorrectos.'],
    'login.errRequired': ['Enter your username and password.', 'Escribe tu usuario y contraseña.'],
    'login.errRate': ['Too many attempts. Try again in {s} s.', 'Demasiados intentos. Inténtalo de nuevo en {s} s.'],
    'login.errBusy': ['The login service is busy. Try again in a moment.', 'El servicio de inicio de sesión está ocupado. Inténtalo en un momento.'],
    'login.errUnavailable': ["Can't reach the VERO backend right now.", 'No se puede conectar con el backend de VERO ahora mismo.'],
    'login.errGeneric': ['Sign-in failed. Please try again.', 'No se pudo iniciar sesión. Inténtalo de nuevo.'],
    'login.success': ['Signed in as {name}', 'Sesión iniciada como {name}'],

    'account.title': ['Account & connection', 'Cuenta y conexión'],
    'account.signIn': ['Sign in', 'Iniciar sesión'],
    'account.signOut': ['Sign out', 'Cerrar sesión'],
    'account.signOutDone': ['Signed out', 'Sesión cerrada'],
    'account.guest': ['Guest', 'Invitado'],
    'account.offline': ['Local preview', 'Vista local'],
    'account.demoName': ['Demo preview', 'Vista previa demo'],
    'account.demoSub': ['Simulated outputs', 'Salidas simuladas'],
    'account.expires': ['Session expires around {time}.', 'La sesión expira alrededor de las {time}.'],
    'account.signedInBody': [
      "You're signed in. Requests go to the VERO Go backend at /api on this origin. Your session expires around {time}.",
      'Tienes la sesión iniciada. Las solicitudes van al backend Go de VERO en /api en este origen. Tu sesión expira alrededor de las {time}.'
    ],
    'account.sessionNote': [
      'The access token is kept in sessionStorage for this tab only. It is never put in a URL or written to the console, and it is cleared when you sign out or close the tab.',
      'El token de acceso se guarda solo en sessionStorage para esta pestaña. Nunca va en la URL ni se escribe en la consola, y se borra al cerrar sesión o cerrar la pestaña.'
    ],
    'account.signedOutBody': [
      "The backend is reachable, but you're signed out. Sign in with the account your team created to chat, generate images and synthesize speech.",
      'El backend responde, pero no hay sesión iniciada. Inicia sesión con la cuenta que creó tu equipo para chatear, generar imágenes y sintetizar voz.'
    ],
    'account.signedOutHint': [
      'No public registration: accounts are provisioned by the team with the Go CLI (create-user) and passwords of at least 15 characters.',
      'No hay registro público: el equipo crea las cuentas con la CLI de Go (create-user) y contraseñas de al menos 15 caracteres.'
    ],
    'account.disconnectedBody': [
      "No VERO backend answered at /api/models on this origin. Serve this page from the same origin as Raphael's Go backend (see README) or explore with Demo preview.",
      'Ningún backend de VERO respondió en /api/models en este origen. Sirve esta página en el mismo origen que el backend Go de Raphael (ver README) o explora con la Vista previa demo.'
    ],
    'account.disconnectedHint': [
      "Local check: run `go run .` for the backend on 127.0.0.1:8080 and put a reverse proxy in front so /api and these static files share one origin. The backend sends no CORS headers, so cross-origin calls won't work.",
      'Prueba local: ejecuta `go run .` en el backend en 127.0.0.1:8080 y pon un proxy inverso delante para que /api y estos archivos estáticos compartan origen. El backend no envía cabeceras CORS, así que las llamadas entre orígenes no funcionarán.'
    ],
    'account.demoToggle': ['Demo preview', 'Vista previa demo'],
    'account.demoHint': [
      'Explore every tab with clearly labeled simulated outputs — no model is called and nothing leaves this page.',
      'Explora todas las pestañas con salidas simuladas claramente marcadas: no se llama a ningún modelo y nada sale de esta página.'
    ],
    'account.demoOff': ['Turn off demo', 'Desactivar demo'],
    'account.demoBody': [
      'Demo preview is on. Outputs are simulated locally and marked as simulated; switch it off to see the waiting state again.',
      'La vista previa demo está activada. Las salidas se simulan localmente y van marcadas como simuladas; desactívala para volver al estado de espera.'
    ],
    'account.retry': ['Check connection', 'Comprobar conexión'],
    'account.close': ['Close', 'Cerrar'],
    'account.backendOk': ['Backend reachable at /api/models', 'Backend disponible en /api/models'],
    'account.backendDown': ['Backend not reachable', 'Backend no disponible'],

    'connection.title': ['Connection & account', 'Conexión y cuenta'],
    'connection.sub': ['Live status of this page, the Go backend at /api and the VERO models.', 'Estado en vivo de esta página, del backend Go en /api y de los modelos VERO.'],
    'connection.statusTitle': ['Connection status', 'Estado de la conexión'],
    'connection.goBackend': ['Go backend · /api/*', 'Backend Go · /api/*'],
    'connection.session': ['Login session', 'Sesión de usuario'],
    'connection.models': ['Models loaded', 'Modelos cargados'],
    'connection.upstream': ['Upstream HF Space', 'Space HF de origen'],
    'connection.latency': ['Last check', 'Última comprobación'],
    'connection.lastCall': ['Last API call', 'Última llamada a la API'],
    'connection.recheck': ['Re-test connection', 'Reprobar conexión'],
    'connection.rechecking': ['Re-testing…', 'Reprobando…'],
    'connection.reachOk': ['Reachable · HTTP 200', 'Disponible · HTTP 200'],
    'connection.reachAuth': ['Reachable · HTTP 401 (sign-in required)', 'Disponible · HTTP 401 (requiere iniciar sesión)'],
    'connection.reachStatic': ['No JSON at /api/models (static host)', 'Sin JSON en /api/models (host estático)'],
    'connection.reachNotFound': ['Not found (HTTP {s})', 'No encontrado (HTTP {s})'],
    'connection.reachError': ['Error (HTTP {s})', 'Error (HTTP {s})'],
    'connection.reachNetwork': ['Unreachable', 'Sin respuesta'],
    'connection.reachChecking': ['Checking…', 'Comprobando…'],
    'connection.upOk': ['Responding through the Go gateway', 'Responde a través del gateway Go'],
    'connection.upUnavailable': ['Unavailable · 502 (Space may be asleep)', 'No disponible · 502 (puede que el Space esté dormido)'],
    'connection.upTimeout': ['Timed out · 504 (Space may be asleep)', 'Tiempo agotado · 504 (puede que el Space esté dormido)'],
    'connection.upBusy': ['Busy · 503 (retry shortly)', 'Ocupado · 503 (reintenta en un momento)'],
    'connection.upRate': ['Rate limited · 429', 'Límite alcanzado · 429'],
    'connection.upUnknown': ['Not verified yet', 'Aún sin verificar'],
    'connection.upStatic': ['Not reachable (no Go backend)', 'Sin acceso (no hay backend Go)'],
    'connection.upUrlNote': ['Configured on the Go server via VERO_HF_URL · lkonshu-vero-3-0-models.hf.space', 'Se configura en el servidor Go con VERO_HF_URL · lkonshu-vero-3-0-models.hf.space'],
    'connection.sessionSignedIn': ['{name} · expires around {time}', '{name} · expira sobre las {time}'],
    'connection.sessionSignedOut': ['No active session', 'Sin sesión activa'],
    'connection.modelsValue': ['{n} in the catalog · {chat} chat', '{n} en el catálogo · {chat} de chat'],
    'connection.modelsNone': ['0 loaded', '0 cargados'],
    'connection.modelsStatic': ['—', '—'],
    'connection.ms': ['{n} ms', '{n} ms'],
    'connection.latencyNone': ['No check recorded yet', 'Aún no hay comprobaciones'],
    'connection.lastCallNone': ['No API calls in this tab yet', 'Aún no hay llamadas a la API en esta pestaña'],
    'connection.guideSleepTitle': ['The Space looks asleep or busy (502 / 503 / 504)', 'Parece que el Space está dormido u ocupado (502 / 503 / 504)'],
    'connection.guideSleepBody': [
      'The Go backend could not get an answer from the Hugging Face Space. Open lkonshu-vero-3-0-models.hf.space once to wake it, wait 30–60 s, then press “Re-test connection”. A cold model can take up to 45 s before the backend returns 504.',
      'El backend Go no obtuvo respuesta del Space de Hugging Face. Abre una vez lkonshu-vero-3-0-models.hf.space para despertarlo, espera 30–60 s y pulsa «Reprobar conexión». Un modelo en frío puede tardar hasta 45 s antes de que el backend devuelva 504.'
    ],
    'connection.guideStaticTitle': ['No Go backend on this origin', 'No hay backend Go en este origen'],
    'connection.guideStaticBody': [
      'This page is being served by a static host. Raphael\'s Go server only exposes /api/* and sends no CORS headers, so put a reverse proxy in front that serves these files at / and forwards /api/* to 127.0.0.1:8080 (Caddy and nginx snippets are in README.md). Demo preview stays available meanwhile.',
      'Esta página se sirve desde un host estático. El servidor Go de Raphael solo expone /api/* y no envía cabeceras CORS, así que pon delante un proxy inverso que sirva estos archivos en / y reenvíe /api/* a 127.0.0.1:8080 (hay ejemplos de Caddy y nginx en README.md). Mientras tanto puedes usar la Vista previa demo.'
    ],
    'connection.guideAuthTitle': ['Signed out', 'Sin sesión'],
    'connection.guideAuthBody': ['The Go backend answered. Sign in with the account your team created to load the model catalog and use chat, images and voice.', 'El backend Go respondió. Inicia sesión con la cuenta que creó tu equipo para cargar el catálogo de modelos y usar chat, imágenes y voz.'],
    'connection.guideOkTitle': ['Everything looks connected', 'Todo parece conectado'],
    'connection.guideOkBody': ['GET /api/models answered with a valid catalog and your session is active.', 'GET /api/models respondió con un catálogo válido y tu sesión está activa.'],
    'connection.guideDemoTitle': ['Demo preview is on', 'La vista previa demo está activada'],
    'connection.guideDemoBody': ['Outputs are simulated locally and clearly labeled; no model is called.', 'Las salidas se simulan localmente y van marcadas; no se llama a ningún modelo.'],
    'connection.catalogTitle': ['Model catalog (GET /api/models)', 'Catálogo de modelos (GET /api/models)'],
    'connection.catalogEmpty': ['No models loaded', 'Sin modelos cargados'],
    'connection.filteredNote': ['Image and voice models stay out of the chat picker; chat uses {n} chat models.', 'Los modelos de imagen y voz no entran en el selector de chat; el chat usa {n} modelos de chat.'],

    'badge.chat': ['Chat', 'Chat'],
    'badge.code': ['Code', 'Código'],
    'badge.fast': ['Fast', 'Rápido'],
    'badge.image': ['Image', 'Imagen'],
    'badge.voice': ['Voice', 'Voz'],

    'chat.quick.group': ['Quick prompts', 'Prompts rápidos'],
    'chat.quick.code.label': ['Code', 'Código'],
    'chat.quick.code.hint': ['Write a function with a short explanation', 'Escribe una función con una explicación breve'],
    'chat.quick.code.prompt': ['Write a Python function that checks if a string is a palindrome, with a short explanation.', 'Escribe una función en Python que compruebe si una cadena es un palíndromo, con una explicación breve.'],
    'chat.quick.reason.label': ['Reasoning', 'Razonamiento'],
    'chat.quick.reason.hint': ['Explain a hard idea step by step', 'Explica una idea difícil paso a paso'],
    'chat.quick.reason.prompt': ['Explain how a neural network learns, step by step, in simple words.', 'Explica cómo aprende una red neuronal, paso a paso y con palabras sencillas.'],
    'chat.quick.ideas.label': ['Ideas', 'Ideas'],
    'chat.quick.ideas.hint': ['Brainstorm creative directions', 'Genera ideas creativas'],
    'chat.quick.ideas.prompt': ['Give me 5 creative ideas for a short horror game set in a lab.', 'Dame 5 ideas creativas para un juego corto de terror ambientado en un laboratorio.'],
    'chat.quick.summary.label': ['Summary', 'Resumen'],
    'chat.quick.summary.hint': ['Sum up the key points', 'Resume los puntos clave'],
    'chat.quick.summary.prompt': ['Summarize the key points of what a language model can and cannot do.', 'Resume los puntos clave de lo que un modelo de lenguaje puede y no puede hacer.'],
    'chat.model.count': ['{n} chat models from /api/models', '{n} modelos de chat de /api/models'],
    'chat.model.hidden': ['{n} image/voice models stay out of the chat picker', '{n} modelos de imagen/voz quedan fuera del selector de chat'],
    'chat.upstreamWarning': ['The model service answered {s}. The HF Space may be asleep — open the connection panel to re-test.', 'El servicio de modelos respondió {s}. Puede que el Space HF esté dormido: abre el panel de conexión para reprobar.'],

    'img.presetsLabel': ['Prompt presets', 'Prompts de ejemplo'],
    'img.preset1': ['Ember canyon', 'Cañón de brasas'],
    'img.preset2': ['Neon rain', 'Lluvia de neón'],
    'img.preset3': ['Golden portrait', 'Retrato dorado'],
    'img.preset4': ['Desert rider', 'Jinete del desierto'],
    'img.preset1.prompt': ['A lone ember drifting through an obsidian canyon, cinematic light', 'Una brasa solitaria flotando por un cañón de obsidiana, luz cinematográfica'],
    'img.preset2.prompt': ['Neon-lit rain-soaked street at night, reflections on wet asphalt', 'Calle lluviosa iluminada por neones de noche, reflejos en el asfalto mojado'],
    'img.preset3.prompt': ['Portrait of an explorer in golden hour light, shallow depth of field', 'Retrato de un explorador con luz de hora dorada, poca profundidad de campo'],
    'img.preset4.prompt': ['Retro-futuristic motorcycle parked in a desert at sunset', 'Moto retrofuturista aparcada en un desierto al atardecer'],
    'img.stepsHint': ['1–10 on VERO-Flare', '1–10 en VERO-Flare'],
    'img.sizeHint': ['VERO-Flare renders 512 or 768 px', 'VERO-Flare genera 512 o 768 px'],
    'img.metaDims': ['{w} × {h} px', '{w} × {h} px'],
    'img.metaSeconds': ['{n} s', '{n} s'],
    'img.metaPromptUsed': ['prompt used: {text}', 'prompt usado: {text}'],
    'img.recentCount': ['{n} images', '{n} imágenes'],

    'voice.languageHint': ['VERO-Voice speaks Spanish and English', 'VERO-Voice habla español e inglés'],
    'voice.progress': ['Generating speech… {s} s', 'Generando voz… {s} s'],
    'voice.metaSeconds': ['{n} s audio', '{n} s de audio'],
    'voice.metaRate': ['{n} Hz', '{n} Hz'],
    'voice.metaServer': ['server {n} ms', 'servidor {n} ms'],
    'voice.metaTranscript': ['spoken: “{text}”', 'dicho: «{text}»'],
    'voice.playerNote': ['VERO-Voice · 24 kHz WAV', 'VERO-Voice · WAV de 24 kHz'],

    'common.cancel': ['Cancel', 'Cancelar'],

    'toast.sessionExpired': ['Your session expired. Please sign in again.', 'Tu sesión expiró. Inicia sesión de nuevo.'],
    'toast.notConnected': ['Not connected to the VERO backend. Turn on Demo preview to explore.', 'Sin conexión con el backend de VERO. Activa la Vista previa demo para explorar.'],
    'toast.copyFailed': ["Couldn't copy to the clipboard.", 'No se pudo copiar al portapapeles.'],
    'toast.downloadStarted': ['Download started', 'Descarga iniciada'],
    'toast.storageFull': ['Local storage is full — older history may not be saved.', 'El almacenamiento local está lleno; puede que el historial más antiguo no se guarde.'],
    'toast.rateLimited': ['Rate limit reached. Try again in {s} s.', 'Límite de solicitudes alcanzado. Inténtalo de nuevo en {s} s.'],

    'err.network': ["Can't reach the VERO backend. Check that the Go server is running.", 'No se puede conectar con el backend de VERO. Comprueba que el servidor Go esté activo.'],
    'err.unauthorized': ['Your session expired. Please sign in again.', 'Tu sesión expiró. Inicia sesión de nuevo.'],
    'err.rateLimited': ['Rate limit reached. Please try again in {s} s.', 'Límite de solicitudes alcanzado. Inténtalo de nuevo en {s} s.'],
    'err.tooLarge': ["That request is over the backend's 32 KiB limit.", 'Esa solicitud supera el límite de 32 KiB del backend.'],
    'err.responseTooLarge': ['The response was larger than the 16 MiB media limit.', 'La respuesta supera el límite de 16 MiB para medios.'],
    'err.badInput': ['The backend rejected that input as invalid. Check the fields and try again.', 'El backend rechazó esos datos por inválidos. Revisa los campos e inténtalo de nuevo.'],
    'err.upstream': ['The model service is temporarily unavailable. Please try again shortly.', 'El servicio del modelo no está disponible temporalmente. Inténtalo de nuevo en un momento.'],
    'err.timeout': ['The model took too long to respond. Please try again.', 'El modelo tardó demasiado en responder. Inténtalo de nuevo.'],
    'err.busy': ['The model service is busy right now. Try again in a moment.', 'El servicio del modelo está ocupado ahora mismo. Inténtalo en un momento.'],
    'err.accountUnavailable': ['The account service is temporarily unavailable. Please try again.', 'El servicio de cuentas no está disponible temporalmente. Inténtalo de nuevo.'],
    'err.generic': ['Something went wrong. Please try again.', 'Algo salió mal. Inténtalo de nuevo.']
  };

  function t(key, vars) {
    const entry = STR[key];
    let out = entry ? (state.lang === 'es' ? entry[1] : entry[0]) : key;
    if (vars) {
      for (const k in vars) out = out.split('{' + k + '}').join(String(vars[k]));
    }
    return out;
  }

  /* ------------------------------------------------------------------------
     App state
     ------------------------------------------------------------------------ */

  const state = {
    lang: 'en',
    tab: 'chat',
    conn: 'checking',   // checking | signed_in | signed_out | disconnected
    demo: false,
    models: [],
    chatModels: [],
    probe: { at: 0, ms: 0, status: 0, outcome: '', code: '', total: 0, chat: 0 },
    lastApi: null,
    chats: [],
    activeChatId: null,
    pendingChatId: null
  };

  const session = { token: '', username: '', expiresAt: 0 };
  const imgState = { steps: IMAGE_STEPS.def, size: IMAGE_SIZE_DEF, seed: 0, busy: false, current: null, recent: [] };
  const voiceState = { busy: false, current: null, language: 'en', userPicked: false, timer: null, startedAt: 0 };
  let modelPopoverOpen = false;
  let loginBusy = false;
  let probing = false;
  let confirmResolver = null;
  let storageWarned = false;
  let els = {};

  class ApiError extends Error {
    constructor(status, code, retryAfter) {
      super(code || ('HTTP ' + status));
      this.name = 'ApiError';
      this.status = status;
      this.code = code || '';
      this.retryAfter = retryAfter || 0;
    }
  }

  /* ------------------------------------------------------------------------
     Element cache
     ------------------------------------------------------------------------ */

  function cacheEls() {
    els = {
      app: $('#app'),
      sidebar: $('#sidebar'),
      sidebarClose: $('#sidebarClose'),
      drawerBackdrop: $('#drawerBackdrop'),
      menuBtn: $('#menuBtn'),
      brandHome: $('#brandHome'),
      newChatBtn: $('#newChatBtn'),
      clearAllBtn: $('#clearAllBtn'),
      chatList: $('#chatList'),
      sidebarAccountBtn: $('#sidebarAccountBtn'),
      sidebarAvatar: $('#sidebarAvatar'),
      sidebarAccountName: $('#sidebarAccountName'),
      sidebarAccountSub: $('#sidebarAccountSub'),
      tablist: $('#tablist'),
      tabIndicator: $('#tabIndicator'),
      langToggle: $('#langToggle'),
      connPill: $('#connPill'),
      connLabel: $('#connLabel'),

      chatScroll: $('#chatScroll'),
      chatWelcome: $('#chatWelcome'),
      welcomeModels: $('#welcomeModels'),
      quickPrompts: $('#quickPrompts'),
      messages: $('#messages'),
      chatNotice: $('#chatNotice'),
      composer: $('#composer'),
      chatInput: $('#chatInput'),
      modelPicker: $('#modelPicker'),
      modelSelect: $('#modelSelect'),
      modelPickerBtn: $('#modelPickerBtn'),
      modelPickerBadge: $('#modelPickerBadge'),
      modelPickerName: $('#modelPickerName'),
      modelPickerMeta: $('#modelPickerMeta'),
      modelPopover: $('#modelPopover'),
      searchToggle: $('#searchToggle'),
      chatCount: $('#chatCount'),
      sendBtn: $('#sendBtn'),

      imageForm: $('#imageForm'),
      imagePrompt: $('#imagePrompt'),
      imagePromptCount: $('#imagePromptCount'),
      imagePresets: $('#imagePresets'),
      imageSteps: $('#imageSteps'),
      imageStepsValue: $('#imageStepsValue'),
      imageSizes: $('#imageSizes'),
      imageSeed: $('#imageSeed'),
      randomSeedBtn: $('#randomSeedBtn'),
      imageConnNotice: $('#imageConnNotice'),
      imageNotice: $('#imageNotice'),
      imageGenerateBtn: $('#imageGenerateBtn'),
      imageGenerateLabel: $('#imageGenerateLabel'),
      imageDownloadBtn: $('#imageDownloadBtn'),
      imageStage: $('#imageStage'),
      imageIdle: $('#imageIdle'),
      imageOutput: $('#imageOutput'),
      imageDemoLabel: $('#imageDemoLabel'),
      imageMeta: $('#imageMeta'),
      imageRaw: $('#imageRaw'),
      imageRawCode: $('#imageRawCode'),
      imageRecent: $('#imageRecent'),
      imageRecentList: $('#imageRecentList'),

      voiceForm: $('#voiceForm'),
      voiceText: $('#voiceText'),
      voiceTextCount: $('#voiceTextCount'),
      voiceLangChips: $('#voiceLangChips'),
      voiceConnNotice: $('#voiceConnNotice'),
      voiceNotice: $('#voiceNotice'),
      voiceGenerateBtn: $('#voiceGenerateBtn'),
      voiceGenerateLabel: $('#voiceGenerateLabel'),
      voiceDownloadBtn: $('#voiceDownloadBtn'),
      voiceStage: $('#voiceStage'),
      waveform: $('#waveform'),
      voiceIdle: $('#voiceIdle'),
      voiceAudio: $('#voiceAudio'),
      voiceProgress: $('#voiceProgress'),
      voiceDemoLabel: $('#voiceDemoLabel'),
      voiceMeta: $('#voiceMeta'),
      voiceRaw: $('#voiceRaw'),
      voiceRawCode: $('#voiceRawCode'),

      toastRegion: $('#toastRegion'),

      loginModal: $('#loginModal'),
      loginForm: $('#loginForm'),
      loginUsername: $('#loginUsername'),
      loginPassword: $('#loginPassword'),
      loginTogglePw: $('#loginTogglePw'),
      loginError: $('#loginError'),
      loginSubmit: $('#loginSubmit'),
      loginSubmitLabel: $('#loginSubmitLabel'),
      loginClose: $('#loginClose'),

      accountModal: $('#accountModal'),
      accountBody: $('#accountBody'),
      accountClose: $('#accountClose'),

      confirmModal: $('#confirmModal'),
      confirmTitle: $('#confirmTitle'),
      confirmBody: $('#confirmBody'),
      confirmCancel: $('#confirmCancel'),
      confirmOk: $('#confirmOk')
    };
  }

  /* ------------------------------------------------------------------------
     Session helpers
     ------------------------------------------------------------------------ */

  function loadStoredSession() {
    const raw = sessStore.get(KEY.session);
    if (!raw) return false;
    let expired = false;
    try {
      const p = JSON.parse(raw);
      if (p && typeof p.token === 'string' && p.token && p.token.length <= 512) {
        session.token = p.token;
        session.username = typeof p.username === 'string' ? p.username.slice(0, 64) : '';
        session.expiresAt = Number(p.expiresAt) || 0;
      }
    } catch (_) { /* ignore corrupt value */ }
    if (session.token && (!session.expiresAt || session.expiresAt <= Date.now())) {
      clearSession();
      expired = true;
    }
    return expired;
  }

  function saveSession() {
    sessStore.set(KEY.session, JSON.stringify({
      token: session.token,
      username: session.username,
      expiresAt: session.expiresAt
    }));
  }

  function clearSession() {
    session.token = '';
    session.username = '';
    session.expiresAt = 0;
    sessStore.remove(KEY.session);
    if (els.loginPassword) els.loginPassword.value = '';
  }

  /* ------------------------------------------------------------------------
     API layer
     ------------------------------------------------------------------------ */

  function parseRetryAfter(res) {
    const h = res.headers.get('Retry-After');
    if (!h) return 0;
    const n = parseInt(h, 10);
    return Number.isFinite(n) && n > 0 ? n : 0;
  }

  async function readApiError(res) {
    let code = '';
    const retryAfter = parseRetryAfter(res);
    try {
      const text = await res.text();
      if (text && text.length < 2048) {
        try {
          const j = JSON.parse(text);
          if (j && typeof j.error === 'string') code = j.error.slice(0, 80);
        } catch (_) { /* not JSON */ }
      }
    } catch (_) { /* ignore */ }
    return new ApiError(res.status, code, retryAfter);
  }

  async function apiRequest(path, opts) {
    const options = opts || {};
    const method = options.method || 'GET';
    const useAuth = options.auth !== false;
    const timeoutMs = options.timeoutMs || REQUEST_TIMEOUT_MS;

    if (useAuth) {
      if (!session.token) throw new ApiError(401, 'authentication_required');
      if (session.expiresAt && Date.now() >= session.expiresAt) {
        handleUnauthorized();
        throw new ApiError(401, 'session_expired');
      }
    }

    const headers = { 'Accept': 'application/json, image/*, audio/*' };
    if (options.body !== undefined) headers['Content-Type'] = 'application/json';
    if (useAuth) headers['Authorization'] = 'Bearer ' + session.token;

    const ctrl = new AbortController();
    const timer = setTimeout(() => { try { ctrl.abort(); } catch (_) { /* ignore */ } }, timeoutMs);
    const apiT0 = performance.now();
    let res;
    try {
      res = await fetch(path, {
        method: method,
        headers: headers,
        body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
        credentials: 'same-origin',
        cache: 'no-store',
        signal: ctrl.signal
      });
    } catch (_) {
      clearTimeout(timer);
      state.lastApi = { path: path, method: method, ms: Math.round(performance.now() - apiT0), status: 0, at: Date.now() };
      if (ctrl.signal.aborted) throw new ApiError(504, 'client_timeout');
      throw new ApiError(0, 'network_error');
    }
    clearTimeout(timer);
    state.lastApi = { path: path, method: method, ms: Math.round(performance.now() - apiT0), status: res.status, at: Date.now() };

    if (res.status === 204) return { kind: 'empty', status: 204 };

    if (!res.ok) {
      const err = await readApiError(res);
      if (res.status === 401 && useAuth) handleUnauthorized();
      throw err;
    }

    const ct = (res.headers.get('content-type') || '').toLowerCase();
    const mime = ct.split(';')[0].trim();

    if (mime === 'application/json' || mime.endsWith('+json')) {
      let data;
      try { data = await res.json(); } catch (_) { throw new ApiError(502, 'invalid_response'); }
      return { kind: 'json', data: data, mime: mime, status: res.status };
    }

    if (mime.indexOf('image/') === 0 || mime.indexOf('audio/') === 0) {
      let blob;
      try { blob = await res.blob(); } catch (_) { throw new ApiError(502, 'invalid_response'); }
      if (blob.size > MAX_MEDIA_BYTES) throw new ApiError(0, 'too_large_response');
      if (blob.size === 0) throw new ApiError(502, 'invalid_response');
      return { kind: mime.indexOf('image/') === 0 ? 'image' : 'audio', blob: blob, mime: mime, status: res.status };
    }

    // Tolerate JSON responses that arrive without a JSON content type.
    let text = '';
    try { text = await res.text(); } catch (_) { /* ignore */ }
    try {
      const data = JSON.parse(text);
      return { kind: 'json', data: data, mime: 'application/json', status: res.status };
    } catch (_) { /* fallthrough */ }
    throw new ApiError(502, 'invalid_response');
  }

  function handleUnauthorized() {
    const had = !!session.token;
    clearSession();
    state.models = [];
    if (state.conn === 'signed_in' || had) {
      state.demo = false;
      state.conn = 'signed_out';
      renderConnDependentUi();
      if (had) {
        showToast(t('toast.sessionExpired'), 'error');
        if (!els.loginModal.open) openLoginModal();
      }
    }
  }

  function describeError(err) {
    if (!(err instanceof ApiError)) return { key: 'err.generic', params: {} };
    switch (err.status) {
      case 0:
        return { key: err.code === 'too_large_response' ? 'err.responseTooLarge' : 'err.network', params: {} };
      case 400:
      case 415:
        return { key: 'err.badInput', params: {} };
      case 401:
        return { key: 'err.unauthorized', params: {} };
      case 413:
        return { key: 'err.tooLarge', params: {} };
      case 429:
        return { key: 'err.rateLimited', params: { s: err.retryAfter || 60 } };
      case 502:
        return { key: 'err.upstream', params: {} };
      case 503:
        if (err.code === 'model_service_busy') return { key: 'err.busy', params: {} };
        if (err.code === 'account_service_unavailable') return { key: 'err.accountUnavailable', params: {} };
        return { key: 'err.busy', params: {} };
      case 504:
        return { key: 'err.timeout', params: {} };
      default:
        return { key: 'err.generic', params: {} };
    }
  }

  /* ------------------------------------------------------------------------
     Connection state & models
     ------------------------------------------------------------------------ */

  function displayConn() {
    if (state.demo && state.conn === 'disconnected') return 'demo';
    return state.conn;
  }

  function connDisplayKey() {
    const c = displayConn();
    if (c === 'signed_in') return 'conn.signedIn';
    if (c === 'signed_out') return 'conn.signedOut';
    if (c === 'disconnected') return 'conn.notConnected';
    if (c === 'demo') return 'conn.demo';
    return 'conn.checking';
  }

  function modelMetaFor(m) {
    const id = typeof m === 'string' ? m : (m && m.id) || '';
    const name = typeof m === 'string' ? '' : (m && m.name) || '';
    const shortId = id.split('/').pop();
    let meta = MODEL_META[id] || MODEL_META[name] || MODEL_META['MagmaStudios/' + name] ||
      MODEL_META['MagmaStudios/' + shortId] || null;
    if (meta) return meta;
    return {
      label: name || shortId || id,
      size: (m && typeof m.size === 'string') ? m.size.slice(0, 40) : '',
      kind: (m && typeof m.kind === 'string') ? m.kind : 'chat',
      badge: '',
      blurb: null
    };
  }

  function badgeLabel(badge) {
    return badge ? t('badge.' + badge) : '';
  }

  function chatModelsFrom(list) {
    return (Array.isArray(list) ? list : []).filter((m) => {
      const kind = modelMetaFor(m).kind;
      return kind !== 'image' && kind !== 'voice';
    });
  }

  function normalizeModels(list) {
    const out = [];
    const seen = new Set();
    (Array.isArray(list) ? list : []).forEach((m) => {
      if (!m || typeof m !== 'object') return;
      const id = typeof m.id === 'string' ? m.id.trim() : '';
      const name = typeof m.name === 'string' ? m.name.trim() : '';
      if (!id || !name || id.length > 128 || !MODEL_ID_RE.test(id) || seen.has(id)) return;
      seen.add(id);
      const entry = { id: id, name: name.slice(0, 80) };
      if (typeof m.kind === 'string' && m.kind) entry.kind = m.kind.slice(0, 16);
      if (typeof m.size === 'string' && m.size) entry.size = m.size.slice(0, 40);
      out.push(entry);
    });
    return out.slice(0, 100);
  }

  function setConn(next) {
    if (state.conn !== next) {
      state.conn = next;
      if (next !== 'disconnected') state.demo = false;
      renderConnDependentUi();
    } else {
      renderConnDependentUi();
    }
    if (els.accountModal && els.accountModal.open) renderAccountModal();
  }

  function setDemo(on) {
    if (on && state.conn !== 'disconnected') return;
    state.demo = !!on;
    renderConnDependentUi();
    if (els.accountModal.open) renderAccountModal();
  }

  function populateModels() {
    const sel = els.modelSelect;
    if (!sel) return;
    const saved = storage.get(KEY.model, '');
    sel.textContent = '';
    const dc = displayConn();
    let full = [];
    let list = [];

    if (dc === 'signed_in') {
      full = state.models;
      list = chatModelsFrom(full);
    } else if (dc === 'demo') {
      list = FALLBACK_MODELS;
    }

    const addOption = (value, label, disabled) => {
      const o = document.createElement('option');
      o.value = value;
      o.textContent = label;
      if (disabled) o.disabled = true;
      sel.appendChild(o);
      return o;
    };

    if (list && list.length) {
      state.chatModels = list;
      list.forEach((m) => addOption(m.id, modelMetaFor(m).label || m.name));
      const ids = list.map((m) => m.id);
      let pick = ids.indexOf(saved) >= 0 ? saved : ids[0];
      // Prefer a sensible default when nothing is stored: V5 is first in the live catalog,
      // but keep the backend order otherwise.
      if (saved && ids.indexOf(saved) < 0) {
        pick = ids[0];
        storage.set(KEY.model, pick);
      }
      sel.disabled = false;
      sel.value = pick;
      if (saved !== sel.value) storage.set(KEY.model, sel.value);
      renderModelPicker();
      renderWelcomeModels(full);
      return;
    }

    state.chatModels = [];
    sel.disabled = true;
    sel.value = '';
    if (dc === 'signed_in') addOption('', t('chat.model.none'), true);
    else if (dc === 'signed_out') addOption('', t('chat.model.signIn'), true);
    else if (dc === 'checking') addOption('', t('chat.model.loading'), true);
    else if (dc === 'demo') addOption('', t('chat.model.none'), true);
    else addOption('', t('chat.model.offline'), true);
    sel.selectedIndex = 0;
    renderModelPicker();
    renderWelcomeModels(full);
  }

  function renderModelPicker() {
    const sel = els.modelSelect;
    if (!sel || !els.modelPickerBtn) return;
    const models = state.chatModels || [];
    const cur = models.find((m) => m.id === sel.value) || null;
    const meta = cur ? modelMetaFor(cur) : null;

    els.modelPickerBtn.disabled = !models.length;
    els.modelPickerBtn.setAttribute('aria-expanded', modelPopoverOpen ? 'true' : 'false');
    if (meta && meta.badge) {
      els.modelPickerBadge.hidden = false;
      els.modelPickerBadge.textContent = badgeLabel(meta.badge);
      els.modelPickerBadge.dataset.badge = meta.badge;
    } else {
      els.modelPickerBadge.hidden = true;
      els.modelPickerBadge.textContent = '';
      els.modelPickerBadge.removeAttribute('data-badge');
    }
    if (cur) {
      els.modelPickerName.textContent = meta.label || cur.name;
      els.modelPickerMeta.textContent = meta.size || '';
    } else {
      els.modelPickerName.textContent = (sel.options[0] && sel.options[0].textContent) || '—';
      els.modelPickerMeta.textContent = '';
    }
    renderModelPopover();
    if (!models.length && modelPopoverOpen) closeModelPopover();
  }

  function renderModelPopover() {
    const pop = els.modelPopover;
    if (!pop) return;
    pop.textContent = '';
    const models = state.chatModels || [];
    const currentId = els.modelSelect ? els.modelSelect.value : '';
    const lang = state.lang === 'es' ? 'es' : 'en';

    models.forEach((m) => {
      const meta = modelMetaFor(m);
      const opt = document.createElement('button');
      opt.type = 'button';
      opt.className = 'model-option';
      opt.dataset.modelId = m.id;
      opt.setAttribute('role', 'option');
      opt.setAttribute('aria-selected', m.id === currentId ? 'true' : 'false');
      opt.tabIndex = m.id === currentId ? 0 : -1;

      const head = document.createElement('span');
      head.className = 'model-option-head';
      const name = document.createElement('strong');
      name.className = 'model-option-name';
      name.textContent = meta.label || m.name;
      head.appendChild(name);
      if (meta.size) {
        const size = document.createElement('span');
        size.className = 'model-option-size';
        size.textContent = meta.size;
        head.appendChild(size);
      }
      if (meta.badge) {
        const badge = document.createElement('span');
        badge.className = 'model-badge';
        badge.dataset.badge = meta.badge;
        badge.textContent = badgeLabel(meta.badge);
        head.appendChild(badge);
      }
      opt.appendChild(head);

      if (meta.blurb) {
        const blurb = document.createElement('span');
        blurb.className = 'model-option-blurb';
        blurb.textContent = meta.blurb[lang] || meta.blurb.en || '';
        opt.appendChild(blurb);
      }

      const check = document.createElement('span');
      check.className = 'model-option-check';
      check.setAttribute('aria-hidden', 'true');
      check.innerHTML = '<svg class="icon"><use href="#i-check"></use></svg>';
      opt.appendChild(check);

      opt.addEventListener('click', () => selectModel(m.id));
      pop.appendChild(opt);
    });

    const foot = document.createElement('div');
    foot.className = 'model-popover-foot';
    foot.textContent = t('chat.model.count', { n: models.length });
    if (state.conn === 'signed_in' && state.models.length > models.length) {
      const hidden = state.models.length - models.length;
      foot.textContent += ' · ' + t('chat.model.hidden', { n: hidden });
    }
    pop.appendChild(foot);
  }

  function renderWelcomeModels(fullList) {
    const strip = els.welcomeModels;
    if (!strip) return;
    strip.textContent = '';
    const models = state.chatModels || [];
    if (!models.length) {
      strip.hidden = true;
      return;
    }
    strip.hidden = false;
    models.forEach((m) => {
      const meta = modelMetaFor(m);
      const chip = document.createElement('span');
      chip.className = 'welcome-model-chip';
      if (meta.badge) {
        const badge = document.createElement('span');
        badge.className = 'model-badge';
        badge.dataset.badge = meta.badge;
        badge.textContent = badgeLabel(meta.badge);
        chip.appendChild(badge);
      }
      const nm = document.createElement('span');
      nm.textContent = meta.label || m.name;
      chip.appendChild(nm);
      if (meta.size) {
        const sz = document.createElement('em');
        sz.textContent = meta.size;
        chip.appendChild(sz);
      }
      strip.appendChild(chip);
    });
  }

  function openModelPopover() {
    if (!els.modelPopover || !els.modelPickerBtn || els.modelPickerBtn.disabled) return;
    modelPopoverOpen = true;
    els.modelPopover.hidden = false;
    els.modelPickerBtn.setAttribute('aria-expanded', 'true');
    const sel = els.modelPopover.querySelector('.model-option[aria-selected="true"]') || els.modelPopover.querySelector('.model-option');
    const focusTarget = sel || els.modelPopover;
    try { focusTarget.focus(); } catch (_) { /* ignore */ }
    requestAnimationFrame(() => { try { focusTarget.focus(); } catch (_) { /* ignore */ } });
  }

  function closeModelPopover() {
    if (!els.modelPopover) return;
    modelPopoverOpen = false;
    els.modelPopover.hidden = true;
    if (els.modelPickerBtn) els.modelPickerBtn.setAttribute('aria-expanded', 'false');
  }

  function toggleModelPopover() {
    if (modelPopoverOpen) closeModelPopover();
    else openModelPopover();
  }

  function selectModel(id) {
    if (!els.modelSelect) return;
    const ids = (state.chatModels || []).map((m) => m.id);
    if (ids.indexOf(id) < 0) return;
    els.modelSelect.value = id;
    storage.set(KEY.model, id);
    closeModelPopover();
    renderModelPicker();
    try { els.modelPickerBtn.focus(); } catch (_) { /* ignore */ }
  }

  async function probeBackend() {
    if (probing) return;
    probing = true;
    const prevConn = state.conn;
    state.conn = 'checking';
    state.probe = { at: 0, ms: 0, status: 0, outcome: 'checking', code: '', total: 0, chat: 0 };
    renderConnDependentUi();
    if (els.accountModal.open) renderAccountModal();

    const headers = {};
    if (session.token) headers['Authorization'] = 'Bearer ' + session.token;
    const ctrl = new AbortController();
    const timer = setTimeout(() => { try { ctrl.abort(); } catch (_) { /* ignore */ } }, PROBE_TIMEOUT_MS);
    const t0 = performance.now();

    let res = null;
    let ct = '';
    let data = null;
    let fetchFailed = false;
    let failCode = '';

    try {
      res = await fetch('/api/models', {
        method: 'GET',
        headers: headers,
        credentials: 'same-origin',
        cache: 'no-store',
        signal: ctrl.signal
      });
      clearTimeout(timer);
      ct = (res.headers.get('content-type') || '').toLowerCase();
      if (ct.indexOf('application/json') >= 0) {
        try { data = await res.json(); } catch (_) { data = null; }
      }
    } catch (_) {
      clearTimeout(timer);
      fetchFailed = true;
      if (ctrl.signal.aborted) failCode = 'probe_timeout';
    }
    const ms = Math.round(performance.now() - t0);
    const status = res ? res.status : 0;

    let hadTokenExpired = false;
    let outcome = '';

    if (!fetchFailed && res) {
      if (res.status === 200 && data && Array.isArray(data.models)) {
        const models = normalizeModels(data.models);
        state.models = models;
        state.conn = session.token ? 'signed_in' : 'signed_out';
        outcome = 'ok';
      } else if (res.status === 401) {
        hadTokenExpired = !!session.token;
        clearSession();
        state.models = [];
        state.conn = 'signed_out';
        outcome = 'unauthorized';
      } else if (ct.indexOf('application/json') >= 0) {
        // Backend reachable but returned an API error (429/502/503/504).
        state.models = [];
        state.conn = session.token ? 'signed_in' : 'signed_out';
        if (res.status === 429) {
          outcome = 'rate_limited';
          const wait = parseRetryAfter(res) || 60;
          showToast(t('toast.rateLimited', { s: wait }), 'error');
        } else if (res.status === 502) {
          outcome = 'upstream_unavailable';
        } else if (res.status === 504) {
          outcome = 'upstream_timeout';
        } else if (res.status === 503) {
          outcome = 'busy';
        } else {
          outcome = 'error';
        }
      } else {
        // HTML from a static host, 404, proxy error page, etc.
        state.models = [];
        state.conn = 'disconnected';
        outcome = status === 404 ? 'not_found' : 'static_host';
      }
    } else {
      state.models = [];
      state.conn = 'disconnected';
      outcome = failCode || 'network';
    }

    state.probe = {
      at: Date.now(), ms: ms, status: status, outcome: outcome, code: failCode || '',
      total: state.models.length, chat: chatModelsFrom(state.models).length
    };

    if (state.conn !== 'disconnected') state.demo = false;
    probing = false;
    renderConnDependentUi();
    if (els.accountModal.open) renderAccountModal();

    if (hadTokenExpired) {
      showToast(t('toast.sessionExpired'), 'error');
      if (!els.loginModal.open) openLoginModal();
    } else if (prevConn === 'disconnected' && (state.conn === 'signed_in' || state.conn === 'signed_out')) {
      /* reconnected quietly */
    }
  }

  /* ------------------------------------------------------------------------
     Notices, toasts, confirm dialog
     ------------------------------------------------------------------------ */

  function renderNotice(container, opts) {
    if (!container) return;
    if (!opts || !opts.key) {
      container.hidden = true;
      container.textContent = '';
      container.removeAttribute('data-tone');
      return;
    }
    container.hidden = false;
    container.dataset.tone = opts.tone || 'warn';
    container.textContent = '';

    const icon = document.createElement('span');
    icon.className = 'notice-icon';
    icon.innerHTML = '<svg class="icon" aria-hidden="true"><use href="#' + (opts.icon || 'i-alert') + '"></use></svg>';

    const text = document.createElement('span');
    text.className = 'notice-text';
    text.textContent = t(opts.key, opts.vars);

    container.append(icon, text);

    if (opts.actions && opts.actions.length) {
      const wrap = document.createElement('span');
      wrap.className = 'notice-actions';
      opts.actions.forEach((a) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'notice-btn' + (a.primary ? ' primary' : '');
        if (a.icon) {
          const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
          svg.setAttribute('class', 'icon');
          svg.setAttribute('aria-hidden', 'true');
          const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
          use.setAttribute('href', '#' + a.icon);
          svg.appendChild(use);
          b.appendChild(svg);
        }
        const span = document.createElement('span');
        span.textContent = t(a.labelKey);
        b.appendChild(span);
        b.addEventListener('click', a.onClick);
        wrap.appendChild(b);
      });
      container.appendChild(wrap);
    }
  }

  function showFormNotice(container, opts) {
    if (!container) return;
    container.hidden = false;
    container.dataset.tone = opts.tone || 'error';
    container.textContent = '';
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', 'icon');
    svg.setAttribute('aria-hidden', 'true');
    const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    use.setAttribute('href', '#' + ((opts.tone || 'error') === 'info' ? 'i-info' : 'i-alert'));
    svg.appendChild(use);
    const span = document.createElement('span');
    span.textContent = t(opts.key, opts.params);
    container.append(svg, span);
  }

  function clearFormNotice(container) {
    if (!container) return;
    container.hidden = true;
    container.textContent = '';
  }

  function showToast(message, type, duration) {
    if (!els.toastRegion) return;
    const region = els.toastRegion;
    while (region.children.length >= 4) region.removeChild(region.firstElementChild);
    const toast = document.createElement('div');
    toast.className = 'toast';
    toast.dataset.type = type || 'info';
    toast.setAttribute('role', 'status');
    const dot = document.createElement('span');
    dot.className = 'toast-dot';
    dot.setAttribute('aria-hidden', 'true');
    const txt = document.createElement('span');
    txt.textContent = message;
    toast.append(dot, txt);
    region.appendChild(toast);
    setTimeout(() => {
      toast.classList.add('is-leaving');
      setTimeout(() => { if (toast.parentNode) toast.parentNode.removeChild(toast); }, 300);
    }, duration || 3800);
  }

  function openConfirm(opts) {
    return new Promise((resolve) => {
      if (confirmResolver) { const prev = confirmResolver; confirmResolver = null; prev(false); }
      confirmResolver = resolve;
      els.confirmTitle.textContent = t(opts.titleKey);
      els.confirmBody.textContent = t(opts.bodyKey);
      els.confirmOk.textContent = t(opts.confirmKey);
      if (!els.confirmModal.open) els.confirmModal.showModal();
      requestAnimationFrame(() => { try { els.confirmCancel.focus(); } catch (_) { /* ignore */ } });
    });
  }

  function resolveConfirm(value) {
    const resolver = confirmResolver;
    confirmResolver = null;
    if (els.confirmModal.open) els.confirmModal.close();
    if (resolver) resolver(value);
  }

  /* ------------------------------------------------------------------------
     Connection-dependent UI
     ------------------------------------------------------------------------ */

  function renderConnDependentUi() {
    const dc = displayConn();
    els.app.dataset.conn = dc;
    els.connPill.dataset.state = dc;
    els.connLabel.textContent = t(connDisplayKey());
    els.connPill.setAttribute('title', t('account.title') + ' · ' + t(connDisplayKey()));

    // Sidebar account card
    els.sidebarAccountBtn.dataset.conn = dc;
    els.sidebarAccountBtn.dataset.state = dc;
    if (dc === 'signed_in') {
      const name = session.username || 'VERO';
      els.sidebarAvatar.textContent = name.charAt(0).toUpperCase();
      els.sidebarAccountName.textContent = name;
      els.sidebarAccountSub.textContent = t('conn.signedIn');
    } else if (dc === 'signed_out') {
      els.sidebarAvatar.textContent = '?';
      els.sidebarAccountName.textContent = t('account.guest');
      els.sidebarAccountSub.textContent = t('conn.signedOut');
    } else if (dc === 'demo') {
      els.sidebarAvatar.textContent = 'D';
      els.sidebarAccountName.textContent = t('account.demoName');
      els.sidebarAccountSub.textContent = t('account.demoSub');
    } else if (dc === 'disconnected') {
      els.sidebarAvatar.textContent = 'V';
      els.sidebarAccountName.textContent = t('account.offline');
      els.sidebarAccountSub.textContent = t('conn.notConnected');
    } else {
      els.sidebarAvatar.textContent = 'V';
      els.sidebarAccountName.textContent = 'VERO';
      els.sidebarAccountSub.textContent = t('conn.checking');
    }

    populateModels();

    // Chat notice
    if (dc === 'signed_out') {
      renderNotice(els.chatNotice, {
        tone: 'warn', icon: 'i-lock', key: 'chat.signInNeeded',
        actions: [{ labelKey: 'account.signIn', primary: true, icon: 'i-user', onClick: openLoginModal }]
      });
    } else if (dc === 'disconnected') {
      renderNotice(els.chatNotice, {
        tone: 'warn', icon: 'i-alert', key: 'conn.notConnectedBody',
        actions: [
          { labelKey: 'account.demoToggle', primary: true, icon: 'i-sparkles', onClick: () => setDemo(true) },
          { labelKey: 'account.retry', icon: 'i-refresh', onClick: () => probeBackend() }
        ]
      });
    } else if (dc === 'demo') {
      renderNotice(els.chatNotice, {
        tone: 'demo', icon: 'i-sparkles', key: 'conn.demoActive',
        actions: [{ labelKey: 'account.demoOff', onClick: () => setDemo(false) }]
      });
    } else if (dc === 'signed_in' && ['upstream_unavailable', 'upstream_timeout', 'busy'].indexOf(state.probe.outcome) >= 0) {
      renderNotice(els.chatNotice, {
        tone: 'warn', icon: 'i-cloud', key: 'chat.upstreamWarning', vars: { s: String(state.probe.status) },
        actions: [
          { labelKey: 'connection.recheck', primary: true, icon: 'i-refresh', onClick: () => probeBackend() },
          { labelKey: 'connection.title', icon: 'i-info', onClick: openAccountModal }
        ]
      });
    } else {
      renderNotice(els.chatNotice, null);
    }

    // Image / voice connection notices
    [els.imageConnNotice, els.voiceConnNotice].forEach((el, idx) => {
      if (dc === 'signed_out') {
        renderNotice(el, {
          tone: 'warn', icon: 'i-lock', key: idx === 0 ? 'img.signInNeeded' : 'voice.signInNeeded',
          actions: [{ labelKey: 'account.signIn', primary: true, icon: 'i-user', onClick: openLoginModal }]
        });
      } else if (dc === 'disconnected') {
        renderNotice(el, {
          tone: 'warn', icon: 'i-alert', key: 'conn.notConnectedBody',
          actions: [
            { labelKey: 'account.demoToggle', primary: true, icon: 'i-sparkles', onClick: () => setDemo(true) },
            { labelKey: 'account.retry', icon: 'i-refresh', onClick: () => probeBackend() }
          ]
        });
      } else if (dc === 'demo') {
        renderNotice(el, {
          tone: 'demo', icon: 'i-sparkles', key: 'conn.demoActive',
          actions: [{ labelKey: 'account.demoOff', onClick: () => setDemo(false) }]
        });
      } else {
        renderNotice(el, null);
      }
    });

    updateComposerState();
  }

  /* ------------------------------------------------------------------------
     i18n application
     ------------------------------------------------------------------------ */

  function applyI18n() {
    document.documentElement.lang = state.lang;
    $$('[data-i18n]').forEach((el) => { el.textContent = t(el.dataset.i18n); });
    $$('[data-i18n-placeholder]').forEach((el) => { el.setAttribute('placeholder', t(el.dataset.i18nPlaceholder)); });
    $$('[data-i18n-aria]').forEach((el) => { el.setAttribute('aria-label', t(el.dataset.i18nAria)); });
    $$('[data-i18n-title]').forEach((el) => { el.setAttribute('title', t(el.dataset.i18nTitle)); });
    $$('.lang-opt').forEach((el) => { el.classList.toggle('is-active', el.dataset.lang === state.lang); });
    els.langToggle.setAttribute('aria-label', state.lang === 'es' ? 'Switch to English' : 'Cambiar a español');

    syncVoiceLangChips();
    syncPwToggle();
    hideLoginError();
    renderConnDependentUi();
    renderChatList();
    renderMessages();
    renderImageMeta();
    renderVoiceMeta();
    syncBusyLabels();
    updateAllCounters();
    positionIndicator();
    if (els.accountModal.open) renderAccountModal();
  }

  function setLang(lang) {
    if (lang !== 'en' && lang !== 'es') return;
    state.lang = lang;
    if (!voiceState.userPicked) voiceState.language = lang;
    storage.set(KEY.lang, lang);
    applyI18n();
  }

  function locale() {
    return state.lang === 'es' ? 'es-ES' : 'en-US';
  }

  function fmtNum(n) {
    try { return new Intl.NumberFormat(locale()).format(n); } catch (_) { return String(n); }
  }

  function formatRelative(ts) {
    const diff = Date.now() - ts;
    if (diff < 60000) return t('time.justNow');
    if (diff < 3600000) return t('time.minAgo', { n: Math.floor(diff / 60000) });
    if (diff < 86400000) return t('time.hAgo', { n: Math.floor(diff / 3600000) });
    try {
      return new Intl.DateTimeFormat(locale(), { month: 'short', day: 'numeric' }).format(new Date(ts));
    } catch (_) {
      return new Date(ts).toLocaleDateString();
    }
  }

  function formatClock(ts) {
    try {
      return new Intl.DateTimeFormat(locale(), { hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(ts));
    } catch (_) { return ''; }
  }

  function formatExpiry(ts) {
    try {
      return new Intl.DateTimeFormat(locale(), { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(ts));
    } catch (_) { return new Date(ts).toLocaleString(); }
  }

  function languageName(code) {
    try {
      if (typeof Intl.DisplayNames === 'function') {
        const dn = new Intl.DisplayNames([state.lang === 'es' ? 'es' : 'en'], { type: 'language' });
        const n = dn.of(code);
        if (n) return n.charAt(0).toUpperCase() + n.slice(1);
      }
    } catch (_) { /* fallthrough */ }
    const map = {
      en: 'English', es: 'Español', pt: 'Português', fr: 'Français', de: 'Deutsch', it: 'Italiano',
      ja: '日本語', ko: '한국어', zh: '中文', ar: 'العربية', hi: 'हिन्दी', ru: 'Русский'
    };
    return map[code] || code;
  }

  function syncVoiceLangChips() {
    if (!els.voiceLangChips) return;
    if (VOICE_LANGS.indexOf(voiceState.language) < 0) {
      voiceState.language = state.lang === 'es' ? 'es' : 'en';
    }
    $$('.lang-chip', els.voiceLangChips).forEach((btn) => {
      const on = btn.dataset.lang === voiceState.language;
      btn.classList.toggle('is-active', on);
      btn.setAttribute('aria-checked', on ? 'true' : 'false');
      btn.tabIndex = on ? 0 : -1;
    });
  }

  function setVoiceLanguage(lang) {
    if (VOICE_LANGS.indexOf(lang) < 0) return;
    voiceState.language = lang;
    voiceState.userPicked = true;
    syncVoiceLangChips();
  }

  function buildVoiceLanguageOptions() {
    syncVoiceLangChips();
  }

  /* ------------------------------------------------------------------------
     Tabs & drawer
     ------------------------------------------------------------------------ */

  function positionIndicator() {
    if (!els.tablist || !els.tabIndicator) return;
    const active = $('.tab[aria-selected="true"]', els.tablist);
    if (!active) return;
    const width = active.offsetWidth;
    const left = active.offsetLeft;
    els.tabIndicator.style.width = width + 'px';
    els.tabIndicator.style.transform = 'translateX(' + left + 'px)';
    els.tablist.classList.add('is-ready');
  }

  function setTab(name) {
    if (['chat', 'images', 'voice'].indexOf(name) < 0) return;
    state.tab = name;
    $$('.tab').forEach((btn) => {
      const on = btn.dataset.tab === name;
      btn.setAttribute('aria-selected', on ? 'true' : 'false');
      btn.tabIndex = on ? 0 : -1;
    });
    $$('.view').forEach((view) => {
      const on = view.id === 'panel-' + name;
      view.hidden = !on;
      view.classList.toggle('is-active', on);
    });
    positionIndicator();
    if (name === 'chat') requestAnimationFrame(() => scrollToBottom(false));
    closeDrawer();
  }

  function openDrawer() {
    els.app.classList.add('sidebar-open');
    els.menuBtn.setAttribute('aria-expanded', 'true');
    requestAnimationFrame(() => { try { els.sidebarClose.focus(); } catch (_) { /* ignore */ } });
  }

  function closeDrawer() {
    if (!els.app.classList.contains('sidebar-open')) return;
    els.app.classList.remove('sidebar-open');
    els.menuBtn.setAttribute('aria-expanded', 'false');
  }

  /* ------------------------------------------------------------------------
     Safe Markdown rendering
     ------------------------------------------------------------------------ */

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));
  }

  function decodeEntities(s) {
    return String(s)
      .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"').replace(/&#39;/g, "'");
  }

  function isHttpUrl(u) {
    return typeof u === 'string' && /^https?:\/\/[^\s<>"']+$/i.test(u);
  }

  function renderInline(raw) {
    const tokens = [];
    const stash = (html) => {
      tokens.push(html);
      return '\u0000' + (tokens.length - 1) + '\u0000';
    };

    let text = String(raw == null ? '' : raw);

    // Inline code first (raw), so backticks protect their contents.
    text = text.replace(/`([^`\n]+)`/g, (m, code) => stash('<code class="inline">' + escapeHtml(code) + '</code>'));

    // Escape everything else before any HTML is introduced.
    text = escapeHtml(text);

    // Markdown links [label](url) — only http(s).
    text = text.replace(/\[([^\]\n]+)\]\(([^)\s]+)\)/g, (m, label, url) => {
      const decoded = decodeEntities(url);
      if (!isHttpUrl(decoded)) return label;
      const safeLabel = label.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
      return stash('<a href="' + escapeHtml(decoded) + '" target="_blank" rel="noopener noreferrer">' + safeLabel + '</a>');
    });

    // Bold **text**
    text = text.replace(/\*\*([^*\n](?:[^*]*?[^*\n])?)\*\*/g, '<strong>$1</strong>');

    // Bare URLs
    text = text.replace(/(^|[\s(])(https?:\/\/[^\s<]+[^\s<.,;:!?)"'])/g, (m, pre, url) => {
      const clean = decodeEntities(url);
      if (!isHttpUrl(clean)) return pre + url;
      return pre + stash('<a href="' + escapeHtml(clean) + '" target="_blank" rel="noopener noreferrer">' + url + '</a>');
    });

    for (let i = 0; i < 5 && text.indexOf('\u0000') >= 0; i++) {
      text = text.replace(/\u0000(\d+)\u0000/g, (m, idx) => {
        const v = tokens[Number(idx)];
        return v == null ? '' : v;
      });
    }
    return text;
  }

  function renderCodeBlock(code, lang) {
    const langLabel = lang ? escapeHtml(lang) : escapeHtml(t('chat.codeLabel'));
    return '<div class="code-block"><div class="code-head"><span class="code-lang">' + langLabel + '</span>' +
      '<button type="button" class="copy-code"><svg class="icon" aria-hidden="true"><use href="#i-copy"></use></svg>' +
      '<span>' + escapeHtml(t('chat.copyCode')) + '</span></button></div>' +
      '<pre><code>' + escapeHtml(code) + '</code></pre></div>';
  }

  function renderBlocks(text) {
    if (!text.trim()) return '';
    const lines = text.split('\n');
    const out = [];
    let i = 0;
    const isHeading = (l) => /^\s{0,3}(#{1,4})\s+/.test(l);
    const isQuote = (l) => /^\s{0,3}>\s?/.test(l);
    const isUl = (l) => /^\s{0,3}[-*+]\s+/.test(l);
    const isOl = (l) => /^\s{0,3}\d{1,3}[.)]\s+/.test(l);

    while (i < lines.length) {
      const line = lines[i];
      if (!line.trim()) { i++; continue; }

      const h = line.match(/^\s{0,3}(#{1,4})\s+(.*)$/);
      if (h) {
        const level = Math.min(h[1].length + 2, 5);
        out.push('<h' + level + '>' + renderInline(h[2].trim()) + '</h' + level + '>');
        i++;
        continue;
      }

      if (isQuote(line)) {
        const buf = [];
        while (i < lines.length && isQuote(lines[i])) {
          buf.push(lines[i].replace(/^\s{0,3}>\s?/, ''));
          i++;
        }
        out.push('<blockquote>' + buf.map((l) => renderInline(l)).join('<br>') + '</blockquote>');
        continue;
      }

      if (isUl(line)) {
        const items = [];
        while (i < lines.length && isUl(lines[i])) {
          items.push(lines[i].replace(/^\s{0,3}[-*+]\s+/, ''));
          i++;
        }
        out.push('<ul>' + items.map((it) => '<li>' + renderInline(it) + '</li>').join('') + '</ul>');
        continue;
      }

      if (isOl(line)) {
        const items = [];
        while (i < lines.length && isOl(lines[i])) {
          items.push(lines[i].replace(/^\s{0,3}\d{1,3}[.)]\s+/, ''));
          i++;
        }
        out.push('<ol>' + items.map((it) => '<li>' + renderInline(it) + '</li>').join('') + '</ol>');
        continue;
      }

      const buf = [];
      while (i < lines.length && lines[i].trim() && !isHeading(lines[i]) && !isQuote(lines[i]) && !isUl(lines[i]) && !isOl(lines[i])) {
        buf.push(lines[i]);
        i++;
      }
      out.push('<p>' + buf.map((l) => renderInline(l)).join('<br>') + '</p>');
    }
    return out.join('');
  }

  function renderMarkdown(src) {
    const text = String(src == null ? '' : src).replace(/\r\n?/g, '\n');
    const parts = text.split('```');
    let html = '';
    for (let i = 0; i < parts.length; i++) {
      if (i % 2 === 1) {
        let fence = parts[i];
        let lang = '';
        const nl = fence.indexOf('\n');
        if (nl >= 0) {
          const first = fence.slice(0, nl).trim();
          if (/^[A-Za-z0-9_+.#-]{1,24}$/.test(first)) {
            lang = first;
            fence = fence.slice(nl + 1);
          } else if (first === '') {
            fence = fence.slice(nl + 1);
          }
        }
        html += renderCodeBlock(fence.replace(/\n$/, ''), lang);
      } else {
        html += renderBlocks(parts[i]);
      }
    }
    return html;
  }

  /* ------------------------------------------------------------------------
     Chat: storage & rendering
     ------------------------------------------------------------------------ */

  function normalizeMessage(m) {
    const out = {
      id: typeof m.id === 'string' && m.id ? m.id : uid(),
      role: m.role === 'user' ? 'user' : 'assistant',
      ts: Number(m.ts) || Date.now()
    };
    if (m.demo === true) out.demo = true;
    if (typeof m.content === 'string') out.content = m.content;
    if (Array.isArray(m.sources)) {
      out.sources = m.sources
        .filter((s) => s && typeof s.url === 'string' && isHttpUrl(s.url))
        .slice(0, 10)
        .map((s) => ({ url: s.url, title: typeof s.title === 'string' && s.title ? s.title.slice(0, 120) : s.url }));
    }
    if (typeof m.errorKey === 'string' && m.errorKey) {
      out.errorKey = m.errorKey;
      out.errorParams = (m.errorParams && typeof m.errorParams === 'object') ? m.errorParams : {};
      out.content = '';
      if (m.retry && typeof m.retry.prompt === 'string') {
        out.retry = {
          prompt: m.retry.prompt,
          model: typeof m.retry.model === 'string' ? m.retry.model : '',
          search: !!m.retry.search,
          demo: !!m.retry.demo
        };
      }
    }
    if (typeof out.content !== 'string') out.content = '';
    return out;
  }

  function loadChats() {
    const raw = storage.get(KEY.chats);
    if (!raw) return [];
    try {
      const arr = JSON.parse(raw);
      if (!Array.isArray(arr)) return [];
      return arr
        .filter((c) => c && typeof c.id === 'string' && Array.isArray(c.messages))
        .map((c) => ({
          id: c.id,
          title: typeof c.title === 'string' ? c.title.slice(0, 120) : '',
          createdAt: Number(c.createdAt) || Date.now(),
          updatedAt: Number(c.updatedAt) || Number(c.createdAt) || Date.now(),
          messages: c.messages
            .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && (typeof m.content === 'string' || (typeof m.errorKey === 'string' && m.errorKey)))
            .map(normalizeMessage)
        }))
        .slice(0, 60);
    } catch (_) { return []; }
  }

  function saveChats() {
    if (state.chats.length > 60) state.chats = state.chats.slice(0, 60);
    const ok = storage.set(KEY.chats, JSON.stringify(state.chats));
    if (!ok && !storageWarned) {
      storageWarned = true;
      showToast(t('toast.storageFull'), 'error');
    }
  }

  function activeChat() {
    for (let i = 0; i < state.chats.length; i++) {
      if (state.chats[i].id === state.activeChatId) return state.chats[i];
    }
    return null;
  }

  function findChat(id) {
    for (let i = 0; i < state.chats.length; i++) {
      if (state.chats[i].id === id) return state.chats[i];
    }
    return null;
  }

  function deriveTitle(text) {
    const clean = String(text).replace(/\s+/g, ' ').trim();
    if (!clean) return '';
    return clean.length > 56 ? clean.slice(0, 56).trim() + '…' : clean;
  }

  function renderChatList() {
    if (!els.chatList) return;
    els.chatList.textContent = '';
    if (!state.chats.length) {
      const empty = document.createElement('div');
      empty.className = 'chat-list-empty';
      empty.textContent = t('sidebar.empty');
      els.chatList.appendChild(empty);
      return;
    }
    state.chats.forEach((chat) => {
      const item = document.createElement('div');
      item.className = 'chat-item' + (chat.id === state.activeChatId ? ' is-active' : '');
      item.dataset.chatId = chat.id;

      const main = document.createElement('button');
      main.type = 'button';
      main.className = 'chat-item-main';
      const title = document.createElement('span');
      title.className = 'chat-item-title';
      title.textContent = chat.title || t('chat.newTitle');
      const time = document.createElement('span');
      time.className = 'chat-item-time';
      time.textContent = formatRelative(chat.updatedAt);
      main.append(title, time);
      main.addEventListener('click', () => { selectChat(chat.id); });

      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'chat-item-delete';
      del.setAttribute('aria-label', t('sidebar.deleteChat'));
      del.innerHTML = '<svg class="icon" aria-hidden="true"><use href="#i-trash"></use></svg>';
      del.addEventListener('click', (e) => {
        e.stopPropagation();
        confirmDeleteChat(chat.id);
      });

      item.append(main, del);
      els.chatList.appendChild(item);
    });
  }

  function selectChat(id) {
    if (!findChat(id)) return;
    state.activeChatId = id;
    storage.set(KEY.active, id);
    renderChatList();
    renderMessages();
    scrollToBottom(true);
    closeDrawer();
  }

  function createChat() {
    const cur = activeChat();
    if (cur && cur.messages.length === 0) {
      setTab('chat');
      els.chatInput.focus();
      return cur;
    }
    const now = Date.now();
    const chat = { id: uid(), title: '', createdAt: now, updatedAt: now, messages: [] };
    state.chats.unshift(chat);
    state.activeChatId = chat.id;
    storage.set(KEY.active, chat.id);
    saveChats();
    setTab('chat');
    renderChatList();
    renderMessages();
    els.chatInput.focus();
    return chat;
  }

  function ensureChat() {
    const cur = activeChat();
    if (cur) return cur;
    const now = Date.now();
    const chat = { id: uid(), title: '', createdAt: now, updatedAt: now, messages: [] };
    state.chats.unshift(chat);
    state.activeChatId = chat.id;
    storage.set(KEY.active, chat.id);
    return chat;
  }

  async function confirmDeleteChat(id) {
    const ok = await openConfirm({ titleKey: 'chat.deleteTitle', bodyKey: 'chat.deleteBody', confirmKey: 'chat.deleteConfirm' });
    if (!ok) return;
    const idx = state.chats.findIndex((c) => c.id === id);
    if (idx < 0) return;
    state.chats.splice(idx, 1);
    if (state.activeChatId === id) {
      state.activeChatId = state.chats.length ? state.chats[0].id : null;
      if (state.activeChatId) storage.set(KEY.active, state.activeChatId);
      else storage.remove(KEY.active);
    }
    saveChats();
    renderChatList();
    renderMessages();
    showToast(t('chat.deleted'), 'info');
  }

  async function confirmClearAll() {
    if (!state.chats.length) return;
    const ok = await openConfirm({ titleKey: 'chat.clearTitle', bodyKey: 'chat.clearBody', confirmKey: 'chat.clearConfirm' });
    if (!ok) return;
    state.chats = [];
    state.activeChatId = null;
    storage.remove(KEY.active);
    saveChats();
    renderChatList();
    renderMessages();
    showToast(t('chat.cleared'), 'info');
  }

  function logoMarkSvg() {
    return '<svg class="logo-mark" viewBox="0 0 40 40" aria-hidden="true">' +
      '<rect x="1" y="1" width="38" height="38" rx="12" fill="url(#g-logo-bg)" stroke="url(#g-logo-stroke)" stroke-width="1.2"></rect>' +
      '<path d="M11 12.5L20 29l9-16.5h-4.4L20 21.8l-4.6-9.3z" fill="url(#g-logo-fg)"></path>' +
      '<circle cx="20" cy="10.6" r="1.9" fill="#ffd9a3"></circle></svg>';
  }

  async function copyText(text) {
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch (_) { /* fall through */ }
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.top = '-1000px';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return ok;
    } catch (_) { return false; }
  }

  function attachCopyCodeHandlers(bubble) {
    $$('.copy-code', bubble).forEach((btn) => {
      btn.addEventListener('click', async () => {
        const block = btn.closest('.code-block');
        const code = block ? block.querySelector('pre code') : null;
        const ok = await copyText(code ? code.textContent : '');
        if (!ok) { showToast(t('toast.copyFailed'), 'error'); return; }
        btn.classList.add('is-copied');
        const span = btn.querySelector('span');
        if (span) span.textContent = t('chat.codeCopied');
        setTimeout(() => {
          btn.classList.remove('is-copied');
          if (span) span.textContent = t('chat.copyCode');
        }, 1400);
      });
    });
  }

  function buildMessageEl(m, chat) {
    const isUser = m.role === 'user';
    const wrap = document.createElement('div');
    wrap.className = 'msg ' + (isUser ? 'user' : 'assistant') + (m.errorKey ? ' error' : '');
    wrap.dataset.msgId = m.id;

    const avatar = document.createElement('div');
    avatar.className = 'msg-avatar';
    avatar.setAttribute('aria-hidden', 'true');
    if (isUser) {
      if (session.username) avatar.textContent = session.username.charAt(0).toUpperCase();
      else avatar.innerHTML = '<svg class="icon" aria-hidden="true"><use href="#i-user"></use></svg>';
    } else {
      avatar.innerHTML = logoMarkSvg();
    }

    const body = document.createElement('div');
    body.className = 'msg-body';

    const head = document.createElement('div');
    head.className = 'msg-head';
    const name = document.createElement('span');
    name.className = 'msg-name';
    name.textContent = isUser ? (session.username || t('chat.you')) : 'VERO';
    const time = document.createElement('span');
    time.className = 'msg-time';
    time.textContent = formatClock(m.ts);
    head.append(name, time);

    if (!m.errorKey) {
      const copyBtn = document.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className = 'msg-copy';
      copyBtn.setAttribute('aria-label', t('chat.copy'));
      copyBtn.title = t('chat.copy');
      copyBtn.innerHTML = '<svg class="icon" aria-hidden="true"><use href="#i-copy"></use></svg><span>' + escapeHtml(t('chat.copy')) + '</span>';
      copyBtn.addEventListener('click', async () => {
        const ok = await copyText(m.content || '');
        if (!ok) { showToast(t('toast.copyFailed'), 'error'); return; }
        copyBtn.classList.add('is-copied');
        const label = copyBtn.querySelector('span');
        if (label) label.textContent = t('chat.copied');
        setTimeout(() => {
          copyBtn.classList.remove('is-copied');
          if (label) label.textContent = t('chat.copy');
        }, 1400);
      });
      head.appendChild(copyBtn);
    }

    const bubble = document.createElement('div');
    bubble.className = 'bubble';

    if (m.errorKey) {
      const p = document.createElement('div');
      p.textContent = t(m.errorKey, m.errorParams);
      bubble.appendChild(p);
      if (m.retry) {
        const retryBtn = document.createElement('button');
        retryBtn.type = 'button';
        retryBtn.className = 'notice-btn';
        retryBtn.style.marginTop = '8px';
        retryBtn.innerHTML = '<svg class="icon" aria-hidden="true"><use href="#i-refresh"></use></svg>';
        const sp = document.createElement('span');
        sp.textContent = t('chat.retry');
        retryBtn.appendChild(sp);
        retryBtn.addEventListener('click', () => retryMessage(m.id));
        bubble.appendChild(retryBtn);
      }
    } else if (isUser) {
      bubble.classList.add('user-bubble');
      bubble.style.whiteSpace = 'pre-wrap';
      bubble.textContent = m.content;
    } else {
      bubble.innerHTML = renderMarkdown(m.content || '');
      attachCopyCodeHandlers(bubble);
    }

    if (!isUser && m.demo && !m.errorKey) {
      const tag = document.createElement('span');
      tag.className = 'msg-demo-tag';
      tag.innerHTML = '<svg class="icon" aria-hidden="true"><use href="#i-sparkles"></use></svg>';
      const sp = document.createElement('span');
      sp.textContent = t('chat.demoBadge');
      tag.appendChild(sp);
      body.append(head, tag, bubble);
    } else {
      body.append(head, bubble);
    }

    if (!isUser && Array.isArray(m.sources) && m.sources.length) {
      const sources = document.createElement('div');
      sources.className = 'msg-sources';
      const label = document.createElement('span');
      label.className = 'sources-label';
      label.innerHTML = '<svg class="icon" aria-hidden="true"><use href="#i-link"></use></svg>';
      const ls = document.createElement('span');
      ls.textContent = t('chat.sources');
      label.appendChild(ls);
      const list = document.createElement('div');
      list.className = 'sources-list';
      m.sources.forEach((s) => {
        if (!isHttpUrl(s.url)) return;
        const a = document.createElement('a');
        a.className = 'source-chip';
        a.href = s.url;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        a.innerHTML = '<svg class="icon" aria-hidden="true"><use href="#i-external"></use></svg>';
        const txt = document.createElement('span');
        txt.textContent = s.title || s.url;
        txt.title = s.url;
        a.appendChild(txt);
        list.appendChild(a);
      });
      sources.append(label, list);
      body.appendChild(sources);
    }

    wrap.append(avatar, body);
    return wrap;
  }

  function buildTypingEl() {
    const wrap = document.createElement('div');
    wrap.className = 'msg assistant typing';
    wrap.id = 'typingMsg';

    const avatar = document.createElement('div');
    avatar.className = 'msg-avatar';
    avatar.setAttribute('aria-hidden', 'true');
    avatar.innerHTML = logoMarkSvg();

    const body = document.createElement('div');
    body.className = 'msg-body';

    const head = document.createElement('div');
    head.className = 'msg-head';
    const name = document.createElement('span');
    name.className = 'msg-name';
    name.textContent = 'VERO';
    head.appendChild(name);

    const bubble = document.createElement('div');
    bubble.className = 'bubble';
    const dots = document.createElement('div');
    dots.className = 'typing-dots';
    dots.setAttribute('role', 'status');
    dots.setAttribute('aria-label', t('chat.thinking'));
    dots.innerHTML = '<span></span><span></span><span></span>';
    bubble.appendChild(dots);

    body.append(head, bubble);
    wrap.append(avatar, body);
    return wrap;
  }

  function removeTyping() {
    const el = document.getElementById('typingMsg');
    if (el && el.parentNode) el.parentNode.removeChild(el);
  }

  function renderMessages() {
    if (!els.messages) return;
    const chat = activeChat();
    const msgs = chat ? chat.messages : [];
    const pendingHere = !!(chat && state.pendingChatId === chat.id);
    const showWelcome = msgs.length === 0 && !pendingHere;
    els.chatWelcome.hidden = !showWelcome;
    els.messages.textContent = '';
    msgs.forEach((m) => els.messages.appendChild(buildMessageEl(m, chat)));
    if (pendingHere) els.messages.appendChild(buildTypingEl());
  }

  function scrollToBottom(smooth) {
    if (!els.chatScroll) return;
    const el = els.chatScroll;
    requestAnimationFrame(() => {
      try {
        el.scrollTo({ top: el.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
      } catch (_) { el.scrollTop = el.scrollHeight; }
    });
  }

  function updateCount(el, value, maxBytes) {
    const bytes = byteLength(value);
    el.textContent = fmtNum(bytes) + ' / ' + fmtNum(maxBytes);
    el.classList.toggle('is-over', bytes > maxBytes);
    return bytes;
  }

  function updateAllCounters() {
    if (!els.chatCount) return;
    updateCount(els.chatCount, els.chatInput.value, CHAT_MAX_BYTES);
    updateCount(els.imagePromptCount, els.imagePrompt.value, PROMPT_MAX_BYTES);
    updateCount(els.voiceTextCount, els.voiceText.value, VOICE_MAX_BYTES);
  }

  function updateComposerState() {
    if (!els.sendBtn) return;
    const value = els.chatInput.value;
    const bytes = updateCount(els.chatCount, value, CHAT_MAX_BYTES);
    const busy = !!state.pendingChatId;
    els.sendBtn.classList.toggle('is-busy', busy);
    const dc = displayConn();
    els.sendBtn.disabled = busy || !value.trim() || bytes > CHAT_MAX_BYTES || dc === 'checking';
  }

  function autoresizeChat() {
    const el = els.chatInput;
    el.style.height = 'auto';
    const next = Math.min(el.scrollHeight, 180);
    el.style.height = Math.max(28, next) + 'px';
  }

  /* ------------------------------------------------------------------------
     Chat: response parsing
     ------------------------------------------------------------------------ */

  function coerceText(v, depth) {
    const d = depth || 0;
    if (v == null || d > 6) return '';
    if (typeof v === 'string') return v;
    if (typeof v === 'number' || typeof v === 'boolean') return String(v);
    if (Array.isArray(v)) return v.map((x) => coerceText(x, d + 1)).filter((s) => s && s.trim()).join('\n').trim();
    if (typeof v === 'object') {
      const keys = ['text', 'content', 'message', 'reply', 'response', 'generated_text', 'value', 'output', 'answer'];
      for (let i = 0; i < keys.length; i++) {
        if (keys[i] in v) {
          const s = coerceText(v[keys[i]], d + 1);
          if (s && s.trim()) return s;
        }
      }
    }
    return '';
  }

  function extractReply(data) {
    if (typeof data === 'string') return data;
    if (Array.isArray(data)) {
      const s = coerceText(data);
      if (s) return s;
    }
    if (data && typeof data === 'object') {
      const direct = ['reply', 'response', 'text', 'content', 'message', 'answer', 'output', 'result', 'generated_text', 'completion'];
      for (let i = 0; i < direct.length; i++) {
        if (direct[i] in data) {
          const s = coerceText(data[direct[i]]);
          if (s && s.trim()) return s;
        }
      }
      const nested = ['data', 'choices', 'outputs', 'results'];
      for (let i = 0; i < nested.length; i++) {
        if (nested[i] in data) {
          const s = coerceText(data[nested[i]]);
          if (s && s.trim()) return s;
        }
      }
    }
    try { return JSON.stringify(data, null, 2); } catch (_) { return String(data); }
  }

  function extractSources(data) {
    const out = [];
    const seen = new Set();

    const add = (item) => {
      if (out.length >= 10) return;
      let url = '';
      let title = '';
      if (typeof item === 'string') {
        url = item;
      } else if (item && typeof item === 'object') {
        const rawUrl = item.url || item.link || item.href || item.uri ||
          (item.source && (typeof item.source === 'string' ? item.source : item.source.url));
        if (typeof rawUrl === 'string') url = rawUrl;
        const rawTitle = item.title || item.name || item.label || item.source_name;
        if (typeof rawTitle === 'string') title = rawTitle;
      }
      url = String(url || '').trim();
      if (!isHttpUrl(url) || seen.has(url)) return;
      seen.add(url);
      if (!title) {
        try { title = new URL(url).hostname.replace(/^www\./, ''); } catch (_) { title = url; }
      }
      out.push({ url: url, title: title });
    };

    const scan = (obj, depth) => {
      if (!obj || depth > 4 || typeof obj !== 'object') return;
      if (Array.isArray(obj)) { obj.forEach((x) => scan(x, depth + 1)); return; }
      ['sources', 'citations', 'references', 'web_results', 'search_results'].forEach((k) => {
        if (Array.isArray(obj[k])) obj[k].forEach(add);
      });
      if (obj.data) scan(obj.data, depth + 1);
      if (obj.result) scan(obj.result, depth + 1);
    };
    scan(data, 0);
    return out.slice(0, 10);
  }

  /* ------------------------------------------------------------------------
     Chat: sending / demo
     ------------------------------------------------------------------------ */

  const DEMO_SOURCES = [{ url: 'https://huggingface.co/', title: 'Hugging Face · VERO models' }];

  function demoReply(prompt, model, search) {
    const echo = prompt.length > 180 ? prompt.slice(0, 180).trim() + '…' : prompt;
    if (state.lang === 'es') {
      return '**Vista previa simulada** — la demo está activada, así que no se llamó a ningún modelo y esta respuesta se generó localmente.\n\n' +
        'Escribiste: "' + echo + '"\n\n' +
        'Cuando el backend Go esté conectado, tu mensaje irá a `POST /api/chat` con el modelo elegido y la opción de búsqueda, y aquí aparecerá la respuesta real.\n\n' +
        '```json\n{ "message": "…", "model": "' + model + '", "search": ' + (search ? 'true' : 'false') + ' }\n```\n\n' +
        'Esto es solo una demostración de la interfaz. Más información en [VERO en Hugging Face](https://huggingface.co/).';
    }
    return '**Simulated preview** — demo mode is on, so no model was called and this reply was generated locally.\n\n' +
      'You wrote: "' + echo + '"\n\n' +
      'When the Go backend is connected, your message goes to `POST /api/chat` with the selected model and search flag, and the real reply appears here.\n\n' +
      '```json\n{ "message": "…", "model": "' + model + '", "search": ' + (search ? 'true' : 'false') + ' }\n```\n\n' +
      'This is only a preview of the interface. Learn more at [VERO on Hugging Face](https://huggingface.co/).';
  }

  async function handleChatSubmit(e) {
    if (e) e.preventDefault();
    if (state.pendingChatId) return;
    closeModelPopover();
    const text = els.chatInput.value.trim();
    if (!text) { updateComposerState(); return; }
    if (byteLength(text) > CHAT_MAX_BYTES) { updateComposerState(); return; }

    const dc = displayConn();
    if (dc === 'signed_out') { openLoginModal(); return; }
    if (dc === 'disconnected') { showToast(t('toast.notConnected'), 'info'); return; }
    if (dc === 'checking') return;

    if (dc === 'signed_in') {
      if (!state.models.length) await probeBackend();
      if (displayConn() !== 'signed_in') return;
    }

    const model = els.modelSelect.value || '';
    if (dc === 'signed_in' && !model) {
      showToast(t('chat.modelRequired'), 'error');
      return;
    }
    const search = !!els.searchToggle.checked;

    const chat = ensureChat();
    const userMsg = { id: uid(), role: 'user', content: text, ts: Date.now() };
    chat.messages.push(userMsg);
    if (!chat.title) chat.title = deriveTitle(text);
    chat.updatedAt = Date.now();

    els.chatInput.value = '';
    autoresizeChat();
    updateComposerState();
    storage.set(KEY.active, chat.id);
    els.chatWelcome.hidden = true;
    els.messages.appendChild(buildMessageEl(userMsg, chat));
    saveChats();
    renderChatList();
    scrollToBottom(false);

    await runChatRequest(chat, text, { model: model || FALLBACK_MODELS[0].id, search: search, isDemo: dc === 'demo' });
  }

  async function runChatRequest(chat, prompt, opts) {
    state.pendingChatId = chat.id;
    updateComposerState();
    if (state.activeChatId === chat.id) {
      els.chatWelcome.hidden = true;
      removeTyping();
      els.messages.appendChild(buildTypingEl());
      scrollToBottom(false);
    }

    let assistantMsg;
    try {
      if (opts.isDemo) {
        await sleep(650);
        assistantMsg = {
          id: uid(), role: 'assistant', content: demoReply(prompt, opts.model, opts.search),
          demo: true, sources: DEMO_SOURCES.slice(), ts: Date.now()
        };
      } else {
        const res = await apiRequest('/api/chat', {
          method: 'POST',
          body: { message: prompt, model: opts.model, search: opts.search ? true : false }
        });
        if (res.kind !== 'json') throw new ApiError(502, 'invalid_response');
        const reply = extractReply(res.data);
        const sources = extractSources(res.data);
        assistantMsg = { id: uid(), role: 'assistant', content: reply, ts: Date.now() };
        if (sources.length) assistantMsg.sources = sources;
      }
    } catch (err) {
      const info = describeError(err);
      assistantMsg = {
        id: uid(), role: 'assistant', content: '', errorKey: info.key, errorParams: info.params || {},
        retry: { prompt: prompt, model: opts.model, search: !!opts.search, demo: !!opts.isDemo }, ts: Date.now()
      };
    }

    state.pendingChatId = null;
    const target = findChat(chat.id);
    if (target) {
      target.messages.push(normalizeMessage(assistantMsg));
      target.updatedAt = Date.now();
      saveChats();
      if (state.activeChatId === target.id) {
        removeTyping();
        els.messages.appendChild(buildMessageEl(target.messages[target.messages.length - 1], target));
        scrollToBottom(false);
      }
      renderChatList();
    } else if (!state.activeChatId) {
      renderMessages();
    } else {
      removeTyping();
    }
    updateComposerState();
  }

  function retryMessage(msgId) {
    if (state.pendingChatId) return;
    const chat = activeChat();
    if (!chat) return;
    const idx = chat.messages.findIndex((m) => m.id === msgId);
    if (idx < 0) return;
    const m = chat.messages[idx];
    if (!m.retry) return;
    chat.messages.splice(idx, 1);
    saveChats();
    renderMessages();
    runChatRequest(chat, m.retry.prompt, {
      model: m.retry.model || els.modelSelect.value || FALLBACK_MODELS[0].id,
      search: !!m.retry.search,
      isDemo: !!m.retry.demo
    });
  }

  /* ------------------------------------------------------------------------
     Image helpers
     ------------------------------------------------------------------------ */

  function formatBytes(n) {
    if (!n || n < 0) return '0 B';
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(n < 10240 ? 1 : 0) + ' KB';
    return (n / (1024 * 1024)).toFixed(1) + ' MB';
  }

  function dataUrlToBlob(dataUrl) {
    const m = /^data:([^;,]+)?(;base64)?,([\s\S]*)$/.exec(dataUrl);
    if (!m) throw new ApiError(502, 'invalid_response');
    const mime = m[1] || 'application/octet-stream';
    if (m[2]) {
      const bin = atob(m[3].replace(/\s+/g, ''));
      const len = bin.length;
      const bytes = new Uint8Array(len);
      for (let i = 0; i < len; i++) bytes[i] = bin.charCodeAt(i);
      return new Blob([bytes], { type: mime });
    }
    return new Blob([decodeURIComponent(m[3])], { type: mime });
  }

  function sniffImageDataUrl(s) {
    const m = /^data:(image\/[a-z0-9.+-]+);base64,/i.exec(s.trim());
    if (m) return { type: 'data', value: s.trim(), mime: m[1].toLowerCase() };
    return null;
  }

  function sniffBase64Image(s) {
    const clean = s.replace(/\s+/g, '');
    if (clean.length < 64 || !/^[A-Za-z0-9+/]+=*$/.test(clean)) return null;
    let mime = '';
    if (clean.indexOf('iVBOR') === 0) mime = 'image/png';
    else if (clean.indexOf('/9j/') === 0) mime = 'image/jpeg';
    else if (clean.indexOf('UklGR') === 0) mime = 'image/webp';
    else if (clean.indexOf('R0lGOD') === 0) mime = 'image/gif';
    if (!mime) return null;
    return { type: 'data', value: 'data:' + mime + ';base64,' + clean, mime: mime };
  }

  function extractImage(data) {
    let fallbackUrl = null;
    const stack = [data];
    const seen = new Set();
    while (stack.length) {
      const cur = stack.pop();
      if (cur == null) continue;
      if (typeof cur === 'string') {
        const s = cur.trim();
        if (!s || s.length > MAX_MEDIA_BYTES) continue;
        const du = sniffImageDataUrl(s);
        if (du) return du;
        const b64 = sniffBase64Image(s);
        if (b64) return b64;
        if (/^https?:\/\/\S+$/i.test(s) && s.length < 2048) {
          if (/\.(png|jpe?g|webp|gif)(\?|#|$)/i.test(s) || /image/i.test(s)) return { type: 'url', value: s };
          if (!fallbackUrl) fallbackUrl = s;
        }
        continue;
      }
      if (Array.isArray(cur)) {
        for (let i = cur.length - 1; i >= 0; i--) stack.push(cur[i]);
        continue;
      }
      if (typeof cur === 'object') {
        if (seen.has(cur)) continue;
        seen.add(cur);
        const keys = Object.keys(cur);
        for (let i = keys.length - 1; i >= 0; i--) stack.push(cur[keys[i]]);
      }
    }
    return fallbackUrl ? { type: 'url', value: fallbackUrl } : null;
  }

  function guessImageMimeFromUrl(url) {
    const m = /\.([a-z0-9]+)(?:[?#]|$)/i.exec(String(url));
    const ext = m ? m[1].toLowerCase() : '';
    if (ext === 'png') return 'image/png';
    if (ext === 'jpg' || ext === 'jpeg') return 'image/jpeg';
    if (ext === 'webp') return 'image/webp';
    if (ext === 'gif') return 'image/gif';
    return 'image/png';
  }

  function normalizeImageMime(mime, blobType) {
    const m = String(mime || blobType || 'image/png').toLowerCase();
    if (m.indexOf('image/') !== 0) return 'image/png';
    return m;
  }

  function extFromMime(mime) {
    const m = String(mime || '').toLowerCase();
    if (m.indexOf('jpeg') >= 0 || m.indexOf('jpg') >= 0) return 'jpg';
    if (m.indexOf('webp') >= 0) return 'webp';
    if (m.indexOf('gif') >= 0) return 'gif';
    if (m.indexOf('wav') >= 0) return 'wav';
    if (m.indexOf('mpeg') >= 0 || m.indexOf('mp3') >= 0) return 'mp3';
    if (m.indexOf('ogg') >= 0) return 'ogg';
    return m.indexOf('audio/') === 0 ? 'audio' : 'png';
  }

  function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  function buildDemoImage() {
    return new Promise((resolve, reject) => {
      try {
        const S = 512;
        const c = document.createElement('canvas');
        c.width = S;
        c.height = S;
        const x = c.getContext('2d');

        const sky = x.createLinearGradient(0, 0, 0, S);
        sky.addColorStop(0, '#0a0812');
        sky.addColorStop(0.55, '#1c0e14');
        sky.addColorStop(1, '#2a0d09');
        x.fillStyle = sky;
        x.fillRect(0, 0, S, S);

        let seed = 20261223;
        const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };

        for (let i = 0; i < 140; i++) {
          const px = rnd() * S;
          const py = rnd() * S * 0.55;
          const r = rnd() * 1.4 + 0.3;
          x.fillStyle = 'rgba(255,' + (200 + Math.floor(rnd() * 40)) + ',' + (160 + Math.floor(rnd() * 60)) + ',' + (0.15 + rnd() * 0.5).toFixed(2) + ')';
          x.beginPath();
          x.arc(px, py, r, 0, Math.PI * 2);
          x.fill();
        }

        const glow = x.createRadialGradient(256, 330, 8, 256, 330, 290);
        glow.addColorStop(0, 'rgba(255,224,170,0.95)');
        glow.addColorStop(0.14, 'rgba(255,150,66,0.8)');
        glow.addColorStop(0.42, 'rgba(255,84,44,0.28)');
        glow.addColorStop(1, 'rgba(255,60,40,0)');
        x.fillStyle = glow;
        x.fillRect(0, 0, S, S);

        const ridge = (baseY, amp, col, freq, phase) => {
          x.beginPath();
          x.moveTo(0, S);
          for (let px = 0; px <= S; px += 4) {
            const py = baseY +
              Math.sin((px / S) * Math.PI * freq + phase) * amp +
              Math.sin((px / S) * Math.PI * freq * 2.7 + phase * 2) * amp * 0.35;
            x.lineTo(px, py);
          }
          x.lineTo(S, S);
          x.closePath();
          x.fillStyle = col;
          x.fill();
        };
        ridge(340, 26, 'rgba(46,18,20,0.9)', 2.1, 0.4);
        ridge(380, 22, 'rgba(26,10,14,0.95)', 3.2, 1.7);
        ridge(424, 18, 'rgba(10,5,9,1)', 2.4, 3.1);

        for (let i = 0; i < 26; i++) {
          const px = rnd() * S;
          const py = 150 + rnd() * 290;
          const r = 1 + rnd() * 2.6;
          const eg = x.createRadialGradient(px, py, 0, px, py, r * 5);
          eg.addColorStop(0, 'rgba(255,214,150,0.95)');
          eg.addColorStop(0.35, 'rgba(255,130,60,0.55)');
          eg.addColorStop(1, 'rgba(255,90,40,0)');
          x.fillStyle = eg;
          x.beginPath();
          x.arc(px, py, r * 5, 0, Math.PI * 2);
          x.fill();
        }

        const vg = x.createLinearGradient(0, 380, 0, S);
        vg.addColorStop(0, 'rgba(4,3,7,0)');
        vg.addColorStop(1, 'rgba(4,3,7,0.9)');
        x.fillStyle = vg;
        x.fillRect(0, 380, S, S - 380);

        x.textAlign = 'center';
        x.fillStyle = 'rgba(255,244,230,0.95)';
        x.font = '700 21px -apple-system, "Segoe UI", Roboto, Arial, sans-serif';
        x.fillText('VERO · DEMO PREVIEW', 256, 460);
        x.fillStyle = 'rgba(255,255,255,0.62)';
        x.font = '500 14px -apple-system, "Segoe UI", Roboto, Arial, sans-serif';
        x.fillText(state.lang === 'es' ? 'Imagen simulada — no se llamó a ningún modelo' : 'Simulated image — no model was called', 256, 484);

        c.toBlob((blob) => { if (blob) resolve(blob); else reject(new ApiError(502, 'invalid_response')); }, 'image/png');
      } catch (err) { reject(err); }
    });
  }

  /* ------------------------------------------------------------------------
     Images: UI & requests
     ------------------------------------------------------------------------ */

  function syncImageSteps() {
    const v = clampInt(Number(els.imageSteps.value), IMAGE_STEPS.min, IMAGE_STEPS.max, IMAGE_STEPS.def);
    imgState.steps = v;
    els.imageStepsValue.textContent = String(v);
    const pct = ((v - IMAGE_STEPS.min) / (IMAGE_STEPS.max - IMAGE_STEPS.min)) * 100;
    els.imageSteps.style.setProperty('--pct', pct.toFixed(1) + '%');
  }

  function syncImageSizeButtons() {
    $$('button', els.imageSizes).forEach((b) => {
      const on = Number(b.dataset.size) === imgState.size;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
  }

  function setImageBusyUi(busy) {
    els.imageGenerateBtn.classList.toggle('is-busy', busy);
    els.imageGenerateBtn.disabled = busy;
    els.imageGenerateBtn.setAttribute('aria-busy', busy ? 'true' : 'false');
    els.imageGenerateLabel.textContent = t(busy ? 'img.generating' : 'img.generate');
  }

  function showImageRaw(data) {
    let txt;
    try { txt = JSON.stringify(data, null, 2); } catch (_) { txt = String(data); }
    if (txt.length > 20000) txt = txt.slice(0, 20000) + '\n…';
    els.imageRawCode.textContent = txt;
    els.imageRaw.hidden = false;
  }

  function hideImageRaw() {
    els.imageRaw.hidden = true;
    els.imageRawCode.textContent = '';
  }

  function renderImageMeta() {
    const item = imgState.current;
    if (!item) {
      els.imageMeta.hidden = true;
      els.imageMeta.textContent = '';
      return;
    }
    const m = item.meta || {};
    const chips = [];
    if (m.width && m.height) chips.push(t('img.metaDims', { w: m.width, h: m.height }));
    else if (m.sizePx) chips.push(m.sizePx + ' × ' + m.sizePx + ' px');
    if (m.steps) chips.push(t('img.metaSteps', { n: m.steps }));
    if (typeof m.seed === 'number') chips.push(t('img.metaSeed', { n: m.seed }));
    if (m.mime && m.mime.indexOf('image/') === 0) chips.push(m.mime.split('/')[1].replace('jpeg', 'jpg').toUpperCase());
    if (m.bytes) chips.push(formatBytes(m.bytes));
    if (m.elapsed != null) chips.push(m.elapsed + ' ms');
    if (m.seconds != null) chips.push(t('img.metaSeconds', { n: m.seconds }));
    if (m.promptUsed) {
      const raw = String(m.promptUsed);
      chips.push(t('img.metaPromptUsed', { text: raw.length > 56 ? raw.slice(0, 56).trim() + '…' : raw }));
    }
    if (item.demo) chips.push(t('img.demoChip'));
    els.imageMeta.textContent = '';
    chips.forEach((c) => {
      const s = document.createElement('span');
      s.className = 'meta-chip';
      s.textContent = c;
      els.imageMeta.appendChild(s);
    });
    els.imageMeta.hidden = chips.length === 0;
  }

  function renderImageRecent() {
    const list = els.imageRecentList;
    list.textContent = '';
    if (!imgState.recent.length) {
      els.imageRecent.hidden = true;
      return;
    }
    els.imageRecent.hidden = false;
    imgState.recent.forEach((item, idx) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'recent-thumb' + (imgState.current && imgState.current.id === item.id ? ' is-active' : '');
      b.setAttribute('aria-label', t('img.recentItem', { n: idx + 1 }));
      const im = document.createElement('img');
      im.src = item.url;
      im.alt = '';
      im.loading = 'lazy';
      b.appendChild(im);
      b.addEventListener('click', () => selectImageItem(item));
      list.appendChild(b);
    });
  }

  function selectImageItem(item) {
    imgState.current = item;
    els.imageOutput.src = item.url;
    els.imageOutput.hidden = false;
    els.imageStage.dataset.state = 'ready';
    els.imageDemoLabel.hidden = !item.demo;
    els.imageDownloadBtn.disabled = false;
    hideImageRaw();
    renderImageMeta();
    renderImageRecent();
  }

  function restoreImageStage() {
    if (imgState.current) {
      els.imageOutput.hidden = false;
      els.imageStage.dataset.state = 'ready';
      els.imageDemoLabel.hidden = !imgState.current.demo;
      els.imageDownloadBtn.disabled = false;
    } else {
      els.imageOutput.hidden = true;
      els.imageStage.dataset.state = 'idle';
      els.imageDemoLabel.hidden = true;
      els.imageDownloadBtn.disabled = true;
    }
  }

  async function handleImageSubmit(e) {
    if (e) e.preventDefault();
    if (imgState.busy) return;
    clearFormNotice(els.imageNotice);

    const prompt = els.imagePrompt.value.trim();
    if (!prompt) { showFormNotice(els.imageNotice, { key: 'img.promptRequired' }); els.imagePrompt.focus(); return; }
    if (byteLength(prompt) > PROMPT_MAX_BYTES) { showFormNotice(els.imageNotice, { key: 'img.tooLong' }); return; }

    const steps = clampInt(Number(els.imageSteps.value), IMAGE_STEPS.min, IMAGE_STEPS.max, IMAGE_STEPS.def);
    const size = IMAGE_SIZES.indexOf(imgState.size) >= 0 ? imgState.size : IMAGE_SIZE_DEF;
    let seedRaw = String(els.imageSeed.value).trim();
    if (seedRaw === '') seedRaw = '0';
    const seedNum = Number(seedRaw);
    if (!Number.isInteger(seedNum) || seedNum < -32768 || seedNum > 32767) {
      showFormNotice(els.imageNotice, { key: 'img.seedInvalid' });
      els.imageSeed.focus();
      return;
    }

    const dc = displayConn();
    if (dc === 'signed_out') { openLoginModal(); return; }
    if (dc === 'disconnected') { showToast(t('toast.notConnected'), 'info'); return; }
    if (dc === 'checking') return;

    await runImageRequest({ prompt: prompt, steps: steps, size: size, seed: seedNum, isDemo: dc === 'demo' });
  }

  async function runImageRequest(params) {
    imgState.busy = true;
    setImageBusyUi(true);
    hideImageRaw();
    els.imageDemoLabel.hidden = true;
    els.imageOutput.hidden = true;
    els.imageStage.dataset.state = 'loading';
    const t0 = performance.now();

    try {
      let result;
      let jsonMeta = {};
      if (params.isDemo) {
        await sleep(900);
        const blob = await buildDemoImage();
        result = { blob: blob, mime: 'image/png', demo: true };
      } else {
        const res = await apiRequest('/api/image', {
          method: 'POST',
          body: { prompt: params.prompt, steps: params.steps, size: params.size, seed: params.seed }
        });
        if (res.kind === 'image') {
          result = { blob: res.blob, mime: normalizeImageMime(res.mime, res.blob.type) };
        } else if (res.kind === 'json') {
          const raw = res.data && typeof res.data === 'object' ? res.data : {};
          if (typeof raw.width === 'number' && typeof raw.height === 'number') { jsonMeta.width = raw.width; jsonMeta.height = raw.height; }
          if (typeof raw.seconds === 'number') jsonMeta.seconds = raw.seconds;
          if (typeof raw.steps === 'number') jsonMeta.steps = raw.steps;
          if (typeof raw.prompt_used === 'string' && raw.prompt_used.trim()) jsonMeta.promptUsed = raw.prompt_used.trim();
          const found = extractImage(res.data);
          if (!found) {
            showImageRaw(res.data);
            showFormNotice(els.imageNotice, { key: 'img.returnedNoImage', tone: 'info' });
            restoreImageStage();
            return;
          }
          if (found.type === 'data') {
            const blob = dataUrlToBlob(found.value);
            result = { blob: blob, mime: normalizeImageMime(found.mime || blob.type, blob.type) };
          } else {
            result = { remoteUrl: found.value, mime: guessImageMimeFromUrl(found.value) };
          }
        } else {
          throw new ApiError(502, 'invalid_response');
        }
      }
      const elapsed = Math.round(performance.now() - t0);
      await showImageResult(result, {
        sizePx: params.size, steps: jsonMeta.steps || params.steps, seed: params.seed, elapsed: elapsed,
        width: jsonMeta.width, height: jsonMeta.height, seconds: jsonMeta.seconds, promptUsed: jsonMeta.promptUsed
      });
    } catch (err) {
      const info = describeError(err);
      showFormNotice(els.imageNotice, { key: info.key, params: info.params });
      restoreImageStage();
    } finally {
      imgState.busy = false;
      setImageBusyUi(false);
    }
  }

  async function showImageResult(result, metaBase) {
    let item;
    if (result.blob) {
      item = {
        id: uid(), url: URL.createObjectURL(result.blob), blob: result.blob,
        mime: result.mime, demo: !!result.demo, stamp: Date.now()
      };
    } else if (result.remoteUrl) {
      item = {
        id: uid(), url: result.remoteUrl, blob: null, remote: true,
        mime: result.mime, demo: false, stamp: Date.now()
      };
    } else {
      throw new ApiError(502, 'invalid_response');
    }
    item.meta = {
      sizePx: metaBase.sizePx, steps: metaBase.steps, seed: metaBase.seed,
      width: metaBase.width, height: metaBase.height, seconds: metaBase.seconds,
      promptUsed: metaBase.promptUsed,
      mime: item.mime, bytes: item.blob ? item.blob.size : 0, elapsed: metaBase.elapsed, demo: item.demo
    };

    try {
      await new Promise((resolve, reject) => {
        const probe = new Image();
        probe.onload = () => resolve();
        probe.onerror = () => reject(new ApiError(502, 'invalid_image'));
        probe.src = item.url;
      });
    } catch (err) {
      if (item.blob && item.url.indexOf('blob:') === 0) URL.revokeObjectURL(item.url);
      showFormNotice(els.imageNotice, { key: 'img.loadFailed' });
      throw new ApiError(502, 'invalid_image');
    }

    imgState.recent.unshift(item);
    while (imgState.recent.length > 6) {
      const dropped = imgState.recent.pop();
      if (dropped && dropped !== imgState.current && dropped.url && dropped.url.indexOf('blob:') === 0) {
        try { URL.revokeObjectURL(dropped.url); } catch (_) { /* ignore */ }
      }
    }
    imgState.current = item;
    els.imageOutput.src = item.url;
    els.imageOutput.hidden = false;
    els.imageStage.dataset.state = 'ready';
    els.imageDemoLabel.hidden = !item.demo;
    els.imageDownloadBtn.disabled = false;
    els.imageRaw.hidden = true;
    clearFormNotice(els.imageNotice);
    renderImageMeta();
    renderImageRecent();
  }

  async function handleImageDownload() {
    const item = imgState.current;
    if (!item) return;
    const name = 'vero-image-' + (item.stamp || Date.now()) + '.' + extFromMime(item.mime);
    if (item.blob) {
      downloadBlob(item.blob, name);
      showToast(t('toast.downloadStarted'), 'success');
      return;
    }
    try {
      const r = await fetch(item.url, { mode: 'cors', credentials: 'omit' });
      if (!r.ok) throw new Error('http');
      downloadBlob(await r.blob(), name);
      showToast(t('toast.downloadStarted'), 'success');
    } catch (_) {
      window.open(item.url, '_blank', 'noopener');
    }
  }

  /* ------------------------------------------------------------------------
     Voice helpers
     ------------------------------------------------------------------------ */

  function sniffAudioDataUrl(s) {
    const m = /^data:(audio\/[a-z0-9.+-]+);base64,/i.exec(s.trim());
    if (m) return { type: 'data', value: s.trim(), mime: m[1].toLowerCase() };
    return null;
  }

  function sniffBase64Audio(s) {
    const clean = s.replace(/\s+/g, '');
    if (clean.length < 64 || !/^[A-Za-z0-9+/]+=*$/.test(clean)) return null;
    let mime = '';
    if (clean.indexOf('UklGR') === 0) mime = 'audio/wav';
    else if (clean.indexOf('SUQz') === 0) mime = 'audio/mpeg';
    else if (clean.indexOf('T2dnUw') === 0) mime = 'audio/ogg';
    if (!mime) return null;
    return { type: 'data', value: 'data:' + mime + ';base64,' + clean, mime: mime };
  }

  function extractAudio(data) {
    let fallbackUrl = null;
    const stack = [data];
    const seen = new Set();
    while (stack.length) {
      const cur = stack.pop();
      if (cur == null) continue;
      if (typeof cur === 'string') {
        const s = cur.trim();
        if (!s || s.length > MAX_MEDIA_BYTES) continue;
        const du = sniffAudioDataUrl(s);
        if (du) return du;
        const b64 = sniffBase64Audio(s);
        if (b64) return b64;
        if (/^https?:\/\/\S+$/i.test(s) && s.length < 2048) {
          if (/\.(wav|mp3|ogg)(\?|#|$)/i.test(s) || /audio/i.test(s) || /say|voice|speech/i.test(s)) return { type: 'url', value: s };
          if (!fallbackUrl) fallbackUrl = s;
        }
        continue;
      }
      if (Array.isArray(cur)) {
        for (let i = cur.length - 1; i >= 0; i--) stack.push(cur[i]);
        continue;
      }
      if (typeof cur === 'object') {
        if (seen.has(cur)) continue;
        seen.add(cur);
        const keys = Object.keys(cur);
        for (let i = keys.length - 1; i >= 0; i--) stack.push(cur[keys[i]]);
      }
    }
    return fallbackUrl ? { type: 'url', value: fallbackUrl } : null;
  }

  function guessAudioMimeFromUrl(url) {
    const m = /\.([a-z0-9]+)(?:[?#]|$)/i.exec(String(url));
    const ext = m ? m[1].toLowerCase() : '';
    if (ext === 'wav') return 'audio/wav';
    if (ext === 'mp3') return 'audio/mpeg';
    if (ext === 'ogg' || ext === 'oga') return 'audio/ogg';
    return '';
  }

  function normalizeAudioMime(mime, blobType) {
    const m = String(mime || blobType || 'audio/wav').toLowerCase();
    if (m.indexOf('audio/') !== 0) return 'audio/wav';
    return m;
  }

  function buildWaveform() {
    if (!els.waveform) return;
    els.waveform.textContent = '';
    const N = 36;
    for (let i = 0; i < N; i++) {
      const b = document.createElement('span');
      b.className = 'bar';
      const h = 22 + Math.round(58 * Math.abs(Math.sin(i * 0.73 + 0.4) * Math.cos(i * 0.29 + 0.2)));
      b.style.height = h + '%';
      b.style.animationDelay = ((i % 9) * 0.06).toFixed(2) + 's';
      b.style.animationDuration = (0.7 + (i % 5) * 0.11).toFixed(2) + 's';
      els.waveform.appendChild(b);
    }
  }

  function buildDemoWav() {
    const sampleRate = 22050;
    const dur = 0.9;
    const n = Math.floor(sampleRate * dur);
    const buf = new ArrayBuffer(44 + n * 2);
    const dv = new DataView(buf);
    const writeStr = (off, s) => { for (let i = 0; i < s.length; i++) dv.setUint8(off + i, s.charCodeAt(i)); };
    writeStr(0, 'RIFF');
    dv.setUint32(4, 36 + n * 2, true);
    writeStr(8, 'WAVE');
    writeStr(12, 'fmt ');
    dv.setUint32(16, 16, true);
    dv.setUint16(20, 1, true);
    dv.setUint16(22, 1, true);
    dv.setUint32(24, sampleRate, true);
    dv.setUint32(28, sampleRate * 2, true);
    dv.setUint16(32, 2, true);
    dv.setUint16(34, 16, true);
    writeStr(36, 'data');
    dv.setUint32(40, n * 2, true);
    for (let i = 0; i < n; i++) {
      const t = i / sampleRate;
      const env = Math.min(1, t / 0.05) * Math.max(0, 1 - t / dur);
      const f = 330 + 220 * (t / dur);
      const s = Math.sin(2 * Math.PI * f * t) * 0.28 * env;
      dv.setInt16(44 + i * 2, Math.max(-1, Math.min(1, s)) * 32767, true);
    }
    return new Blob([buf], { type: 'audio/wav' });
  }

  function setVoiceBusyUi(busy) {
    els.voiceGenerateBtn.classList.toggle('is-busy', busy);
    els.voiceGenerateBtn.disabled = busy;
    els.voiceGenerateBtn.setAttribute('aria-busy', busy ? 'true' : 'false');
    els.voiceGenerateLabel.textContent = t(busy ? 'voice.generating' : 'voice.speak');
    if (els.voiceProgress) {
      if (busy) {
        voiceState.startedAt = performance.now();
        els.voiceProgress.hidden = false;
        els.voiceProgress.textContent = t('voice.progress', { s: '0.0' });
        clearInterval(voiceState.timer);
        voiceState.timer = setInterval(() => {
          const s = ((performance.now() - voiceState.startedAt) / 1000).toFixed(1);
          if (els.voiceProgress) els.voiceProgress.textContent = t('voice.progress', { s: s });
        }, 100);
      } else {
        clearInterval(voiceState.timer);
        voiceState.timer = null;
        els.voiceProgress.hidden = true;
        els.voiceProgress.textContent = '';
      }
    }
  }

  function showVoiceRaw(data) {
    let txt;
    try { txt = JSON.stringify(data, null, 2); } catch (_) { txt = String(data); }
    if (txt.length > 20000) txt = txt.slice(0, 20000) + '\n…';
    els.voiceRawCode.textContent = txt;
    els.voiceRaw.hidden = false;
  }

  function hideVoiceRaw() {
    els.voiceRaw.hidden = true;
    els.voiceRawCode.textContent = '';
  }

  function audioFormatLabel(mime) {
    const m = String(mime || '').toLowerCase();
    if (m.indexOf('wav') >= 0) return 'WAV';
    if (m.indexOf('mpeg') >= 0 || m.indexOf('mp3') >= 0) return 'MP3';
    if (m.indexOf('ogg') >= 0) return 'OGG';
    return m.indexOf('audio/') === 0 ? m.split('/')[1].toUpperCase() : 'AUDIO';
  }

  function renderVoiceMeta() {
    const cur = voiceState.current;
    if (!cur) {
      els.voiceMeta.hidden = true;
      els.voiceMeta.textContent = '';
      return;
    }
    const m = cur.meta || {};
    const chips = [];
    if (m.mime) chips.push(audioFormatLabel(m.mime));
    if (m.bytes) chips.push(formatBytes(m.bytes));
    if (m.seconds != null) chips.push(t('voice.metaSeconds', { n: m.seconds }));
    if (m.sampleRate) chips.push(t('voice.metaRate', { n: fmtNum(m.sampleRate) }));
    if (m.serverMs != null) chips.push(t('voice.metaServer', { n: fmtNum(m.serverMs) }));
    if (m.language) chips.push(t('voice.metaLang', { lang: m.language }));
    if (m.elapsed != null) chips.push(m.elapsed + ' ms');
    if (m.reply) {
      const raw = String(m.reply).trim();
      if (raw) chips.push(t('voice.metaTranscript', { text: raw.length > 80 ? raw.slice(0, 80).trim() + '…' : raw }));
    }
    if (cur.demo) chips.push(t('voice.demoChip'));
    els.voiceMeta.textContent = '';
    chips.forEach((c) => {
      const s = document.createElement('span');
      s.className = 'meta-chip';
      s.textContent = c;
      els.voiceMeta.appendChild(s);
    });
    els.voiceMeta.hidden = chips.length === 0;
  }

  function restoreVoiceStage() {
    if (voiceState.current) {
      els.voiceAudio.hidden = false;
      els.voiceStage.dataset.state = 'ready';
      els.voiceDemoLabel.hidden = !voiceState.current.demo;
      els.voiceDownloadBtn.disabled = false;
    } else {
      els.voiceAudio.hidden = true;
      els.voiceStage.dataset.state = 'idle';
      els.voiceDemoLabel.hidden = true;
      els.voiceDownloadBtn.disabled = true;
    }
  }

  async function handleVoiceSubmit(e) {
    if (e) e.preventDefault();
    if (voiceState.busy) return;
    clearFormNotice(els.voiceNotice);

    const text = els.voiceText.value.trim();
    if (!text) { showFormNotice(els.voiceNotice, { key: 'voice.textRequired' }); els.voiceText.focus(); return; }
    if (byteLength(text) > VOICE_MAX_BYTES) { showFormNotice(els.voiceNotice, { key: 'voice.tooLong' }); return; }

    const language = voiceState.language || (state.lang === 'es' ? 'es' : 'en');
    const dc = displayConn();
    if (dc === 'signed_out') { openLoginModal(); return; }
    if (dc === 'disconnected') { showToast(t('toast.notConnected'), 'info'); return; }
    if (dc === 'checking') return;

    await runVoiceRequest({ text: text, language: language, isDemo: dc === 'demo' });
  }

  async function runVoiceRequest(params) {
    voiceState.busy = true;
    setVoiceBusyUi(true);
    hideVoiceRaw();
    els.voiceDemoLabel.hidden = true;
    try { els.voiceAudio.pause(); } catch (_) { /* ignore */ }
    els.voiceStage.dataset.state = 'loading';
    els.voiceStage.dataset.playing = 'false';
    const t0 = performance.now();

    try {
      let result;
      let jsonMeta = {};
      if (params.isDemo) {
        await sleep(800);
        const blob = buildDemoWav();
        result = { blob: blob, mime: 'audio/wav', demo: true };
      } else {
        const res = await apiRequest('/api/say', {
          method: 'POST',
          body: { text: params.text, language: params.language }
        });
        if (res.kind === 'audio') {
          result = { blob: res.blob, mime: normalizeAudioMime(res.mime, res.blob.type) };
        } else if (res.kind === 'json') {
          const raw = res.data && typeof res.data === 'object' ? res.data : {};
          if (typeof raw.seconds === 'number') jsonMeta.seconds = raw.seconds;
          if (typeof raw.sample_rate === 'number') jsonMeta.sampleRate = raw.sample_rate;
          if (typeof raw.ms === 'number') jsonMeta.serverMs = raw.ms;
          if (typeof raw.reply === 'string') jsonMeta.reply = raw.reply;
          const found = extractAudio(res.data);
          if (!found) {
            showVoiceRaw(res.data);
            showFormNotice(els.voiceNotice, { key: 'voice.returnedNoAudio', tone: 'info' });
            restoreVoiceStage();
            return;
          }
          if (found.type === 'data') {
            const blob = dataUrlToBlob(found.value);
            result = { blob: blob, mime: normalizeAudioMime(found.mime || blob.type, blob.type) };
          } else {
            result = { remoteUrl: found.value, mime: guessAudioMimeFromUrl(found.value) };
          }
        } else {
          throw new ApiError(502, 'invalid_response');
        }
      }
      const elapsed = Math.round(performance.now() - t0);
      showVoiceResult(result, {
        language: params.language, elapsed: elapsed,
        seconds: jsonMeta.seconds, sampleRate: jsonMeta.sampleRate, serverMs: jsonMeta.serverMs, reply: jsonMeta.reply
      });
    } catch (err) {
      const info = describeError(err);
      showFormNotice(els.voiceNotice, { key: info.key, params: info.params });
      restoreVoiceStage();
    } finally {
      voiceState.busy = false;
      setVoiceBusyUi(false);
    }
  }

  function showVoiceResult(result, metaBase) {
    if (voiceState.current && voiceState.current.url && voiceState.current.url.indexOf('blob:') === 0) {
      try { URL.revokeObjectURL(voiceState.current.url); } catch (_) { /* ignore */ }
    }
    let item;
    if (result.blob) {
      item = { url: URL.createObjectURL(result.blob), blob: result.blob, mime: result.mime, demo: !!result.demo, stamp: Date.now() };
    } else if (result.remoteUrl) {
      item = { url: result.remoteUrl, blob: null, remote: true, mime: result.mime || guessAudioMimeFromUrl(result.remoteUrl), demo: false, stamp: Date.now() };
    } else {
      throw new ApiError(502, 'invalid_response');
    }
    item.meta = {
      mime: item.mime, bytes: item.blob ? item.blob.size : 0,
      language: metaBase.language, elapsed: metaBase.elapsed,
      seconds: metaBase.seconds, sampleRate: metaBase.sampleRate, serverMs: metaBase.serverMs, reply: metaBase.reply
    };
    voiceState.current = item;
    els.voiceAudio.src = item.url;
    els.voiceAudio.hidden = false;
    try { els.voiceAudio.load(); } catch (_) { /* ignore */ }
    els.voiceStage.dataset.state = 'ready';
    els.voiceStage.dataset.playing = 'false';
    els.voiceDemoLabel.hidden = !item.demo;
    els.voiceDownloadBtn.disabled = false;
    els.voiceRaw.hidden = true;
    clearFormNotice(els.voiceNotice);
    renderVoiceMeta();
  }

  async function handleVoiceDownload() {
    const cur = voiceState.current;
    if (!cur) return;
    const name = 'vero-voice-' + (cur.stamp || Date.now()) + '.' + extFromMime(cur.mime);
    if (cur.blob) {
      downloadBlob(cur.blob, name);
      showToast(t('toast.downloadStarted'), 'success');
      return;
    }
    try {
      const r = await fetch(cur.url, { mode: 'cors', credentials: 'omit' });
      if (!r.ok) throw new Error('http');
      downloadBlob(await r.blob(), name);
      showToast(t('toast.downloadStarted'), 'success');
    } catch (_) {
      window.open(cur.url, '_blank', 'noopener');
    }
  }

  /* ------------------------------------------------------------------------
     Login & account modals
     ------------------------------------------------------------------------ */

  function showLoginError(msg) {
    els.loginError.textContent = msg;
    els.loginError.hidden = false;
  }

  function hideLoginError() {
    if (!els.loginError) return;
    els.loginError.hidden = true;
    els.loginError.textContent = '';
  }

  function syncPwToggle() {
    if (!els.loginTogglePw || !els.loginPassword) return;
    const show = els.loginPassword.type === 'text';
    els.loginTogglePw.setAttribute('aria-pressed', show ? 'true' : 'false');
    els.loginTogglePw.setAttribute('aria-label', t(show ? 'login.hide' : 'login.show'));
    els.loginTogglePw.innerHTML = '<svg class="icon" aria-hidden="true"><use href="#' + (show ? 'i-eye-off' : 'i-eye') + '"></use></svg>';
  }

  function setLoginBusyUi(busy) {
    els.loginSubmit.classList.toggle('is-busy', busy);
    els.loginSubmit.disabled = busy;
    els.loginSubmitLabel.textContent = t(busy ? 'login.submitting' : 'login.submit');
    els.loginSubmit.setAttribute('aria-busy', busy ? 'true' : 'false');
  }

  function syncBusyLabels() {
    if (els.imageGenerateLabel) els.imageGenerateLabel.textContent = t(imgState.busy ? 'img.generating' : 'img.generate');
    if (els.voiceGenerateLabel) els.voiceGenerateLabel.textContent = t(voiceState.busy ? 'voice.generating' : 'voice.speak');
    if (els.loginSubmitLabel) els.loginSubmitLabel.textContent = t(loginBusy ? 'login.submitting' : 'login.submit');
    if (els.confirmCancel) els.confirmCancel.textContent = t('common.cancel');
  }

  function openLoginModal() {
    if (els.loginModal.open) return;
    hideLoginError();
    if (!els.loginUsername.value && session.username) els.loginUsername.value = session.username;
    els.loginModal.showModal();
    requestAnimationFrame(() => {
      try { (els.loginUsername.value ? els.loginPassword : els.loginUsername).focus(); } catch (_) { /* ignore */ }
    });
  }

  function loginErrorText(err) {
    if (err instanceof ApiError) {
      if (err.status === 401) return t('login.errInvalid');
      if (err.status === 429) return t('login.errRate', { s: err.retryAfter || 60 });
      if (err.status === 503) return t('login.errBusy');
      if (err.status === 0) return t('login.errUnavailable');
      if (err.status === 413) return t('err.tooLarge');
    }
    return t('login.errGeneric');
  }

  async function handleLoginSubmit(e) {
    if (e) e.preventDefault();
    if (loginBusy) return;
    const username = els.loginUsername.value.trim();
    const password = els.loginPassword.value;
    if (!username || !password) { showLoginError(t('login.errRequired')); return; }

    hideLoginError();
    loginBusy = true;
    setLoginBusyUi(true);
    try {
      const res = await apiRequest('/api/login', {
        method: 'POST',
        body: { username: username, password: password },
        auth: false,
        timeoutMs: 30000
      });
      const data = res.kind === 'json' ? res.data : null;
      const token = data && typeof data.access_token === 'string' ? data.access_token : '';
      if (!token) throw new ApiError(502, 'invalid_response');
      const expiresInNum = data && Number(data.expires_in);
      const expiresIn = Number.isFinite(expiresInNum) && expiresInNum > 0 ? expiresInNum : 86400;
      session.token = token;
      session.username = username;
      session.expiresAt = Date.now() + expiresIn * 1000;
      saveSession();
      els.loginPassword.value = '';
      if (els.loginModal.open) els.loginModal.close();
      showToast(t('login.success', { name: username }), 'success');
      await probeBackend();
      if (displayConn() === 'signed_in') {
        requestAnimationFrame(() => { try { els.chatInput.focus(); } catch (_) { /* ignore */ } });
      }
    } catch (err) {
      els.loginPassword.value = '';
      showLoginError(loginErrorText(err));
      try { els.loginPassword.focus(); } catch (_) { /* ignore */ }
    } finally {
      loginBusy = false;
      setLoginBusyUi(false);
    }
  }

  function openAccountModal() {
    renderAccountModal();
    if (!els.accountModal.open) els.accountModal.showModal();
  }

  function probeOutcomeText(outcome, status) {
    switch (outcome) {
      case 'ok':
        return t('connection.reachOk');
      case 'unauthorized':
        return t('connection.reachAuth');
      case 'static_host':
        return t('connection.reachStatic');
      case 'not_found':
        return t('connection.reachNotFound', { s: status || 404 });
      case 'network':
      case 'probe_timeout':
        return t('connection.reachNetwork');
      case 'rate_limited':
      case 'upstream_unavailable':
      case 'upstream_timeout':
      case 'busy':
      case 'error':
        return t('connection.reachError', { s: status || '—' });
      default:
        return t('connection.reachChecking');
    }
  }

  function probeTone(outcome) {
    if (outcome === 'ok' || outcome === 'unauthorized') return 'ok';
    if (outcome === 'static_host' || outcome === 'not_found' || outcome === 'network' || outcome === 'probe_timeout') return 'bad';
    if (outcome === 'rate_limited' || outcome === 'upstream_unavailable' || outcome === 'upstream_timeout' || outcome === 'busy' || outcome === 'error') return 'warn';
    return 'neutral';
  }

  function upstreamText(outcome) {
    switch (outcome) {
      case 'ok':
      case 'unauthorized':
        return t('connection.upOk');
      case 'upstream_unavailable':
        return t('connection.upUnavailable');
      case 'upstream_timeout':
        return t('connection.upTimeout');
      case 'busy':
        return t('connection.upBusy');
      case 'rate_limited':
        return t('connection.upRate');
      case 'static_host':
      case 'not_found':
      case 'network':
      case 'probe_timeout':
        return t('connection.upStatic');
      default:
        return t('connection.upUnknown');
    }
  }

  function upstreamTone(outcome) {
    if (outcome === 'ok' || outcome === 'unauthorized') return 'ok';
    if (outcome === 'upstream_unavailable' || outcome === 'upstream_timeout') return 'warn';
    if (outcome === 'busy' || outcome === 'rate_limited') return 'warn';
    if (outcome === 'static_host' || outcome === 'not_found' || outcome === 'network' || outcome === 'probe_timeout') return 'bad';
    return 'neutral';
  }

  function renderAccountModal() {
    const body = els.accountBody;
    if (!body) return;
    body.textContent = '';
    const dc = displayConn();
    const probe = state.probe || {};
    const outcome = probing ? 'checking' : (probe.outcome || '');
    const status = probe.status || 0;

    const el = (tag, cls, text) => {
      const n = document.createElement(tag);
      if (cls) n.className = cls;
      if (text != null) n.textContent = text;
      return n;
    };
    const icon = (name) => {
      const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      s.setAttribute('class', 'icon');
      s.setAttribute('aria-hidden', 'true');
      const u = document.createElementNS('http://www.w3.org/2000/svg', 'use');
      u.setAttribute('href', '#' + name);
      s.appendChild(u);
      return s;
    };

    /* ---- Identity row ---- */
    const id = el('div', 'account-identity');
    const avatarText = dc === 'signed_in' ? (session.username || 'V').charAt(0).toUpperCase()
      : dc === 'signed_out' ? '?' : dc === 'demo' ? 'D' : dc === 'disconnected' ? 'V' : 'V';
    id.append(el('span', 'avatar', avatarText));
    const txt = el('div', 'account-identity-text');
    const nameText = dc === 'signed_in' ? (session.username || 'VERO')
      : dc === 'signed_out' ? t('account.guest') : dc === 'demo' ? t('account.demoName')
      : dc === 'disconnected' ? t('account.offline') : 'VERO';
    txt.append(el('strong', '', nameText), el('small', '', t(connDisplayKey())));
    id.append(txt);
    const stateChip = el('span', 'conn-state-chip', t(connDisplayKey()));
    stateChip.dataset.state = dc;
    id.append(stateChip);
    body.appendChild(id);

    /* ---- Status grid ---- */
    const statusHead = el('div', 'conn-section-head');
    statusHead.append(icon('i-activity'), el('span', '', t('connection.statusTitle')));
    body.appendChild(statusHead);

    const grid = el('div', 'conn-grid');
    grid.id = 'connStatusGrid';

    const addRow = (rowId, iconName, label, value, tone) => {
      const row = el('div', 'conn-row');
      row.id = rowId;
      row.dataset.tone = tone || 'neutral';
      row.append(icon(iconName));
      const tWrap = el('span', 'conn-row-text');
      tWrap.append(el('span', 'conn-row-label', label), el('strong', 'conn-row-value', value));
      row.appendChild(tWrap);
      const dot = el('span', 'conn-dot');
      dot.setAttribute('aria-hidden', 'true');
      row.appendChild(dot);
      grid.appendChild(row);
      return row;
    };

    addRow('connGoBackend', 'i-server', t('connection.goBackend'), probeOutcomeText(outcome, status), probeTone(outcome));

    const sessionText = dc === 'signed_in'
      ? t('connection.sessionSignedIn', { name: session.username || 'VERO', time: formatExpiry(session.expiresAt) })
      : t('connection.sessionSignedOut');
    addRow('connSession', 'i-user', t('connection.session'), sessionText, dc === 'signed_in' ? 'ok' : 'neutral');

    let modelsText = t('connection.modelsNone');
    let modelsTone = 'neutral';
    if (dc === 'signed_in') {
      if (probe.total > 0) {
        modelsText = t('connection.modelsValue', { n: probe.total, chat: probe.chat });
        modelsTone = 'ok';
      }
    } else if (dc === 'demo') {
      modelsText = t('connection.modelsValue', { n: FALLBACK_MODELS.length, chat: FALLBACK_MODELS.length });
      modelsTone = 'ok';
    } else if (dc === 'disconnected') {
      modelsText = t('connection.modelsStatic');
    }
    addRow('connModels', 'i-sparkles', t('connection.models'), modelsText, modelsTone);

    addRow('connUpstream', 'i-cloud', t('connection.upstream'), upstreamText(outcome), upstreamTone(outcome));

    const latencyText = probe.at
      ? t('connection.ms', { n: fmtNum(probe.ms) }) + ' · HTTP ' + (status || '—') + ' · ' + formatClock(probe.at)
      : t('connection.latencyNone');
    addRow('connLatency', 'i-activity', t('connection.latency'), latencyText, probe.at ? (probeTone(outcome) === 'ok' ? 'ok' : probeTone(outcome)) : 'neutral');

    const lastApi = state.lastApi;
    const lastApiText = lastApi
      ? lastApi.method + ' ' + lastApi.path + ' · ' + t('connection.ms', { n: fmtNum(lastApi.ms) }) + ' · HTTP ' + (lastApi.status || '—')
      : t('connection.lastCallNone');
    addRow('connLastCall', 'i-clock', t('connection.lastCall'), lastApiText, lastApi ? (lastApi.status >= 200 && lastApi.status < 300 ? 'ok' : 'warn') : 'neutral');

    body.appendChild(grid);
    body.appendChild(el('p', 'conn-url-note', t('connection.upUrlNote')));

    /* ---- Guidance ---- */
    const guide = (titleKey, bodyKey, tone) => {
      const card = el('div', 'conn-guide');
      card.id = 'connGuidance';
      card.dataset.tone = tone || 'info';
      const ic = el('span', 'conn-guide-icon');
      ic.append(icon(tone === 'ok' ? 'i-check' : tone === 'warn' ? 'i-cloud' : 'i-info'));
      const gtxt = el('div', 'conn-guide-text');
      gtxt.append(el('strong', '', t(titleKey)), el('p', '', t(bodyKey)));
      card.append(ic, gtxt);
      return card;
    };

    if (dc === 'checking' || probing) {
      /* no guidance while a probe is in flight */
    } else if (dc === 'disconnected') {
      body.appendChild(guide('connection.guideStaticTitle', 'connection.guideStaticBody', 'bad'));
    } else if (outcome === 'upstream_unavailable' || outcome === 'upstream_timeout' || outcome === 'busy') {
      body.appendChild(guide('connection.guideSleepTitle', 'connection.guideSleepBody', 'warn'));
    } else if (dc === 'signed_out') {
      body.appendChild(guide('connection.guideAuthTitle', 'connection.guideAuthBody', 'info'));
    } else if (dc === 'demo') {
      body.appendChild(guide('connection.guideDemoTitle', 'connection.guideDemoBody', 'info'));
    } else if (dc === 'signed_in' && outcome === 'ok') {
      body.appendChild(guide('connection.guideOkTitle', 'connection.guideOkBody', 'ok'));
    }

    /* ---- Session privacy note ---- */
    if (dc === 'signed_in') {
      const row = el('div', 'account-row');
      row.append(icon('i-lock'), el('span', '', t('account.sessionNote')));
      body.appendChild(row);
    } else if (dc === 'signed_out') {
      const row = el('div', 'account-row');
      row.append(icon('i-lock'), el('span', '', t('account.signedOutHint')));
      body.appendChild(row);
    }

    /* ---- Catalog list ---- */
    if (dc === 'signed_in' && state.models.length) {
      const cat = el('div', 'conn-catalog');
      cat.id = 'connCatalog';
      const head = el('div', 'conn-section-head');
      head.append(icon('i-list'), el('span', '', t('connection.catalogTitle')));
      cat.appendChild(head);
      const list = el('div', 'conn-catalog-list');
      state.models.forEach((m) => {
        const meta = modelMetaFor(m);
        const item = el('span', 'catalog-item');
        item.dataset.modelId = m.id;
        item.dataset.kind = meta.kind || 'chat';
        if (meta.badge) {
          const badge = el('span', 'model-badge', badgeLabel(meta.badge));
          badge.dataset.badge = meta.badge;
          item.appendChild(badge);
        }
        item.appendChild(el('span', 'catalog-name', meta.label || m.name));
        if (meta.size) item.appendChild(el('em', 'catalog-size', meta.size));
        list.appendChild(item);
      });
      cat.appendChild(list);
      if (state.models.length > state.chatModels.length) {
        cat.appendChild(el('p', 'conn-url-note', t('connection.filteredNote', { n: state.chatModels.length })));
      }
      body.appendChild(cat);
    }

    /* ---- Demo toggle when disconnected ---- */
    if (dc === 'disconnected' || dc === 'demo') {
      const toggle = el('label', 'toggle-row');
      const ttext = el('span', 'toggle-row-text');
      ttext.append(el('strong', '', t('account.demoToggle')), el('small', '', t('account.demoHint')));
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.id = 'connDemoToggle';
      cb.checked = !!state.demo;
      cb.setAttribute('role', 'switch');
      cb.addEventListener('change', () => setDemo(cb.checked));
      const track = el('span', 'switch-track');
      track.appendChild(el('span', 'switch-thumb'));
      toggle.append(ttext, cb, track);
      body.appendChild(toggle);
    }

    /* ---- Actions ---- */
    const actions = el('div', 'account-actions conn-actions');
    const recheck = el('button', 'ghost-btn conn-recheck');
    recheck.type = 'button';
    recheck.id = 'recheckBtn';
    recheck.disabled = !!probing;
    recheck.setAttribute('aria-busy', probing ? 'true' : 'false');
    recheck.append(icon('i-refresh'), el('span', '', t(probing ? 'connection.rechecking' : 'connection.recheck')));
    recheck.addEventListener('click', () => { probeBackend(); });
    actions.appendChild(recheck);

    if (dc === 'signed_out') {
      const signIn = el('button', 'primary-btn');
      signIn.type = 'button';
      signIn.id = 'panelSignInBtn';
      signIn.append(icon('i-user'), el('span', '', t('account.signIn')));
      signIn.addEventListener('click', () => { if (els.accountModal.open) els.accountModal.close(); openLoginModal(); });
      actions.appendChild(signIn);
    } else if (dc === 'signed_in') {
      const out = el('button', 'primary-btn');
      out.type = 'button';
      out.id = 'panelSignOutBtn';
      out.append(icon('i-logout'), el('span', '', t('account.signOut')));
      out.addEventListener('click', handleSignOut);
      actions.appendChild(out);
    }

    const close = el('button', 'ghost-btn');
    close.type = 'button';
    close.id = 'panelCloseBtn';
    close.textContent = t('account.close');
    close.addEventListener('click', () => els.accountModal.close());
    actions.appendChild(close);
    body.appendChild(actions);
  }

  async function handleSignOut() {
    const token = session.token;
    if (els.accountModal.open) els.accountModal.close();
    if (token) {
      try {
        await fetch('/api/logout', {
          method: 'POST',
          headers: { 'Authorization': 'Bearer ' + token },
          credentials: 'same-origin',
          cache: 'no-store'
        });
      } catch (_) { /* clear local session regardless */ }
    }
    clearSession();
    state.models = [];
    state.demo = false;
    setConn('signed_out');
    showToast(t('account.signOutDone'), 'success');
    probeBackend();
  }

  /* ------------------------------------------------------------------------
     Event wiring
     ------------------------------------------------------------------------ */

  function bindEvents() {
    // Tabs
    $$('.tab').forEach((btn) => {
      btn.addEventListener('click', () => setTab(btn.dataset.tab));
      btn.addEventListener('keydown', (e) => {
        const tabs = $$('.tab');
        const idx = tabs.indexOf(btn);
        let next = -1;
        if (e.key === 'ArrowRight') next = (idx + 1) % tabs.length;
        else if (e.key === 'ArrowLeft') next = (idx - 1 + tabs.length) % tabs.length;
        else if (e.key === 'Home') next = 0;
        else if (e.key === 'End') next = tabs.length - 1;
        if (next >= 0) {
          e.preventDefault();
          const target = tabs[next];
          target.focus();
          setTab(target.dataset.tab);
        }
      });
    });

    window.addEventListener('resize', () => {
      positionIndicator();
      if (window.innerWidth > 960) closeDrawer();
    });

    // Language
    els.langToggle.addEventListener('click', () => setLang(state.lang === 'en' ? 'es' : 'en'));

    // Drawer
    els.menuBtn.addEventListener('click', openDrawer);
    els.sidebarClose.addEventListener('click', closeDrawer);
    els.drawerBackdrop.addEventListener('click', closeDrawer);
    els.brandHome.addEventListener('click', (e) => { e.preventDefault(); setTab('chat'); });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && els.app.classList.contains('sidebar-open')) {
        if (els.loginModal.open || els.accountModal.open || els.confirmModal.open) return;
        closeDrawer();
      }
    });

    // Sidebar
    els.newChatBtn.addEventListener('click', () => { createChat(); closeDrawer(); });
    els.clearAllBtn.addEventListener('click', confirmClearAll);
    els.sidebarAccountBtn.addEventListener('click', () => openAccountModal());
    els.connPill.addEventListener('click', () => openAccountModal());

    // Chat composer
    els.composer.addEventListener('submit', handleChatSubmit);
    els.chatInput.addEventListener('input', () => { autoresizeChat(); updateComposerState(); });
    els.chatInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
        e.preventDefault();
        if (!els.sendBtn.disabled) handleChatSubmit();
      }
    });
    els.modelSelect.addEventListener('change', () => {
      storage.set(KEY.model, els.modelSelect.value);
      renderModelPicker();
    });

    // Model picker popover
    if (els.modelPickerBtn) {
      els.modelPickerBtn.addEventListener('click', toggleModelPopover);
      els.modelPickerBtn.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault();
          if (!modelPopoverOpen) openModelPopover();
        }
      });
    }
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && modelPopoverOpen) {
        closeModelPopover();
        try { els.modelPickerBtn.focus(); } catch (_) { /* ignore */ }
      }
    });
    if (els.modelPopover) {
      els.modelPopover.addEventListener('keydown', (e) => {
        const opts = $$('.model-option', els.modelPopover);
        if (!opts.length) return;
        const idx = opts.indexOf(document.activeElement);
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault();
          const next = e.key === 'ArrowDown' ? (idx + 1 + opts.length) % opts.length : (idx - 1 + opts.length) % opts.length;
          try { opts[next].focus(); } catch (_) { /* ignore */ }
        } else if (e.key === 'Escape') {
          e.preventDefault();
          closeModelPopover();
          try { els.modelPickerBtn.focus(); } catch (_) { /* ignore */ }
        }
      });
    }
    document.addEventListener('click', (e) => {
      if (!modelPopoverOpen) return;
      if (els.modelPicker && els.modelPicker.contains(e.target)) return;
      closeModelPopover();
    });

    // Quick prompt chips: fill and send in one click when connected
    $$('.quick-chip', els.quickPrompts).forEach((chip) => {
      chip.addEventListener('click', async () => {
        const id = chip.dataset.quick;
        const prompt = t('chat.quick.' + id + '.prompt');
        if (!prompt || prompt.indexOf('chat.quick.') === 0) return;
        els.chatInput.value = prompt;
        autoresizeChat();
        updateComposerState();
        const dc = displayConn();
        if (dc === 'signed_in' || dc === 'demo') {
          await handleChatSubmit();
        } else if (dc === 'signed_out') {
          openLoginModal();
        } else {
          try { els.chatInput.focus(); } catch (_) { /* ignore */ }
        }
      });
    });

    // Images
    els.imageSteps.addEventListener('input', syncImageSteps);
    if (els.imagePresets) {
      els.imagePresets.addEventListener('click', (e) => {
        const btn = e.target.closest('button[data-preset]');
        if (!btn) return;
        const prompt = t('img.preset' + btn.dataset.preset + '.prompt');
        if (!prompt || prompt.indexOf('img.preset') === 0) return;
        els.imagePrompt.value = prompt;
        updateCount(els.imagePromptCount, els.imagePrompt.value, PROMPT_MAX_BYTES);
        try { els.imagePrompt.focus(); } catch (_) { /* ignore */ }
      });
    }
    els.imageSizes.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-size]');
      if (!btn) return;
      imgState.size = Number(btn.dataset.size);
      syncImageSizeButtons();
    });
    els.randomSeedBtn.addEventListener('click', () => {
      els.imageSeed.value = String(Math.floor(Math.random() * 65536) - 32768);
    });
    els.imagePrompt.addEventListener('input', () => updateCount(els.imagePromptCount, els.imagePrompt.value, PROMPT_MAX_BYTES));
    els.imageForm.addEventListener('submit', handleImageSubmit);
    els.imageDownloadBtn.addEventListener('click', handleImageDownload);

    // Voice
    els.voiceText.addEventListener('input', () => updateCount(els.voiceTextCount, els.voiceText.value, VOICE_MAX_BYTES));
    els.voiceForm.addEventListener('submit', handleVoiceSubmit);
    els.voiceDownloadBtn.addEventListener('click', handleVoiceDownload);
    if (els.voiceLangChips) {
      els.voiceLangChips.addEventListener('click', (e) => {
        const btn = e.target.closest('.lang-chip[data-lang]');
        if (!btn) return;
        setVoiceLanguage(btn.dataset.lang);
      });
      els.voiceLangChips.addEventListener('keydown', (e) => {
        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
        e.preventDefault();
        const idx = VOICE_LANGS.indexOf(voiceState.language);
        const next = e.key === 'ArrowRight' ? (idx + 1) % VOICE_LANGS.length : (idx - 1 + VOICE_LANGS.length) % VOICE_LANGS.length;
        setVoiceLanguage(VOICE_LANGS[next]);
        const b = els.voiceLangChips.querySelector('.lang-chip[data-lang="' + VOICE_LANGS[next] + '"]');
        if (b) b.focus();
      });
    }
    els.voiceAudio.addEventListener('play', () => { els.voiceStage.dataset.playing = 'true'; });
    els.voiceAudio.addEventListener('pause', () => { els.voiceStage.dataset.playing = 'false'; });
    els.voiceAudio.addEventListener('ended', () => { els.voiceStage.dataset.playing = 'false'; });

    // Login modal
    els.loginClose.addEventListener('click', () => { if (!loginBusy) els.loginModal.close(); });
    els.loginModal.addEventListener('click', (e) => { if (e.target === els.loginModal && !loginBusy) els.loginModal.close(); });
    els.loginModal.addEventListener('cancel', (e) => { if (loginBusy) e.preventDefault(); });
    els.loginForm.addEventListener('submit', handleLoginSubmit);
    els.loginTogglePw.addEventListener('click', () => {
      els.loginPassword.type = els.loginPassword.type === 'password' ? 'text' : 'password';
      syncPwToggle();
      try { els.loginPassword.focus(); } catch (_) { /* ignore */ }
    });

    // Account modal
    els.accountClose.addEventListener('click', () => els.accountModal.close());
    els.accountModal.addEventListener('click', (e) => { if (e.target === els.accountModal) els.accountModal.close(); });

    // Confirm modal
    els.confirmCancel.addEventListener('click', () => resolveConfirm(false));
    els.confirmOk.addEventListener('click', () => resolveConfirm(true));
    els.confirmModal.addEventListener('click', (e) => { if (e.target === els.confirmModal) resolveConfirm(false); });
    els.confirmModal.addEventListener('cancel', (e) => { e.preventDefault(); resolveConfirm(false); });
    els.confirmModal.addEventListener('close', () => {
      if (confirmResolver) { const r = confirmResolver; confirmResolver = null; r(false); }
    });
  }

  /* ------------------------------------------------------------------------
     Init
     ------------------------------------------------------------------------ */

  function init() {
    cacheEls();
    els.drawerBackdrop.hidden = false;

    const savedLang = storage.get(KEY.lang, '');
    if (savedLang === 'es' || savedLang === 'en') state.lang = savedLang;
    else state.lang = (navigator.language || 'en').toLowerCase().indexOf('es') === 0 ? 'es' : 'en';
    voiceState.language = state.lang === 'es' ? 'es' : 'en';

    const expiredAtLoad = loadStoredSession();

    state.chats = loadChats();
    const savedActive = storage.get(KEY.active, '');
    state.activeChatId = state.chats.some((c) => c.id === savedActive) ? savedActive : (state.chats.length ? state.chats[0].id : null);

    buildWaveform();
    bindEvents();
    syncImageSteps();
    syncImageSizeButtons();
    els.imageSeed.value = '0';

    applyI18n();
    setTab('chat');

    if (expiredAtLoad) setTimeout(() => showToast(t('toast.sessionExpired'), 'error'), 300);

    // Let the first paint settle before measuring the tab indicator.
    requestAnimationFrame(() => positionIndicator());

    // Expire the session in-place when its 24h window passes while the tab is open.
    setInterval(() => {
      if (session.token && session.expiresAt && Date.now() >= session.expiresAt) {
        handleUnauthorized();
      }
    }, 30000);

    probeBackend();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
