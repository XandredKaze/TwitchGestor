import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { timingSafeEqual, createHash } from 'node:crypto';
import { WebSocketServer } from 'ws';
import { ROOT_DIR, DATA_DIR } from './config.js';
import { NOTIFICATION_TYPES, testNotification } from './core/normalize.js';
import { NotificationManager } from './core/NotificationManager.js';
import { sanitizeConfig, ANIMATIONS, POSITIONS, SOUND_PRESETS, UI_THEMES } from './core/schema.js';
import { recentLogs } from './logger.js';
import * as updates from './updates.js';
import { sendTelegram, sendTelegramPhoto, findTelegramChat } from './telegram.js';
import { recapText } from './core/livestats.js';
import { API_LEVEL, APP_VERSION, BUILD_ID } from './version.js';
import { parseKofi, parseGenericDonation } from './sources/webhooks.js';
import { createLogger } from './logger.js';
import { createOverlayFolder } from './overlayFolder.js';
import { createMusicFolder } from './musicFolder.js';
import * as silverAssets from './silverAssets.js';
import { createSilverLink } from './silverLink.js';
import { createTelecomando } from './telecomando.js';

const log = createLogger('server');
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
const MEDIA_DIR = path.join(DATA_DIR, 'media');
const UPLOAD_KINDS = {
  sounds: ['.mp3', '.ogg', '.wav'],
  images: ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.webm', '.mp4'],
  music: ['.mp3', '.ogg', '.wav', '.m4a', '.flac', '.opus'],
};
const UPLOAD_LIMIT = 30 * 1024 * 1024;
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.aiff': 'audio/aiff',
  '.flac': 'audio/flac',
  '.opus': 'audio/ogg',
  '.webm': 'video/webm',
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.mkv': 'video/x-matroska',
  '.m4v': 'video/mp4',
  '.bmp': 'image/bmp',
  '.apng': 'image/apng',
  '.htm': 'text/html; charset=utf-8',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.woff': 'font/woff',
};

/**
 * Cartella condivisa (Samba) del Raspberry: la crea lo script di installazione.
 * Da Windows si apre con \\nome-del-raspberry\TwitchGestor, utente e password del Raspberry
 * (la password è la stessa della dashboard).
 */
function shareInfo() {
  if (!updates.isRaspberry()) return null;
  try {
    if (!/\[TwitchGestor\]/.test(fs.readFileSync('/etc/samba/smb.conf', 'utf8'))) return null;
  } catch { return null; }
  const host = os.hostname();
  // utente scritto come "raspberry\\utente": così Windows non lo confonde con un account del PC (accesso negato)
  // controllo fatto dal Raspberry a ogni aggiornamento (scripts/raspberry/system-setup.sh): entra con utente e password
  let check = null;
  try { check = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'condivisa-stato.json'), 'utf8')); } catch { /* non ancora fatto */ }
  return { path: `\\\\${host}\\TwitchGestor`, host, user: `${host}\\${os.userInfo().username}`, password: process.env.DASHBOARD_TOKEN ?? '', check };
}

function safeEqual(a, b) {
  const x = Buffer.from(String(a ?? ''));
  const y = Buffer.from(String(b ?? ''));
  return x.length === y.length && timingSafeEqual(x, y);
}

/**
 * Protezione da siti esterni: il browser può inviare richieste a localhost da qualsiasi pagina web.
 * Accettiamo solo richieste senza Origin (OBS, curl, webhook) o dalla stessa origine della dashboard.
 */
function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin || origin === 'null') return !origin;
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

function send(res, status, body, headers = {}) {
  const isString = typeof body === 'string';
  res.writeHead(status, {
    'Content-Type': isString ? 'text/plain; charset=utf-8' : 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...headers,
  });
  res.end(isString ? body : JSON.stringify(body));
}

async function readBody(req, limit = 100_000) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw Object.assign(new Error('Richiesta troppo grande'), { status: 413 });
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  if (!text) return {};
  const type = req.headers['content-type'] ?? '';
  if (type.includes('application/x-www-form-urlencoded')) return Object.fromEntries(new URLSearchParams(text));
  try {
    return JSON.parse(text);
  } catch {
    throw Object.assign(new Error('JSON non valido'), { status: 400 });
  }
}

function serveStatic(res, urlPath, baseDir = PUBLIC_DIR) {
  let file;
  try {
    file = path.normalize(path.join(baseDir, decodeURIComponent(urlPath)));
  } catch {
    return send(res, 400, 'Percorso non valido');
  }
  if (!file.startsWith(baseDir + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    return send(res, 404, 'Non trovato');
  }
  const type = MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream';
  const size = fs.statSync(file).size;
  // pagine e svg caricati nella cartella dei media: aperti "a parte", senza accesso alla dashboard
  const sandbox = baseDir === MEDIA_DIR && /^(text\/html|image\/svg)/.test(type) ? { 'Content-Security-Policy': 'sandbox allow-scripts' } : {};
  // richieste a pezzi (Range): le usano audio e video per sapere la durata e per saltare avanti
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(res.req?.headers.range ?? ''));
  if (m && (m[1] || m[2])) {
    const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
    const end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
    if (start >= size || start > end) {
      res.writeHead(416, { 'Content-Range': `bytes */${size}` });
      return res.end();
    }
    res.writeHead(206, { ...sandbox, 'Content-Type': type, 'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': end - start + 1, 'Accept-Ranges': 'bytes' });
    return fs.createReadStream(file, { start, end }).pipe(res);
  }
  res.writeHead(200, { ...sandbox, 'Content-Type': type, 'Content-Length': size, 'Accept-Ranges': 'bytes' });
  fs.createReadStream(file).pipe(res);
}

/** Notifica di prova con l'importo o la ricompensa scelti nell'anteprima della dashboard. */
function sampleNotification(type, sample = {}) {
  const n = testNotification(type);
  const amount = Number(sample?.amount);
  if (sample?.amount !== undefined && sample?.amount !== '' && Number.isFinite(amount) && amount >= 0) {
    n.amount = amount;
    if (type === 'resub') n.months = amount;
  }
  if (typeof sample?.reward === 'string' && sample.reward.trim() && n.reward) n.reward.title = sample.reward.slice(0, 60);
  return n;
}

