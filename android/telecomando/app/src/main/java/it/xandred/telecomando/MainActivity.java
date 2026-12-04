package it.xandred.telecomando;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.text.InputType;
import android.view.WindowManager;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.EditText;

/**
 * Telecomando PC per Android: apre la pagina /telecomando di TwitchGestor (touchpad, tastiera e volumi di
 * Wave Link), come nel browser. La password si chiede la prima volta e resta salvata (localStorage).
 * In più: lo schermo resta acceso mentre la usi, e l'app si aggiorna da sola (Updater).
 */
public class MainActivity extends Activity {
    private static final String DEFAULT_SERVER = "https://gestor.cullary-xandred.duckdns.org:16443";
    private static final String BG = "#121016"; // theme-color della pagina

    private WebView web;
    private SharedPreferences prefs;
    private boolean asking;

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        prefs = getSharedPreferences("telecomando", MODE_PRIVATE);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        getWindow().setStatusBarColor(Color.parseColor(BG));
        getWindow().setNavigationBarColor(Color.parseColor(BG));
        web = new WebView(this);
        web.setBackgroundColor(Color.parseColor(BG));
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        web.setWebViewClient(new WebViewClient() {
            // il link "‹" della pagina porta ai servizi: nell'app si resta sul telecomando
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
                Uri u = req.getUrl();
                return !"/telecomando".equals(u.getPath()) || !Uri.parse(server()).getAuthority().equals(u.getAuthority());
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest req, WebResourceError err) {
                if (req.isForMainFrame()) ask("Il server non risponde (" + err.getDescription() + "). Controlla che il telefono server sia acceso, o scrivi l'indirizzo giusto:");
            }

            @Override
            public void onReceivedSslError(WebView view, android.webkit.SslErrorHandler handler, android.net.http.SslError err) {
                handler.cancel();
                ask("Il certificato https di " + Uri.parse(err.getUrl()).getHost() + " non viene accettato. Prova l'indirizzo di casa, es. 192.168.1.140:3300:");
            }
        });
        setContentView(web);
        if (saved != null) web.restoreState(saved);
        else web.loadUrl(server() + "/telecomando");
    }

    @Override
    protected void onStart() {
        super.onStart();
        Updater.check(this, server() + "/scarica/Telecomando.apk");
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        Updater.handle(this, intent);
    }

    @Override
    protected void onStop() {
        super.onStop();
        Updater.installIfReady(this);
    }

    private String server() {
        return prefs.getString("server", DEFAULT_SERVER);
    }

    /** "192.168.1.140:3300" → "http://192.168.1.140:3300"; "gestor.dominio:16443" → "https://…" */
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
            .setTitle("Indirizzo di TwitchGestor")
            .setMessage(message)
            .setView(input)
            .setCancelable(false)
            .setPositiveButton("Apri", (d, w) -> {
                asking = false;
                String sv = normalize(input.getText().toString());
                if (sv.isEmpty()) sv = DEFAULT_SERVER;
                prefs.edit().putString("server", sv).apply();
                web.loadUrl(sv + "/telecomando");
            })
            .setNeutralButton("Predefinito", (d, w) -> {
                asking = false;
                prefs.edit().remove("server").apply();
                web.loadUrl(DEFAULT_SERVER + "/telecomando");
            })
            .show();
    }

    @Override
    public void onBackPressed() {
        new AlertDialog.Builder(this)
            .setItems(new String[] { "Esci dal Telecomando", "Cambia indirizzo del server", "Ricarica" }, (d, which) -> {
                if (which == 0) finish();
                else if (which == 1) ask("Indirizzo di TwitchGestor (da fuori casa: " + DEFAULT_SERVER + "):");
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
}
