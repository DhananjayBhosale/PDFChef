package com.dhananjaytech.zenpdf_allpdftoolsinoneplace.documents;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.FileTime;
import java.util.List;
import java.util.stream.Collectors;
import org.junit.Test;

public final class StorageQuarantineTest {
    @Test public void aFullFolderLetsTheOldestGoAndKeepsTheNewLeftover() throws Exception {
        Path store = Files.createTempDirectory("quarantine-full");
        Path quarantine = Files.createDirectory(store.resolve(StorageQuarantine.DIRECTORY));
        for (int index = 0; index < StorageQuarantine.MAXIMUM_KEPT; index++) {
            Path kept = Files.write(quarantine.resolve("old-" + index), new byte[] {1});
            Files.setLastModifiedTime(kept, FileTime.fromMillis(1_000_000L + index * 1_000L));
        }
        Path leftover = Files.write(store.resolve("valid.transient"), new byte[] {2});

        StorageQuarantine.moveAside(store, leftover);

        assertFalse(Files.exists(leftover));
        List<String> names = list(quarantine);
        assertEquals(StorageQuarantine.MAXIMUM_KEPT, names.size());
        assertFalse("the oldest made room", names.contains("old-0"));
        assertTrue(names.contains("old-1"));
        assertTrue("the new leftover is kept", names.stream().anyMatch(name -> name.endsWith("-valid.transient")));
    }

    @Test public void aLeftoverLargerThanTheCapIsDeletedInsteadOfKept() throws Exception {
        Path store = Files.createTempDirectory("quarantine-large");
        Path stray = Files.write(store.resolve("stray.pdf"),
                new byte[(int) StorageQuarantine.MAXIMUM_KEPT_BYTES + 1]);
        Path small = Files.write(store.resolve("small.bin"), new byte[] {3});

        StorageQuarantine.moveAside(store, stray);
        StorageQuarantine.moveAside(store, small);

        assertFalse(Files.exists(stray));
        List<String> names = list(store.resolve(StorageQuarantine.DIRECTORY));
        assertEquals(1, names.size());
        assertTrue(names.get(0).endsWith("-small.bin"));
    }

    @Test public void directoriesAndLinksStillFailClosed() throws Exception {
        Path store = Files.createTempDirectory("quarantine-unsafe");
        Path directory = Files.createDirectory(store.resolve("folder"));
        Path link = Files.createSymbolicLink(store.resolve("link"), directory);
        for (Path unsafe : new Path[] {directory, link}) {
            try {
                StorageQuarantine.moveAside(store, unsafe);
                fail("moved " + unsafe);
            } catch (IOException expected) {
                assertTrue(Files.exists(unsafe, java.nio.file.LinkOption.NOFOLLOW_LINKS));
            }
        }
    }

    private static List<String> list(Path folder) throws IOException {
        try (var children = Files.list(folder)) {
            return children.map(path -> path.getFileName().toString()).collect(Collectors.toList());
        }
    }
}
