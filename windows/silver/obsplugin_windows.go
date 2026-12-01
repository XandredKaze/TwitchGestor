//go:build windows

package main

// Installa il plugin obs-multi-rtmp: scarica l'installazione da GitHub e la apre (Windows chiede "Sì",
// poi premi Installa). OBS deve essere chiuso, se è aperto Silver propone di chiuderlo.

import (
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

func obsRunning() bool {
	return processRunning("obs64.exe") || processRunning("obs32.exe") || processRunning("obs.exe")
}

func (a *app) obsPluginCmd() {
	if obsRunning() {
		a.chat.Add("silver", "Per installare il plugin OBS deve essere chiuso.")
		a.brain.Alert(time.Now(), "Per installare il plugin multistream OBS deve essere chiuso. Lo chiudo io?", []Action{{"Chiudi OBS e installa", "x:obsplugin:close"}, {"Annulla", "x:obsplugin:no"}})
		return
	}
	a.brain.Thinking = "Scarico il plugin multistream…"
	go func() {
		path, ver, err := downloadMultiRTMP()
		a.post <- func() {
			a.brain.Thinking = ""
			if err != nil {
				a.reply("Non riesco a scaricare il plugin: " + err.Error() + ". Te lo apro su GitHub, scarica l'.exe per Windows.")
				openURL("https://github.com/" + multiRTMPRepo + "/releases/latest")
				return
			}
			// "runas": Windows chiede il permesso (il plugin va nella cartella di OBS)
			verb, _ := windows.UTF16PtrFromString("runas")
			p, _ := windows.UTF16PtrFromString(path)
			if r, _, _ := pShellExecute.Call(0, uintptr(unsafe.Pointer(verb)), uintptr(unsafe.Pointer(p)), 0, 0, 1); r <= 32 {
				a.reply("Non sono riuscito ad aprire l'installazione (hai detto No a Windows?). Il file è qui: " + path)
				return
			}
			a.reply(fmt.Sprintf("Ho aperto l'installazione del plugin multistream%s: rispondi Sì a Windows e premi Avanti/Installa.\n%s", map[bool]string{true: " " + ver, false: ""}[ver != ""], multiRTMPSteps))
		}
	}()
}

func downloadMultiRTMP() (path, version string, err error) {
	client := &http.Client{Timeout: 3 * time.Minute}
	req, _ := http.NewRequest("GET", "https://api.github.com/repos/"+multiRTMPRepo+"/releases/latest", nil)
	req.Header.Set("User-Agent", "Silver (TwitchGestor)")
	req.Header.Set("Accept", "application/vnd.github+json")
	res, err := client.Do(req)
	if err != nil {
		return "", "", err
	}
	body, _ := io.ReadAll(io.LimitReader(res.Body, 4<<20))
	res.Body.Close()
	if res.StatusCode != 200 {
		return "", "", fmt.Errorf("GitHub risponde %s", res.Status)
	}
	name, url, ver := pickInstaller(body)
	if url == "" {
		return "", ver, fmt.Errorf("nell'ultima versione non c'è l'installazione per Windows")
	}
	res, err = client.Get(url)
	if err != nil {
		return "", ver, err
	}
	defer res.Body.Close()
	if res.StatusCode != 200 {
		return "", ver, fmt.Errorf("download: %s", res.Status)
	}
	path = filepath.Join(os.TempDir(), filepath.Base(name))
	f, err := os.Create(path)
	if err != nil {
		return "", ver, err
	}
	n, err := io.Copy(f, io.LimitReader(res.Body, 300<<20))
	f.Close()
	if err != nil || n < 100<<10 {
		os.Remove(path)
		return "", ver, fmt.Errorf("file scaricato incompleto")
	}
	return path, ver, nil
}

func (a *app) obsPluginAction(choice string) bool {
	switch choice {
	case "x:obsplugin:close":
		for _, w := range visibleWindows() {
			if strings.EqualFold(w.exe, "obs64") || strings.EqualFold(w.exe, "obs32") {
				pPostMessage.Call(w.hwnd, wmClose, 0, 0)
			}
		}
		a.reply("Chiudo OBS (se sei in live te lo chiede lui)… poi installo.")
		go func() {
			for i := 0; i < 40 && obsRunning(); i++ {
				time.Sleep(500 * time.Millisecond)
			}
			a.post <- func() {
				if obsRunning() {
					a.reply("OBS è ancora aperto: chiudilo tu e ridimmi \"installa il plugin multistream\".")
					return
				}
				a.obsPluginCmd()
			}
		}()
	case "x:obsplugin:no":
	default:
		return false
	}
	return true
}
