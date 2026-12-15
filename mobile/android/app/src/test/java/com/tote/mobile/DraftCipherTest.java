package com.tote.mobile;

import static org.junit.Assert.*;
import java.security.GeneralSecurityException;
import java.util.Arrays;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import org.junit.Test;

public class DraftCipherTest {
    @Test public void authenticateEachSaveAndRejectReplacedKeyOrChangedData() throws Exception {
        KeyGenerator generator = KeyGenerator.getInstance("AES");
        generator.init(256);
        SecretKey key = generator.generateKey();
        String draft = "Reply only after review.\nΔ便";
        byte[] data = DraftCipher.seal(key, draft);
        assertEquals(draft, DraftCipher.open(key, data));
        assertFalse(Arrays.equals(data, DraftCipher.seal(key, draft)));
        assertThrows(GeneralSecurityException.class, () -> DraftCipher.open(generator.generateKey(), data));
        data[data.length - 1] ^= 4;
        assertThrows(GeneralSecurityException.class, () -> DraftCipher.open(key, data));
        assertThrows(GeneralSecurityException.class, () -> DraftCipher.open(key, new byte[20]));
        assertThrows(GeneralSecurityException.class, () -> DraftCipher.seal(key, "x".repeat(DraftCipher.LIMIT + 1)));
    }
}
