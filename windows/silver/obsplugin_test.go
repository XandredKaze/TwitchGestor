package main

import (
	"testing"
	"time"
)

func TestOBSPlugin(t *testing.T) {
	for _, s := range []string{"installa il plugin multistream", "Silver installa il plugin multi rtmp su OBS", "installami il plugin per youtube", "installa obs-multi-rtmp", "installa il plugin per la doppia live"} {
		if c := ParseCommand(s, time.Now()); c.Kind != "obsplugin" {
			t.Errorf("%q: %+v", s, c)
		}
	}
	for _, s := range []string{"apri youtube", "installa discord", "metti youtube music"} {
		if c := ParseCommand(s, time.Now()); c.Kind == "obsplugin" {
			t.Errorf("%q non doveva installare il plugin", s)
		}
	}
	name, url, ver := pickInstaller([]byte(`{"tag_name":"0.7.3","assets":[{"name":"obs-multi-rtmp-0.7.3-windows-x64.zip","browser_download_url":"https://x/a.zip"},{"name":"obs-multi-rtmp-0.7.3-windows-x64-Installer.exe","browser_download_url":"https://x/b.exe"},{"name":"obs-multi-rtmp-0.7.3-macos.pkg","browser_download_url":"https://x/c.pkg"}]}`))
	if name != "obs-multi-rtmp-0.7.3-windows-x64-Installer.exe" || url != "https://x/b.exe" || ver != "0.7.3" {
		t.Errorf("%s %s %s", name, url, ver)
	}
	if n, _, _ := pickInstaller([]byte(`{"assets":[{"name":"a.zip","browser_download_url":"https://x/a.zip"}]}`)); n != "" {
		t.Error("senza .exe niente")
	}
}
