package com.tote.mobile;

import static org.junit.Assert.*;
import java.util.*;
import java.util.concurrent.*;
import mockwebserver3.MockResponse;
import mockwebserver3.MockWebServer;
import okhttp3.*;
import org.json.*;
import org.junit.Test;

public class AttentionLedgerTest {
    static JSONObject hello(String... events) throws Exception {
        JSONArray items = new JSONArray();
        for (String event:events) items.put(new JSONObject().put("id","t1").put("wsId","global")
            .put("runId","run").put("attentionId",event).put("type","review"));
        return new JSONObject().put("t","hello").put("role","host").put("v",1)
            .put("alerts",new JSONObject().put("version",1).put("partial",false).put("items",items));
    }

    @Test public void baselineMuteAndResumeCannotRepeatNotices() throws Exception {
        AttentionLedger ledger = new AttentionLedger();
        ledger.sync(new JSONArray().put("run:before"),new JSONArray());
        AttentionLedger.Snapshot snapshot = new AttentionLedger.Snapshot(hello("before","result","result").toString());
        List<AttentionLedger.Entry> entries = ledger.accept(snapshot);
        assertEquals(1,entries.size());
        assertEquals("result",entries.get(0).attentionId);
        ledger.posted.put("one-use",entries.get(0));
        assertTrue(ledger.accept(snapshot).isEmpty());
        assertTrue(ledger.stale(null).isEmpty());
        assertTrue(ledger.stale(snapshot.events.keySet()).isEmpty());
        ledger.sync(new JSONArray(),new JSONArray().put("run"));
        assertEquals(List.of("one-use"),ledger.stale(null));
        snapshot = new AttentionLedger.Snapshot(hello("muted").toString());
        assertTrue(ledger.accept(snapshot).isEmpty());
        ledger.sync(new JSONArray(),new JSONArray());
        assertTrue(ledger.accept(snapshot).isEmpty());
        for (int n=0;n<600;n++) ledger.accept(new AttentionLedger.Snapshot(hello("item"+n).toString()));
        assertEquals(512,ledger.recent().size());
        assertTrue(ledger.recent().contains("run:item599"));
    }

    @Test public void rejectsWrongHostRoleUntrustedRoutesAndUnboundedResponses() throws Exception {
        for (String invalid:new String[]{"", "localhost", "127.0.0.1", "100.66.1.9/example", "100.128.0.1", "100.64.1.1:40"})
            assertThrows(IllegalArgumentException.class,()->AlertProbe.target(invalid,47821));
        for (int bad:new int[]{-1,0,65536})
            assertThrows(IllegalArgumentException.class,()->AlertProbe.target("100.64.1.1",bad));
        assertEquals("100.64.1.1",AlertProbe.target("100.64.1.1",47821).url().host());
        JSONObject unknown = hello("message");
        unknown.getJSONObject("alerts").getJSONArray("items").getJSONObject(0).put("type","write");
        String[] tooMany = new String[129];
        Arrays.fill(tooMany,"e");
        for (String invalid : new String[]{hello("x").put("role","viewer").toString(),hello("y").put("v",2).toString(),
            hello("z").put("readOnly",true).toString(),hello("a").put("error","no").toString(),
            unknown.toString(),hello(tooMany).toString(),hello("../hidden").toString(), " ".repeat(65537)})
            assertThrows(IllegalArgumentException.class,()->new AttentionLedger.Snapshot(invalid));
    }

    @Test public void onlySendsAnAlertProbeAndNeverBecomesAViewer() throws Exception {
        OkHttpClient client = NativeHttp.client();
        LinkedBlockingQueue<String> requests = new LinkedBlockingQueue<>();
        LinkedBlockingQueue<AttentionLedger.Snapshot> results = new LinkedBlockingQueue<>();
        String reply = hello("new").toString();
        try (MockWebServer server=new MockWebServer()) {
            server.enqueue(new MockResponse.Builder().webSocketUpgrade(new WebSocketListener() {
                @Override public void onMessage(WebSocket ws,String message) {
                    requests.add(message);
                    ws.send(reply);
                }
            }).build());
            server.start();
            AlertProbe probe = new AlertProbe(client,new Request.Builder().url(server.url("/")).build(),
                events->{ if (events!=null) results.add(events); });
            try {
                JSONObject req = new JSONObject(requests.poll(5,TimeUnit.SECONDS));
                assertEquals(5,req.length());
                for (String key:List.of("t","v","role","device","alerts")) assertTrue(req.has(key));
                assertEquals("probe",req.get("role"));
                assertEquals(1,req.getInt("alerts"));
                assertTrue(results.poll(5,TimeUnit.SECONDS).events.containsKey("run:new"));
                assertNull(requests.poll(200,TimeUnit.MILLISECONDS));
            } finally { probe.cancel(); }
        } finally { client.dispatcher().executorService().shutdown(); client.connectionPool().evictAll(); }
    }
}
