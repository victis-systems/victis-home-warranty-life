package systems.victis.homewarrantylife;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.util.Base64;
import android.widget.Toast;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;

/**
 * Saves files the web app "downloads" (backups, CSV and Excel exports, photos).
 *
 * Android's WebView ignores <a download> links, so the page script in
 * victis-android.js sends the file here in base64 chunks. The file is written to
 * this app's private cache, then Android's own "Save to" screen opens so the
 * person picks where it goes. No storage permission is needed, nothing leaves
 * the phone unless the person saves it somewhere that syncs, and the cached
 * copy is deleted afterwards.
 */
@CapacitorPlugin(name = "VictisSaveFile")
public class SaveFilePlugin extends Plugin {

    private static final long MAX_BYTES = 200L * 1024L * 1024L;

    private static class Pending {
        final File file;
        final String name;
        final String mime;
        long size = 0;

        Pending(File file, String name, String mime) {
            this.file = file;
            this.name = name;
            this.mime = mime;
        }
    }

    private final Map<String, Pending> pending = new HashMap<>();

    private File cacheDir() {
        File dir = new File(getContext().getCacheDir(), "exports");
        if (!dir.exists()) {
            //noinspection ResultOfMethodCallIgnored
            dir.mkdirs();
        }
        return dir;
    }

    @Override
    public void load() {
        // Clear anything left from an export that was interrupted.
        File[] old = cacheDir().listFiles();
        if (old != null) {
            for (File f : old) {
                //noinspection ResultOfMethodCallIgnored
                f.delete();
            }
        }
    }

    @PluginMethod
    public void begin(PluginCall call) {
        String name = sanitize(call.getString("name", "download"));
        String mime = call.getString("mime", "application/octet-stream");
        if (mime == null || mime.isEmpty()) {
            mime = "application/octet-stream";
        }
        String id = UUID.randomUUID().toString();
        File file = new File(cacheDir(), id);
        synchronized (pending) {
            pending.put(id, new Pending(file, name, mime));
        }
        JSObject ret = new JSObject();
        ret.put("id", id);
        call.resolve(ret);
    }

    @PluginMethod
    public void append(PluginCall call) {
        String id = call.getString("id");
        String data = call.getString("data", "");
        Pending p;
        synchronized (pending) {
            p = pending.get(id);
        }
        if (p == null) {
            call.reject("Unknown file");
            return;
        }
        try {
            byte[] bytes = Base64.decode(data, Base64.DEFAULT);
            p.size += bytes.length;
            if (p.size > MAX_BYTES) {
                discard(id);
                call.reject("File too large");
                return;
            }
            try (OutputStream out = new FileOutputStream(p.file, true)) {
                out.write(bytes);
            }
            call.resolve();
        } catch (Exception e) {
            discard(id);
            call.reject("Could not prepare the file", e);
        }
    }

    @PluginMethod
    public void finish(PluginCall call) {
        String id = call.getString("id");
        Pending p;
        synchronized (pending) {
            p = pending.get(id);
        }
        if (p == null) {
            call.reject("Unknown file");
            return;
        }
        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType(p.mime);
        intent.putExtra(Intent.EXTRA_TITLE, p.name);
        startActivityForResult(call, intent, "onSaveLocationPicked");
    }

    @ActivityCallback
    private void onSaveLocationPicked(PluginCall call, ActivityResult result) {
        if (call == null) {
            return;
        }
        String id = call.getString("id");
        Pending p;
        synchronized (pending) {
            p = pending.get(id);
        }
        if (p == null) {
            call.reject("Unknown file");
            return;
        }
        Uri uri = result.getData() != null ? result.getData().getData() : null;
        if (result.getResultCode() != Activity.RESULT_OK || uri == null) {
            discard(id);
            JSObject ret = new JSObject();
            ret.put("saved", false);
            call.resolve(ret);
            return;
        }
        final Pending target = p;
        // Copy off the main thread so a large backup can't freeze the screen.
        new Thread(() -> {
            boolean ok = false;
            try (
                InputStream in = new FileInputStream(target.file);
                OutputStream out = getContext().getContentResolver().openOutputStream(uri)
            ) {
                if (out == null) {
                    throw new IllegalStateException("No output stream");
                }
                byte[] buf = new byte[64 * 1024];
                int n;
                while ((n = in.read(buf)) > 0) {
                    out.write(buf, 0, n);
                }
                ok = true;
            } catch (Exception e) {
                ok = false;
            } finally {
                discard(id);
            }
            final boolean saved = ok;
            getActivity().runOnUiThread(() ->
                Toast.makeText(
                    getContext(),
                    getContext().getString(saved ? R.string.file_saved : R.string.file_not_saved),
                    saved ? Toast.LENGTH_SHORT : Toast.LENGTH_LONG
                ).show()
            );
            if (saved) {
                JSObject ret = new JSObject();
                ret.put("saved", true);
                call.resolve(ret);
            } else {
                call.reject("Could not save the file");
            }
        }).start();
    }

    private void discard(String id) {
        Pending p;
        synchronized (pending) {
            p = pending.remove(id);
        }
        if (p != null) {
            //noinspection ResultOfMethodCallIgnored
            p.file.delete();
        }
    }

    private static String sanitize(String name) {
        if (name == null) {
            return "download";
        }
        String clean = name.replaceAll("[\\\\/:*?\"<>|\\p{Cntrl}]", "_").trim();
        if (clean.isEmpty()) {
            return "download";
        }
        return clean.length() > 120 ? clean.substring(0, 120) : clean;
    }
}
