/**
 * Telecomando – programmino sul PC (Windows): si collega al server (TwitchGestor) e muove mouse e tastiera
 * quando usi la pagina /telecomando sul telefono. Nessuna porta aperta sul PC: è lui che chiama il server.
 *
 * Impostazioni in %APPDATA%\Telecomando\config.json: { "url": "ws://192.168.1.140:3300", "key": "<chiave del PC>" }
 * (la chiave è in Servizi → Telecomando, oppure GET /api/telecomando con la password della dashboard).
 * Se Wave Link (Elgato) è aperto, dal telefono si regolano anche i suoi volumi e il muto, mix per mix.
 * Avvio: node telecomando/pc.mjs   (all'accesso a Windows: Telecomando.vbs nella cartella Esecuzione automatica)
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const VK = {
  esc: 0x1b, tab: 0x09, enter: 0x0d, back: 0x08, del: 0x2e, space: 0x20, win: 0x5b,
  left: 0x25, up: 0x26, right: 0x27, down: 0x28, home: 0x24, end: 0x23, pgup: 0x21, pgdn: 0x22,
  volup: 0xaf, voldown: 0xae, mute: 0xad, play: 0xb3, next: 0xb0, prev: 0xb1,
  ctrl: 0x11, alt: 0x12, shift: 0x10,
};
const vkOf = (k) => VK[k] ?? (/^[a-z0-9]$/.test(k) ? k.toUpperCase().charCodeAt(0) : /^f([1-9]|1[0-2])$/.test(k) ? 0x6f + Number(k.slice(1)) : null);
const int = (v, max) => Math.max(-max, Math.min(max, Math.round(Number(v) || 0)));

/** Un messaggio del telefono → una riga per input.ps1 (null se non valido). */
export function toLine(m) {
  const btn = ['left', 'right', 'middle'].includes(m?.b) ? m.b : 'left';
  switch (m?.t) {
    case 'move': return `M ${int(m.x, 500)} ${int(m.y, 500)}`;
    case 'button': return `B ${btn} ${m.down ? 1 : 0}`;
    case 'click': return `B ${btn} 1\nB ${btn} 0`;
    case 'scroll': return `W ${int(m.y, 2400)}`;
    case 'text': return typeof m.s === 'string' && m.s ? `T ${Buffer.from(m.s.slice(0, 500)).toString('base64')}` : null;
    case 'key': {
      const vk = vkOf(String(m.k ?? '').toLowerCase());
      const mods = (Array.isArray(m.mods) ? m.mods : []).map((x) => ({ ctrl: 0x11, alt: 0x12, shift: 0x10, win: 0x5b })[x]).filter(Boolean);
      return vk ? `K ${vk}${mods.length ? ` ${mods.join(' ')}` : ''}` : null;
    }
    default: return null;
  }
}

/**
 * Wave Link (Elgato, 3.x): comando del telefono → chiamata JSON-RPC (null se non valido).
 * { t:'wave', mix, ch?, level?, muted? }: con ch il canale in quel mix, senza ch il volume generale del mix.
 */
export function waveCall(m) {
  const id = (v) => (typeof v === 'string' && v.length > 0 && v.length <= 120 ? v : null);
  const mix = id(m?.mix);
  if (m?.t !== 'wave' || !mix) return null;
  const set = {};
  if (m.level !== undefined) set.level = Math.max(0, Math.min(1, Number(m.level) || 0));
  if (typeof m.muted === 'boolean') set.isMuted = m.muted;
  if (!Object.keys(set).length) return null;
  if (m.ch === undefined) return { method: 'setMix', params: { id: mix, ...set } };
  const ch = id(m.ch);
  return ch ? { method: 'setChannel', params: { id: ch, mixes: [{ id: mix, ...set }] } } : null;
}

