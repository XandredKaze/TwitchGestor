/**
 * YouTube "livello 2": rispondere e moderare nella chat di YouTube con le API ufficiali (gratis, con un tetto
 * giornaliero). Serve un progetto Google Cloud tuo (ID client e segreto, tipo "TV e dispositivi con input
 * limitato") e l'accesso al tuo account con un codice su google.com/device: niente ritorno su localhost,
 * quindi va bene anche sul Raspberry. La lettura della chat resta quella senza account (youtube.js).
 */

import { createLogger } from './logger.js';

const log = createLogger('youtube');
const OAUTH = 'https://oauth2.googleapis.com';
const API = 'https://www.googleapis.com/youtube/v3';
const SCOPE = 'https://www.googleapis.com/auth/youtube';

export class YouTubeApi {
  #device = null;
  #chatIds = new Map(); // video → liveChatId
  #bans = new Map(); // canale bannato → id del ban (per toglierlo)

  /** store: { load(), save(data) } con { clientId, clientSecret, tokens, account } */
  constructor({ store, fetchFn = fetch, onChange = () => {} }) {
    this.store = store;
    this.fetch = fetchFn;
    this.onChange = onChange;
    this.data = { clientId: '', clientSecret: '', tokens: null, account: '', ...(store.load() ?? {}) };
    this.videoId = ''; // la live che sta leggendo youtube.js
  }

  get configured() { return Boolean(this.data.clientId && this.data.clientSecret); }
  get connected() { return Boolean(this.data.tokens?.refresh_token); }

  state() {
    return { configured: this.configured, connected: this.connected, account: this.data.account, clientId: this.data.clientId, device: this.deviceStatus() };
  }

  #save() { this.store.save(this.data); this.onChange(); }

  setClient(clientId, clientSecret) {
    const id = String(clientId ?? '').trim();
    const secret = String(clientSecret ?? '').trim();
    if (id !== this.data.clientId || (secret && secret !== this.data.clientSecret)) this.data.tokens = null; // altro progetto: nuovo accesso
    this.data.clientId = id;
    if (secret) this.data.clientSecret = secret;
    this.#save();
  }

  logout() {
    this.data.tokens = null;
    this.data.account = '';
    this.#device = null;
    this.#save();
  }

  // ---------- accesso con codice (google.com/device) ----------

  async startDevice() {
    if (!this.configured) throw Object.assign(new Error('Prima scrivi ID client e segreto del tuo progetto Google'), { status: 400 });
    const res = await this.fetch(`${OAUTH}/device/code`, { method: 'POST', body: new URLSearchParams({ client_id: this.data.clientId, scope: SCOPE }) });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(`Google non dà il codice: ${d.error_description ?? d.error ?? res.status}`), { status: 400 });
    clearTimeout(this.#device?.timer);
    this.#device = { code: d.user_code, uri: d.verification_url ?? 'https://www.google.com/device', deviceCode: d.device_code, interval: Math.max(2, Number(d.interval) || 5) * 1000, until: Date.now() + (Number(d.expires_in) || 1800) * 1000, state: 'pending', error: '' };
    this.#poll(this.#device);
    return this.deviceStatus();
  }

  deviceStatus() {
    const d = this.#device;
    return d ? { state: d.state, code: d.code, uri: d.uri, error: d.error, account: this.data.account } : { state: 'none' };
  }

  #poll(d) {
    d.timer = setTimeout(async () => {
      if (this.#device !== d || d.state !== 'pending') return;
      if (Date.now() > d.until) { d.state = 'expired'; this.onChange(); return; }
      try {
        const res = await this.fetch(`${OAUTH}/token`, { method: 'POST', body: new URLSearchParams({ client_id: this.data.clientId, client_secret: this.data.clientSecret, device_code: d.deviceCode, grant_type: 'urn:ietf:params:oauth:grant-type:device_code' }) });
        const t = await res.json().catch(() => ({}));
        if (res.ok) {
          this.#setTokens(t);
          this.data.account = await this.#accountName().catch(() => '');
          d.state = 'done';
          this.#save();
          log.info(`Account YouTube collegato${this.data.account ? `: ${this.data.account}` : ''}`);
          return;
        }
        if (t.error === 'authorization_pending' || t.error === 'slow_down') { if (t.error === 'slow_down') d.interval += 5000; this.#poll(d); return; }
        d.state = t.error === 'access_denied' ? 'declined' : t.error === 'expired_token' ? 'expired' : 'error';
        d.error = t.error_description ?? t.error ?? String(res.status);
        this.onChange();
      } catch (err) {
        log.warn(`Accesso YouTube: ${err.message}`);
        this.#poll(d);
      }
    }, d.interval);
  }

  #setTokens(t) {
    this.data.tokens = { access_token: t.access_token, refresh_token: t.refresh_token ?? this.data.tokens?.refresh_token, expires_at: Date.now() + ((Number(t.expires_in) || 3600) - 60) * 1000 };
  }

