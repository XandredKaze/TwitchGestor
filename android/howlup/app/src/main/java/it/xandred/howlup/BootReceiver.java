package it.xandred.howlup;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** Dopo il riavvio del telefono (o un aggiornamento dell'app) le notifiche ripartono da sole. */
public class BootReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context c, Intent i) {
        NotifyService.apply(c);
    }
}
