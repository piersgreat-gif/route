package nav.route.app;

import android.Manifest;
import android.app.Activity;
import android.app.NotificationManager;
import android.content.ActivityNotFoundException;
import android.content.ContentUris;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.graphics.Insets;
import android.location.Location;
import android.media.AudioAttributes;
import android.media.AudioFocusRequest;
import android.media.AudioManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.CalendarContract;
import android.provider.Settings;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import android.view.WindowInsets;
import android.view.WindowManager;
import android.webkit.GeolocationPermissions;
import android.webkit.JavascriptInterface;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.Collections;
import java.util.Locale;
import java.util.Map;

/** Shows Route's own files, either built in or from a signed update (see Updates). No page is ever loaded from a website. */
public class MainActivity extends Activity {
    // Google reserves this address for files bundled in an app, so it can never be a real website.
    private static final String HOST = "appassets.androidplatform.net";
    private static final Map<String, String> TYPES = Map.of(
        "html", "text/html", "css", "text/css", "js", "text/javascript", "mjs", "text/javascript",
        "png", "image/png", "json", "application/json", "webmanifest", "application/manifest+json", "txt", "text/plain");

    private WebView web;
    private TextToSpeech tts;
    private boolean ttsReady;
    private AudioManager audio;
    private AudioFocusRequest focus;
    private GeolocationPermissions.Callback askedBy;
    private String askedFor;
    private static Updates updates; // one per process, so a restart of the screen can't run two checks at once
    private static long checkedAt;
    private boolean offScreen, askedToNotify;
    private volatile File updated; // null means the files built into the app

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        if (updates == null) updates = openUpdates();
        updated = updates.choose();
        FrameLayout frame = new FrameLayout(this);
        web = new WebView(this);
        frame.addView(web);
        setContentView(frame);
        frame.setOnApplyWindowInsetsListener((v, in) -> {
            if (Build.VERSION.SDK_INT >= 30) {
                Insets i = in.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
                v.setPadding(i.left, i.top, i.right, i.bottom);
                return WindowInsets.CONSUMED;
            }
            v.setPadding(in.getSystemWindowInsetLeft(), in.getSystemWindowInsetTop(), in.getSystemWindowInsetRight(), in.getSystemWindowInsetBottom());
            return in.consumeSystemWindowInsets();
        });

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setGeolocationEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setTextZoom(100);
        s.setUserAgentString(s.getUserAgentString() + " Route/" + version() + (updates.site() == null || updates.site().isEmpty() ? "" : " (+" + updates.site() + ")")); // map services ask apps to say who they are
        web.addJavascriptInterface(new Bridge(), "RouteNative");
        web.setWebViewClient(new Files());
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onGeolocationPermissionsShowPrompt(String origin, GeolocationPermissions.Callback cb) {
                if (allowed(Manifest.permission.ACCESS_COARSE_LOCATION)) { cb.invoke(origin, true, false); return; }
                askedBy = cb; askedFor = origin;
                requestPermissions(new String[] {Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION}, 1);
            }
        });

        audio = getSystemService(AudioManager.class);
        AudioAttributes voice = new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ASSISTANCE_NAVIGATION_GUIDANCE).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build();
        focus = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK).setAudioAttributes(voice).build();
        tts = new TextToSpeech(this, status -> {
            if (status != TextToSpeech.SUCCESS) return;
            tts.setAudioAttributes(voice);
            tts.setLanguage("GB".equals(Locale.getDefault().getCountry()) ? Locale.UK : Locale.US); // directions arrive in English
            tts.setOnUtteranceProgressListener(new UtteranceProgressListener() {
                @Override public void onStart(String id) { }
                @Override public void onDone(String id) { if (!tts.isSpeaking()) audio.abandonAudioFocusRequest(focus); }
                @Override public void onError(String id) { audio.abandonAudioFocusRequest(focus); }
            });
            ttsReady = true;
        });

        if (Build.VERSION.SDK_INT >= 33) getOnBackInvokedDispatcher().registerOnBackInvokedCallback(0, this::goBack);
        NavService.stop(); // a fresh page isn't navigating, so nothing from an earlier one should be
        NavService.page = here;
        web.loadUrl("https://" + HOST + "/index.html");
    }

    /** What the background part hands back to the page. These fixes say exactly how old they are, so the page prefers them to the browser's. */
    private final NavService.Page here = new NavService.Page() {
        @Override public void fix(Location l) {
            if (!isDestroyed()) web.evaluateJavascript(String.format(Locale.ROOT, "window.onRouteFix?.(%.7f,%.7f,%.1f,%s,%s,%d)", l.getLatitude(), l.getLongitude(), l.hasAccuracy() ? l.getAccuracy() : 100f,
                l.hasSpeed() ? String.format(Locale.ROOT, "%.2f", l.getSpeed()) : "null", l.hasBearing() ? String.format(Locale.ROOT, "%.1f", l.getBearing()) : "null",
                Math.max(0, (android.os.SystemClock.elapsedRealtimeNanos() - l.getElapsedRealtimeNanos()) / 1_000_000)), null);
        }
        @Override public void end() { if (!isDestroyed()) web.evaluateJavascript("window.onRouteEnd?.()", null); }
    };

    private void navigate(String json) {
        NavService.show(this, json);
        if (Build.VERSION.SDK_INT < 33 || askedToNotify || offScreen || allowed(Manifest.permission.POST_NOTIFICATIONS)) return;
        askedToNotify = true; requestPermissions(new String[] {Manifest.permission.POST_NOTIFICATIONS}, 2); // it still navigates if they say no
    }

    /** Whether this phone may show directions as a Live Update: "on", "off", or "none" before Android 16. */
    private String island() {
        return Build.VERSION.SDK_INT < 36 ? "none" : getSystemService(NotificationManager.class).canPostPromotedNotifications() ? "on" : "off";
    }

    private void openIsland() {
        Intent live = new Intent("android.settings.APP_NOTIFICATION_PROMOTION_SETTINGS").putExtra(Settings.EXTRA_APP_PACKAGE, getPackageName());
        try { startActivity(live); } catch (ActivityNotFoundException | SecurityException e) { // Honor, for one, keeps it on the app's notification page
            try { startActivity(new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, getPackageName())); } catch (ActivityNotFoundException e2) { /* no such page */ }
        }
    }

    private String version() {
        try { return getPackageManager().getPackageInfo(getPackageName(), 0).versionName; } catch (PackageManager.NameNotFoundException e) { throw new IllegalStateException(e); }
    }

    private Updates openUpdates() {
        try {
            android.content.pm.PackageInfo p = getPackageManager().getPackageInfo(getPackageName(), PackageManager.GET_META_DATA);
            Bundle m = getPackageManager().getApplicationInfo(getPackageName(), PackageManager.GET_META_DATA).metaData;
            return new Updates(new File(getFilesDir(), "updates"), p.versionCode, m.getString("route.site", ""), m.getString("route.key", ""));
        } catch (PackageManager.NameNotFoundException e) { throw new IllegalStateException(e); } // can't happen: it's this app
    }

    private void checkForUpdate(boolean asked) {
        if (!asked && android.os.SystemClock.elapsedRealtime() - checkedAt < 6 * 3600_000L && checkedAt != 0) return;
        checkedAt = android.os.SystemClock.elapsedRealtime();
        new Thread(() -> {
            String s = updates.check();
            runOnUiThread(() -> { if (!isDestroyed()) web.evaluateJavascript("window.onRouteUpdate?.('" + s + "')", null); });
        }, "updates").start();
    }

    @Override
    protected void onStart() { super.onStart(); offScreen = false; checkForUpdate(false); }

    @Override
    protected void onStop() { offScreen = true; super.onStop(); }

    private boolean allowed(String p) { return checkSelfPermission(p) == PackageManager.PERMISSION_GRANTED; }

    @Override
    public void onRequestPermissionsResult(int code, String[] names, int[] results) {
        if (code == 2) { NavService.again(); return; }
        if (code == 3) { if (!isDestroyed()) web.evaluateJavascript("window.onRouteCalendar?.(" + allowed(Manifest.permission.READ_CALENDAR) + ")", null); return; }
        if (askedBy == null) return;
        askedBy.invoke(askedFor, allowed(Manifest.permission.ACCESS_COARSE_LOCATION), false);
        askedBy = null;
    }

    /** Events starting in the next few hours that have a place, leaving out hidden calendars and anything cancelled or declined. */
    private String events(int hours) {
        org.json.JSONArray out = new org.json.JSONArray(); if (!allowed(Manifest.permission.READ_CALENDAR)) return "[]";
        long now = System.currentTimeMillis(); Uri.Builder u = CalendarContract.Instances.CONTENT_URI.buildUpon();
        ContentUris.appendId(u, now); ContentUris.appendId(u, now + Math.min(48, Math.max(1, hours)) * 3600_000L);
        String[] want = {CalendarContract.Instances.TITLE, CalendarContract.Instances.BEGIN, CalendarContract.Instances.ALL_DAY, CalendarContract.Instances.EVENT_LOCATION, CalendarContract.Instances.STATUS, CalendarContract.Instances.SELF_ATTENDEE_STATUS};
        try (Cursor c = getContentResolver().query(u.build(), want, CalendarContract.Instances.VISIBLE + "=1", null, CalendarContract.Instances.BEGIN + " ASC")) {
            while (c != null && c.moveToNext() && out.length() < 40) {
                String place = c.getString(3); if (place == null || place.trim().isEmpty() || c.getLong(1) < now) continue;
                if (!c.isNull(4) && c.getInt(4) == CalendarContract.Instances.STATUS_CANCELED || c.getInt(5) == CalendarContract.Attendees.ATTENDEE_STATUS_DECLINED) continue;
                out.put(new org.json.JSONObject().put("title", c.getString(0)).put("begin", c.getLong(1)).put("allDay", c.getInt(2) != 0).put("place", place));
            }
        } catch (RuntimeException | org.json.JSONException e) { return "[]"; } // some phones have no calendar at all
        return out.toString();
    }

    private void goBack() {
        if (web.canGoBack()) web.goBack(); else moveTaskToBack(true);
    }

    @Override
    public void onBackPressed() { goBack(); } // Android 12 and older

    @Override
    protected void onDestroy() {
        if (NavService.page == here) { NavService.stop(); NavService.page = null; } // when the screen restarts, the new one is already in charge
        if (tts != null) tts.shutdown();
        audio.abandonAudioFocusRequest(focus);
        web.destroy();
        super.onDestroy();
    }

    private class Files extends WebViewClient {
        @Override
        public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest r) {
            Uri u = r.getUrl();
            if (!HOST.equals(u.getHost())) return null; // map, search and route services go out as normal
            String path = u.getPath() == null || u.getPath().equals("/") ? "/index.html" : u.getPath();
            if (path.startsWith(Flights.PATH)) {
                Flights.Answer a = Flights.get("https://api.adsb.lol", path, "Route/" + version());
                return new WebResourceResponse("application/json", "utf-8", a.status, "Answered", a.headers, new ByteArrayInputStream(a.body));
            }
            String type = TYPES.get(path.substring(path.lastIndexOf('.') + 1));
            try {
                if (type == null || path.contains("..")) throw new IOException();
                return new WebResourceResponse(type, type.startsWith("image/") ? null : "utf-8", 200, "OK", Collections.singletonMap("Cache-Control", "no-cache"), open(path));
            } catch (IOException e) {
                return new WebResourceResponse("text/plain", "utf-8", 404, "Not Found", Collections.emptyMap(), new ByteArrayInputStream(new byte[0]));
            }
        }

        private InputStream open(String path) throws IOException {
            File f = updated;
            return f == null ? getAssets().open("www" + path) : new FileInputStream(new File(f, path.substring(1)));
        }

        @Override
        public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
            Uri u = r.getUrl();
            if (HOST.equals(u.getHost())) return false;
            String s = u.getScheme();
            if ("https".equals(s) || "http".equals(s) || "tel".equals(s)) {
                try { startActivity(new Intent("tel".equals(s) ? Intent.ACTION_DIAL : Intent.ACTION_VIEW, u)); } catch (ActivityNotFoundException e) { /* nothing on this phone can open it */ }
            }
            return true;
        }

        @Override
        public boolean onRenderProcessGone(WebView v, RenderProcessGoneDetail d) { recreate(); return true; }
    }

    /** The few things a web page can't do inside an Android app. */
    private class Bridge {
        @JavascriptInterface
        public void say(String text, boolean urgent) {
            if (!ttsReady || text == null) return;
            audio.requestAudioFocus(focus); // turns music down while speaking
            tts.speak(text, urgent ? TextToSpeech.QUEUE_FLUSH : TextToSpeech.QUEUE_ADD, null, "route");
        }

        @JavascriptInterface
        public void hush() { if (ttsReady) tts.stop(); audio.abandonAudioFocusRequest(focus); }

        @JavascriptInterface
        public void share(String text) {
            Intent i = new Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, text);
            runOnUiThread(() -> startActivity(Intent.createChooser(i, null)));
        }

        /** Being here at all tells the page that this app can ask about flights. */
        @JavascriptInterface
        public boolean flights() { return true; }

        /** Whether Route may read the calendar: "on" or "off". Being here at all tells the page that this app can. */
        @JavascriptInterface
        public String calendar() { return allowed(Manifest.permission.READ_CALENDAR) ? "on" : "off"; }

        @JavascriptInterface
        public void askCalendar() { runOnUiThread(() -> requestPermissions(new String[] {Manifest.permission.READ_CALENDAR}, 3)); }

        @JavascriptInterface
        public String events(int hours) { return MainActivity.this.events(hours); }

        /** Shows the next turn outside the app, and keeps following the drive there. */
        @JavascriptInterface
        public void navigate(String json) { runOnUiThread(() -> { if (!isDestroyed()) MainActivity.this.navigate(json); }); }

        @JavascriptInterface
        public void navEnd(boolean arrived) { runOnUiThread(() -> { if (arrived) NavService.stopSoon(); else NavService.stop(); }); }

        @JavascriptInterface
        public String island() { return MainActivity.this.island(); }

        @JavascriptInterface
        public void openIsland() { runOnUiThread(MainActivity.this::openIsland); }

        @JavascriptInterface
        public void ready() { updates.started(); }

        @JavascriptInterface
        public String updateState() {
            try { return new org.json.JSONObject().put("build", updates.build()).put("state", updates.status()).put("site", updates.site()).toString(); } catch (org.json.JSONException e) { return "{}"; }
        }

        @JavascriptInterface
        public void checkUpdate() { checkForUpdate(true); }

        @JavascriptInterface
        public void restart() { runOnUiThread(MainActivity.this::recreate); }

        @JavascriptInterface
        public void keepAwake(boolean on) {
            runOnUiThread(() -> { if (on) getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON); else getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON); });
        }
    }
}
