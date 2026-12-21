package com.dhananjaytech.zenpdf_allpdftoolsinoneplace;

import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.ColorSpace;
import android.graphics.ImageDecoder;
import android.os.Build;
import android.os.SystemClock;
import android.util.Base64;
import com.dhananjaytech.zenpdf_allpdftoolsinoneplace.documents.AndroidDocumentIngressPolicy;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.util.Arrays;
import java.util.UUID;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.RejectedExecutionException;

/**
 * Turns a HEIC photo into a JPEG for the web view, which has no HEIC decoder (16 Dec 2026: photos
 * from Samsung cameras could not be added to a PDF). Android decodes HEIC itself since Android 9.
 *
 * The photo arrives in chunks, is decoded straight to the app's photo size and comes back in
 * chunks. It stays in memory: nothing is written to disk. One photo at a time; the web client
 * queues the rest. The JPEG is freed as soon as its last chunk is read, and a session the page
 * stops using is dropped after a minute (20 Dec 2026 review).
 */
@CapacitorPlugin(name = "AndroidImageDecoder")
public final class AndroidImageDecoderPlugin extends Plugin {
    private static final int JPEG_QUALITY = 95;
    private final ScheduledExecutorService worker = Executors.newSingleThreadScheduledExecutor();
    private Session session;

    private static final class Session {
        final String ref = UUID.randomUUID().toString();
        byte[] input;
        int received;
        byte[] output;
        boolean converting;
        long touchedAt = SystemClock.elapsedRealtime();

        Session(int length) {
            input = new byte[length];
        }
    }

    /** Drops the session once it has gone unused for IDLE_SESSION_MILLIS; checks again until then. */
    private void scheduleExpiry(Session watched) {
        try {
            worker.schedule(() -> {
                synchronized (this) {
                    if (session != watched) return;
                    if (!watched.converting && ImageConversionPolicy.isIdle(
                            watched.touchedAt, SystemClock.elapsedRealtime())) {
                        session = null;
                        return;
                    }
                }
                scheduleExpiry(watched);
            }, ImageConversionPolicy.IDLE_SESSION_MILLIS, TimeUnit.MILLISECONDS);
        } catch (RejectedExecutionException destroyed) {
            // The plugin is being torn down, which drops the session anyway.
        }
    }

    @PluginMethod
    public void begin(PluginCall call) {
        Long length = ImageConversionPolicy.exactInteger(
                call.getData().opt("byteLength"), 1, ImageConversionPolicy.MAXIMUM_INPUT_BYTES);
        if (length == null) {
            invalid(call);
            return;
        }
        Session next;
        try {
            next = new Session(length.intValue());
        } catch (OutOfMemoryError failure) {
            tooLarge(call);
            return;
        }
        synchronized (this) {
            session = next;
        }
        scheduleExpiry(next);
        JSObject output = new JSObject();
        output.put("sessionRef", next.ref);
        call.resolve(output);
    }

    @PluginMethod
    public void append(PluginCall call) {
        byte[] chunk = ImageConversionPolicy.decodeChunk(call.getString("data"));
        int received;
        synchronized (this) {
            Session current = current(call);
            if (current == null || chunk == null || current.input == null || current.converting
                    || current.received + chunk.length > current.input.length) {
                invalid(call);
                return;
            }
            System.arraycopy(chunk, 0, current.input, current.received, chunk.length);
            current.received += chunk.length;
            received = current.received;
        }
        JSObject output = new JSObject();
        output.put("receivedBytes", received);
        call.resolve(output);
    }

    @PluginMethod
    public void convert(PluginCall call) {
        Long maxPixels = ImageConversionPolicy.exactInteger(
                call.getData().opt("maxPixels"), 1, ImageConversionPolicy.MAXIMUM_OUTPUT_PIXELS);
        Session current;
        byte[] input;
        synchronized (this) {
            current = current(call);
            if (current == null || maxPixels == null || current.input == null || current.converting
                    || current.received != current.input.length) {
                invalid(call);
                return;
            }
            if (!AndroidDocumentIngressPolicy.isHeif(current.input)) {
                unreadable(call);
                return;
            }
            current.converting = true;
            input = current.input;
        }
        // Off the shared plugin thread: a 50 MP photo takes a second or two to decode.
        try {
            worker.execute(() -> {
                Converted converted = null;
                boolean tooLarge = false;
                try {
                    converted = encodeJpeg(input, maxPixels);
                } catch (OutOfMemoryError | TooLarge failure) {
                    tooLarge = true;
                } catch (IOException | RuntimeException failure) {
                    // A broken or unsupported photo: reported as unreadable below.
                }
                synchronized (this) {
                    current.input = null;
                    current.converting = false;
                    if (converted != null) current.output = converted.bytes;
                }
                if (converted == null) {
                    if (tooLarge) tooLarge(call); else unreadable(call);
                    return;
                }
                JSObject output = new JSObject();
                output.put("byteLength", converted.bytes.length);
                output.put("width", converted.width);
                output.put("height", converted.height);
                call.resolve(output);
            });
        } catch (RejectedExecutionException destroyed) {
            // The plugin is being torn down (worker shut down): answer instead of crashing the bridge.
            synchronized (this) {
                current.input = null;
                current.converting = false;
            }
            unreadable(call);
        }
    }