/** Wave Link sul PC: si collega quando serve e manda lo stato al telefono a ogni cambio (anche fatto dal PC). */
export function waveLink(toPhone, log) {
  // la porta la scrive Wave Link in ws-info.json; accetta solo chi si presenta come Stream Deck
  const port = () => {
    const dir = path.join(process.env.LOCALAPPDATA ?? '', 'Packages');
    const pkg = fs.readdirSync(dir).find((d) => d.startsWith('Elgato.WaveLink_'));
    return JSON.parse(fs.readFileSync(path.join(dir, pkg, 'LocalState', 'ws-info.json'), 'utf8')).port;
  };
  let ws = null; let id = 0; let timer = null;
  const pending = new Map();
  const call = (method, params) => new Promise((resolve) => {
    if (ws?.readyState !== 1) return resolve(null);
    pending.set(++id, resolve);
    ws.send(JSON.stringify({ jsonrpc: '2.0', id, method, ...(params ? { params } : {}) }));
  });
  const state = async () => {
    const [mixes, channels] = await Promise.all([call('getMixes'), call('getChannels')]);
    if (!mixes?.result || !channels?.result) return;
    toPhone({
      t: 'wave',
      mixes: mixes.result.mixes.map((x) => ({ id: x.id, name: x.name, level: x.level, muted: x.isMuted })),
      channels: channels.result.channels.map((c) => ({ id: c.id, name: c.name, mixes: c.mixes.map((x) => ({ id: x.id, level: x.level, muted: x.isMuted })) })),
    });
  };
  const later = () => { clearTimeout(timer); timer = setTimeout(state, 150); };
  let ready = null; // collegamento in corso o fatto (uno solo anche con tanti comandi insieme)
  const connect = () => ready ?? (ready = new Promise((resolve) => {
    try { ws = new WebSocket(`ws://127.0.0.1:${port()}/`, { headers: { Origin: 'streamdeck://' } }); } catch { ready = null; return resolve(false); }
    ws.onopen = () => { log('Collegato a Wave Link'); resolve(true); };
    // Wave Link chiuso: si riprova al prossimo comando
    ws.onclose = () => { ws = null; ready = null; resolve(false); for (const r of pending.values()) r(null); pending.clear(); };
    ws.onmessage = (e) => {
      let m;
      try { m = JSON.parse(e.data); } catch { return; }
      if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } else if (m.method && m.method !== 'levelMeterChanged') later();
    };
  }));
  return async (m) => {
    if (!(await connect())) return toPhone({ t: 'wave', off: true });
    if (m.t === 'wave-get') return state();
    const c = waveCall(m);
    if (c && (await call(c.method, c.params))?.result) later();
  };
}

function main() {
  const file = path.join(process.env.APPDATA ?? os.homedir(), 'Telecomando', 'config.json');
  let cfg;
  try { cfg = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { console.error(`Manca ${file}`); process.exit(1); }
  const log = (...a) => console.log(new Date().toLocaleTimeString('it-IT'), ...a);

  // input.ps1 resta acceso e riceve i comandi: niente ritardi per ogni movimento
  let ps = null;
  const input = () => {
    if (ps && ps.exitCode === null) return ps;
    ps = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(HERE, 'input.ps1')], { stdio: ['pipe', 'ignore', 'inherit'], windowsHide: true });
    ps.on('exit', (code) => log(`input.ps1 chiuso (${code}), riparte al prossimo comando`));
    return ps;
  };
  input();

  const url = `${cfg.url.replace(/\/+$/, '')}/telecomando/ws?role=pc&key=${encodeURIComponent(cfg.key)}&name=${encodeURIComponent(os.hostname())}`;
  let wait = 2000;
  let server = null;
  const wave = waveLink((m) => { if (server?.readyState === 1) server.send(JSON.stringify(m)); }, log);
  const connect = () => {
    const ws = new WebSocket(url);
    server = ws;
    ws.onopen = () => { wait = 2000; log('Collegato al server'); };
    ws.onmessage = (e) => {
      let m;
      try { m = JSON.parse(e.data); } catch { return; }
      if (m.t === 'wave' || m.t === 'wave-get') return void wave(m).catch((err) => log('Wave Link:', err.message));
      const line = toLine(m);
      if (line) input().stdin.write(`${line}\n`);
    };
    // server spento o in aggiornamento: si riprova, sempre più piano (massimo ogni 30 secondi)
    ws.onclose = () => { setTimeout(connect, wait); wait = Math.min(wait * 2, 30000); };
    ws.onerror = () => {};
  };
  connect();
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
