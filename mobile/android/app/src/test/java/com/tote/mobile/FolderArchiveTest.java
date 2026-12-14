package com.tote.mobile;

import static org.junit.Assert.*;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.util.zip.ZipInputStream;
import org.junit.Test;

public class FolderArchiveTest {
    @Test public void roundTripWithEmptyFoldersUnicodeAndBinaryChunks() throws Exception {
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        FolderArchive zip = new FolderArchive(bytes);
        zip.entry("Builds", true, 0);
        zip.entry("Builds/empty", true, 0);
        zip.entry("Builds/Örnek.bin", false, 3);
        zip.write(new byte[]{-1, 0});
        zip.write(new byte[]{42});
        zip.entry("Builds/zero", false, 0);
        zip.finish();
        try (ZipInputStream in = new ZipInputStream(new ByteArrayInputStream(bytes.toByteArray()))) {
            assertEquals("Builds/", in.getNextEntry().getName());
            assertEquals("Builds/empty/", in.getNextEntry().getName());
            assertEquals("Builds/Örnek.bin", in.getNextEntry().getName());
            assertArrayEquals(new byte[]{-1, 0, 42}, in.readAllBytes());
            assertEquals("Builds/zero", in.getNextEntry().getName());
            assertEquals(-1, in.read());
            assertNull(in.getNextEntry());
        }
    }

    @Test public void refusesUnsafeNamesAndIncompleteOrOversizedArchives() throws Exception {
        try (FolderArchive zip = new FolderArchive(new ByteArrayOutputStream())) {
            for (String path : new String[]{"", "/outside", "a/..", "a/./b", "a//b", "a\\b", "a/C:foo", "a\nb"})
                assertThrows(IOException.class, () -> zip.entry(path, false, 0));
            assertThrows(IOException.class, zip::finish);
            assertThrows(IOException.class, () -> zip.entry("too-big", false, (1L << 31) + 1));
            zip.entry("partial", false, 2);
            zip.write(new byte[]{1});
            assertThrows(IOException.class, () -> zip.write(new byte[]{2, 3}));
            assertThrows(IOException.class, () -> zip.entry("next", false, 0));
            assertThrows(IOException.class, zip::finish);
        }
    }
}
