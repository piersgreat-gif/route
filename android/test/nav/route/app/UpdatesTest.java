package nav.route.app;

import com.sun.net.httpserver.HttpServer;
import java.io.*;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.security.*;
import java.security.spec.ECGenParameterSpec;
import java.util.*;
import java.util.concurrent.ConcurrentHashMap;
import java.util.zip.GZIPOutputStream;

/** Runs the real update code on this computer. Run with android/test.ps1. */
public class UpdatesTest {
    static final Map<String, byte[]> web = new ConcurrentHashMap<>();
    static Path tmp; static String site, key; static KeyPair ours; static int n, bad;

    static KeyPair pair() throws Exception { KeyPairGenerator g = KeyPairGenerator.getInstance("EC"); g.initialize(new ECGenParameterSpec("secp256r1")); return g.generateKeyPair(); }
    static String b64(byte[] b) { return Base64.getEncoder().encodeToString(b); }
    static void ok(String what, boolean pass) { n++; if (!pass) bad++; System.out.println((pass ? "ok   " : "FAIL ") + what); }
    static Updates open(String home, int app) { return new Updates(tmp.resolve(home).toFile(), app, site, key); }
    static String page(File dir) throws IOException { return dir == null ? "built in" : Files.readString(dir.toPath().resolve("index.html")); }

    static byte[] pack(String... files) throws IOException {
        ByteArrayOutputStream b = new ByteArrayOutputStream();
        try (DataOutputStream o = new DataOutputStream(new GZIPOutputStream(b))) {
            o.writeInt(files.length / 2);
            for (int i = 0; i < files.length; i += 2) { o.writeUTF(files[i]); byte[] d = files[i + 1].getBytes(StandardCharsets.UTF_8); o.writeInt(d.length); o.write(d); }
        }
        return b.toByteArray();
    }
    static void publish(int build, int needs, byte[] bundle, KeyPair by) throws Exception {
        byte[] note = ("build=" + build + "\nneeds=" + needs + "\nsha256=" + b64(MessageDigest.getInstance("SHA-256").digest(bundle)) + "\n").getBytes();
        Signature s = Signature.getInstance("SHA256withECDSA"); s.initSign(by.getPrivate()); s.update(note);
        web.put("/updates/latest.txt", (b64(note) + "\n" + b64(s.sign()) + "\n").getBytes()); web.put("/updates/route-" + build + ".bin", bundle);
    }

    public static void main(String[] a) throws Exception {
        tmp = Files.createTempDirectory(Path.of(a[0]), "upd"); ours = pair(); key = b64(ours.getPublic().getEncoded());
        HttpServer srv = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        srv.createContext("/", x -> { byte[] d = web.get(x.getRequestURI().getPath()); x.sendResponseHeaders(d == null ? 404 : 200, d == null ? -1 : d.length); if (d != null) x.getResponseBody().write(d); x.close(); });
        srv.start(); site = "http://127.0.0.1:" + srv.getAddress().getPort() + "/";
        try {
            Updates off = new Updates(tmp.resolve("off").toFile(), 2, "", key);
            ok("no address set: stays off", off.choose() == null && off.check().equals("off"));

            Updates u = open("a", 2); ok("first run uses the built-in files", u.choose() == null && u.build() == 2);
            ok("site missing: fails quietly", u.check().equals("failed"));
            publish(3, 2, pack("index.html", "three", "js/app.js", "x"), ours);
            ok("good update is fetched", u.check().equals("ready"));
            ok("and not swapped in mid-drive", u.build() == 2);
            u = open("a", 2); ok("next start runs it", page(u.choose()).equals("three") && u.build() == 3); u.started();
            for (int i = 0; i < 4; i++) { u = open("a", 2); u.choose(); u.started(); }
            ok("a working update stays", u.build() == 3);
            ok("same version isn't fetched again", u.check().equals("current"));

            publish(2, 1, pack("index.html", "old"), ours); ok("replaying an older signed version is ignored", u.check().equals("current"));
            publish(9, 2, pack("index.html", "evil"), pair()); ok("signed by someone else: refused", u.check().equals("failed"));
            publish(4, 2, pack("index.html", "four"), ours); web.put("/updates/route-4.bin", pack("index.html", "swapped")); ok("swapped download: refused", u.check().equals("failed"));
            publish(4, 2, pack("index.html", "four"), ours); String[] t = new String(web.get("/updates/latest.txt")).split("\n");
            web.put("/updates/latest.txt", (b64(new String(Base64.getDecoder().decode(t[0])).replace("build=4", "build=8").getBytes()) + "\n" + t[1]).getBytes()); ok("edited version number: refused", u.check().equals("failed"));
            web.put("/updates/latest.txt", "<html>404</html>".getBytes()); ok("junk instead of an update: refused", u.check().equals("failed"));
            for (String evil : new String[] {"../../evil.txt", "/evil.txt", "a/../../evil.txt", "..\\evil.txt", "C:evil.txt", ".hidden"}) {
                publish(5, 2, pack("index.html", "x", evil, "x"), ours); ok("file name " + evil + ": refused", u.check().equals("failed"));
            }
            try (var all = Files.walk(tmp)) { ok("nothing escaped the update folder", all.noneMatch(p -> p.toString().contains("evil"))); }
            publish(5, 2, pack("js/app.js", "x"), ours); ok("update without a start page: refused", u.check().equals("failed"));
            u = open("a", 2); ok("after all that, the good version still runs", page(u.choose()).equals("three")); u.started();

            publish(6, 5, pack("index.html", "six"), ours); ok("needs a newer app: says so and fetches nothing", u.check().equals("app") && !tmp.resolve("a/www-6").toFile().exists());

            publish(7, 2, pack("index.html", "broken"), ours); ok("broken but signed update is fetched", u.check().equals("ready"));
            ok("broken update gets two tries", page(open("a", 2).choose()).equals("broken") & page(open("a", 2).choose()).equals("broken"));
            u = open("a", 2); ok("then falls back to the built-in files", u.choose() == null && u.build() == 2);
            ok("and isn't fetched again", u.check().equals("current"));
            publish(8, 2, pack("index.html", "eight"), ours); ok("a fixed version still gets through", u.check().equals("ready") && page(open("a", 2).choose()).equals("eight"));
            u = open("a", 10); ok("a newer installed app wins over an old update", u.choose() == null && u.build() == 10 && !tmp.resolve("a/www-8").toFile().exists());

            Files.writeString(tmp.resolve("a/state.properties"), "build=\\uZZZZ"); ok("damaged records don't stop the app", open("a", 2).choose() == null);

            // The real thing, made by update.mjs from the current app files.
            key = Files.readString(Path.of(a[1])).trim(); web.clear();
            try (var f = Files.list(Path.of(a[2]))) { for (Path p : (Iterable<Path>) f::iterator) web.put("/updates/" + p.getFileName(), Files.readAllBytes(p)); }
            u = open("real", 2); u.choose(); ok("update.mjs output is accepted", u.check().equals("ready"));
            File d = open("real", 2).choose(); int files = 0; boolean same = true;
            try (var w = Files.walk(d.toPath())) { for (Path p : (Iterable<Path>) w.filter(Files::isRegularFile)::iterator) { files++; same &= Files.mismatch(p, Path.of(a[3]).resolve(d.toPath().relativize(p))) == -1; } }
            ok("all " + files + " files match the app exactly", same && files > 10);
        } finally { srv.stop(0); }
        System.out.println((n - bad) + " of " + n + " passed"); System.exit(bad == 0 ? 0 : 1);
    }
}
