package nav.route.app;

import java.io.BufferedInputStream;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.DataInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.KeyFactory;
import java.security.MessageDigest;
import java.security.PublicKey;
import java.security.Signature;
import java.security.spec.X509EncodedKeySpec;
import java.util.Base64;
import java.util.Properties;
import java.util.zip.GZIPInputStream;

/**
 * Over-the-air updates for the part of Route written as web files. Nothing is used unless it was signed
 * with the private key in android/keys, and a version that fails to start is dropped. Plain Java, so it can be tested without a phone.
 */
class Updates {
    private static final int MAX_NOTE = 20_000, MAX_BUNDLE = 30_000_000, MAX_UNPACKED = 80_000_000, MAX_TRIES = 2;

    private final File home, stateFile;
    private final int appBuild;
    private final String site, key;
    private final Properties state = new Properties();
    private volatile String status = "idle";
    private int running;

    /** appBuild is the version of the installed app. site is where updates live, or empty when there isn't one yet. */
    Updates(File home, int appBuild, String site, String key) {
        this.home = home; this.appBuild = appBuild; this.site = site == null ? "" : site; this.key = key;
        stateFile = new File(home, "state.properties"); running = appBuild;
        if (this.site.isEmpty()) status = "off";
        home.mkdirs();
        try (InputStream in = new FileInputStream(stateFile)) { state.load(in); } catch (IOException | IllegalArgumentException e) { /* first run */ }
    }

    private int num(String k) { try { return Integer.parseInt(state.getProperty(k, "0")); } catch (NumberFormatException e) { return 0; } }

    private synchronized void save() throws IOException {
        File tmp = new File(home, "state.tmp");
        try (FileOutputStream out = new FileOutputStream(tmp)) { state.store(out, null); out.getFD().sync(); }
        if (!tmp.renameTo(stateFile) && !(stateFile.delete() && tmp.renameTo(stateFile))) throw new IOException("Could not save update state");
    }

    private File dir(int build) { return new File(home, "www-" + build); }

    private static void wipe(File f) { File[] in = f.listFiles(); if (in != null) for (File x : in) wipe(x); f.delete(); }

    /** Call once at start-up. Returns the folder to run from, or null for the files built into the app. */
    synchronized File choose() {
        int b = num("build"); running = appBuild;
        if (b > appBuild && num("tries") >= MAX_TRIES) { state.setProperty("bad", "" + b); b = 0; }
        if (b <= appBuild || !new File(dir(b), "index.html").isFile()) { b = 0; state.setProperty("build", "0"); state.setProperty("tries", "0"); }
        else { state.setProperty("tries", "" + (num("tries") + 1)); running = b; }
        try { save(); } catch (IOException e) { running = appBuild; b = 0; } // without a record of attempts a broken update could never be dropped
        File[] all = home.listFiles();
        if (all != null) for (File f : all) if (f.getName().startsWith("www-") && !f.equals(dir(b))) wipe(f);
        if (status.equals("ready")) status = "current";
        return b == 0 ? null : dir(b);
    }

    /** The page calls this once it is up, which marks this version as good. */
    synchronized void started() {
        if (num("build") != running || num("tries") == 0) return;
        state.setProperty("tries", "0");
        try { save(); } catch (IOException e) { /* counted as a failed start, which is the safe way round */ }
    }

    String status() { return status; }
    int build() { return running; }
    String site() { return site; }

    /** Looks for a newer version and fetches it. Slow, so never call it on the main thread. */
    synchronized String check() {
        if (site.isEmpty()) return status;
        status = "checking";
        try {
            String[] note = new String(get(site + "updates/latest.txt", MAX_NOTE), StandardCharsets.UTF_8).trim().split("\\s+");
            if (note.length != 2) throw new IOException("Unexpected update note");
            byte[] body = Base64.getDecoder().decode(note[0]);
            if (!signed(body, Base64.getDecoder().decode(note[1]))) throw new SecurityException("Update isn't signed by Route");
            Properties p = new Properties(); p.load(new ByteArrayInputStream(body));
            int build = Integer.parseInt(p.getProperty("build")), needs = Integer.parseInt(p.getProperty("needs"));
            if (build <= Math.max(running, num("build")) || build == num("bad")) return status = num("build") > running ? "ready" : "current";
            if (needs > appBuild) return status = "app"; // relies on something only a newly installed app has
            byte[] bundle = get(site + "updates/route-" + build + ".bin", MAX_BUNDLE);
            if (!MessageDigest.isEqual(MessageDigest.getInstance("SHA-256").digest(bundle), Base64.getDecoder().decode(p.getProperty("sha256")))) throw new SecurityException("Update doesn't match its signature");
            unpack(bundle, build);
            state.setProperty("build", "" + build); state.setProperty("tries", "0"); save();
            return status = "ready";
        } catch (Exception e) { return status = "failed"; }
    }

    private boolean signed(byte[] body, byte[] sig) throws Exception {
        PublicKey k = KeyFactory.getInstance("EC").generatePublic(new X509EncodedKeySpec(Base64.getDecoder().decode(key)));
        Signature s = Signature.getInstance("SHA256withECDSA"); s.initVerify(k); s.update(body);
        return s.verify(sig);
    }

    private void unpack(byte[] bundle, int build) throws IOException {
        File tmp = new File(home, "www-new"); wipe(tmp);
        try (DataInputStream in = new DataInputStream(new BufferedInputStream(new GZIPInputStream(new ByteArrayInputStream(bundle))))) {
            long total = 0;
            for (int n = in.readInt(); n > 0; n--) {
                String name = in.readUTF(); int size = in.readInt();
                if (!name.matches("[A-Za-z0-9_-][A-Za-z0-9._-]*(/[A-Za-z0-9_-][A-Za-z0-9._-]*)*")) throw new IOException("Bad file name");
                if (size < 0 || (total += size) > MAX_UNPACKED) throw new IOException("Update is too big");
                byte[] data = new byte[size]; in.readFully(data);
                File f = new File(tmp, name); f.getParentFile().mkdirs();
                try (FileOutputStream out = new FileOutputStream(f)) { out.write(data); out.getFD().sync(); }
            }
        }
        if (!new File(tmp, "index.html").isFile()) throw new IOException("Update is incomplete");
        wipe(dir(build));
        if (!tmp.renameTo(dir(build))) throw new IOException("Could not store update");
    }

    private static byte[] get(String url, int max) throws IOException {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        c.setConnectTimeout(15000); c.setReadTimeout(30000); c.setUseCaches(false); c.setRequestProperty("User-Agent", "Route");
        try (InputStream in = c.getInputStream()) {
            if (c.getResponseCode() != 200) throw new IOException("HTTP " + c.getResponseCode());
            ByteArrayOutputStream out = new ByteArrayOutputStream(); byte[] buf = new byte[16384];
            for (int n; (n = in.read(buf)) > 0; ) { if (out.size() + n > max) throw new IOException("Too big"); out.write(buf, 0, n); }
            return out.toByteArray();
        } finally { c.disconnect(); }
    }
}
