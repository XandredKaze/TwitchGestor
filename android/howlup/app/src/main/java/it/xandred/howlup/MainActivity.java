package it.xandred.howlup;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.ContentValues;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.os.PowerManager;
import android.provider.Settings;
import android.os.Environment;
import android.provider.MediaStore;
import android.text.InputType;
import android.util.Base64;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.EditText;
import android.widget.Toast;

import java.io.OutputStream;

/**
 * Howl-UP per Android: apre l'agenda servita da Howl-UP sul telefono server, come la pagina nel browser
 * (password, schermate e aggiornamenti arrivano dal server). Qui c'è solo quello che una WebView non fa da sola:
 * salvare le immagini (storia Instagram, Discord) nella Galleria, scegliere un file (il lupo degli annunci),
 * aprire fuori i link esterni (ntfy, Telegram, Tailscale), il tasto indietro tra le schermate
 * e le notifiche senza Telegram (NotifyService, acceso da Altro → Notifiche).
 */
public class MainActivity extends Activity {
    private static final String DEFAULT_SERVER = "https://howlup.cullary-xandred.duckdns.org:16443";
    private static final int PICK_FILE = 1;
    private static final String BG = "#121016"; // theme_color del manifest di Howl-UP

    // a.click() su un link blob: con "download" (così la pagina scarica le immagini): in una WebView non fa niente,
    // quindi la pagina lo passa all'app, che lo salva nella Galleria
    private static final String DOWNLOAD_HOOK =
        "(function(){if(window.__howlupApp)return;window.__howlupApp=1;"
        + "var c=HTMLAnchorElement.prototype.click;"
        + "HTMLAnchorElement.prototype.click=function(){"
        + "if(this.download&&/^(blob|data):/.test(this.href)){var n=this.download;"
        + "fetch(this.href).then(function(r){return r.blob()}).then(function(b){var f=new FileReader();"
        + "f.onload=function(){HowlupAndroid.save(f.result,n)};f.readAsDataURL(b)});return}"
        + "return c.call(this)}})()";

