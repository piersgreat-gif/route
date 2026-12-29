package nav.route.app;

import com.sun.net.httpserver.HttpServer;
import java.net.InetSocketAddress;
import java.util.concurrent.atomic.AtomicReference;

/** Checks that only the few allowed questions leave the phone, and that answers come back intact. Run with android/test.ps1. */
public class FlightsTest {
    static int n, bad;
    static void ok(String what, boolean pass) { n++; if (!pass) bad++; System.out.println((pass ? "ok   " : "FAIL ") + what); }

    public static void main(String[] a) throws Exception {
        String p = Flights.PATH;
        ok("around a point", "/v2/point/51.47/-0.45/100".equals(Flights.address(p + "point/51.47/-0.45/100")));
        ok("flight codes", "/v2/callsign/BAW117,SHT117".equals(Flights.address(p + "callsign/BAW117,SHT117")));
        ok("registration", "/v2/reg/G-VIIN".equals(Flights.address(p + "reg/G-VIIN")));
        ok("path flown", "/1/trace/full/4006c0".equals(Flights.address(p + "trace/full/4006c0")));
        for (String evil : new String[] {"", "../x", "point/51.47/-0.45/100/../../x", "point/51.47123/-0.45/100", "callsign/BAW117?x=1", "callsign/A@evil.com", "reg/G VIIN", "trace/full/4006c0/..", "trace/4006c0", "trace/full/~006c0", "mil", "point/a/b/c", "callsign/BAW117\nX"})
            ok("refused: " + evil.replace("\n", "\\n"), Flights.address(p + evil) == null);
        ok("other paths refused", Flights.address("/index.html") == null && Flights.address(null) == null);

        AtomicReference<String> agent = new AtomicReference<>();
        HttpServer srv = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        srv.createContext("/", x -> {
            agent.set(x.getRequestHeaders().getFirst("User-Agent")); String to = x.getRequestURI().getPath();
            x.getResponseHeaders().set("X-RateLimit-Remaining", "42");
            if (to.endsWith("FULL")) { x.getResponseHeaders().set("Retry-After", "900"); x.sendResponseHeaders(429, -1); }
            else if (to.endsWith("MOVED")) { x.getResponseHeaders().set("Location", "/v2/reg/OTHER"); x.sendResponseHeaders(302, -1); }
            else { byte[] d = "{\"ac\":[]}".getBytes(); x.sendResponseHeaders(200, d.length); x.getResponseBody().write(d); }
            x.close();
        });
        srv.start(); String host = "http://127.0.0.1:" + srv.getAddress().getPort();
        try {
            Flights.Answer r = Flights.get(host, p + "reg/G-VIIN", "Route/9");
            ok("answer comes back", r.status == 200 && new String(r.body).equals("{\"ac\":[]}") && "42".equals(r.headers.get("X-Left")));
            ok("says who it is", "Route/9".equals(agent.get()));
            r = Flights.get(host, p + "reg/FULL", "Route/9"); ok("out of lookups: passed on with the wait", r.status == 429 && "900".equals(r.headers.get("Retry-After")));
            ok("redirects aren't followed", Flights.get(host, p + "reg/MOVED", "Route/9").status == 502);
            ok("bad question: nothing sent", Flights.get(host, p + "mil", "Route/9").status == 404);
        } finally { srv.stop(0); }
        ok("no connection: says so", Flights.get(host, p + "reg/G-VIIN", "Route/9").status == 504);
        System.out.println((n - bad) + " of " + n + " passed"); System.exit(bad == 0 ? 0 : 1);
    }
}
