package com.dhananjaytech.zenpdf_allpdftoolsinoneplace.reader;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import android.content.SharedPreferences;

import java.lang.reflect.Proxy;
import java.util.HashMap;
import java.util.Map;
import org.junit.Test;

public final class PdfReaderViewModeTest {
    private final Map<String, Object> stored = new HashMap<>();
    private final SharedPreferences store = store();

    @Test public void aPdfScrollsUntilThePersonChooses() {
        assertFalse(PdfReaderViewMode.isPageByPage(store));
        assertTrue("asking stores nothing", stored.isEmpty());
    }

    @Test public void theChoiceIsRememberedBothWays() {
        PdfReaderViewMode.remember(store, true);
        assertTrue(PdfReaderViewMode.isPageByPage(store));
        PdfReaderViewMode.remember(store, false);
        assertFalse(PdfReaderViewMode.isPageByPage(store));
        assertEquals("one entry of its own", 1, stored.size());
    }

    private SharedPreferences store() {
        ClassLoader loader = getClass().getClassLoader();
        SharedPreferences.Editor[] editor = {null};
        editor[0] = (SharedPreferences.Editor) Proxy.newProxyInstance(loader,
                new Class<?>[] {SharedPreferences.Editor.class}, (proxy, method, arguments) -> {
                    if (method.getName().equals("putBoolean")) {
                        stored.put((String) arguments[0], arguments[1]);
                        return editor[0];
                    }
                    if (method.getName().equals("apply")) return null;
                    throw new UnsupportedOperationException(method.getName());
                });
        return (SharedPreferences) Proxy.newProxyInstance(loader,
                new Class<?>[] {SharedPreferences.class}, (proxy, method, arguments) -> {
                    if (method.getName().equals("edit")) return editor[0];
                    if (method.getName().equals("getBoolean")) return stored.getOrDefault(arguments[0], arguments[1]);
                    throw new UnsupportedOperationException(method.getName());
                });
    }
}