function listMedia() {
  const out = {};
  for (const kind of Object.keys(UPLOAD_KINDS)) {
    const dir = path.join(MEDIA_DIR, kind);
    out[kind] = fs.existsSync(dir)
      ? fs.readdirSync(dir).filter((f) => UPLOAD_KINDS[kind].includes(path.extname(f).toLowerCase())).sort().map((f) => `media/${kind}/${f}`)
      : [];
  }
  return out;
}

/** Salva un file caricato dalla dashboard in data/media/<tipo>/ con un nome sicuro. */
async function saveUpload(req, kind, rawName, subfolder = '') {
  if (!UPLOAD_KINDS[kind]) throw Object.assign(new Error('Tipo di file non valido'), { status: 400 });
  const name = path.basename(String(rawName ?? '')).normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^\w.\-]+/g, '_').replace(/^\.+/, '').slice(-80);
  const ext = path.extname(name).toLowerCase();
  if (!name || !UPLOAD_KINDS[kind].includes(ext)) {
    throw Object.assign(new Error(`Formato non supportato. Usa: ${UPLOAD_KINDS[kind].join(', ')}`), { status: 400 });
  }
  // le playlist della musica sono sottocartelle (es. "Chill")
  const sub = String(subfolder).normalize('NFKC').replace(/[^\p{L}\p{N} _.\-]+/gu, '').replace(/\.{2,}/g, '.').replace(/^[.\s]+|\s+$/g, '').slice(0, 60);
  const dir = path.join(MEDIA_DIR, kind, kind === 'music' ? sub : '');
  fs.mkdirSync(dir, { recursive: true });
  let final = name;
  for (let i = 1; fs.existsSync(path.join(dir, final)); i++) final = `${path.basename(name, ext)}-${i}${ext}`;

  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > UPLOAD_LIMIT) throw Object.assign(new Error('File troppo grande (massimo 30 MB)'), { status: 413 });
    chunks.push(chunk);
  }
  if (!size) throw Object.assign(new Error('File vuoto'), { status: 400 });
  fs.writeFileSync(path.join(dir, final), Buffer.concat(chunks));
  return `media/${kind}/${kind === 'music' && sub ? `${sub}/` : ''}${final}`;
}

/**
 * Server HTTP + WebSocket.
 *   /overlay      pagina da aggiungere in OBS come "Sorgente browser"
 *   /dashboard    pannello di controllo
 *   /ws           canale in tempo reale verso overlay e dashboard
 *   /webhooks/*   donazioni in arrivo da servizi esterni
 */
// impronta (sha256) di un programma in windows/ (o di un'app in apps/), ricalcolata solo quando il file cambia
const exeHashes = new Map();
function exeHash(name, dir = 'windows') {
  const file = path.join(ROOT_DIR, dir, name);
  let st;
  try { st = fs.statSync(file); } catch { return ''; }
  const key = `${st.size}:${st.mtimeMs}`;
  const c = exeHashes.get(file);
  if (c?.key === key) return c.hash;
  const hash = createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  exeHashes.set(file, { key, hash });
  return hash;
}

