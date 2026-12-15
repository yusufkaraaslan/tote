package com.tote.mobile;

import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.util.Arrays;
import javax.crypto.Cipher;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

final class DraftCipher {
    static final int LIMIT = 1024 * 1024;
    private static final int NONCE = 12, TAG = 16;
    private static final byte[] CONTEXT = "tote/terminal-drafts/v1".getBytes(StandardCharsets.UTF_8);

    static byte[] seal(SecretKey key, String text) throws GeneralSecurityException {
        byte[] plain = text.getBytes(StandardCharsets.UTF_8);
        if (plain.length > LIMIT) throw new GeneralSecurityException("Draft size limit");
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE, key);
        cipher.updateAAD(CONTEXT);
        byte[] nonce = cipher.getIV(), body = cipher.doFinal(plain);
        if (nonce.length != NONCE) throw new GeneralSecurityException("Unexpected nonce");
        byte[] result = Arrays.copyOf(nonce, nonce.length + body.length);
        System.arraycopy(body, 0, result, nonce.length, body.length);
        return result;
    }

    static String open(SecretKey key, byte[] data) throws GeneralSecurityException {
        if (data.length < NONCE + TAG || data.length > LIMIT + NONCE + TAG)
            throw new GeneralSecurityException("Invalid draft length");
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(128, data, 0, NONCE));
        cipher.updateAAD(CONTEXT);
        return new String(cipher.doFinal(data, NONCE, data.length - NONCE), StandardCharsets.UTF_8);
    }
}