    @PluginMethod
    public void read(PluginCall call) {
        Long offset = ImageConversionPolicy.exactInteger(call.getData().opt("offset"), 0, Integer.MAX_VALUE);
        Long length = ImageConversionPolicy.exactInteger(
                call.getData().opt("length"), 1, ImageConversionPolicy.MAXIMUM_CHUNK_BYTES);
        byte[] chunk;
        synchronized (this) {
            Session current = current(call);
            if (current == null || offset == null || length == null || current.output == null
                    || offset + length > current.output.length) {
                invalid(call);
                return;
            }
            chunk = Arrays.copyOfRange(current.output, offset.intValue(), (int) (offset + length));
            // The page reads in order and ends the session next: the JPEG is not kept for it.
            if (offset + length == current.output.length) session = null;
        }
        JSObject output = new JSObject();
        output.put("data", Base64.encodeToString(chunk, Base64.NO_WRAP));
        call.resolve(output);
    }

    @PluginMethod
    public void end(PluginCall call) {
        synchronized (this) {
            if (current(call) != null) session = null;
        }
        call.resolve();
    }

    @Override
    protected void handleOnDestroy() {
        worker.shutdownNow();
        synchronized (this) {
            session = null;
        }
    }

    /** The open session this call names, marked as just used; null when it names none. */
    private Session current(PluginCall call) {
        String ref = call.getString("sessionRef");
        if (session == null || !session.ref.equals(ref)) return null;
        session.touchedAt = SystemClock.elapsedRealtime();
        return session;
    }

    /** A header that declares more pixels than any phone decodes. */
    private static final class TooLarge extends RuntimeException {
        TooLarge() {
            super(null, null, false, false);
        }
    }

    private static final class Converted {
        final byte[] bytes;
        final int width;
        final int height;

        Converted(byte[] bytes, int width, int height) {
            this.bytes = bytes;
            this.width = width;
            this.height = height;
        }
    }

    /**
     * ImageDecoder applies the photo's own rotation, so the JPEG is upright and carries no EXIF
     * turn for the web view to apply again.
     */
    private static Converted encodeJpeg(byte[] input, long maxPixels) throws IOException {
        Bitmap decoded = ImageDecoder.decodeBitmap(
                ImageDecoder.createSource(ByteBuffer.wrap(input)),
                (decoder, info, source) -> {
                    if (ImageConversionPolicy.isTooLargeToDecode(
                            info.getSize().getWidth(), info.getSize().getHeight())) {
                        throw new TooLarge();
                    }
                    int[] target = ImageConversionPolicy.targetSize(
                            info.getSize().getWidth(), info.getSize().getHeight(), maxPixels);
                    decoder.setTargetSize(target[0], target[1]);
                    decoder.setAllocator(ImageDecoder.ALLOCATOR_SOFTWARE);
                    decoder.setTargetColorSpace(ColorSpace.get(ColorSpace.Named.SRGB));
                });
        Bitmap bitmap = decoded;
        try {
            // An HDR gain map would only make the JPEG bigger; the PDF shows the standard picture.
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE && bitmap.hasGainmap()) {
                bitmap.setGainmap(null);
            }
            if (bitmap.hasAlpha()) {
                Bitmap opaque = Bitmap.createBitmap(bitmap.getWidth(), bitmap.getHeight(), Bitmap.Config.ARGB_8888);
                Canvas canvas = new Canvas(opaque);
                canvas.drawColor(Color.WHITE);
                canvas.drawBitmap(bitmap, 0, 0, null);
                bitmap.recycle();
                bitmap = opaque;
            }
            ByteArrayOutputStream jpeg = new ByteArrayOutputStream();
            if (!bitmap.compress(Bitmap.CompressFormat.JPEG, JPEG_QUALITY, jpeg)) {
                throw new IOException("The picture could not be encoded.");
            }
            return new Converted(jpeg.toByteArray(), bitmap.getWidth(), bitmap.getHeight());
        } finally {
            bitmap.recycle();
            if (decoded != bitmap) decoded.recycle();
        }
    }

    private static void invalid(PluginCall call) {
        call.reject("The image request is invalid.", "IMAGE_INVALID_ARGUMENT");
    }

    private static void unreadable(PluginCall call) {
        call.reject("The picture could not be opened.", "IMAGE_UNREADABLE");
    }

    private static void tooLarge(PluginCall call) {
        call.reject("The picture is too large to open.", "IMAGE_TOO_LARGE");
    }
}
