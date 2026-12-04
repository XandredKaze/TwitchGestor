/**
 * Telecomando del PC: il telefono (pagina /telecomando) fa da touchpad e tastiera, il server fa da ponte,
 * il programmino sul PC (telecomando/pc.mjs) muove mouse e tastiera.
 * Il PC si collega lui al server (nessuna porta aperta sul PC) con una chiave sua, diversa dalla password.
 */
import fs from 'node:fs';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { WebSocketServer } from 'ws';

const same = (a, b) => {
  const x = Buffer.from(String(a ?? ''));
  const y = Buffer.from(String(b ?? ''));
  return x.length === y.length && timingSafeEqual(x, y);
};
// cosa può mandare il telefono (il resto si scarta)
const TYPES = new Set(['move', 'button', 'click', 'scroll', 'text', 'key', 'wave', 'wave-get']);

export function createTelecomando({ file, isPhone, log = () => {} }) {
  let key = '';
  try { key = JSON.parse(fs.readFileSync(file, 'utf8')).pcKey ?? ''; } catch { /* prima volta */ }
  if (!/^[a-f0-9]{48}$/.test(key)) {
    key = randomBytes(24).toString('hex');
    fs.writeFileSync(file, JSON.stringify({ pcKey: key }));
  }
  const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
  const phones = new Set();
  let pc = null; // un PC alla volta: l'ultimo collegato

  const status = () => ({ t: 'pc', online: Boolean(pc), name: pc?.name ?? '' });
  const toPhones = (m) => { const d = JSON.stringify(m); for (const p of phones) if (p.readyState === p.OPEN) p.send(d); };

  function upgrade(req, socket, head, url) {
    const role = url.searchParams.get('role');
    const ok = role === 'pc' ? same(url.searchParams.get('key'), key) : role === 'phone' && isPhone(req, url);
    if (!ok) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      return socket.destroy();
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      if (role === 'pc') {
        pc?.close(4000, 'sostituito');
        pc = ws;
        ws.name = String(url.searchParams.get('name') ?? 'PC').slice(0, 40);
        log.info?.(`Telecomando: collegato il PC ${ws.name}`);
        ws.on('close', () => { if (pc === ws) { pc = null; toPhones(status()); } });
        // dal PC ai telefoni passa solo lo stato di Wave Link (volumi e muto)
        ws.on('message', (data) => {
          let m;
          try { m = JSON.parse(String(data)); } catch { return; }
          if (pc === ws && m?.t === 'wave') toPhones(m);
        });
        toPhones(status());
        return;
      }
      phones.add(ws);
      ws.send(JSON.stringify(status()));
      ws.on('close', () => phones.delete(ws));
      ws.on('message', (data) => {
        let m;
        try { m = JSON.parse(String(data)); } catch { return; }
        if (!m || !TYPES.has(m.t) || !pc || pc.readyState !== pc.OPEN) return;
        pc.send(JSON.stringify(m));
      });
    });
  }

  const timer = setInterval(() => { for (const ws of wss.clients) ws.ping(); }, 25000);
  timer.unref?.();
  return { upgrade, key: () => key, status, close: () => { clearInterval(timer); for (const ws of wss.clients) ws.terminate(); } };
}
