package systems.victis.homewarrantylife;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/**
 * Posts reminders when their alarm goes off, and sets the alarm again after the phone restarts
 * or the app is updated (Android forgets alarms then).
 */
public class ReminderReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        PendingResult pending = goAsync();
        new Thread(() -> {
            try {
                ReminderStore.fireDue(context.getApplicationContext());
            } finally {
                pending.finish();
            }
        }).start();
    }
}
