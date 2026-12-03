# TwitchGestor su un telefono Android (Termux)

TwitchGestor, Howl-UP e Musicante possono girare su un vecchio telefono Android con **Termux**, al posto del
Raspberry. Servono: Termux e Termux:Boot (da F-Droid), il telefono sempre acceso e in carica, sulla rete di casa.

## 1. Installazione
Da Termux (anche via SSH dal PC):

```
curl -fsSL https://raw.githubusercontent.com/XandredKaze/TwitchGestor/main/scripts/termux/install.sh -o install.sh
bash install.sh cullary-xandred.duckdns.org 16443
```

Senza dominio (`bash install.sh`) funziona solo in casa. Lo script installa i pacchetti (Node.js, ffmpeg, Python per
yt-dlp), scarica TwitchGestor in `~/twitchgestor`, crea i servizi `twitchgestor`, `howlup`, `musicante` e
`twitchgestor-update` (runit, come gli altri di Termux: `sv status twitchgestor`) e alla fine scrive gli indirizzi.

TwitchGestor usa la porta **3300** (la 3000 sul telefono la usa Cullary); Howl-UP 3100, Musicante 3200.
I registri stanno in `$PREFIX/var/log/sv/<servizio>/current`.

## 2. Indirizzi da fuori in https (facoltativo)
```
bash ~/twitchgestor/scripts/termux/caddy-setup.sh cullary-xandred.duckdns.org
```
Chiede a Let's Encrypt un certificato per `*.cullary-xandred.duckdns.org` (verifica DNS su DuckDNS, come per
Cullary) e aggiunge al Caddyfile `gestor.`, `howlup.` e `musica.` sulla stessa porta di Cullary: nessuna regola
nuova sulla iliadbox. Il certificato si rinnova da solo ogni notte. Tailscale non serve più.

## 3. Trasloco dal Raspberry
1. Sul Raspberry: dashboard → ⚙ Sistema → **Esporta** (copia di sicurezza).
2. Sul telefono: dashboard → ⚙ Sistema → **Importa** quel file. Password della dashboard e porte restano quelle
   del telefono; account Twitch/YouTube, impostazioni, agenda e dati arrivano dal Raspberry.
3. Musica e grafiche (non sono nella copia): sul telefono
   `bash ~/twitchgestor/scripts/termux/copy-from-raspberry.sh xandred@twitchgestor.local`
4. In OBS cambia l'indirizzo delle fonti browser in `http://192.168.1.140:3300/…`; in Silver e in Musicante
   Player scrivi l'indirizzo `192.168.1.140:3300`.

## 4. Una volta sola: niente processi chiusi da Android
Android 12+ chiude i processi "figli" di Termux (yt-dlp e ffmpeg di Musicante). Dal PC, con il telefono in USB:
```
adb shell "settings put global settings_enable_monitor_phantom_procs false"
```
(su Android 14 è anche in Opzioni sviluppatore → "Disattiva limitazioni processi secondari").

## Cosa non c'è rispetto al Raspberry
- La **cartella condivisa** di Windows (Samba): Android senza root non può usare la porta 445. La musica si
  aggiunge da Musicante o caricandola dalla dashboard.
- Il nome `twitchgestor.local`: Silver e i lettori vogliono l'indirizzo del telefono (192.168.1.140:3300).
