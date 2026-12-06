package systems.victis.homewarrantylife;

import android.Manifest;
import android.content.Intent;
import android.os.Build;
import android.provider.Settings;
import androidx.core.app.NotificationManagerCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * The page's door to reminders. The page sends the list of reminders (each with a time, a title,
 * a line of text and which item tapping it opens); this keeps them on the phone and hands them to
 * ReminderStore, which posts them when they're due. Nothing goes online.
 */
@CapacitorPlugin(
    name = "VictisHomeWarranty",
    permissions = { @Permission(strings = { Manifest.permission.POST_NOTIFICATIONS }, alias = "notifications") }
)
public class HomeWarrantyPlugin extends Plugin {

    // The item from a reminder that opened the app, waiting for the page.
    private static String pendingAction = null;

    static synchronized void setPendingAction(String action) {
        pendingAction = action;
    }

    private static synchronized String takePendingAction() {
        String a = pendingAction;
        pendingAction = null;
        return a;
    }

    @PluginMethod
    public void update(PluginCall call) {
        try {
            JSONArray in = call.getArray("reminders", new com.getcapacitor.JSArray());
            JSONArray clean = new JSONArray();
            for (int i = 0; i < in.length() && i < 60; i++) {
                JSONObject r = in.optJSONObject(i);
                if (r == null || r.optLong("at", 0) <= 0) continue;
                JSONObject c = new JSONObject();
                c.put("id", cut(r.optString("id", "r" + i), 80));
                c.put("at", r.optLong("at"));
                c.put("title", cut(r.optString("title", ""), 120));
                c.put("text", cut(r.optString("text", ""), 300));
                c.put("action", cut(r.optString("action", "home"), 60));
                clean.put(c);
            }
            ReminderStore.save(getContext(), clean);
            call.resolve();
        } catch (Exception e) {
            call.reject("Couldn't update the reminders", e);
        }
    }

    @PluginMethod
    public void takeAction(PluginCall call) {
        JSObject ret = new JSObject();
        String a = takePendingAction();
        if (a != null) ret.put("action", a);
        call.resolve(ret);
    }

    @PluginMethod
    public void allowNotifications(PluginCall call) {
        if (Build.VERSION.SDK_INT < 33 || getPermissionState("notifications") == PermissionState.GRANTED) {
            resolveNotifications(call);
            return;
        }
        requestPermissionForAlias("notifications", call, "onNotificationsAnswer");
    }

    @PermissionCallback
    private void onNotificationsAnswer(PluginCall call) {
        resolveNotifications(call);
    }

    private void resolveNotifications(PluginCall call) {
        ReminderStore.ensureChannel(getContext());
        JSObject ret = new JSObject();
        ret.put("granted", NotificationManagerCompat.from(getContext()).areNotificationsEnabled());
        call.resolve(ret);
    }

    @PluginMethod
    public void openNotificationSettings(PluginCall call) {
        Intent i = new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
            .putExtra(Settings.EXTRA_APP_PACKAGE, getContext().getPackageName())
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        try {
            getContext().startActivity(i);
        } catch (Exception e) {
            // Some phones have no such screen; nothing else to open.
        }
        call.resolve();
    }

    private static String cut(String s, int max) {
        if (s == null) return "";
        return s.length() > max ? s.substring(0, max) : s;
    }
}
