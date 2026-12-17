package com.tote.mobile;

import android.os.Process;
import androidx.test.core.app.ActivityScenario;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import com.getcapacitor.*;
import java.io.File;
import java.nio.file.Files;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicReference;
import org.json.*;
import org.junit.Test;
import org.junit.runner.RunWith;
import static org.junit.Assume.assumeTrue;
import static org.junit.Assert.*;

/** Two separate instrumentation invocations on a disposable emulator only.
 * Seed refuses existing drafts. Review verifies the real WebView after
 * process death, then removes only the exact fixture revision. */
@RunWith(AndroidJUnit4.class)
public class DraftRestartTest {
    private static final String SAMPLE = "Unsaved fixture text π 42";
    private static String evaluate(ActivityScenario<MainActivity> s,String js) throws Exception {
        CompletableFuture<String> result = new CompletableFuture<>();
        s.onActivity(a->a.getBridge().getWebView().evaluateJavascript(js,result::complete));
        return result.get(3,TimeUnit.SECONDS);
    }

    @Test public void draftSurvivesProcessDeathForReviewOnly() throws Exception {
        String phase=InstrumentationRegistry.getArguments().getString("draftPhase");
        assumeTrue("seed".equals(phase) || "review".equals(phase));
        assumeTrue(android.os.Build.FINGERPRINT.contains("emu") || android.os.Build.MODEL.contains("sdk"));
        try (ActivityScenario<MainActivity> s=ActivityScenario.launch(MainActivity.class)) {
            AtomicReference<ToteDraftsPlugin> store = new AtomicReference<>();
            s.onActivity(a->store.set((ToteDraftsPlugin)a.getBridge().getPlugin("ToteDrafts").getInstance()));
            ToteDraftsPlugin drafts = store.get();
            File file = new File(drafts.getContext().getNoBackupFilesDir(),"terminal-drafts-v1");
            JSObject loaded = CompanionTest.invoke(drafts::loadDrafts);
            if ("seed".equals(phase)) {
                assertFalse(file.exists());
                assertEquals("",loaded.getString("revision"));
                JSONObject draft = new JSONObject().put("key",new JSONArray().put("phone-fixture").put("work").put("term").toString())
                    .put("id","restart-"+Process.myPid()).put("at",System.currentTimeMillis()).put("run","old-run")
                    .put("label","Test session").put("text",SAMPLE).put("uncertain",true);
                CompanionTest.invoke(drafts::saveDrafts,"value",new JSONArray().put(draft).toString(),"revision","");
                assertTrue(file.exists());
                assertFalse(new String(Files.readAllBytes(file.toPath()),StandardCharsets.UTF_8).contains(SAMPLE));
                return;
            }
            JSONArray entries = new JSONArray(loaded.getString("value"));
            assertEquals(1,entries.length());
            JSONObject draft = entries.getJSONObject(0);
            assertEquals(SAMPLE,draft.getString("text"));
            assertNotEquals("restart-"+Process.myPid(),draft.getString("id"));
            assertTrue(draft.getString("id").startsWith("restart-"));
            String js = "document.getElementById('home-drafts')?.textContent==='Drafts (1)'";
            for(int i=0;i<100 && !"true".equals(evaluate(s,js));i++) Thread.sleep(100);
            assertEquals("true",evaluate(s,js));
            assertEquals("true",evaluate(s,"document.getElementById('home-drafts').click();"+
                "document.querySelector('#phone-drafts textarea').readOnly && "+
                "document.querySelector('#phone-drafts textarea').value==="+JSONObject.quote(SAMPLE)+" && "+
                "document.querySelector('#phone-drafts').textContent.includes('Delivery unconfirmed') && "+
                "document.querySelectorAll('#phone-drafts button:not(.discard)').length===0 && "+
                "document.getElementById('draft').value===''"));
            CompanionTest.invoke(drafts::clearDrafts,"revision",loaded.getString("revision"));
            assertFalse(file.exists());
        }
    }
}
