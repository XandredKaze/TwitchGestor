package it.xandred.musicante;

import android.app.Activity;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInstaller;
import android.os.Build;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;

/**
 * Aggiornamento automatico (stesso file in Howl-UP e Musicante Player, cambia solo il package).
 * All'avvio (al massimo ogni 30 minuti) confronta l'impronta del proprio APK con quella sul server ({apk}.sha256);
 * se è diversa scarica il nuovo APK, controlla l'impronta e lo installa.
 * La prima volta Android chiede "Aggiorna" (e di permettere l'installazione da questa app); dalle volte dopo,
 * su Android 12 e successivi, si installa senza chiedere niente quando esci dall'app.
 */
final class Updater {
    static final String ACTION = "it.xandred.UPDATE_STATUS";
    private static File ready; // APK nuovo scaricato, da installare quando esci dall'app

    /** All'avvio: controlla e, se serve, scarica. */
    static void check(Activity a, String apkUrl) {
        SharedPreferences p = a.getSharedPreferences("updater", Context.MODE_PRIVATE);
        if (System.currentTimeMillis() - p.getLong("at", 0) < 30 * 60000) return;
        p.edit().putLong("at", System.currentTimeMillis()).apply();
        Context c = a.getApplicationContext();
        new Thread(() -> {
            try {
                String want = text(apkUrl + ".sha256").trim();
                if (!want.matches("[0-9a-f]{64}") || want.equals(sha256(new File(c.getPackageCodePath())))) return;
                File f = new File(c.getCacheDir(), "update.apk");
                download(apkUrl, f);
                if (!want.equals(sha256(f))) return;
                if (silent(c)) ready = f; // si installa quando esci (onStop)
                else install(c, f);       // Android chiede conferma: si fa subito, mentre l'app è aperta
            } catch (Exception ignored) {
                // server irraggiungibile: si riprova al prossimo avvio
            }
        }, "updater").start();
    }

    /** Da onStop: se c'è un aggiornamento pronto lo installa (l'app si chiude e torna aggiornata). */
    static void installIfReady(Context c) {
        File f = ready;
        ready = null;
        if (f == null) return;
        new Thread(() -> {
            try { install(c.getApplicationContext(), f); } catch (Exception ignored) { /* al prossimo avvio */ }
        }, "updater").start();
    }

    /** Da onNewIntent: Android vuole la conferma, si apre la sua finestra "Aggiorna". */
    static boolean handle(Activity a, Intent i) {
        if (i == null || !ACTION.equals(i.getAction())) return false;
        if (i.getIntExtra(PackageInstaller.EXTRA_STATUS, 0) == PackageInstaller.STATUS_PENDING_USER_ACTION) {
            Intent confirm = i.getParcelableExtra(Intent.EXTRA_INTENT);
            if (confirm != null) a.startActivity(confirm);
        }
        return true;
    }

    /** Android 12+ aggiorna senza chiedere se l'app è stata installata da sé stessa (dal primo aggiornamento in poi). */
    private static boolean silent(Context c) {
        if (Build.VERSION.SDK_INT < 31) return false;
        try {
            return c.getPackageName().equals(c.getPackageManager().getInstallSourceInfo(c.getPackageName()).getInstallingPackageName());
        } catch (Exception e) {
            return false;
        }
    }

    private static void install(Context c, File f) throws Exception {
        PackageInstaller pi = c.getPackageManager().getPackageInstaller();
        PackageInstaller.SessionParams sp = new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
        if (Build.VERSION.SDK_INT >= 31) sp.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED);
        int id = pi.createSession(sp);
        try (PackageInstaller.Session s = pi.openSession(id)) {
            try (InputStream in = new FileInputStream(f); OutputStream out = s.openWrite("app.apk", 0, f.length())) {
                copy(in, out);
                s.fsync(out);
            }
            Intent i = new Intent(c, MainActivity.class).setAction(ACTION).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            s.commit(PendingIntent.getActivity(c, 7, i, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_MUTABLE).getIntentSender());
        }
    }

    private static HttpURLConnection open(String url) throws Exception {
        HttpURLConnection h = (HttpURLConnection) new URL(url).openConnection();
        h.setConnectTimeout(15000);
        h.setReadTimeout(60000);
        if (h.getResponseCode() != 200) throw new Exception("HTTP " + h.getResponseCode());
        return h;
    }

    private static String text(String url) throws Exception {
        HttpURLConnection h = open(url);
        try (InputStream in = h.getInputStream()) {
            java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream();
            copy(in, out);
            return out.toString("UTF-8");
        }
    }

    private static void download(String url, File to) throws Exception {
        HttpURLConnection h = open(url);
        try (InputStream in = h.getInputStream(); OutputStream out = new FileOutputStream(to)) {
            copy(in, out);
        }
    }

    private static void copy(InputStream in, OutputStream out) throws Exception {
        byte[] b = new byte[65536];
        for (int n; (n = in.read(b)) > 0; ) out.write(b, 0, n);
    }

    private static String sha256(File f) throws Exception {
        MessageDigest md = MessageDigest.getInstance("SHA-256");
        try (InputStream in = new FileInputStream(f)) {
            byte[] b = new byte[65536];
            for (int n; (n = in.read(b)) > 0; ) md.update(b, 0, n);
        }
        StringBuilder sb = new StringBuilder();
        for (byte x : md.digest()) sb.append(String.format("%02x", x));
        return sb.toString();
    }
}
