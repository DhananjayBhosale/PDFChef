package com.dhananjaytech.zenpdf_allpdftoolsinoneplace;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;

import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.lang.reflect.Method;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Set;
import java.util.TreeSet;
import org.junit.Test;

public final class AndroidStorageStatsPluginContractTest {
    @Test public void pluginExposesOnlyTheNoArgumentStorageStatsMethod() throws Exception {
        Class<?> type = AndroidStorageStatsPlugin.class;
        CapacitorPlugin annotation = type.getAnnotation(CapacitorPlugin.class);
        assertNotNull(annotation);
        assertEquals("AndroidStorageStats", annotation.name());
        assertArrayEquals(new int[0], annotation.requestCodes());
        assertEquals(0, annotation.permissions().length);

        TreeSet<String> exposed = new TreeSet<>();
        for (Method method : type.getDeclaredMethods()) {
            PluginMethod pluginMethod = method.getAnnotation(PluginMethod.class);
            if (pluginMethod == null) continue;
            exposed.add(method.getName());
            assertEquals(void.class, method.getReturnType());
            assertArrayEquals(new Class<?>[] {PluginCall.class}, method.getParameterTypes());
            assertEquals(PluginMethod.RETURN_PROMISE, pluginMethod.returnType());
        }
        assertEquals(Set.of("getStorageStats"), exposed);
    }

    @Test public void bridgeDoesNotExposeStorageDetails() throws Exception {
        String source = source("src/main/java/com/dhananjaytech/zenpdf_allpdftoolsinoneplace/"
                + "AndroidStorageStatsPlugin.java");
        for (String absent : new String[] {"getMessage()", "printStackTrace(", "Log.",
                "System.out", "addListener", "output.put(\"path\"", "output.put(\"filename\"",
                "output.put(\"uri\""}) {
            assertFalse(absent, source.contains(absent));
        }
    }

    private static String source(String relative) throws Exception {
        Path directory = Path.of(System.getProperty("user.dir")).toAbsolutePath();
        while (directory != null) {
            Path app = Files.isDirectory(directory.resolve("src/main"))
                    ? directory : directory.resolve("android/app");
            Path file = app.resolve(relative);
            if (Files.isRegularFile(file)) {
                return new String(Files.readAllBytes(file), StandardCharsets.UTF_8);
            }
            directory = directory.getParent();
        }
        throw new AssertionError("Could not locate " + relative);
    }
}
