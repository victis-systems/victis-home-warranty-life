package systems.victis.homewarrantylife;

import android.content.Context;
import android.print.PrintAttributes;
import android.print.PrintDocumentAdapter;
import android.print.PrintManager;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Prints the claim sheet or the home inventory through Android's own print screen, where the person can also pick
 * "Save as PDF". The page is drawn in an off-screen WebView that loads only the HTML the app made (photos are
 * inside it as data: URLs); it has no network access, no JavaScript and no file access. No permission is needed.
 */
@CapacitorPlugin(name = "VictisPrint")
public class PrintPlugin extends Plugin {

    // Kept so the WebView isn't collected before printing starts.
    private WebView printView;

    @PluginMethod
    public void print(PluginCall call) {
        final String html = call.getString("html");
        final String name = call.getString("name", "Home and Warranty Life");
        if (html == null || html.isEmpty()) {
            call.reject("Nothing to print.");
            return;
        }
        getActivity().runOnUiThread(() -> {
            WebView view = new WebView(getActivity());
            view.getSettings().setJavaScriptEnabled(false);
            view.getSettings().setAllowFileAccess(false);
            view.getSettings().setAllowContentAccess(false);
            view.getSettings().setBlockNetworkLoads(true);
            view.setWebViewClient(new WebViewClient() {
                @Override
                public void onPageFinished(WebView v, String url) {
                    PrintManager pm = (PrintManager) getActivity().getSystemService(Context.PRINT_SERVICE);
                    if (pm == null) {
                        call.reject("This phone can't print.");
                        printView = null;
                        return;
                    }
                    PrintDocumentAdapter adapter = v.createPrintDocumentAdapter(name);
                    PrintAttributes attrs = new PrintAttributes.Builder().setMediaSize(PrintAttributes.MediaSize.NA_LETTER).build();
                    pm.print(name, adapter, attrs);
                    call.resolve();
                    printView = null;
                }
            });
            printView = view;
            view.loadDataWithBaseURL(null, html, "text/html", "UTF-8", null);
        });
    }
}
