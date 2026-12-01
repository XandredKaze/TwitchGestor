// Scheda "Chat": aspetto e filtri della chat da mettere in OBS (pagina /chat).
// Le modifiche si salvano da sole (dopo mezzo secondo) e l'anteprima si aggiorna subito.
(function () {
  const { el } = window.TG;
  const $ = (id) => document.getElementById(id);
  let settings = null;
  let state = null;
  let saveT = 0;
  let loaded = false;

  const STYLES = [
    ['classic', 'Classico', 'Nome colorato e testo, come su Twitch.'],
    ['boxes', 'Riquadri', 'Ogni messaggio nel suo riquadro, nome sopra.'],
    ['brutal', 'Brutalism', 'Come il tema: monospazio, linee bianche, lilla.'],
  ];
  const LIFETIMES = [[0, 'Restano sempre'], [15, 'Spariscono dopo 15 s'], [30, 'Dopo 30 s'], [60, 'Dopo 1 minuto'], [120, 'Dopo 2 minuti'], [300, 'Dopo 5 minuti']];

  function preview() {
    $('chat-preview').contentWindow?.postMessage({ type: 'settings', settings }, location.origin);
  }
  function change(fn, { rerender = false } = {}) {
    fn(settings);
    preview();
    if (rerender) render();
    clearTimeout(saveT);
    saveT = setTimeout(async () => {
      const res = await window.TG.api('/api/chat-overlay', { method: 'PUT', body: { chatOverlay: settings } });
      if (res) settings = { ...settings, hiddenUsers: res.chatOverlay.hiddenUsers };
    }, 500);
  }

  // piccoli costruttori di campi
  const field = (label, control, hint) => el('label', { className: 'field' }, el('span', { className: 'field-label' }, label), control, hint ? el('span', { className: 'hint' }, hint) : null);
  const check = (label, key) => el('label', { className: 'check' },
    el('input', { type: 'checkbox', checked: settings[key] !== false && Boolean(settings[key] ?? true), onchange: (e) => change((s) => { s[key] = e.target.checked; }) }), label);
  const select = (key, options, numeric = false, rerender = false) => {
    const sel = el('select', { onchange: (e) => change((s) => { s[key] = numeric ? Number(e.target.value) : e.target.value; }, { rerender }) },
      ...options.map(([v, l]) => el('option', { value: String(v) }, l)));
    sel.value = String(settings[key]);
    return sel;
  };
  const colorInput = (key) => el('input', { type: 'color', value: settings[key], oninput: (e) => change((s) => { s[key] = e.target.value; }) });
  function range(key, min, max, step, fmt) {
    const out = el('output', {}, fmt(settings[key]));
    const input = el('input', { type: 'range', min: String(min), max: String(max), step: String(step), value: String(settings[key]), oninput: (e) => {
      out.textContent = fmt(Number(e.target.value));
      change((s) => { s[key] = Number(e.target.value); });
    } });
    return el('div', { className: 'range' }, input, out);
  }
  const card = (title, ...children) => el('section', { className: 'panel chat-card' }, el('h2', {}, title), ...children);

  function render() {
    const fonts = [...new Set(['Poppins', ...(window.FONT_CATALOG ?? []).map((f) => f.name), ...(window.SYSTEM_FONTS ?? [])])];
    const fontSel = el('select', { onchange: (e) => change((s) => { s.font = e.target.value; }) }, ...fonts.map((f) => el('option', { value: f }, f)));
    fontSel.value = settings.font;
    fontSel.disabled = settings.style === 'brutal';

    const botName = state?.chatAccount?.kind === 'bot' ? state.chatAccount.user.login : 'Wolfery';
    const userInput = el('input', { type: 'text', placeholder: 'nome dell\'account', maxlength: '25' });
    const users = el('div', { className: 'chips' }, ...(settings.hiddenUsers ?? []).map((u) => el('span', { className: 'mod-word' }, el('b', {}, u),
      el('button', { type: 'button', className: 'mod-x', title: `Mostra di nuovo ${u}`, onclick: () => change((s) => { s.hiddenUsers = s.hiddenUsers.filter((x) => x !== u); }, { rerender: true }) }, '✕'))));

    $('chat-settings').replaceChildren(
      youtubeCard(),
      card('Stile',
        el('div', { className: 'chat-styles' }, ...STYLES.map(([id, name, desc]) => el('button', {
          type: 'button', className: `chat-style ${settings.style === id ? 'active' : ''}`, 'aria-pressed': String(settings.style === id),
          onclick: () => change((s) => { s.style = id; }, { rerender: true }),
        }, el('b', {}, name), el('span', {}, desc)))),
        el('div', { className: 'grid-2' },
          field('Entrata dei messaggi', select('animation', [['slide', 'Scivolano dentro'], ['fade', 'Dissolvenza'], ['none', 'Nessuna']])),
          field('Allineamento', select('align', [['left', 'A sinistra'], ['right', 'A destra']]))),
        check('Messaggi nuovi in alto (invece che in basso)', 'newestOnTop')),
      card('Testo',
        field('Font', fontSel, settings.style === 'brutal' ? 'Con Brutalism il font è quello del tema.' : null),
        field('Dimensione', range('fontSize', 12, 48, 1, (v) => `${v}px`)),
        el('div', { className: 'grid-2' },
          field('Colore del testo', colorInput('textColor')),
          field('Nomi', select('nameColorMode', [['twitch', 'Colore scelto su Twitch'], ['fixed', 'Tutti dello stesso colore']], false, true))),
        settings.nameColorMode === 'fixed' ? field('Colore dei nomi', colorInput('nameColor')) : null,
        check('Ombra dietro al testo (si legge su ogni sfondo)', 'textShadow'),
        check('Mostra i badge (abbonato, moderatore, VIP…)', 'showBadges')),
      card('Sfondo e durata',
        el('div', { className: 'grid-2' },
          field('Sfondo dei messaggi', colorInput('background')),
          field('Opacità dello sfondo', range('backgroundOpacity', 0, 1, 0.05, (v) => `${Math.round(v * 100)}%`))),
        el('div', { className: 'grid-2' },
          field('Messaggi a schermo (massimo)', el('input', { type: 'number', min: '1', max: '100', value: String(settings.maxMessages), oninput: (e) => { const n = Number(e.target.value); if (n >= 1) change((s) => { s.maxMessages = Math.min(100, n); }); } })),
          field('Quanto restano', select('lifetime', LIFETIMES, true)))),
      card('Cosa non mostrare',
        el('label', { className: 'check' }, el('input', { type: 'checkbox', checked: settings.hideBot !== false, onchange: (e) => change((s) => { s.hideBot = e.target.checked; }) }),
          el('span', {}, 'Nascondi i messaggi del bot ', el('b', {}, botName), ' (ringraziamenti, risposte ai comandi, avvisi)')),
        check('Nascondi i comandi (messaggi che iniziano con "!")', 'hideCommands'),
        el('p', { className: 'muted small' }, 'I messaggi con parole bannate, cancellati dai moderatori o di chi riceve timeout/ban spariscono anche da qui.'),
        field('Nascondi anche questi account (es. altri bot)', el('form', {
          className: 'chat-add-user',
          onsubmit: (e) => {
            e.preventDefault();
            const u = userInput.value.trim().replace(/^@/, '').toLowerCase();
            if (!/^\w{2,25}$/.test(u)) return;
            userInput.value = '';
            change((s) => { s.hiddenUsers = [...new Set([...(s.hiddenUsers ?? []), u])]; }, { rerender: true });
          },
        }, userInput, el('button', { type: 'submit', className: 'small-btn' }, '＋ Aggiungi'))),
        users),
    );
  }

  // chat di YouTube insieme a quella di Twitch (solo lettura, senza account)
  let yt = null;
  function youtubeCard() {
    const input = el('input', { type: 'text', placeholder: '@iltuocanale oppure il link della live', value: yt?.channel ?? '', maxlength: '200' });
    const st = state?.sources?.youtube ?? 'disattivato';
    const label = { connesso: '✅ Collegata: i messaggi arrivano nella chat di OBS', 'non in live': '⏸ Non sei in live su YouTube: ricontrollo ogni 2 minuti', errore: `⚠️ ${yt?.error || 'YouTube non risponde'}: riprovo tra 2 minuti`, disattivato: 'Spenta' }[st] ?? st;
    const save = async (channel) => { const r = await window.TG.api('/api/youtube', { method: 'PUT', body: { channel } }); if (r) { yt = r; render(); } };
    return card('Chat di YouTube',
      el('p', { className: 'muted small' }, 'Se fai la live anche su YouTube: i suoi messaggi compaiono qui insieme a quelli di Twitch (con ▶ rosso), le Super Chat e i nuovi membri diventano alert. Senza account: basta il nome del canale.'),
      el('form', { className: 'chat-add-user', onsubmit: (e) => { e.preventDefault(); save(input.value); } },
        input, el('button', { type: 'submit', className: 'small-btn primary' }, 'Salva'),
        yt?.channel ? el('button', { type: 'button', className: 'small-btn', onclick: () => save('') }, 'Spegni') : null),
      el('p', { className: 'small' }, label),
      ytApiBox(st));
  }

  // livello 2: rispondere ai comandi e moderare anche su YouTube (account Google collegato con un codice)
  let ytDevice = null;
  let ytTimer = 0;
  function ytApiBox(st) {
    const api = yt?.api ?? {};
    if (api.connected) {
      return el('div', { className: 'yt-api' },
        el('p', { className: 'small' }, el('b', {}, `✅ Account YouTube collegato${api.account ? `: ${api.account}` : ''}. `), 'Comandi e parole bannate valgono anche su YouTube (le risposte le scrive questo account).'),
        el('div', { className: 'row' },
          el('button', { type: 'button', className: 'small-btn', disabled: st !== 'connesso', title: st !== 'connesso' ? 'Solo durante una live su YouTube' : '',
            onclick: async () => { if (await window.TG.api('/api/youtube/test', { body: {} })) alert('Messaggio di prova scritto nella chat di YouTube.'); } }, '✉ Scrivi un messaggio di prova'),
          el('button', { type: 'button', className: 'small-btn', onclick: async () => { if (!confirm('Scollegare l\'account YouTube? La chat resta in sola lettura.')) return; const r = await window.TG.api('/api/youtube/logout', { body: {} }); if (r) { yt = r; render(); } } }, 'Scollega')),
        el('p', { className: 'muted small' }, 'YouTube concede ogni giorno un numero limitato di azioni gratuite (qualche centinaio tra risposte, cancellazioni e ban): per una live normale bastano.'));
    }
    const idIn = el('input', { type: 'text', placeholder: 'ID client (…apps.googleusercontent.com)', value: api.clientId ?? '' });
    const secretIn = el('input', { type: 'password', placeholder: api.configured ? 'Segreto client (già salvato)' : 'Segreto client', autocomplete: 'off' });
    const device = ytDevice?.state === 'pending'
      ? el('div', { className: 'yt-device' },
        el('p', {}, '1. Apri ', el('a', { href: ytDevice.uri, target: '_blank', rel: 'noopener' }, el('b', {}, 'google.com/device')), ' (anche dal telefono) con l\'account del canale YouTube.'),
        el('p', {}, '2. Scrivi questo codice:'), el('div', { className: 'device-code' }, ytDevice.code),
        el('p', {}, '3. Scegli il canale e premi ', el('b', {}, 'Consenti'), '. Se Google avvisa che l\'app non è verificata: ', el('b', {}, 'Avanzate → Vai a … (non sicura)'), ' (l\'app è la tua).'),
        el('p', { className: 'muted small' }, '⏳ Aspetto…'))
      : ytDevice && ytDevice.state !== 'done' ? el('p', { className: 'small mu-warn' }, `Non è andato: ${ytDevice.error || ytDevice.state}. Riprova.`) : null;
    return el('details', { className: 'yt-api', open: Boolean(ytDevice) || undefined },
      el('summary', {}, el('b', {}, 'Rispondere e moderare anche su YouTube'), el('span', { className: 'muted small' }, ' (facoltativo: serve il tuo account Google)')),
      el('p', { className: 'small' }, 'Per far rispondere ai comandi e applicare le parole bannate anche su YouTube serve un "progetto" Google tuo, gratis. Si fa una volta sola (10 minuti):'),
      el('ol', { className: 'small yt-steps' },
        el('li', {}, 'Apri ', el('a', { href: 'https://console.cloud.google.com/projectcreate', target: '_blank', rel: 'noopener' }, 'console.cloud.google.com'), ' con il tuo account Google e crea un progetto (nome: TwitchGestor).'),
        el('li', {}, 'Menu ☰ → ', el('b', {}, 'API e servizi → Libreria'), ': cerca ', el('b', {}, 'YouTube Data API v3'), ' e premi ', el('b', {}, 'Abilita'), '.'),
        el('li', {}, el('b', {}, 'API e servizi → Schermata consenso OAuth'), ' (o "Google Auth Platform"): tipo ', el('b', {}, 'Esterno'), ', nome TwitchGestor, la tua email. Poi in ', el('b', {}, 'Pubblico'), ' premi ', el('b', {}, 'Pubblica app'), ' (così l\'accesso non scade dopo 7 giorni; non serve la verifica di Google per usarla tu).'),
        el('li', {}, el('b', {}, 'Credenziali → Crea credenziali → ID client OAuth'), ', tipo ', el('b', {}, 'TV e dispositivi con input limitato'), '. Copia qui sotto ', el('b', {}, 'ID client'), ' e ', el('b', {}, 'Segreto client'), '.')),
      el('form', { className: 'yt-client', onsubmit: async (e) => {
        e.preventDefault();
        const r = await window.TG.api('/api/youtube/client', { method: 'PUT', body: { clientId: idIn.value, clientSecret: secretIn.value } });
        if (r) { yt = r; render(); }
      } }, idIn, secretIn, el('button', { type: 'submit', className: 'small-btn' }, 'Salva')),
      api.configured ? el('button', { type: 'button', className: 'small-btn primary', onclick: ytLogin }, '🔑 Collega l\'account YouTube') : null,
      device);
  }
  async function ytLogin() {
    clearTimeout(ytTimer);
    ytDevice = await window.TG.api('/api/youtube/device', { body: {} });
    render();
    const poll = async () => {
      const d = await window.TG.api('/api/youtube/device', { method: 'GET', quiet: true });
      if (d) ytDevice = d;
      if (d?.state === 'pending') { ytTimer = setTimeout(poll, 3000); return; }
      yt = await window.TG.api('/api/youtube', { method: 'GET', quiet: true });
      if (d?.state === 'done') ytDevice = null;
      render();
    };
    if (ytDevice?.state === 'pending') ytTimer = setTimeout(poll, 3000);
  }

  async function load() {
    yt = await window.TG.api('/api/youtube', { method: 'GET', quiet: true });
    const data = await window.TG.api('/api/config', { method: 'GET' });
    if (!data) return;
    settings = { ...data.defaults.chatOverlay, ...data.config.chatOverlay };
    loaded = true;
    render();
    preview();
  }

  $('chat-preview').addEventListener('load', () => { if (settings) preview(); });
  window.addEventListener('tg:state', (e) => {
    const first = !state;
    const ytBefore = state?.sources?.youtube;
    state = e.detail;
    if (loaded && (first || ytBefore !== state.sources?.youtube)) render();
  });
  window.addEventListener('chat:open', () => { if (!loaded) load(); else preview(); });
  if (!$('tab-chat').hidden) load();
})();
