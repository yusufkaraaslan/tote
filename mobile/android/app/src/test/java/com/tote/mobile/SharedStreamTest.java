package com.tote.mobile;

import static org.junit.Assert.*;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.util.Arrays;
import org.junit.Test;

public class SharedStreamTest {
    @Test public void keepsNamesPortableAndSingleComponent() {
        for (String name : new String[]{"img.jpg","Bölüm 1.pdf","分析.md","sub-docs.2026.txt"})
            assertTrue(name,SharedStream.safeName(name));
        for (String name : new String[]{"", ".", "..", "../project", "/x","dir\\name","x:ads","doc\u202Efdp.exe",
                "x\n2","love\u0001","bad.","trailing ","Nul","com1.txt","a".repeat(241),"東".repeat(81)})
            assertFalse(name,SharedStream.safeName(name));
    }

    @Test public void verifiesSizeOffsetAndEndOfStream() throws IOException {
        byte[] input = new byte[SharedStream.CHUNK+1];
        Arrays.fill(input,(byte)7);
        try (SharedStream source = stream(input,input.length)) {
            assertThrows(IOException.class,()->source.read(1));
            assertArrayEquals(Arrays.copyOf(input,SharedStream.CHUNK),source.read(0));
            assertThrows(IOException.class,()->source.read(0));
            assertArrayEquals(new byte[]{7},source.read(SharedStream.CHUNK));
            assertThrows(IOException.class,()->source.read(input.length));
        }
        assertThrows(IOException.class,()->stream(new byte[1],0));
        assertThrows(IOException.class,()->stream(new byte[0],-1));
        assertThrows(IOException.class,()->stream(new byte[0],SharedStream.MAX_BYTES+1));
        for (byte[] data : new byte[][]{{1},{1,2,3}}) {
            try (SharedStream source = stream(data,2)) {
                assertThrows(IOException.class,()->source.read(0));
            }
        }
    }
    private SharedStream stream(byte[] input, long size) throws IOException {
        return new SharedStream(new ByteArrayInputStream(input),size);
    }
}
