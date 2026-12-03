//go:build windows

package main

// Aggiornarsi da soli: scaricare da Gestor, controllare l'impronta, sostituire il programma e ripartire.
// Un programma in uso su Windows non si può sovrascrivere, ma si può rinominare: Silver.exe → Silver.exe.old,
// il nuovo prende il suo posto, parte con --updated e la versione vecchia si chiude (poi .old si cancella).

import (
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"golang.org/x/sys/windows"
)

// afterStart: l'impronta di sé stesso; dopo un aggiornamento cancella la versione vecchia e lo dice
func (a *app) afterStart(updated bool) {
	exe, _ := os.Executable()
	h := fileHash(exe)
	a.post <- func() { a.myHash = h }
	if updated {
		for i := 0; i < 20; i++ {
			if err := os.Remove(exe + ".old"); err == nil || os.IsNotExist(err) {
				break
			}
			time.Sleep(time.Second)
		}
		time.Sleep(2 * time.Second)
		a.post <- func() {
			a.brain.Reply(time.Now(), "Aggiornato alla versione "+appVersion+". Si sente la differenza, vero?")
		}
	}
	// il Player: cancella la versione vecchia lasciata da un aggiornamento
	if p := readPlayerConf().Exe; p != "" {
		_ = os.Remove(p + ".old")
	}
}

// onExeVersions: cosa offre Gestor (ogni 20 secondi). Se Silver o Musicante Player hanno una versione nuova
// si aggiornano da soli: mai in live, il Player solo quando è chiuso; un tentativo al massimo ogni 30 minuti.
func (a *app) onExeVersions(silver, player, version string) {
	a.newSilver, a.newPlayer, a.newVersion = silver, player, version
	key := silver + "|" + player
	if a.myHash == "" || a.updating || a.live.Load() || a.cfg.OfferedUpdate == key || time.Since(a.autoTry) < 30*time.Minute {
		return
	}
	base := a.gestorBase()
	if base == "" {
		return
	}
	a.autoTry = time.Now()
	a.updating = true
	myHash := a.myHash
	go func() {
		exe, _ := os.Executable()
		playerExe := readPlayerConf().Exe
		playerOld := player != "" && playerExe != "" && fileHash(playerExe) != player
		playerBusy := playerOld && playerRunning() // lo stai usando: si aggiorna quando è chiuso
		ok, restart := true, false
		var msgs []string
		if playerOld && !playerBusy {
			if m, err := updatePlayer(base, player); err != nil {
				ok = false
			} else {
				msgs = append(msgs, m)
			}
		}
		if silver != "" && silver != myHash {
			data, err := downloadExe(base + "/scarica/Silver.exe")
			if err == nil && len(data) >= 1<<20 && bytesHash(data) == silver && replaceExe(exe, data) == nil {
				restart = true
			} else {
				ok = false
			}
		}
		a.post <- func() {
			a.updating = false
			if ok && !playerBusy {
				a.cfg.OfferedUpdate = key
				a.cfg.save()
			}
			if len(msgs) > 0 {
				a.chat.Add("silver", strings.Join(msgs, "\n"))
			}
			if restart {
				a.restartUpdated() // la versione nuova riparte e dice "Aggiornato alla versione …"
			}
		}
	}()
}

func (a *app) updateAction(choice string) bool {
	if !strings.HasPrefix(choice, "x:update:") {
		return false
	}
	switch strings.TrimPrefix(choice, "x:update:") {
	case "silver":
		a.updateCmd("silver")
	}
	return true
}

func downloadExe(url string) ([]byte, error) {
	res, err := (&http.Client{Timeout: 3 * time.Minute}).Get(url)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	if res.StatusCode != 200 {
		return nil, fmt.Errorf("%s", res.Status)
	}
	return io.ReadAll(io.LimitReader(res.Body, 200<<20))
}

// replaceExe: il nuovo programma al posto di quello vecchio (che può essere in uso: si rinomina)
func replaceExe(path string, data []byte) error {
	tmp := path + ".new"
	if err := os.WriteFile(tmp, data, 0o755); err != nil {
		return err
	}
	_ = os.Remove(path + ".old")
	if err := os.Rename(path, path+".old"); err != nil && !os.IsNotExist(err) {
		os.Remove(tmp)
		return err
	}
	if err := os.Rename(tmp, path); err != nil {
		_ = os.Rename(path+".old", path) // si rimette com'era
		return err
	}
	return nil
}