    private WebView web;
    private SharedPreferences prefs;
    private ValueCallback<Uri[]> pending;
    private boolean asking;

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        prefs = getSharedPreferences("howlup", MODE_PRIVATE);
        getWindow().setStatusBarColor(Color.parseColor(BG));
        getWindow().setNavigationBarColor(Color.parseColor(BG));
        web = new WebView(this);
        web.setBackgroundColor(Color.parseColor(BG));
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true); // la password di Howl-UP resta salvata qui (localStorage), come nel browser
        web.addJavascriptInterface(new Bridge(), "HowlupAndroid");
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> cb, FileChooserParams params) {
                if (pending != null) pending.onReceiveValue(null);
                pending = cb;
                try {
                    startActivityForResult(params.createIntent(), PICK_FILE);
                } catch (ActivityNotFoundException e) {
                    pending = null;
                    return false;
                }
                return true;
            }
        });
        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
                Uri u = req.getUrl();
                if (u.getAuthority() != null && u.getAuthority().equals(Uri.parse(server()).getAuthority())) return false;
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, u)); // ntfy, Telegram, Tailscale…: fuori dall'app
                } catch (ActivityNotFoundException ignored) {
                    // nessuna app per aprirlo
                }
                return true;
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                view.evaluateJavascript(DOWNLOAD_HOOK, null);
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest req, WebResourceError err) {
                if (req.isForMainFrame()) ask("Howl-UP non risponde (" + err.getDescription() + "). Controlla che il telefono server sia acceso, o scrivi l'indirizzo giusto:");
            }

            // senza questo, un certificato non accettato lascia la pagina vuota senza dire niente
            @Override
            public void onReceivedSslError(WebView view, android.webkit.SslErrorHandler handler, android.net.http.SslError err) {
                handler.cancel();
                ask("Il certificato https di " + Uri.parse(err.getUrl()).getHost() + " non viene accettato (errore " + err.getPrimaryError()
                    + "). Prova l'indirizzo di casa, es. 192.168.1.140:3100:");
            }

            @Override
            public void onReceivedHttpError(WebView view, WebResourceRequest req, WebResourceResponse res) {
                if (req.isForMainFrame() && res.getStatusCode() >= 500) ask("Howl-UP risponde con un errore (" + res.getStatusCode() + "). Riprova, o scrivi un altro indirizzo:");
            }
        });
        setContentView(web);
        if (saved != null) web.restoreState(saved);
        else web.loadUrl(server() + "/");
        NotifyService.apply(this);
    }

    @Override
    protected void onStart() {
        super.onStart();
        Updater.check(this, server() + "/app/HowlUP.apk"); // a ogni apertura: c'è una versione nuova?
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        Updater.handle(this, intent);
    }

    @Override
    protected void onStop() {
        super.onStop();
        Updater.installIfReady(this); // aggiornamento già scaricato: si installa ora che sei uscito
    }

    private String server() {
        return server(prefs);
    }

    static String server(SharedPreferences p) {
        return p.getString("server", DEFAULT_SERVER);
    }

    /** "192.168.1.140:3100" → "http://192.168.1.140:3100"; "howlup.dominio:16443" → "https://…" */
    static String normalize(String in) {
        String s = in.trim().replaceAll("/+$", "");
        if (s.isEmpty()) return "";
        if (!s.startsWith("http://") && !s.startsWith("https://")) s = (s.matches("^[0-9.]+(:\\d+)?$") ? "http://" : "https://") + s;
        Uri u = Uri.parse(s);
        return u.getScheme() + "://" + u.getAuthority();
    }

    private void ask(String message) {
        if (isFinishing() || asking) return;
        asking = true;
        EditText input = new EditText(this);
        input.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        input.setText(server());
        new AlertDialog.Builder(this)
            .setTitle("Indirizzo di Howl-UP")
            .setMessage(message)
            .setView(input)
            .setCancelable(false)
            .setPositiveButton("Apri", (d, w) -> {
                asking = false;
                String sv = normalize(input.getText().toString());
                if (sv.isEmpty()) sv = DEFAULT_SERVER;
                prefs.edit().putString("server", sv).apply();
                web.loadUrl(sv + "/");
            })
            .setNeutralButton("Predefinito", (d, w) -> {
                asking = false;
                prefs.edit().remove("server").apply();
                web.loadUrl(DEFAULT_SERVER + "/");
            })
            .show();
    }

    @Override
    protected void onActivityResult(int request, int result, Intent data) {
        if (request == PICK_FILE && pending != null) {
            pending.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(result, data));
            pending = null;
            return;
        }
        super.onActivityResult(request, result, data);
    }

    @Override
    public void onBackPressed() {
        if (web.canGoBack()) { web.goBack(); return; }
        new AlertDialog.Builder(this)
            .setItems(new String[] { "Esci da Howl-UP", "Cambia indirizzo del server", "Ricarica" }, (d, which) -> {
                if (which == 0) finish();
                else if (which == 1) ask("Indirizzo di Howl-UP (da fuori casa: " + DEFAULT_SERVER + "):");
                else web.reload();
            })
            .show();
    }

    @Override
    protected void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        web.saveState(out);
    }

    @Override
    protected void onDestroy() {
        web.destroy();
        super.onDestroy();
    }

    /** Ponte con la pagina (window.HowlupAndroid). */
    class Bridge {
        /** Notifiche nell'app (Altro → Notifiche): la chiave dei "Ho visto", vuota per spegnerle. */
        @JavascriptInterface
        public void setNotify(String key) {
            String k = key == null ? "" : key.trim();
            if (k.equals(prefs.getString("notifyKey", ""))) return;
            prefs.edit().putString("notifyKey", k).remove("shown").apply();
            runOnUiThread(() -> {
                NotifyService.apply(MainActivity.this);
                if (k.isEmpty()) return;
                if (android.os.Build.VERSION.SDK_INT >= 33) requestPermissions(new String[] { "android.permission.POST_NOTIFICATIONS" }, 2);
                // senza questo Android (soprattutto Motorola) chiude il collegamento quando lo schermo è spento
                PowerManager pm = getSystemService(PowerManager.class);
                if (!pm.isIgnoringBatteryOptimizations(getPackageName())) {
                    try {
                        startActivity(new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:" + getPackageName())));
                    } catch (ActivityNotFoundException ignored) {
                        // telefono senza questa schermata
                    }
                }
            });
        }

        /** Un'immagine scaricata dalla pagina (data:image/png;base64,…): va in Galleria → Pictures/Howl-UP. */
        @JavascriptInterface
        public void save(String dataUrl, String name) {
            try {
                int comma = dataUrl.indexOf(',');
                String mime = dataUrl.substring(5, dataUrl.indexOf(';'));
                byte[] bytes = Base64.decode(dataUrl.substring(comma + 1), Base64.DEFAULT);
                ContentValues v = new ContentValues();
                v.put(MediaStore.Images.Media.DISPLAY_NAME, name);
                v.put(MediaStore.Images.Media.MIME_TYPE, mime);
                v.put(MediaStore.Images.Media.RELATIVE_PATH, Environment.DIRECTORY_PICTURES + "/Howl-UP");
                Uri uri = getContentResolver().insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, v);
                try (OutputStream out = getContentResolver().openOutputStream(uri)) {
                    out.write(bytes);
                }
                toast("Salvata in Galleria → Howl-UP");
            } catch (Exception e) {
                toast("Non riesco a salvare l'immagine: " + e.getMessage());
            }
        }
    }

    private void toast(String text) {
        runOnUiThread(() -> Toast.makeText(this, text, Toast.LENGTH_LONG).show());
    }
}
