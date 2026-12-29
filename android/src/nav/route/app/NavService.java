package nav.route.app;

import android.annotation.SuppressLint;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.graphics.drawable.Icon;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Keeps a drive going while Route isn't on screen. It only runs between Go and End, always shows a notification, and on
 * Android 16 asks for that to be a Live Update, which phones show in their status bar, Now Bar or island.
 * Everything here happens on the main thread.
 */
public class NavService extends Service implements LocationListener {
    /** The screen showing the web page, which does the actual navigating. */
    interface Page { void fix(Location l); void end(); }
    static Page page;

    private static final String END = "nav.route.app.END", SWIPED = "nav.route.app.SWIPED";
    private static final int ID = 1;
    private static final Handler main = new Handler(Looper.getMainLooper());
    private static NavService running;
    private static JSONObject shown; // the latest directions, or null when nobody is navigating
    private static boolean swiped; // someone who clears the notification doesn't want it straight back
    private static final Runnable finish = NavService::stop;

    private PowerManager.WakeLock awake;

    /** Starts the service the first time, then only changes the notification. Must first be called while Route is on screen. */
    static void show(Context c, String json) {
        JSONObject next;
        try { next = new JSONObject(json); } catch (JSONException e) { return; }
        main.removeCallbacks(finish);
        boolean first = shown == null; shown = next;
        if (running != null) { running.refresh(); return; }
        if (!first) return; // already starting, or this phone wouldn't let it start
        swiped = false;
        try { c.startService(new Intent(c, NavService.class)); } catch (IllegalStateException e) { /* Route went off screen first, so this drive only works on screen */ }
    }

    static void stop() {
        main.removeCallbacks(finish); shown = null;
        if (running != null) running.stopSelf();
    }

    /** Leaves time to say "You have arrived" before the phone may sleep. */
    static void stopSoon() { main.removeCallbacks(finish); main.postDelayed(finish, 10_000); }

    static void again() { if (running != null) running.refresh(); }

    @Override
    public void onCreate() {
        super.onCreate(); running = this;
        NotificationChannel ch = new NotificationChannel("nav", "Directions", NotificationManager.IMPORTANCE_DEFAULT);
        ch.setDescription("Your next turn while you’re navigating"); ch.setSound(null, null); ch.enableVibration(false); ch.setShowBadge(false);
        getSystemService(NotificationManager.class).createNotificationChannel(ch);
    }

    @Override
    public int onStartCommand(Intent i, int flags, int id) {
        String what = i == null ? null : i.getAction();
        if (SWIPED.equals(what)) { swiped = true; if (shown == null) stopSelf(); return START_NOT_STICKY; }
        if (END.equals(what)) { Page p = page; stop(); if (p != null) p.end(); stopSelf(); return START_NOT_STICKY; }
        if (shown == null) { stopSelf(); return START_NOT_STICKY; } // ended before it got going
        try {
            if (Build.VERSION.SDK_INT >= 29) startForeground(ID, build(), ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION); else startForeground(ID, build());
        } catch (IllegalStateException | SecurityException e) { stopSelf(); return START_NOT_STICKY; }
        listen();
        return START_NOT_STICKY;
    }

    @SuppressLint("MissingPermission")
    private void listen() {
        if (awake != null) return;
        awake = getSystemService(PowerManager.class).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "route:navigating");
        awake.acquire(12 * 3600_000L); // in case End is never pressed
        LocationManager m = getSystemService(LocationManager.class);
        String best = Build.VERSION.SDK_INT >= 31 && m.hasProvider(LocationManager.FUSED_PROVIDER) ? LocationManager.FUSED_PROVIDER : LocationManager.GPS_PROVIDER;
        try {
            if (Build.VERSION.SDK_INT >= 31) m.requestLocationUpdates(best, new android.location.LocationRequest.Builder(1000).setQuality(android.location.LocationRequest.QUALITY_HIGH_ACCURACY).build(), getMainExecutor(), this);
            else m.requestLocationUpdates(best, 1000, 0, this, Looper.getMainLooper());
        } catch (SecurityException | IllegalArgumentException e) { /* location was switched off, or this phone has no GPS */ }
    }

    private void refresh() { if (shown != null && !swiped) getSystemService(NotificationManager.class).notify(ID, build()); }

    private Notification build() {
        JSONObject d = shown;
        String chip = d.optString("chip"), text = d.optString("text"); int total = Math.max(1, d.optInt("total", 1)), done = Math.max(0, Math.min(total, d.optInt("done")));
        int icon = getResources().getIdentifier("t_" + d.optString("turn").replace('-', '_'), "drawable", getPackageName());
        if (icon == 0) icon = R.navigation(this);
        int fixed = PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT;
        Intent open = new Intent(this, MainActivity.class).setAction(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER);
        Notification.Builder b = new Notification.Builder(this, "nav")
            .setSmallIcon(icon).setColor(0xff1f7a55).setContentTitle(d.optString("title", "Navigating")).setContentText(text)
            .setCategory(Notification.CATEGORY_NAVIGATION).setVisibility(Notification.VISIBILITY_PUBLIC)
            .setOngoing(true).setOnlyAlertOnce(true).setShowWhen(false)
            .setContentIntent(PendingIntent.getActivity(this, 0, open, fixed))
            .setDeleteIntent(PendingIntent.getService(this, 1, new Intent(this, NavService.class).setAction(SWIPED), fixed))
            .addAction(new Notification.Action.Builder(null, "End", PendingIntent.getService(this, 2, new Intent(this, NavService.class).setAction(END), fixed)).build());
        if (Build.VERSION.SDK_INT >= 31) b.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE);
        if (Build.VERSION.SDK_INT >= 36) {
            Bundle ask = new Bundle(); ask.putBoolean("android.requestPromotedOngoing", true); // the builder method for this only came later
            b.addExtras(ask);
            if (!chip.isEmpty()) b.setShortCriticalText(chip);
            b.setStyle(new Notification.ProgressStyle().setStyledByProgress(true).setProgressTrackerIcon(Icon.createWithResource(this, R.navigation(this)))
                .addProgressSegment(new Notification.ProgressStyle.Segment(total)).setProgress(done));
        } else b.setProgress(total, done, false);
        return b.build();
    }

    /** The app is built without Gradle, so there's no generated list of pictures to use. */
    private static final class R {
        static int navigation(Context c) { return c.getResources().getIdentifier("t_navigation", "drawable", c.getPackageName()); }
    }

    @Override public void onLocationChanged(Location l) { Page p = page; if (p != null && shown != null) p.fix(l); }
    // Android 10 and older crash without these.
    @Override public void onStatusChanged(String p, int s, Bundle b) { }
    @Override public void onProviderEnabled(String p) { }
    @Override public void onProviderDisabled(String p) { }

    /** Swiping Route out of the recent apps means they're finished with it. */
    @Override public void onTaskRemoved(Intent i) { stop(); stopSelf(); }

    @Override
    public void onDestroy() {
        if (running == this) running = null;
        getSystemService(LocationManager.class).removeUpdates(this);
        if (awake != null && awake.isHeld()) awake.release();
        super.onDestroy();
    }

    @Override public IBinder onBind(Intent i) { return null; }
}