func (a *app) updateCmd(what string) {
	if what == "version" {
		a.reply("Sono la versione " + appVersion + ".")
		return
	}
	base := a.gestorBase()
	if base == "" {
		a.reply(noGestor)
		return
	}
	if a.updating {
		a.reply("Mi sto già aggiornando.")
		return
	}
	a.updating = true
	a.brain.Thinking = "Controllo gli aggiornamenti…"
	wantSilver, wantPlayer := a.newSilver, a.newPlayer // le impronte dichiarate da Gestor
	key := a.cfg.Key
	go func() {
		var msgs []string
		// prima TwitchGestor sul Raspberry: se su GitHub c'è una versione nuova si aggiorna lui,
		// e poi da lì arriva anche la versione nuova di Silver e del Player
		s, p, note := a.updateGestorFirst(base, key)
		if s != "" {
			wantSilver, wantPlayer = s, p
		}
		if note != "" {
			msgs = append(msgs, note)
		}
		restart := false
		var playerErr, silverErr error
		if what == "player" || what == "all" {
			var m string
			m, playerErr = updatePlayer(base, wantPlayer)
			msgs = append(msgs, m)
		}
		if what == "silver" || what == "all" {
			data, err := downloadExe(base + "/scarica/Silver.exe")
			switch {
			case err != nil:
				silverErr = err
			case len(data) < 1<<20:
				silverErr = fmt.Errorf("file troppo piccolo")
			case wantSilver != "" && bytesHash(data) != wantSilver:
				silverErr = fmt.Errorf("il file scaricato non è integro")
			default:
				exe, _ := os.Executable()
				if bytesHash(data) == fileHash(exe) {
					msgs = append(msgs, "Io sono già aggiornato (versione "+appVersion+").")
				} else if err := replaceExe(exe, data); err != nil {
					silverErr = err
				} else {
					restart = true
				}
			}
		}
		a.post <- func() {
			a.brain.Thinking = ""
			a.updating = false
			if playerErr != nil {
				msgs = append(msgs, "Musicante Player non si è aggiornato: "+playerErr.Error()+".")
			}
			if silverErr != nil {
				msgs = append(msgs, "Non riesco ad aggiornarmi: "+silverErr.Error()+". Riscaricami da TwitchGestor (⚙ Sistema → 🧰 Tools).")
			}
			if restart {
				a.chat.Add("silver", strings.TrimSpace(strings.Join(msgs, "\n")+"\nMi aggiorno e torno subito."))
				a.brain.Reply(time.Now(), "Mi aggiorno. Torno tra un attimo.")
				a.restartUpdated()
				return
			}
			a.reply(strings.Join(msgs, "\n"))
		}
	}()
}

// restartUpdated: parte la versione nuova e questa si chiude
func (a *app) restartUpdated() {
	go func() {
		time.Sleep(1500 * time.Millisecond)
		a.post <- func() {
			exe, _ := os.Executable()
			windows.CloseHandle(mutexHandle) // la nuova deve poter partire
			cmd := exec.Command(exe, "--updated")
			if err := cmd.Start(); err != nil {
				a.reply("Non riesco a ripartire: aprimi tu (" + err.Error() + ").")
				return
			}
			a.quitAt = time.Now()
		}
	}()
}

// updatePlayer: scarica Musicante Player nuovo; se è aperto lo chiude, lo sostituisce e lo riapre
func updatePlayer(base, want string) (string, error) {
	conf := readPlayerConf()
	if conf.Exe == "" {
		return "", fmt.Errorf("non so dove sta (aprilo una volta)")
	}
	data, err := downloadExe(base + "/scarica/MusicantePlayer.exe")
	if err != nil {
		return "", err
	}
	if want != "" && bytesHash(data) != want {
		return "", fmt.Errorf("il file scaricato non è integro")
	}
	if bytesHash(data) == fileHash(conf.Exe) {
		return "Musicante Player è già aggiornato.", nil
	}
	wasOpen := playerRunning()
	if wasOpen {
		for _, w := range visibleWindows() {
			if strings.EqualFold(w.exe, "MusicantePlayer") {
				pPostMessage.Call(w.hwnd, wmClose, 0, 0)
			}
		}
		for i := 0; i < 10 && playerRunning(); i++ {
			time.Sleep(500 * time.Millisecond)
		}
		if playerRunning() {
			kill := exec.Command("taskkill.exe", "/IM", "MusicantePlayer.exe", "/F")
			kill.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: 0x08000000}
			_ = kill.Run()
			time.Sleep(time.Second)
		}
	}
	if err := replaceExe(conf.Exe, data); err != nil {
		return "", err
	}
	if wasOpen {
		_ = exec.Command(conf.Exe).Start()
		return "Musicante Player aggiornato e riaperto.", nil
	}
	_ = os.Remove(conf.Exe + ".old")
	return "Musicante Player aggiornato (" + filepath.Base(conf.Exe) + ").", nil
}

// updateGestorFirst: chiede a TwitchGestor di aggiornarsi da GitHub e aspetta che riparta (al massimo 6 minuti).
// Restituisce le impronte nuove di Silver e del Player (vuote se Gestor non si è aggiornato) e una nota da dire.
func (a *app) updateGestorFirst(base, key string) (silver, player, note string) {
	var r struct {
		Available bool   `json:"available"`
		Requested bool   `json:"requested"`
		Text      string `json:"text"`
	}
	if code, err := gestorCall(base, key, "POST", "/silver/do", map[string]any{"action": "gestor-update"}, &r); err != nil || code != 200 {
		return "", "", "" // Gestor vecchio o non risponde: si scarica quello che c'è
	}
	if !r.Requested {
		return "", "", r.Text
	}
	before := ""
	type state struct {
		Version string `json:"version"`
		Exe     struct {
			Silver string `json:"silver"`
			Player string `json:"player"`
		} `json:"exe"`
	}
	var st state
	if gestorCall(base, "", "GET", "/silver/state", nil, &st); st.Version != "" {
		before = st.Version
	}
	a.post <- func() { a.brain.Thinking = "Aggiorno prima TwitchGestor sul Raspberry…" }
	deadline := time.Now().Add(6 * time.Minute)
	for time.Now().Before(deadline) {
		time.Sleep(5 * time.Second)
		var now state
		if code, err := gestorCall(base, "", "GET", "/silver/state", nil, &now); err != nil || code != 200 || now.Version == "" {
			continue // sta ripartendo
		}
		if now.Version != before {
			a.post <- func() { a.brain.Thinking = "Controllo gli aggiornamenti…" }
			return now.Exe.Silver, now.Exe.Player, "TwitchGestor aggiornato alla " + now.Version + "."
		}
	}
	a.post <- func() { a.brain.Thinking = "Controllo gli aggiornamenti…" }
	return "", "", "TwitchGestor ci sta mettendo tanto ad aggiornarsi: riprova tra qualche minuto."
}