  async #token() {
    const t = this.data.tokens;
    if (!t?.refresh_token) throw new Error('account YouTube non collegato');
    if (t.access_token && Date.now() < t.expires_at) return t.access_token;
    const res = await this.fetch(`${OAUTH}/token`, { method: 'POST', body: new URLSearchParams({ client_id: this.data.clientId, client_secret: this.data.clientSecret, refresh_token: t.refresh_token, grant_type: 'refresh_token' }) });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (d.error === 'invalid_grant') { this.data.tokens = null; this.#save(); throw new Error('accesso a YouTube scaduto: ricollega l\'account dalla scheda Chat'); }
      throw new Error(`rinnovo accesso YouTube: ${d.error ?? res.status}`);
    }
    this.#setTokens(d);
    this.store.save(this.data);
    return this.data.tokens.access_token;
  }

  async #call(method, path, body) {
    const res = await this.fetch(`${API}${path}`, {
      method,
      headers: { Authorization: `Bearer ${await this.#token()}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (res.status === 204) return {};
    const d = await res.json().catch(() => ({}));
    if (!res.ok) {
      const reason = d.error?.errors?.[0]?.reason ?? '';
      const msg = reason === 'quotaExceeded' ? 'limite giornaliero di YouTube raggiunto (riparte domani)' : d.error?.message ?? `YouTube ${res.status}`;
      throw Object.assign(new Error(msg), { status: res.status, reason });
    }
    return d;
  }

  async #accountName() {
    const d = await this.#call('GET', '/channels?part=snippet&mine=true');
    return d.items?.[0]?.snippet?.title ?? '';
  }

  async #chatId() {
    if (!this.videoId) throw new Error('non sei in live su YouTube');
    const cached = this.#chatIds.get(this.videoId);
    if (cached) return cached;
    const d = await this.#call('GET', `/videos?part=liveStreamingDetails&id=${encodeURIComponent(this.videoId)}`);
    const id = d.items?.[0]?.liveStreamingDetails?.activeLiveChatId;
    if (!id) throw new Error('la chat di questa live non è attiva');
    this.#chatIds.set(this.videoId, id);
    return id;
  }

  // ---------- chat: scrivere e moderare ----------

  /** Scrive in chat (YouTube accetta al massimo 200 caratteri). */
  async send(text) {
    const t = String(text ?? '').trim();
    if (!t) return;
    await this.#call('POST', '/liveChat/messages?part=snippet', { snippet: { liveChatId: await this.#chatId(), type: 'textMessageEvent', textMessageDetails: { messageText: t.length > 200 ? `${t.slice(0, 199)}…` : t } } });
  }

  /**
   * Cancella un messaggio. La chat letta senza account ha id diversi da quelli delle API: si cerca tra gli
   * ultimi messaggi quello con lo stesso autore e lo stesso testo.
   */
  async remove(msg) {
    const chat = await this.#chatId();
    const d = await this.#call('GET', `/liveChat/messages?part=snippet&maxResults=200&liveChatId=${encodeURIComponent(chat)}`);
    const norm = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
    const hit = [...(d.items ?? [])].reverse().find((m) => m.snippet?.authorChannelId === msg.channelId && norm(m.snippet?.displayMessage) === norm(msg.text))
      ?? [...(d.items ?? [])].reverse().find((m) => m.snippet?.authorChannelId === msg.channelId);
    if (!hit) throw new Error('messaggio non trovato su YouTube');
    await this.#call('DELETE', `/liveChat/messages?id=${encodeURIComponent(hit.id)}`);
  }

  async timeout(channelId, seconds) {
    const d = await this.#call('POST', '/liveChat/bans?part=snippet', { snippet: { liveChatId: await this.#chatId(), type: 'temporary', banDurationSeconds: Math.max(10, Math.round(seconds)), bannedUserDetails: { channelId } } });
    if (d.id) this.#bans.set(channelId, d.id);
  }

  async ban(channelId) {
    const d = await this.#call('POST', '/liveChat/bans?part=snippet', { snippet: { liveChatId: await this.#chatId(), type: 'permanent', bannedUserDetails: { channelId } } });
    if (d.id) this.#bans.set(channelId, d.id);
  }

  async unban(channelId) {
    const id = this.#bans.get(channelId);
    if (!id) throw new Error('su YouTube si toglie solo un ban dato in questa sessione (gli altri da YouTube Studio)');
    await this.#call('DELETE', `/liveChat/bans?id=${encodeURIComponent(id)}`);
    this.#bans.delete(channelId);
  }
}