export function createServer(app) {
  const { env } = app;
  const isAuthorized = (req, url) => !env.DASHBOARD_TOKEN
    || safeEqual(req.headers['x-dashboard-token'] ?? url.searchParams.get('token'), env.DASHBOARD_TOKEN);

  const silver = createSilverLink(app);
  const telecomando = createTelecomando({ file: path.join(DATA_DIR, 'telecomando.json'), isPhone: (req, url) => sameOrigin(req) && isAuthorized(req, url), log });
  const routes = {
    'GET /api/state': () => app.getState(),
    // telecomando del PC: c'è il PC collegato? (e la sua chiave, per collegarne uno)
    'GET /api/telecomando': () => ({ ...telecomando.status(), pcKey: telecomando.key() }),
    'POST /api/queue/pause': () => app.manager.pause(),
    'POST /api/queue/resume': () => app.manager.resume(),
    'POST /api/queue/skip': () => app.manager.skip(),
    'POST /api/queue/clear': () => app.manager.clearQueue(),
    'POST /api/stats/reset': () => {
      app.manager.resetStats();
      app.broadcastState();
    },
    'POST /api/auth/logout': () => app.logout(),
    'POST /api/auth/bot/logout': () => app.logoutBot(),
    'GET /api/logs': () => ({ logs: recentLogs() }),
    'GET /api/config': () => ({
      apiLevel: API_LEVEL,
      config: app.config.get(),
      defaults: app.config.defaults(),
      options: { animations: ANIMATIONS, positions: POSITIONS, sounds: SOUND_PRESETS },
      media: listMedia(),
      chatAccount: app.chatAccount(),
      twitchConfigured: app.auth.configured,
    }),
    'POST /api/shutdown': () => {
      setTimeout(() => app.shutdown(), 300);
      return { ok: true };
    },
  };
  // scheda Overlay: OBS (sul PC) vede la cartella dalla rete se c'è la cartella condivisa del Raspberry,
  // oppure direttamente sul disco se TwitchGestor gira sullo stesso PC di OBS
  const overlay = app.overlay ?? createOverlayFolder({
    dir: path.join(MEDIA_DIR, 'overlay'),
    linksFile: path.join(DATA_DIR, 'overlay-collegamenti.json'),
    obs: app.obs,
    root: () => {
      const share = shareInfo();
      if (share) return `${share.path}\\overlay`;
      return updates.isManaged() ? '' : path.join(MEDIA_DIR, 'overlay');
    },
  });
  const musicFolder = createMusicFolder({ dir: path.join(MEDIA_DIR, 'music') });
  const draft = (body) => (body?.config ? sanitizeConfig(body.config, app.config.defaults()) : null);

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const route = `${req.method} ${url.pathname}`;
    try {
      // pagina iniziale: tutti i servizi (dashboard, Howl-UP, Musicante, telecomando, app da scaricare)
      if (route === 'GET /' || route === 'GET /servizi') return serveStatic(res, '/servizi.html');
      if (route === 'GET /telecomando') return serveStatic(res, '/telecomando.html');
      if (route === 'GET /overlay') return serveStatic(res, '/overlay.html');
      // il lupo caricato in Howl-UP (Annunci): lo usa anche l'immagine della settimana nello stile del canale
      if (route === 'GET /howlup-mascot.png') return serveStatic(res, '/mascot.png', path.join(DATA_DIR, 'howlup'));
      // Musicante Player: lettore per ascoltare la musica sul PC (pagina, e programma per Windows da scaricare)
      // Silver (il compagno sul desktop del PC): se sei in live e cosa suona. Pubblico: sono cose che si vedono in live.
      if (route === 'GET /silver/state') {
        const t = app.music?.player?.current;
        // exe: l'impronta dei programmi per Windows scaricabili, così Silver sa se c'è una versione nuova ("aggiornati")
        return send(res, 200, { live: Boolean(await app.isLive?.()), song: t ? t.name.replace(/\.[a-z0-9]+$/i, '') : '', assets: silverAssets.versions(), exe: { silver: exeHash('Silver.exe'), player: exeHash('MusicantePlayer.exe') }, version: APP_VERSION });
      }
      // collegamento di Silver: il PC chiede, tu consenti in ⚙ Sistema → Tools; poi avvisi e comandi con la sua chiave
      if (route === 'POST /silver/pair') return send(res, 200, silver.request((await readBody(req, 2000)).pc, req.socket.remoteAddress));
      if (req.method === 'GET' && /^\/silver\/pair\/[a-f0-9]{24}$/.test(url.pathname)) return send(res, 200, silver.poll(url.pathname.split('/').pop()));
      if (route === 'GET /silver/feed' || route === 'POST /silver/do') {
        if (!silver.check(req.headers['x-silver-key'])) return send(res, 401, { error: 'Silver non è collegato' });
        if (route === 'GET /silver/feed') return send(res, 200, await silver.feed(Number(url.searchParams.get('since')) || 0));
        return send(res, 200, await silver.run(await readBody(req, 10_000)));
      }
      // la sua immagine e la sua voce (caricate da te in ⚙ Sistema → Tools; restano solo sul Raspberry)
      if (route === 'GET /silver/asset/image' || route === 'GET /silver/asset/voice' || route === 'GET /silver/asset/poses') {
        const a = silverAssets.get(path.basename(url.pathname));
        if (!a) return send(res, 404, 'Non ancora caricato');
        res.writeHead(200, { 'Content-Type': a.type, 'Content-Length': fs.statSync(a.file).size, 'Cache-Control': 'no-store' });
        return fs.createReadStream(a.file).pipe(res);
      }
      if (route === 'GET /player') return serveStatic(res, '/player.html');
      if (route === 'GET /player/ping') return send(res, 200, 'musicante-player', { 'Access-Control-Allow-Origin': '*' });
      // programmi per Windows da scaricare (Musicante Player e Silver)
      // Musicante Player per Android (costruito da GitHub, vedi .github/workflows/android.yml)
      // l'impronta dell'APK: le app Android la confrontano con la loro e, se è diversa, si aggiornano da sole
      if (route === 'GET /scarica/MusicantePlayer.apk.sha256' || route === 'GET /scarica/HowlUP.apk.sha256') return send(res, 200, exeHash(path.basename(url.pathname, '.sha256'), 'apps'));
      if (route === 'GET /scarica/MusicantePlayer.apk' || route === 'GET /scarica/HowlUP.apk') {
        const apk = path.join(ROOT_DIR, 'apps', path.basename(url.pathname));
        if (!fs.existsSync(apk)) return send(res, 404, 'L\'app per Android non è ancora pronta: riprova tra qualche minuto, dopo il prossimo aggiornamento');
        res.writeHead(200, { 'Content-Type': 'application/vnd.android.package-archive', 'Content-Length': fs.statSync(apk).size, 'Content-Disposition': `attachment; filename="${path.basename(url.pathname)}"` });
        return fs.createReadStream(apk).pipe(res);
      }
      if (route === 'GET /scarica/MusicantePlayer.exe' || route === 'GET /scarica/Silver.exe') {
        const exe = path.join(ROOT_DIR, 'windows', path.basename(url.pathname));
        if (!fs.existsSync(exe)) return send(res, 404, 'Programma non ancora disponibile');
        res.writeHead(200, { 'Content-Type': 'application/vnd.microsoft.portable-executable', 'Content-Length': fs.statSync(exe).size, 'Content-Disposition': `attachment; filename="${path.basename(url.pathname)}"` });
        return fs.createReadStream(exe).pipe(res);
      }
      if (route === 'GET /favicon.ico') return serveStatic(res, '/images/twitchgestor.png'); // icona di TwitchGestor
      if (route === 'GET /dashboard') return serveStatic(res, '/dashboard.html');
      if (route === 'GET /credits') return serveStatic(res, '/credits.html');
      if (route === 'GET /chat') return serveStatic(res, '/chat.html');
      if (route === 'GET /goal') return serveStatic(res, '/goal.html');
      if (route === 'GET /music') return serveStatic(res, '/music.html');
      // Titoli di coda: la sorgente OBS legge lo stato senza token (contiene solo nomi e impostazioni).
      if (route === 'GET /api/credits/state' && app.credits) {
        const rev = Number(url.searchParams.get('rev'));
        return send(res, 200, {
          ...app.credits.store.snapshot(rev), account: app.auth.user?.login ?? null, configured: app.auth.configured,
          ui: app.config.get().ui?.theme ?? 'default', // tema della dashboard, anche per il pannello nel dock di OBS
          build: BUILD_ID, // dopo un aggiornamento la pagina si ricarica da sola
        });
      }
      if (req.method === 'GET' && url.pathname.startsWith('/media/')) return serveStatic(res, url.pathname.slice('/media'.length), MEDIA_DIR);
      // Certificato da installare una volta sul PC per aprire la dashboard in https (pubblico: non contiene segreti)
      if (route === 'GET /twitchgestor-certificato.crt') {
        const file = app.httpsCertificate?.();
        if (!file) return send(res, 404, 'Indirizzo https non attivo');
        res.writeHead(200, { 'Content-Type': 'application/x-x509-ca-cert', 'Content-Disposition': 'attachment; filename="TwitchGestor-certificato.crt"' });
        return res.end(fs.readFileSync(file));
      }
      // La dashboard prova questo indirizzo in https: se risponde, il certificato è già installato
      if (route === 'GET /https-ok') return send(res, 204, '', { 'Access-Control-Allow-Origin': '*' });

      // --- Accesso Twitch ---
      if (route === 'GET /auth/login') {
        if (!app.auth.configured) return send(res, 400, 'Imposta TWITCH_CLIENT_ID e TWITCH_CLIENT_SECRET nel file .env');
        return send(res, 302, '', { Location: app.auth.authorizeUrl() });
      }
      if (route === 'GET /auth/bot/login') {
        if (!app.botAuth.configured) return send(res, 400, 'Imposta TWITCH_CLIENT_ID e TWITCH_CLIENT_SECRET nel file .env');
        return send(res, 302, '', { Location: app.botAuth.authorizeUrl() });
      }
      if (route === 'GET /auth/callback') {
        // Un solo indirizzo di ritorno per entrambi gli accessi: lo "state" dice se era il bot.
        const params = Object.fromEntries(url.searchParams);
        const isBot = app.botAuth.ownsState(params.state);
        await (isBot ? app.botAuth : app.auth).handleCallback(params);
        return send(res, 302, '', { Location: isBot ? '/dashboard#chat' : '/dashboard' });
      }

      // --- Webhook donazioni ---
      if (route === 'POST /webhooks/kofi') {
        const n = parseKofi(await readBody(req), env.KOFI_VERIFICATION_TOKEN);
        if (n) app.manager.ingest(n);
        return send(res, 200, { ok: true });
      }
      if (route === 'POST /webhooks/donation') {
        if (!env.DONATION_WEBHOOK_SECRET || !safeEqual(req.headers['x-webhook-secret'], env.DONATION_WEBHOOK_SECRET)) {
          return send(res, 401, { error: 'Segreto webhook non valido' });
        }
        app.manager.ingest(parseGenericDonation(await readBody(req)));
        return send(res, 200, { ok: true });
      }

      // --- API dashboard ---
      if (url.pathname.startsWith('/api/')) {
        // Spegnimento chiesto dallo script di OBS: solo da questo PC e con un'intestazione che una
        // pagina web non può inviare senza permesso (il server non risponde alle richieste CORS).
        const localStop = route === 'POST /api/shutdown' && req.headers['x-twitchgestor-stop'] === '1'
          && ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress);
        if (!localStop && !isAuthorized(req, url)) return send(res, 401, { error: 'Token dashboard mancante o errato' });
        // Le azioni richiedono un'intestazione che solo la dashboard invia: una pagina di un altro sito
        // non può aggiungerla senza un permesso (CORS) che questo server non concede mai.
        if (req.method !== 'GET' && !localStop && (req.headers['x-twitchgestor'] !== '1' || !sameOrigin(req))) {
          return send(res, 403, { error: 'Richiesta non consentita' });
        }
        if (req.method === 'POST' && url.pathname.startsWith('/api/test/')) {
          const type = url.pathname.slice('/api/test/'.length);
          if (!NOTIFICATION_TYPES.includes(type)) return send(res, 400, { error: `Tipo sconosciuto: ${type}` });
          const body = await readBody(req, 1_000_000);
          // interrupt: ferma l'alert in corso e parte subito; mode: layout di ERRORE_DI_SISTEMA (normale o in-game)
          app.manager.test(sampleNotification(type, body.sample), draft(body), { interrupt: body.interrupt === true, mode: body.mode });
          return send(res, 200, { ok: true });
        }
        if (route === 'POST /api/preview') {
          const body = await readBody(req, 1_000_000);
          if (!NOTIFICATION_TYPES.includes(body.type)) return send(res, 400, { error: 'Tipo sconosciuto' });
          const builder = new NotificationManager({ config: draft(body) ?? app.config.get() });
          return send(res, 200, { alert: builder.buildAlert(sampleNotification(body.type, body.sample)) });
        }
        // --- Aggiornamenti (Raspberry) e copia di sicurezza ---
        if (route === 'GET /api/system/report') {
          // rapporto per l'assistenza (senza password né chiavi)
          const { buildReport } = await import('./report.js');
          return send(res, 200, await buildReport({ state: app.getState() }));
        }
        if (route === 'GET /api/system') {
          // usato anche dallo script di aggiornamento: non aggiorna durante la live
          return send(res, 200, { version: APP_VERSION, commit: await updates.installedCommit(), busy: Boolean(await app.isBusy?.()) });
        }
        // accesso a Twitch "con codice" (twitch.tv/activate): funziona da qualsiasi dispositivo, senza file per Windows
        if (route === 'POST /api/auth/device') {
          const a = (await readBody(req)).bot ? app.botAuth : app.auth;
          if (!a.configured) return send(res, 400, { error: 'Imposta TWITCH_CLIENT_ID e TWITCH_CLIENT_SECRET nel file .env' });
          return send(res, 200, await a.startDeviceLogin());
        }
        if (route === 'GET /api/auth/device') return send(res, 200, (url.searchParams.get('bot') ? app.botAuth : app.auth).deviceStatus());
        if (route === 'GET /api/raspberry/login.bat') {
          // Accesso a Twitch quando TwitchGestor gira sul Raspberry: Twitch accetta il ritorno solo su "localhost",
          // quindi il PC si collega al Raspberry con un tunnel SSH e l'accesso passa da http://localhost.
          const host = String(req.headers.host ?? '').replace(/:\d+$/, '').replace(/[^\w.\-:[\]]/g, '');
          const port = Number(process.env.PORT) || 3000;
          const user = os.userInfo().username.replace(/[^\w.\-]/g, '');
          const what = url.searchParams.get('kind') === 'bot' ? 'bot/login' : 'login';
          const bat = [
            '@echo off',
            'title TwitchGestor - accesso a Twitch',
            'echo.',
            `echo  Collego questo PC a TwitchGestor sul Raspberry (${host})...`,
            `echo  Se te la chiede, scrivi la password dell'utente "${user}" del Raspberry.`,
            'echo  Se TwitchGestor e\' ancora acceso su questo PC, spegnilo prima.',
            'echo  Finito l\'accesso su Twitch, chiudi questa finestra.',
            'echo.',
            `start "" cmd /c "timeout /t 6 >nul & start http://localhost:${port}/auth/${what}"`,
            `ssh -o StrictHostKeyChecking=accept-new -N -L ${port}:127.0.0.1:${port} ${user}@${host}`,
            'pause',
            '',
          ].join('\r\n');
          return send(res, 200, bat, { 'Content-Type': 'application/octet-stream', 'Content-Disposition': `attachment; filename="Accedi a Twitch (${what === 'login' ? 'canale' : 'bot'}).bat"` });
        }
        if (route === 'GET /api/update') return send(res, 200, await updates.updateState());
        if (route === 'POST /api/update/check') {
          await updates.checkForUpdates({ force: true });
          return send(res, 200, await updates.updateState());
        }
        if (route === 'POST /api/update') {
          updates.requestUpdate();
          return send(res, 200, await updates.updateState());
        }
        if (route === 'PUT /api/update/settings') {
          updates.saveUpdateSettings(await readBody(req));
          return send(res, 200, await updates.updateState());
        }
        if (route === 'GET /api/backup') {
          const backup = await updates.createBackup();
          const name = `twitchgestor-${new Date().toISOString().slice(0, 10)}.tar.gz`;
          res.writeHead(200, { 'Content-Type': 'application/gzip', 'Content-Disposition': `attachment; filename="${name}"`, 'Cache-Control': 'no-store' });
          const stream = fs.createReadStream(backup.file);
          stream.on('close', backup.cleanup);
          stream.pipe(res);
          return undefined;
        }
        if (route === 'POST /api/backup/restore') {
          const tmp = path.join(DATA_DIR, `import-${Date.now()}.tar.gz`);
          fs.mkdirSync(DATA_DIR, { recursive: true });
          try {
            let size = 0;
            const out = fs.createWriteStream(tmp);
            for await (const chunk of req) {
              size += chunk.length;
              if (size > 2 * 1024 ** 3) throw Object.assign(new Error('File troppo grande'), { status: 413 });
              if (!out.write(chunk)) await new Promise((r) => out.once('drain', r));
            }
            await new Promise((r, j) => out.end((err) => (err ? j(err) : r())));
            if (!size) throw Object.assign(new Error('File vuoto'), { status: 400 });
            const result = await updates.restoreBackup(tmp, { clientAddress: req.socket.remoteAddress });
            send(res, 200, { ...result, restarting: true, managed: updates.isManaged() });
          } finally {
            fs.rmSync(tmp, { force: true });
          }
          // riparte subito, senza salvare niente sopra ai file appena importati
          // (sul Raspberry si riavvia da solo; sul PC va riaperto)
          setTimeout(() => process.exit(0), 500);
          return undefined;
        }
        // --- Statistiche, riepiloghi e Telegram ---
        if (route === 'GET /api/stats') {
          const days = Math.min(Math.max(Number(url.searchParams.get('days')) || 90, 7), 800);
          return send(res, 200, app.liveStats?.overview(days) ?? { days, lives: [], daily: [] });
        }
        if (route === 'GET /api/recaps') return send(res, 200, { recaps: app.liveStats?.recaps ?? [], live: Boolean(app.liveStats?.current) });
        if (route === 'PUT /api/telegram') {
          const body = await readBody(req);
          const config = app.config.save({ ...app.config.get(), telegram: { ...app.config.get().telegram, ...body.telegram } });
          return send(res, 200, { telegram: config.telegram });
        }
        if (route === 'POST /api/telegram/find') {
          const body = await readBody(req);
          const found = await findTelegramChat(body.token ?? app.config.get().telegram?.token, body.kind === 'channel' ? 'channel' : 'private');
          return send(res, 200, found);
        }
        if (route === 'POST /api/telegram/test') {
          const body = await readBody(req);
          const t = app.config.get().telegram ?? {};
          if (body.where === 'channel') {
            if (!t.channelId) return send(res, 400, { error: 'Canale Telegram non ancora trovato' });
            await sendTelegram({ token: t.token, chatId: t.channelId }, app.telegramPreview?.(body.text ?? 'liveStart') ?? '✅ TwitchGestor è collegato al canale.');
          } else {
            const last = app.liveStats?.recaps?.[0];
            await sendTelegram(t, last ? recapText(last) : '✅ TwitchGestor è collegato: qui arriveranno i riepiloghi delle tue live.');
          }
          return send(res, 200, { ok: true });
        }
        // immagine della programmazione (fatta nella dashboard) sul canale
        if (route === 'POST /api/telegram/photo') {
          const t = app.config.get().telegram ?? {};
          if (!t.token || !t.channelId) return send(res, 400, { error: 'Collega prima un canale Telegram: scheda 📋 Riepiloghi → Telegram → Canale pubblico.' });
          const chunks = [];
          let size = 0;
          for await (const chunk of req) {
            size += chunk.length;
            if (size > 10 * 1024 * 1024) return send(res, 413, { error: 'Immagine troppo grande' });
            chunks.push(chunk);
          }
          const png = Buffer.concat(chunks);
          if (png.subarray(1, 4).toString() !== 'PNG') return send(res, 400, { error: 'Non è un\'immagine PNG' });
          await sendTelegramPhoto({ token: t.token, chatId: t.channelId }, png, app.telegramPreview?.('weeklyCaption') ?? '');
          return send(res, 200, { ok: true });
        }
        // --- Programmazione delle live ---
        if (route === 'GET /api/schedule') return send(res, 200, app.schedule?.state() ?? { entries: [] });
        if (route === 'PUT /api/schedule') {
          app.schedule.replace((await readBody(req, 1_000_000)).entries);
          return send(res, 200, app.schedule.state());
        }
        if (route === 'POST /api/schedule/publish') {
          const body = await readBody(req, 100_000);
          const results = await app.schedule.publish(Array.isArray(body.ids) ? body.ids.map(String) : []);
          return send(res, 200, { ...app.schedule.state(), results });
        }
        // --- Goal (barre in OBS) ---
        if (route === 'GET /api/goals') return send(res, 200, { goals: app.goals?.snapshot() ?? [] });
        if (route === 'PUT /api/goals') {
          const body = await readBody(req, 100_000);
          const config = app.config.save({ ...app.config.get(), goals: body.goals });
          app.goals.prune();
          app.goals.onChange();
          return send(res, 200, { goals: app.goals.snapshot(), config: config.goals });
        }
        if (req.method === 'POST' && /^\/api\/goals\/[\w-]+\/(reset|adjust)$/.test(url.pathname)) {
          const [, , , id, action] = url.pathname.split('/');
          const body = await readBody(req);
          const ok = action === 'reset' ? app.goals.reset(id) : app.goals.adjust(id, body.delta);
          if (!ok) return send(res, 404, { error: 'Goal non trovato' });
          return send(res, 200, { goals: app.goals.snapshot() });
        }
        // --- Musica ---
        if (route === 'GET /api/music') {
          const lib = app.music?.library() ?? [];
          return send(res, 200, {
            playlists: app.music?.player.playlists() ?? [],
            tracks: lib.map((t) => ({ id: t.id, folder: t.folder, name: t.name, url: t.url, artist: t.artist ?? '', title: t.title ?? '' })),
            player: app.music?.player.snapshot() ?? null,
            pages: musicPages(),
            settings: app.config.get().music ?? {},
            share: shareInfo(),
          });
        }
        if (route === 'GET /api/music/duplicates') {
          const lib = app.music?.library() ?? [];
          return send(res, 200, { groups: musicFolder.duplicates(lib.map((t) => ({ id: t.id, folder: t.folder, name: t.name, url: t.url, artist: t.artist ?? '', title: t.title ?? '' }))) });
        }
        if (req.method === 'POST' && url.pathname.startsWith('/api/music/')) {
          const p = app.music?.player;
          if (!p) return send(res, 400, { error: 'Musica non disponibile' });
          const action = url.pathname.slice('/api/music/'.length);
          if (action === 'upload') {
            const saved = await saveUpload(req, 'music', req.headers['x-filename'] && decodeURIComponent(req.headers['x-filename']), url.searchParams.get('folder') ?? '');
            app.music.rescan();
            return send(res, 200, { path: saved });
          }
          const body = await readBody(req);
          // Organizza: spostare, rinominare, eliminare, riordinare per artista.
          // Il brano che sta suonando non si tocca (OBS lo sta leggendo): resta dov'è e lo si sposta dopo.
          if (['move', 'delete', 'trash', 'rename-playlist', 'organize-preview', 'organize'].includes(action)) {
            const skip = p.state.playing && p.current ? [p.current.id] : [];
            let result;
            if (action === 'move') result = musicFolder.move(body.ids, body.folder ?? '', { skip });
            else if (action === 'delete') result = musicFolder.remove(body.ids, { skip });
            else if (action === 'trash') result = musicFolder.trash(body.ids, { skip });
            else if (action === 'rename-playlist') { result = musicFolder.renameFolder(body.from, body.to, { skip }); p.renamedPlaylist?.(body.from, body.to); }
            else if (action === 'organize-preview') return send(res, 200, musicFolder.preview(body.folder ?? null));
            else result = musicFolder.organize(body.folder ?? null, { skip });
            app.music.rescan();
            p.libraryChanged?.();
            return send(res, 200, result);
          }
          if (action === 'play') p.play({ playlist: body.playlist, trackId: body.trackId });
          else if (action === 'toggle') p.toggle();
          else if (action === 'next') p.next();
          else if (action === 'prev') p.prev();
          else if (action === 'volume') p.setVolume(body.volume);
          else if (action === 'first') p.setFirst(body.playlist, body.trackId);
          else if (action === 'shuffle') p.setShuffle(body.on);
          else if (action === 'rescan') app.music.rescan();
          else if (action === 'settings') app.config.save({ ...app.config.get(), music: { ...app.config.get().music, ...body } });
          else return send(res, 404, { error: 'Azione sconosciuta' });
          return send(res, 200, { player: p.snapshot(), pages: musicPages(), settings: app.config.get().music ?? {} });
        }
        // --- Accesso da fuori casa (Tailscale, solo sul Raspberry) ---
        if (url.pathname.startsWith('/api/remote')) {
          if (!updates.isRaspberry() || !app.remote) return send(res, 400, { error: 'L\'accesso da fuori casa (Tailscale) si attiva solo sul Raspberry.' });
          if (route === 'POST /api/remote/install') app.remote.install();
          else if (route === 'POST /api/remote/connect') {
            const authUrl = await app.remote.connect();
            const st = await app.remote.status();
            return send(res, 200, { ...st, authUrl: authUrl || st.authUrl, httpPort: app.remote.httpPort });
          }
          else if (route === 'POST /api/remote/disconnect') await app.remote.disconnect();
          else if (route !== 'GET /api/remote') return send(res, 404, { error: 'Non trovato' });
          return send(res, 200, { ...(await app.remote.status()), httpPort: app.remote.httpPort });
        }
        if (route === 'GET /api/chat/recent') return send(res, 200, { messages: app.chatFeed?.messages ?? [], youtube: Boolean(app.youtube?.api?.connected) });
        if (route === 'POST /api/chat/send') { const b = await readBody(req); return send(res, 200, await app.sendUnified(b.text, b.to)); }
        if (route === 'GET /api/youtube') return send(res, 200, app.youtube?.get() ?? {});
        if (route === 'PUT /api/youtube') return send(res, 200, app.youtube.set((await readBody(req)).channel));
        // livello 2: account Google per rispondere e moderare su YouTube
        if (route === 'PUT /api/youtube/client') { const b = await readBody(req); app.youtube.api.setClient(b.clientId, b.clientSecret); return send(res, 200, app.youtube.get()); }
        if (route === 'POST /api/youtube/device') return send(res, 200, await app.youtube.api.startDevice());
        if (route === 'GET /api/youtube/device') return send(res, 200, app.youtube.api.deviceStatus());
        if (route === 'POST /api/youtube/logout') { app.youtube.api.logout(); return send(res, 200, app.youtube.get()); }
        if (route === 'POST /api/youtube/test') {
          try { await app.youtube.api.send('✅ TwitchGestor è collegato alla chat di YouTube'); } catch (err) { return send(res, 400, { error: err.message }); }
          return send(res, 200, { ok: true });
        }
        if (route === 'GET /api/titles') return send(res, 200, { lives: app.titleLog?.lives ?? [], titles: app.titleLog?.titles() ?? [] });
        if (route === 'GET /api/obs') return send(res, 200, app.obs?.state() ?? null);
        if (route === 'PUT /api/obs/settings') {
          if (!app.obs) return send(res, 400, { error: 'Collegamento a OBS non disponibile' });
          const state = app.obs.configure(await readBody(req));
          app.broadcastState();
          return send(res, 200, state);
        }
        if (route === 'POST /api/obs/scene') {
          if (!app.obs) return send(res, 400, { error: 'Collegamento a OBS non disponibile' });
          return send(res, 200, await app.obs.setScene(String((await readBody(req)).scene ?? '')));
        }
        if (route === 'PUT /api/ui') {
          // Solo il tema: non tocca il resto delle impostazioni (es. modifiche non salvate nell'editor).
          const body = await readBody(req);
          if (body.theme !== undefined && !UI_THEMES.includes(body.theme)) return send(res, 400, { error: 'Tema sconosciuto' });
          const current = app.config.get();
          const config = app.config.save({ ...current, ui: { ...current.ui, ...body } });
          return send(res, 200, { ui: config.ui });
        }
        // --- Azioni rapide (come nel Gestore stream di Twitch) ---
        if (route === 'GET /api/actions/state') {
          if (!app.quickActions) return send(res, 400, { error: 'Azioni rapide non disponibili' });
          return send(res, 200, await app.quickActions.state());
        }
        if (route === 'GET /api/actions/categories') {
          return send(res, 200, await app.quickActions.run('categories', { query: url.searchParams.get('q') }));
        }
        if (req.method === 'POST' && url.pathname.startsWith('/api/actions/')) {
          const name = decodeURIComponent(url.pathname.slice('/api/actions/'.length));
          const result = await app.quickActions.run(name, await readBody(req));
          if (name === 'info' || name.startsWith('chat') || name === 'shield') app.broadcastState();
          return send(res, 200, result);
        }
        // --- Parole bannate ---
        if (route === 'PUT /api/chat-overlay') {
          // Solo l'aspetto della chat per OBS: non tocca le altre impostazioni.
          const body = await readBody(req, 1_000_000);
          const config = app.config.save({ ...app.config.get(), chatOverlay: body.chatOverlay });
          return send(res, 200, { chatOverlay: config.chatOverlay });
        }
        if (route === 'PUT /api/moderation') {
          const body = await readBody(req, 1_000_000);
          const config = app.config.save({ ...app.config.get(), moderation: body.moderation });
          app.broadcastState();
          return send(res, 200, { moderation: config.moderation });
        }
        if (route === 'POST /api/moderation/test') {
          const body = await readBody(req, 1_000_000);
          return send(res, 200, { result: (await app.testModeration?.(String(body.text ?? '').slice(0, 500), body.role, body.moderation)) ?? null });
        }
        if (route === 'GET /api/moderation/log') return send(res, 200, { history: app.moderator?.history ?? [] });
        if (route === 'POST /api/moderation/undo') {
          const body = await readBody(req);
          try {
            const i = Number(body.index);
            const who = app.moderator.history[i]?.platform === 'youtube' ? app.ytModerator : app.moderator; // stesso registro
            await who.undo(i);
          } catch (err) {
            throw Object.assign(new Error(err.message), { status: err.status ?? 400 });
          }
          return send(res, 200, { history: app.moderator.history });
        }
        // --- Shoutout automatici ---
        if (route === 'PUT /api/shoutouts') {
          const body = await readBody(req, 1_000_000);
          const config = app.config.save({ ...app.config.get(), shoutouts: body.shoutouts });
          app.broadcastState();
          return send(res, 200, { shoutouts: config.shoutouts });
        }
        if (route === 'GET /api/shoutouts/log') {
          return send(res, 200, { history: app.autoShoutout?.history ?? [], seen: app.autoShoutout?.seen ?? [] });
        }
        if (route === 'POST /api/shoutouts/reset') {
          app.autoShoutout?.reset();
          return send(res, 200, { history: app.autoShoutout?.history ?? [], seen: [] });
        }
        if (route === 'POST /api/shoutouts/test') {
          const body = await readBody(req, 1_000_000);
          if (!app.autoShoutout) return send(res, 400, { error: 'Shoutout non disponibili' });
          const settings = body.shoutouts ? sanitizeConfig({ ...app.config.get(), shoutouts: body.shoutouts }, app.config.defaults()).shoutouts : undefined;
          try {
            return send(res, 200, await app.autoShoutout.preview(body.login, settings));
          } catch (err) {
            throw Object.assign(new Error(err.message), { status: err.status ?? 400 });
          }
        }
        if (route === 'PUT /api/commands') {
          // Solo i comandi della chat: non tocca le altre impostazioni.
          const body = await readBody(req, 1_000_000);
          const config = app.config.save({ ...app.config.get(), commands: body.commands });
          app.broadcastState();
          return send(res, 200, { commands: config.commands });
        }
        if (route === 'POST /api/commands/test') {
          const body = await readBody(req, 1_000_000);
          const reply = await app.testCommand?.(String(body.text ?? '').slice(0, 500), body.role, body.commands);
          return send(res, 200, { reply: reply ?? null });
        }
        if (route === 'PUT /api/config') {
          const config = app.config.save((await readBody(req, 1_000_000)).config);
          return send(res, 200, { config });
        }
        if (req.method === 'PUT' && url.pathname.startsWith('/api/credits/state/')) {
          const key = decodeURIComponent(url.pathname.slice('/api/credits/state/'.length));
          const rev = app.credits.store.set(key, (await readBody(req, 2_100_000)) ?? null, { fromPage: true });
          return send(res, 200, { rev });
        }
        if (route === 'POST /api/credits/fetch') {
          const result = await app.credits.refresh('pannello');
          if (result?.skipped) return send(res, 409, { error: result.skipped });
          return send(res, 200, { ok: true, errors: result?.errors ?? [] });
        }
        if (req.method === 'PUT' && url.pathname.startsWith('/api/credits/upload/')) {
          const saved = await saveUpload(req, 'music', decodeURIComponent(url.pathname.slice('/api/credits/upload/'.length)));
          return send(res, 200, { name: saved });
        }
        // --- scheda Overlay ---
        if (url.pathname === '/api/overlay' || url.pathname.startsWith('/api/overlay/')) {
          if (route === 'GET /api/overlay') return send(res, 200, { ...overlay.list(), share: shareInfo() });
          if (route === 'POST /api/overlay/upload') {
            const saved = await overlay.save(req, url.searchParams.get('folder') ?? '', req.headers['x-filename'] && decodeURIComponent(req.headers['x-filename']));
            return send(res, 200, { path: saved });
          }
          if (route === 'GET /api/overlay/obs') return send(res, 200, await overlay.sources());
          const body = req.method === 'POST' ? await readBody(req) : {};
          if (route === 'POST /api/overlay/folder') return send(res, 200, { path: overlay.mkdir(body.path) });
          if (route === 'POST /api/overlay/rename') return send(res, 200, await overlay.rename(body.from, body.to));
          if (route === 'POST /api/overlay/delete') { overlay.remove(body.path); return send(res, 200, { ok: true }); }
          if (route === 'POST /api/overlay/link') return send(res, 200, await overlay.link(String(body.name ?? ''), body.path));
          if (route === 'POST /api/overlay/link-all') return send(res, 200, await overlay.linkAll());
          if (route === 'POST /api/overlay/restore') return send(res, 200, await overlay.restore(String(body.name ?? '')));
          return send(res, 404, { error: 'Non trovato' });
        }
        // Silver: immagine e voce
        if (route === 'GET /api/silver') return send(res, 200, { ...silverAssets.versions(), pending: silver.pending(), devices: silver.devices() });
        if (route === 'POST /api/silver/allow') { silver.allow(String((await readBody(req)).id ?? '')); return send(res, 200, { pending: silver.pending(), devices: silver.devices() }); }
        if (route === 'POST /api/silver/deny') { silver.deny(String((await readBody(req)).id ?? '')); return send(res, 200, { pending: silver.pending(), devices: silver.devices() }); }
        if (route === 'POST /api/silver/unpair') { silver.unpair(String((await readBody(req)).id ?? '')); return send(res, 200, { pending: silver.pending(), devices: silver.devices() }); }
        if (route === 'POST /api/silver/asset') return send(res, 200, await silverAssets.save(req, url.searchParams.get('kind')));
        if (route === 'POST /api/silver/asset/delete') return send(res, 200, silverAssets.remove(url.searchParams.get('kind')));
        if (route === 'POST /api/upload') {
          const saved = await saveUpload(req, url.searchParams.get('kind'), req.headers['x-filename'] && decodeURIComponent(req.headers['x-filename']));
          return send(res, 200, { path: saved, media: listMedia() });
        }
        if (req.method === 'POST' && url.pathname.startsWith('/api/replay/')) {
          const ok = app.manager.replay(decodeURIComponent(url.pathname.slice('/api/replay/'.length)));
          return send(res, ok ? 200 : 404, ok ? { ok } : { error: 'Notifica non trovata' });
        }
        const handler = routes[route];
        if (!handler) return send(res, 404, { error: 'Non trovato' });
        return send(res, 200, (await handler()) ?? { ok: true });
      }

      if (req.method === 'GET') return serveStatic(res, url.pathname);
      return send(res, 404, 'Non trovato');
    } catch (err) {
      const status = err.status ?? 500;
      if (status >= 500) log.error(err);
      else log.warn(`${route}: ${err.message}`);
      return send(res, status, url.pathname.startsWith('/auth/') ? err.message : { error: err.message });
    }
  });

  // --- WebSocket ---
  const wss = new WebSocketServer({ noServer: true });
  const clients = { overlay: new Set(), dashboard: new Set(), chat: new Set(), music: new Set(), goal: new Set() };

  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/telecomando/ws') return telecomando.upgrade(req, socket, head, url);
    const role = url.searchParams.get('role');
    if (url.pathname !== '/ws' || !(role in clients) || !sameOrigin(req) || (role === 'dashboard' && !isAuthorized(req, url))) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      return socket.destroy();
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      if (role === 'music') ws.isWidget = url.searchParams.has('widget'); // il riquadro "in riproduzione" non suona
      clients[role].add(ws);
      ws.on('close', () => {
        clients[role].delete(ws);
        app.broadcastState();
      });
      const hello = {
        overlay: () => ({ type: 'hello', build: BUILD_ID, overlay: app.config.get().overlay, scene: app.scene?.() ?? null }),
        chat: () => ({ type: 'hello', build: BUILD_ID, settings: app.config.get().chatOverlay, badges: app.chatFeed?.badges ?? {}, messages: app.chatFeed?.messages ?? [] }),
        dashboard: () => ({ type: 'state', state: app.getState() }),
        music: () => ({ ...(app.music?.player.pageState() ?? {}), type: 'hello', build: BUILD_ID }),
        goal: () => ({ type: 'hello', build: BUILD_ID, goals: app.goals?.snapshot() ?? [] }),
      }[role];
      ws.send(JSON.stringify(hello()));
      // la pagina della musica avvisa quando un brano finisce e a che punto è
      if (role === 'music') {
        ws.on('message', (data) => {
          if (ws.isWidget) return;
          try { app.music?.player.fromPage(JSON.parse(String(data).slice(0, 2000))); } catch { /* messaggio non valido */ }
        });
      }
      app.broadcastState();
    });
  });

  // Ping periodico per tenere vive le connessioni (OBS a volte le lascia cadere in silenzio).
  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) ws.ping();
  }, 30000);
  server.on('close', () => { clearInterval(heartbeat); telecomando.close(); });

  // pagine /music che suonano davvero (senza contare i riquadri "in riproduzione")
  function musicPages() {
    return [...clients.music].filter((ws) => !ws.isWidget).length;
  }

  function broadcast(role, message) {
    const data = JSON.stringify(message);
    for (const ws of clients[role]) if (ws.readyState === ws.OPEN) ws.send(data);
  }

  return {
    server,
    clients,
    toOverlays: (m) => broadcast('overlay', m),
    toDashboards: (m) => broadcast('dashboard', m),
    toChat: (m) => broadcast('chat', m),
    toMusic: (m) => broadcast('music', m),
    toGoals: (m) => broadcast('goal', m),
    musicPages,
  };
}
