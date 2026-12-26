package com.dhananjaytech.zenpdf_allpdftoolsinoneplace.documents;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.DataInputStream;
import java.io.DataOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import org.junit.Before;
import org.junit.Test;

public final class PrivateFilesTest {
    private Path folder;

    @Before public void createFolder() throws Exception {
        folder = Files.createTempDirectory("private-files").toRealPath();
    }

    @Test public void aNameMustStayInsideItsFolder() throws Exception {
        assertEquals(folder.resolve("a.bin"), PrivateFiles.direct(folder, "a.bin"));
        for (String name : new String[] {"", ".", "..", "../a.bin", "sub/a.bin", "/a.bin"}) {
            assertThrows(name, IOException.class, () -> PrivateFiles.direct(folder, name));
        }
    }

    @Test public void linksAreNeverTakenForAFolderOrAFile() throws Exception {
        Path real = PrivateFiles.ensureDirectory(folder, "real");
        assertEquals(real, PrivateFiles.ensureDirectory(folder, "real"));
        Path file = Files.write(real.resolve("file"), new byte[] {1, 2, 3});
        PrivateFiles.requireRegular(file, 3);
        PrivateFiles.requireRegular(file, -1);
        assertThrows(IOException.class, () -> PrivateFiles.requireRegular(file, 4));
        assertThrows(IOException.class, () -> PrivateFiles.requireRegular(real, -1));

        Path folderLink = Files.createSymbolicLink(folder.resolve("folder-link"), real);
        Path fileLink = Files.createSymbolicLink(folder.resolve("file-link"), file);
        assertThrows(IOException.class, () -> PrivateFiles.existingDirectory(folderLink));
        assertThrows(IOException.class, () -> PrivateFiles.ensureDirectory(folder, "folder-link"));
        assertThrows(IOException.class, () -> PrivateFiles.requireRegular(fileLink, -1));
        PrivateFiles.deleteExact(fileLink);
        PrivateFiles.deleteExact(real);
        PrivateFiles.deleteExact(folder.resolve("missing"));
        assertTrue(Files.isSymbolicLink(fileLink) && Files.exists(file));
        PrivateFiles.deleteExact(file);
        assertFalse(Files.exists(file));
    }

    @Test public void aRecordIsReplacedWholeAndReadWithinItsLimit() throws Exception {
        Path record = folder.resolve("a.owned");
        Files.write(folder.resolve("a.owned.tmp"), new byte[] {9});
        PrivateFiles.publishReplace(record, new byte[] {1, 2});
        PrivateFiles.publishReplace(record, new byte[] {3, 4, 5});
        assertArrayEquals(new byte[] {3, 4, 5}, PrivateFiles.readRecord(record, 3));
        assertFalse(Files.exists(folder.resolve("a.owned.tmp")));
        assertThrows(IOException.class, () -> PrivateFiles.readRecord(record, 2));
        Path empty = Files.createFile(folder.resolve("empty"));
        assertThrows(IOException.class, () -> PrivateFiles.readRecord(empty, 3));
    }

    @Test public void recordTextsAreShortNonemptyAscii() throws Exception {
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        PrivateFiles.writeAscii(new DataOutputStream(bytes), "application/pdf");
        assertEquals("application/pdf", read(bytes.toByteArray(), 15));
        assertThrows(IOException.class, () -> read(bytes.toByteArray(), 14));
        assertThrows(IOException.class, () -> read(new byte[] {0}, 14));
        assertThrows(IOException.class, () -> read(new byte[] {1, (byte) 0xe9}, 14));
        for (String value : new String[] {"\u00e9", "a".repeat(256)}) {
            assertThrows(IOException.class, () -> PrivateFiles.writeAscii(
                    new DataOutputStream(new ByteArrayOutputStream()), value));
        }
    }

    @Test public void checksumsAreLowercaseHex() throws Exception {
        assertEquals("000f80ff", PrivateFiles.hex(new byte[] {0, 15, (byte) 128, (byte) 255}));
        assertEquals("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
                PrivateFiles.hex(PrivateFiles.sha256()
                        .digest("abc".getBytes(StandardCharsets.US_ASCII))));
    }

    private static String read(byte[] bytes, int maximum) throws IOException {
        return PrivateFiles.readAscii(new DataInputStream(new ByteArrayInputStream(bytes)), maximum);
    }
}
