/**
 * Telecomando – programmino sul PC (Windows): si collega al server (TwitchGestor) e muove mouse e tastiera
 * quando usi la pagina /telecomando sul telefono. Nessuna porta aperta sul PC: è lui che chiama il server.
 *
 * Impostazioni in %APPDATA%\Telecomando\config.json: { "url": "ws://192.168.1.140:3300", "key": "<chiave del PC>" }
 * (la chiave è in Servizi → Telecomando, oppure GET /api/telecomando con la password della dashboard).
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
  const connect = () => {
    const ws = new WebSocket(url);
    ws.onopen = () => { wait = 2000; log('Collegato al server'); };
    ws.onmessage = (e) => {
      let m;
      try { m = JSON.parse(e.data); } catch { return; }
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
