package nav.route.app;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Asks adsb.lol about aircraft, which web pages aren't able to do themselves. Only these few questions can be asked.
 * Plain Java, so it can be tested without a phone.
 */
class Flights {
    static final String PATH = "/api/flights/";
    private static final Pattern ASK = Pattern.compile("(?:(point/-?\\d{1,2}(?:\\.\\d{1,2})?/-?\\d{1,3}(?:\\.\\d{1,2})?/\\d{1,3})|(callsign/[A-Z0-9]{2,9}(?:,[A-Z0-9]{2,9}){0,4}|reg/[A-Z0-9-]{2,10})|trace/((?:full|recent)/[0-9a-f]{6}))");
    private static final int MAX = 12_000_000;

    static class Answer {
        int status; byte[] body = new byte[0]; final Map<String, String> headers = new LinkedHashMap<>();
        Answer(int status) { this.status = status; headers.put("Cache-Control", "no-store"); }
    }

    /** The address on adsb.lol, or null when it isn't one of the allowed questions. */
    static String address(String path) {
        if (path == null || !path.startsWith(PATH)) return null;
        Matcher m = ASK.matcher(path.substring(PATH.length()));
        if (!m.matches()) return null;
        return m.group(3) != null ? "/1/trace/" + m.group(3) : "/v2/" + (m.group(1) != null ? m.group(1) : m.group(2));
    }

    /** Slow, so never call it on the main thread. */
    static Answer get(String host, String path, String agent) {
        String to = address(path);
        if (to == null) return new Answer(404);
        HttpURLConnection c = null;
        try {
            c = (HttpURLConnection) new URL(host + to).openConnection();
            c.setConnectTimeout(8000); c.setReadTimeout(12000); c.setUseCaches(false); c.setInstanceFollowRedirects(false); c.setRequestProperty("User-Agent", agent);
            int s = c.getResponseCode();
            Answer a = new Answer(s >= 300 && s < 400 ? 502 : s); // Android refuses to pass on a redirect
            String left = c.getHeaderField("X-RateLimit-Remaining"), wait = c.getHeaderField("Retry-After");
            if (left != null) a.headers.put("X-Left", left);
            if (wait != null) a.headers.put("Retry-After", wait);
            if (s == 200) try (InputStream in = c.getInputStream()) {
                ByteArrayOutputStream out = new ByteArrayOutputStream(); byte[] buf = new byte[16384];
                for (int n; (n = in.read(buf)) > 0; ) { if (out.size() + n > MAX) throw new IOException("Too big"); out.write(buf, 0, n); }
                a.body = out.toByteArray();
            }
            return a;
        } catch (IOException e) { return new Answer(504); } finally { if (c != null) c.disconnect(); }
    }
}
