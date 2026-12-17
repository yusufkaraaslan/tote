package com.tote.mobile;

import java.util.*;
import org.json.*;

/** Only generic event types and exact deep-link identities leave the probe.
 * One in-memory ledger per explicit watch. No titles, prompts or output. */
final class AttentionLedger {
    static final int SEEN = 512, MUTED = 256, PENDING = 32;
    private final Set<String> seen = new LinkedHashSet<>();
    private final Set<String> muted = new HashSet<>();
    final Map<String,Entry> posted = new LinkedHashMap<>();

    static final class Entry {
        final String id, wsId, runId, attentionId, type, key;
        Entry(JSONObject item) throws JSONException {
            id = field(item, "id");
            wsId = field(item, "wsId");
            runId = field(item, "runId");
            attentionId = field(item, "attentionId");
            type = field(item, "type");
            if (!("attention".equals(type) || "review".equals(type))) throw new IllegalArgumentException();
            key = runId + ":" + attentionId;
        }
    }

    private static String field(JSONObject item, String key) throws JSONException {
        Object value = item.get(key);
        if (!(value instanceof String) || !((String)value).matches("[a-zA-Z0-9_-]{1,128}"))
            throw new IllegalArgumentException();
        return (String)value;
    }

    private void remember(String key) {
        seen.add(key);
        if (seen.size()>SEEN) seen.remove(seen.iterator().next());
    }

    List<String> recent() { return new ArrayList<>(seen); }

    void sync(JSONArray recent, JSONArray silence) throws JSONException {
        if (recent == null || recent.length()>SEEN || silence == null || silence.length()>MUTED)
            throw new IllegalArgumentException();
        Set<String> next = new HashSet<>();
        for (int i=0;i<silence.length();i++) {
            String id = silence.getString(i);
            if (!id.matches("[a-zA-Z0-9_-]{1,128}")) throw new IllegalArgumentException();
            next.add(id);
        }
        for (int i=0;i<recent.length();i++) {
            String key = recent.getString(i);
            if (!key.matches("[a-zA-Z0-9_-]{1,128}:[a-zA-Z0-9_-]{1,128}")) throw new IllegalArgumentException();
            remember(key);
        }
        muted.clear();
        muted.addAll(next);
    }

    /** Null means an incomplete foreground refresh. Never cancel unrelated
     * notifications from a partial page, a timeout or an offline snapshot. */
    List<String> stale(Set<String> current) {
        List<String> remove = new ArrayList<>();
        for (Map.Entry<String,Entry> row: posted.entrySet()) {
            Entry entry = row.getValue();
            if (muted.contains(entry.runId) || (current!=null && !current.contains(entry.key)))
                remove.add(row.getKey());
        }
        for (String token : remove) posted.remove(token);
        return remove;
    }

    static final class Snapshot {
        final Map<String,Entry> events = new LinkedHashMap<>();
        final boolean partial;
        Snapshot(String message) throws JSONException {
            if (message.length()>65536) throw new IllegalArgumentException();
            JSONObject hello = new JSONObject(message);
            if (!"hello".equals(hello.get("t")) || !"host".equals(hello.get("role")) ||
                !Integer.valueOf(1).equals(hello.get("v")) || hello.has("error") || hello.optBoolean("readOnly"))
                throw new IllegalArgumentException();
            JSONObject data = hello.getJSONObject("alerts");
            if (!Integer.valueOf(1).equals(data.get("version")) || !(data.get("partial") instanceof Boolean))
                throw new IllegalArgumentException();
            partial = data.getBoolean("partial");
            JSONArray rows = data.getJSONArray("items");
            if (rows.length()>128) throw new IllegalArgumentException();
            for (int i=0;i<rows.length();i++) {
                Entry entry = new Entry(rows.getJSONObject(i));
                events.put(entry.key,entry);
            }
        }
    }

    List<Entry> accept(Snapshot snapshot) {
        List<Entry> result = new ArrayList<>();
        for (Entry entry: snapshot.events.values()) {
            if (!seen.contains(entry.key) && !muted.contains(entry.runId)) result.add(entry);
            remember(entry.key);
        }
        return result;
    }
}
