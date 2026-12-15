package com.tote.mobile;

import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.AtomicFile;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileOutputStream;
import java.security.KeyStore;
import java.security.MessageDigest;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;

/** One phone-local, opt-in file. No raw text in preferences, grants, logs or backups. */
@CapacitorPlugin(name = "ToteDrafts")
public class ToteDraftsPlugin extends Plugin {
    private static final String ALIAS = "com.tote.mobile.drafts.v1";
    // A recreation can briefly overlap the old bridge.
    private static final Object LOCK = new Object();

    private AtomicFile file() {
        return new AtomicFile(new File(getContext().getNoBackupFilesDir(), "terminal-drafts-v1"));
    }
    private KeyStore store() throws Exception {
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        return store;
    }
    private SecretKey key(boolean create) throws Exception {
        KeyStore store = store();
        if (store.containsAlias(ALIAS)) return (SecretKey) store.getKey(ALIAS, null);
        if (!create) throw new IllegalStateException();
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        generator.init(new KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setKeySize(256).setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build());
        return generator.generateKey();
    }
    private String revision(byte[] data) throws Exception {
        return data == null ? "" : android.util.Base64.encodeToString(
            MessageDigest.getInstance("SHA-256").digest(data), android.util.Base64.NO_WRAP);
    }
    private byte[] current(AtomicFile file) throws Exception {
        if (!file.getBaseFile().exists()) return null;
        if (file.getBaseFile().length() > DraftCipher.LIMIT + 28L) throw new IllegalStateException();
        return file.readFully();
    }
    @PluginMethod public void loadDrafts(PluginCall call) {
        synchronized (LOCK) {
            try {
                byte[] data = current(file());
                JSObject result = new JSObject();
                result.put("revision", revision(data));
                if (data != null) result.put("value", DraftCipher.open(key(false), data));
                call.resolve(result);
            } catch (Exception error) { call.reject("Protected drafts could not be opened on this phone."); }
        }
    }
    @PluginMethod public void saveDrafts(PluginCall call) {
        synchronized (LOCK) {
            try {
                AtomicFile file = file();
                if (!revision(current(file)).equals(call.getString("revision"))) {
                    call.reject("A newer copy of the phone drafts exists. Reopen Tote to review it.");
                    return;
                }
                byte[] data = DraftCipher.seal(key(true), call.getString("value", ""));
                FileOutputStream output = file.startWrite();
                try { output.write(data); file.finishWrite(output); }
                catch (Exception error) { file.failWrite(output); throw error; }
                byte[] saved = current(file);
                if (saved == null || !MessageDigest.isEqual(saved, data)) throw new IllegalStateException();
                JSObject result = new JSObject();
                result.put("revision", revision(saved));
                call.resolve(result);
            } catch (Exception error) { call.reject("Could not protect drafts on this phone."); }
        }
    }
    @PluginMethod public void clearDrafts(PluginCall call) {
        synchronized (LOCK) {
            try {
                AtomicFile file = file();
                if (!call.getBoolean("reset", false) && !revision(current(file)).equals(call.getString("revision"))) {
                    call.reject("The phone drafts changed. Review them before deleting.");
                    return;
                }
                store().deleteEntry(ALIAS);
                file.delete();
                if (file.getBaseFile().exists()) throw new IllegalStateException();
                call.resolve();
            } catch (Exception error) { call.reject("Could not remove protected drafts on this phone."); }
        }
    }
}
