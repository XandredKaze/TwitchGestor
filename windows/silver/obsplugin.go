package main

// "Installa il plugin multistream": obs-multi-rtmp (gratis, su GitHub) per mandare la stessa live a Twitch e
// YouTube insieme dallo stesso OBS. Qui le parti senza Windows (obsplugin_test.go).

import (
	"encoding/json"
	"regexp"
	"strings"
)

const multiRTMPRepo = "sorayuki/obs-multi-rtmp"

var reOBSPlugin = regexp.MustCompile(`^(?:silver\s+)?(?:installa(?:mi)?|metti(?:mi)?|scarica(?:mi)?(?:\s+e\s+installa)?)\s+(?:il\s+|un\s+|lo\s+)?(?:plugin\s+)?(?:(?:di|per)\s+(?:il\s+|lo\s+|la\s+)?)?(?:multi\s*-?\s*stream(?:ing)?|multi\s*-?\s*rtmp|obs-multi-rtmp|youtube|doppia\s+live|live\s+(?:anche\s+)?su\s+youtube)(?:\s+(?:su|in|per|di)\s+obs)?(?:\s+per\s+favore)?$`)

// parseOBSPlugin: Kind "obsplugin"
func parseOBSPlugin(low string) Command {
	if reOBSPlugin.MatchString(strings.Trim(low, " .!?")) {
		return Command{Kind: "obsplugin"}
	}
	return Command{}
}

// pickInstaller: dall'ultima versione su GitHub, l'installazione per Windows (l'.exe; se non c'è, nessuno)
func pickInstaller(release []byte) (name, url, version string) {
	var r struct {
		Tag    string `json:"tag_name"`
		Assets []struct {
			Name string `json:"name"`
			URL  string `json:"browser_download_url"`
		} `json:"assets"`
	}
	if json.Unmarshal(release, &r) != nil {
		return "", "", ""
	}
	best := -1
	for i, a := range r.Assets {
		n := strings.ToLower(a.Name)
		if !strings.HasSuffix(n, ".exe") || !strings.HasPrefix(a.URL, "https://") {
			continue
		}
		if best < 0 || (strings.Contains(n, "windows") || strings.Contains(n, "x64") || strings.Contains(n, "install")) {
			best = i
		}
	}
	if best < 0 {
		return "", "", r.Tag
	}
	return r.Assets[best].Name, r.Assets[best].URL, r.Tag
}

// multiRTMPSteps: cosa fare dopo l'installazione (la chiave di YouTube la sai solo tu)
const multiRTMPSteps = `Fatto l'installazione, apri OBS:
1. Menu Docks → spunta "Multiple output" (compare un riquadro).
2. "Add new target": nome YouTube, server rtmp://a.rtmp.youtube.com/live2, chiave = la "Chiave stream" di YouTube Studio (Vai in diretta → Streaming).
3. Spunta "Sync start" (o premi Start): quando vai in live su Twitch parte anche YouTube.
Poi metti @iltuocanale nella scheda Chat di TwitchGestor e le due chat si uniscono.`
