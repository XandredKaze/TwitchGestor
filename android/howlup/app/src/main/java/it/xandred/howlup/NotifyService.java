package it.xandred.howlup;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ServiceInfo;
import android.net.Uri;
import android.os.Build;
import android.os.IBinder;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.HashSet;
import java.util.Set;

/**
 * Notifiche di Howl-UP senza Telegram: resta collegato a {server}/notify/stream (con la chiave dei "Ho visto")
 * e riceve l'elenco delle notifiche da confermare. Quelle nuove o ripetute suonano, quelle confermate spariscono.
 * Android vuole una notifica fissa per tenerlo acceso (canale "Collegamento": si può nascondere).
 */
public class NotifyService extends Service {
    static final String ACK = "it.xandred.howlup.ACK";
    private static final String CH_ALERT = "avvisi-vibra";
    private static final String CH_LINK = "collegamento-muto";
    private static final int ONGOING_ID = 1;

    private volatile boolean running;
    private volatile HttpURLConnection conn;
    private Thread loop;

    /** Accende (chiave presente) o spegne il servizio. */
    static void apply(Context c) {
        Intent i = new Intent(c, NotifyService.class);
        if (c.getSharedPreferences("howlup", MODE_PRIVATE).getString("notifyKey", "").isEmpty()) c.stopService(i);
        else c.startForegroundService(i);
    }

    @Override
    public void onCreate() {
        super.onCreate();
        NotificationManager nm = getSystemService(NotificationManager.class);
        nm.deleteNotificationChannel("avvisi"); // la prima versione: senza vibrazione (muta col telefono in vibrazione)
        NotificationChannel alert = new NotificationChannel(CH_ALERT, "Avvisi", NotificationManager.IMPORTANCE_HIGH);
        alert.setDescription("Buongiorno, settimana e promemoria degli impegni");
        alert.enableVibration(true);
        alert.setVibrationPattern(new long[] { 0, 400, 200, 400 });
        nm.createNotificationChannel(alert);
        nm.deleteNotificationChannel("collegamento"); // la prima versione: metteva il numerino sull'icona
        NotificationChannel link = new NotificationChannel(CH_LINK, "Collegamento al server", NotificationManager.IMPORTANCE_MIN);
        link.setDescription("Notifica fissa che tiene Howl-UP collegato: puoi nasconderla");
        link.setShowBadge(false); // il numerino sull'icona solo per gli avvisi veri
        nm.createNotificationChannel(link);
        Notification ongoing = new Notification.Builder(this, CH_LINK)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle("Howl-UP attivo")
            .setContentText("Collegato al server per le notifiche")
            .setContentIntent(openApp())
            .setOngoing(true)
            .build();
        if (Build.VERSION.SDK_INT >= 34) startForeground(ONGOING_ID, ongoing, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
        else startForeground(ONGOING_ID, ongoing);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && ACK.equals(intent.getAction())) {
            String id = intent.getStringExtra("id");
            getSystemService(NotificationManager.class).cancel(id, 0);
            new Thread(() -> request("POST", "/ack/" + Uri.encode(id))).start();
        }
        if (prefs().getString("notifyKey", "").isEmpty()) { stopSelf(); return START_NOT_STICKY; }
        if (loop == null) {
            running = true;
            loop = new Thread(this::run, "howlup-notify");
            loop.start();
        }
        return START_STICKY;
    }

    @Override
    public void onDestroy() {
        running = false;
        HttpURLConnection c = conn;
        if (c != null) c.disconnect();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) { return null; }

    private SharedPreferences prefs() { return getSharedPreferences("howlup", MODE_PRIVATE); }

    private String url(String path) {
        String key = prefs().getString("notifyKey", "");
        return MainActivity.server(prefs()) + path + "?k=" + Uri.encode(key);
    }

    private void request(String method, String path) {
        try {
            HttpURLConnection c = (HttpURLConnection) new URL(url(path)).openConnection();
            c.setRequestMethod(method);
            c.setConnectTimeout(15000);
            c.setReadTimeout(15000);
            c.getResponseCode();
            c.disconnect();
        } catch (Exception ignored) {
            // il server lo ripete comunque più tardi
        }
    }

    /** Collegato finché il servizio è acceso; se cade riprova (2 s, 4 s… massimo un minuto). */
    private void run() {
        long wait = 2000;
        while (running) {
            try {
                HttpURLConnection c = (HttpURLConnection) new URL(url("/notify/stream")).openConnection();
                conn = c;
                c.setConnectTimeout(15000);
                c.setReadTimeout(70000); // il server manda un segno di vita ogni 25 secondi
                if (c.getResponseCode() != 200) throw new Exception("HTTP " + c.getResponseCode());
                wait = 2000;
                BufferedReader in = new BufferedReader(new InputStreamReader(c.getInputStream(), StandardCharsets.UTF_8));
                String line;
                while (running && (line = in.readLine()) != null) {
                    if (line.startsWith("data: ")) show(new JSONObject(line.substring(6)).getJSONArray("pending"));
                }
            } catch (Exception ignored) {
                // server spento, rete cambiata, telefono in standby…
            }
            if (!running) break;
            try { Thread.sleep(wait); } catch (InterruptedException e) { break; }
            wait = Math.min(wait * 2, 60000);
        }
    }

    /** Mostra le nuove e le ripetute (id + numero di volte), toglie quelle non più in elenco. */
    private void show(JSONArray pending) throws Exception {
        NotificationManager nm = getSystemService(NotificationManager.class);
        Set<String> shown = new HashSet<>(prefs().getStringSet("shown", new HashSet<>()));
        Set<String> now = new HashSet<>();
        Set<String> ids = new HashSet<>();
        for (int i = 0; i < pending.length(); i++) {
            JSONObject p = pending.getJSONObject(i);
            String id = p.getString("id");
            int count = p.optInt("count", 1);
            String mark = id + "#" + count;
            ids.add(id);
            now.add(mark);
            if (shown.contains(mark)) continue;
            Intent ack = new Intent(this, NotifyService.class).setAction(ACK).putExtra("id", id);
            PendingIntent ackPi = PendingIntent.getService(this, id.hashCode(), ack, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
            String text = p.optString("text");
            Notification n = new Notification.Builder(this, CH_ALERT)
                .setSmallIcon(R.mipmap.ic_launcher)
                .setContentTitle((count > 1 ? "🔁 " : "") + p.optString("title"))
                .setContentText(text)
                .setStyle(new Notification.BigTextStyle().bigText(text))
                .setContentIntent(openApp())
                .setCategory(Notification.CATEGORY_REMINDER)
                .addAction(new Notification.Action.Builder(null, "✅ Ho visto", ackPi).build())
                .setAutoCancel(false)
                .build();
            nm.notify(id, 0, n);
        }
        // confermate (qui, su Telegram o nella pagina): via dalla tendina
        for (String mark : shown) {
            String id = mark.substring(0, mark.lastIndexOf('#'));
            if (!ids.contains(id)) nm.cancel(id, 0);
        }
        prefs().edit().putStringSet("shown", now).apply();
    }

    private PendingIntent openApp() {
        Intent i = new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        return PendingIntent.getActivity(this, 0, i, PendingIntent.FLAG_IMMUTABLE);
    }
}
