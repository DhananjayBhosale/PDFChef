package com.dhananjaytech.zenpdf_allpdftoolsinoneplace.reader;

import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Rect;
import android.graphics.SurfaceTexture;
import android.opengl.EGL14;
import android.opengl.EGLConfig;
import android.opengl.EGLContext;
import android.opengl.EGLDisplay;
import android.opengl.EGLSurface;
import android.opengl.GLES20;
import android.opengl.GLUtils;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.Process;
import android.util.SparseIntArray;

import androidx.annotation.NonNull;

import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.FloatBuffer;
import java.util.function.Consumer;

/**
 * Draws sheets of paper with OpenGL ES 2, on a thread that lives as long as the surface. The two
 * shaders are those of components/UI/pageCurl.ts, word for word: change them together.
 *
 * One draw per sheet. For each pixel the shader asks what part of a sheet wrapped around a cylinder
 * lies there: the flat front, the front rising into the fold, or the back coming over the top.
 */
final class PdfReaderPaperDrawer {
    static final String VERTEX = """
            attribute vec2 a;
            uniform vec2 uView;
            varying vec2 vPx;
            void main() { vPx = vec2(a.x * .5 + .5, .5 - a.y * .5) * uView; gl_Position = vec4(a, 0., 1.); }""";

    static final String FRAGMENT = """
            precision highp float;
            varying vec2 vPx;
            uniform sampler2D uSheet;
            uniform vec4 uBox;
            uniform vec2 uDir;
            uniform float uLift, uR, uOver, uMirror, uFade, uDot;
            const float PI = 3.14159265;

            float inside(vec2 q) { vec2 e = min(q, uBox.zw - q); return clamp(min(e.x, e.y) + .5, 0., 1.); }
            vec3 ink(vec2 q) { vec2 at = q / uBox.zw; if (uMirror > 0.) at.x = 1. - at.x; return texture2D(uSheet, at).rgb; }
            vec4 over(vec4 top, vec4 under) { return top + under * (1. - top.a); }
            // The shadow of the part that has come over the top, softly past its edge. q: the point of that part above.
            float roof(vec2 q) { float away = length(max(max(q - uBox.zw, -q), 0.)); return .30 * exp(-away / (.5 * uR)) + .10 * exp(-away / (2. * uR)); }

            void main() {
              vec2 p = vPx - uBox.xy;
              if (uMirror > 0.) p.x = uBox.z - p.x;
              float s = dot(p, uDir) - uLift;
              // How high the sheet stands: its shadows come and go with it.
              float up = smoothstep(0., PI * uR, uOver);

              // The page under it, in the shadow of the fold where there is paper above this point of the fold.
              vec2 crest = p + (PI * .5 * uR - s) * uDir;
              vec2 ce = min(crest, uBox.zw - crest);
              float above = smoothstep(-1.4 * uR, .6 * uR, min(ce.x, ce.y));
              float dark = s > 0. ? up * above * (.34 * exp(-max(0., s - uR) / (.55 * uR)) + .13 * exp(-max(0., s - uR) / (2.2 * uR))) : 0.;
              vec4 c = vec4(0., 0., 0., dark * inside(p));

              if (s <= 0.) {
                // Still flat.
                float shade = up * (roof(p + (PI * uR - 2. * s) * uDir) + .05 * exp(s / (.6 * uR)));
                c = over(vec4(ink(p) * (1. - shade), 1.) * inside(p), c);
              } else if (s < uR) {
                // Rising into the fold: it turns away from the light, still in the shadow of the part above it.
                float a = asin(s / uR);
                vec2 q = p + (uR * a - s) * uDir;
                float k = sin(a);
                float shade = up * (roof(p + (uR * (PI - a) - s) * uDir) + .05);
                c = over(vec4(ink(q) * (1. - .40 * k * k) * (1. - shade), 1.) * inside(q), c);
              }

              if (s < uR) {
                // The back, over the top of the fold and then flat again.
                float k = clamp(s / uR, 0., 1.);
                float u = s > 0. ? uR * (PI - asin(k)) : PI * uR - s;
                vec2 q = p + (u - s) * uDir;
                float a = inside(q) * clamp(uR - s + .5, 0., 1.);
                if (a > 0.) {
                  float w = 1.6 * uDot;
                  vec3 trace = (ink(q + vec2(w, w)) + ink(q + vec2(-w, w)) + ink(q + vec2(w, -w)) + ink(q - vec2(w, w))) * .25;
                  vec3 paper = vec3(.988, .984, .972) * (1. - .13 * (1. - trace));
                  float lit = k * .42 + sqrt(1. - k * k) * .9075;
                  float light = .50 + .52 * lit + .07 * pow(max(lit, 0.), 28.);
                  light *= 1. - .10 * smoothstep(0., .9, max(0., -s) / uBox.z);
                  vec2 e = min(q, uBox.zw - q);
                  light *= 1. - .14 * (1. - smoothstep(0., 1.5 * uDot, min(e.x, e.y)));
                  c = over(vec4(min(paper * light, 1.), 1.) * a, c);
                }
              }
              gl_FragColor = c * mix(uFade, 1., smoothstep(-.12, .06, p.x / uBox.z));
            }""";

    /** One sheet in one frame. */
    static final class Layer {
        final int texture;
        final Rect box;
        final boolean mirror;
        final PdfReaderPaperMath.Fold fold;
        final double fade;

        Layer(int texture, @NonNull Rect box, boolean mirror, @NonNull PdfReaderPaperMath.Fold fold, double fade) {
            this.texture = texture;
            this.box = box;
            this.mirror = mirror;
            this.fold = fold;
            this.fade = fade;
        }
    }

    static final String THREAD = "pdfchef-reader-paper";

    private final SurfaceTexture target;
    private final float dot;
    private final Handler handler;
    private final HandlerThread thread;
    // The drawing thread's own.
    private EGLDisplay display = EGL14.EGL_NO_DISPLAY;
    private EGLContext context = EGL14.EGL_NO_CONTEXT;
    private EGLSurface surface = EGL14.EGL_NO_SURFACE;
    private final SparseIntArray textures = new SparseIntArray();
    private int uView;
    private int uBox;
    private int uDir;
    private int uLift;
    private int uR;
    private int uOver;
    private int uMirror;
    private int uFade;
    private int uDot;

    /** {@code dot}: the screen's pixels per dp, up to 3. */
    PdfReaderPaperDrawer(@NonNull SurfaceTexture target, float dot) {
        this.target = target;
        this.dot = dot;
        thread = new HandlerThread(THREAD, Process.THREAD_PRIORITY_DISPLAY);
        thread.start();
        handler = new Handler(thread.getLooper());
    }

    /* Every answer comes on the drawing thread: true when it worked. */

    void open(@NonNull Consumer<Boolean> done) {
        handler.post(() -> done.accept(works(this::openNow)));
    }

    void load(int texture, @NonNull Bitmap picture, @NonNull PdfReaderPageMarks marks, int pageWidth,
            @NonNull Consumer<Boolean> done) {
        handler.post(() -> done.accept(works(() -> loadNow(texture, picture, marks, pageWidth))));
    }

    void drop(int texture) {
        handler.post(() -> dropNow(texture));
    }

    void draw(int width, int height, @NonNull Layer[] layers, @NonNull Consumer<Boolean> done) {
        handler.post(() -> done.accept(works(() -> drawNow(width, height, layers))));
    }

    /** Stops drawing; the TextureView keeps its surface. */
    void stop() {
        handler.post(this::closeNow);
        thread.quitSafely();
    }

    /** Stops drawing and releases the surface. */
    void close() {
        handler.post(() -> {
            closeNow();
            target.release();
        });
        thread.quitSafely();
    }

    private interface Step { boolean run(); }

    private static boolean works(@NonNull Step step) {
        try {
            return step.run();
        } catch (RuntimeException | OutOfMemoryError failure) {
            return false;
        }
    }

    private boolean openNow() {
        display = EGL14.eglGetDisplay(EGL14.EGL_DEFAULT_DISPLAY);
        int[] version = new int[2];
        if (display == EGL14.EGL_NO_DISPLAY || !EGL14.eglInitialize(display, version, 0, version, 1)) return false;
        int[] wanted = {
                EGL14.EGL_RENDERABLE_TYPE, EGL14.EGL_OPENGL_ES2_BIT,
                EGL14.EGL_SURFACE_TYPE, EGL14.EGL_WINDOW_BIT,
                EGL14.EGL_RED_SIZE, 8, EGL14.EGL_GREEN_SIZE, 8, EGL14.EGL_BLUE_SIZE, 8, EGL14.EGL_ALPHA_SIZE, 8,
                EGL14.EGL_NONE
        };
        EGLConfig[] configs = new EGLConfig[1];
        int[] found = new int[1];
        if (!EGL14.eglChooseConfig(display, wanted, 0, configs, 0, 1, found, 0) || found[0] < 1) return false;
        context = EGL14.eglCreateContext(display, configs[0], EGL14.EGL_NO_CONTEXT,
                new int[] {EGL14.EGL_CONTEXT_CLIENT_VERSION, 2, EGL14.EGL_NONE}, 0);
        if (context == EGL14.EGL_NO_CONTEXT) return false;
        surface = EGL14.eglCreateWindowSurface(display, configs[0], target, new int[] {EGL14.EGL_NONE}, 0);
        if (surface == EGL14.EGL_NO_SURFACE || !EGL14.eglMakeCurrent(display, surface, surface, context)) return false;
        // A newer frame takes the place of one not shown yet, so the paper stays with the finger.
        EGL14.eglSwapInterval(display, 0);
        return link();
    }

    private boolean link() {
        int program = GLES20.glCreateProgram();
        for (int type : new int[] {GLES20.GL_VERTEX_SHADER, GLES20.GL_FRAGMENT_SHADER}) {
            int shader = GLES20.glCreateShader(type);
            GLES20.glShaderSource(shader, type == GLES20.GL_VERTEX_SHADER ? VERTEX : FRAGMENT);
            GLES20.glCompileShader(shader);
            GLES20.glAttachShader(program, shader);
            GLES20.glDeleteShader(shader);
        }
        GLES20.glLinkProgram(program);
        int[] linked = new int[1];
        GLES20.glGetProgramiv(program, GLES20.GL_LINK_STATUS, linked, 0);
        if (linked[0] != GLES20.GL_TRUE) return false;
        GLES20.glUseProgram(program);
        FloatBuffer corners = ByteBuffer.allocateDirect(6 * 4).order(ByteOrder.nativeOrder()).asFloatBuffer();
        corners.put(new float[] {-1, -1, 3, -1, -1, 3}).position(0);
        int[] buffer = new int[1];
        GLES20.glGenBuffers(1, buffer, 0);
        GLES20.glBindBuffer(GLES20.GL_ARRAY_BUFFER, buffer[0]);
        GLES20.glBufferData(GLES20.GL_ARRAY_BUFFER, 6 * 4, corners, GLES20.GL_STATIC_DRAW);
        int a = GLES20.glGetAttribLocation(program, "a");
        GLES20.glEnableVertexAttribArray(a);
        GLES20.glVertexAttribPointer(a, 2, GLES20.GL_FLOAT, false, 0, 0);
        GLES20.glEnable(GLES20.GL_BLEND);
        GLES20.glBlendFunc(GLES20.GL_ONE, GLES20.GL_ONE_MINUS_SRC_ALPHA);
        uView = GLES20.glGetUniformLocation(program, "uView");
        uBox = GLES20.glGetUniformLocation(program, "uBox");
        uDir = GLES20.glGetUniformLocation(program, "uDir");
        uLift = GLES20.glGetUniformLocation(program, "uLift");
        uR = GLES20.glGetUniformLocation(program, "uR");
        uOver = GLES20.glGetUniformLocation(program, "uOver");
        uMirror = GLES20.glGetUniformLocation(program, "uMirror");
        uFade = GLES20.glGetUniformLocation(program, "uFade");
        uDot = GLES20.glGetUniformLocation(program, "uDot");
        return GLES20.glGetError() == GLES20.GL_NO_ERROR;
    }

    private boolean loadNow(int name, @NonNull Bitmap picture, @NonNull PdfReaderPageMarks marks, int pageWidth) {
        Bitmap printed = picture;
        if (!marks.isEmpty()) {
            // The search marks lift with the page.
            printed = Bitmap.createBitmap(picture.getWidth(), picture.getHeight(), Bitmap.Config.ARGB_8888);
            Canvas canvas = new Canvas(printed);
            canvas.drawBitmap(picture, 0, 0, null);
            marks.draw(canvas, 0, 0, (float) picture.getWidth() / pageWidth);
        }
        int[] texture = new int[1];
        GLES20.glGenTextures(1, texture, 0);
        GLES20.glBindTexture(GLES20.GL_TEXTURE_2D, texture[0]);
        GLES20.glTexParameteri(GLES20.GL_TEXTURE_2D, GLES20.GL_TEXTURE_WRAP_S, GLES20.GL_CLAMP_TO_EDGE);
        GLES20.glTexParameteri(GLES20.GL_TEXTURE_2D, GLES20.GL_TEXTURE_WRAP_T, GLES20.GL_CLAMP_TO_EDGE);
        GLES20.glTexParameteri(GLES20.GL_TEXTURE_2D, GLES20.GL_TEXTURE_MIN_FILTER, GLES20.GL_LINEAR);
        GLES20.glTexParameteri(GLES20.GL_TEXTURE_2D, GLES20.GL_TEXTURE_MAG_FILTER, GLES20.GL_LINEAR);
        GLUtils.texImage2D(GLES20.GL_TEXTURE_2D, 0, printed, 0);
        if (printed != picture) printed.recycle();
        if (GLES20.glGetError() != GLES20.GL_NO_ERROR) {
            GLES20.glDeleteTextures(1, texture, 0);
            return false;
        }
        textures.put(name, texture[0]);
        return true;
    }

    private void dropNow(int name) {
        int texture = textures.get(name);
        if (texture == 0) return;
        textures.delete(name);
        GLES20.glDeleteTextures(1, new int[] {texture}, 0);
    }

    private boolean drawNow(int width, int height, @NonNull Layer[] layers) {
        // Right after the view changed size this is still a buffer of the old one, which the view stretches.
        int[] buffer = {width, height};
        EGL14.eglQuerySurface(display, surface, EGL14.EGL_WIDTH, buffer, 0);
        EGL14.eglQuerySurface(display, surface, EGL14.EGL_HEIGHT, buffer, 1);
        GLES20.glViewport(0, 0, buffer[0], buffer[1]);
        GLES20.glClearColor(0, 0, 0, 0);
        GLES20.glClear(GLES20.GL_COLOR_BUFFER_BIT);
        GLES20.glUniform2f(uView, width, height);
        GLES20.glUniform1f(uDot, dot);
        for (Layer layer : layers) {
            int texture = textures.get(layer.texture);
            if (texture == 0) continue;
            GLES20.glBindTexture(GLES20.GL_TEXTURE_2D, texture);
            GLES20.glUniform4f(uBox, layer.box.left, layer.box.top, layer.box.width(), layer.box.height());
            GLES20.glUniform2f(uDir, (float) layer.fold.x, (float) layer.fold.y);
            GLES20.glUniform1f(uLift, (float) layer.fold.lift);
            GLES20.glUniform1f(uR, (float) layer.fold.radius);
            GLES20.glUniform1f(uOver, (float) layer.fold.over);
            GLES20.glUniform1f(uMirror, layer.mirror ? 1 : 0);
            GLES20.glUniform1f(uFade, (float) layer.fade);
            GLES20.glDrawArrays(GLES20.GL_TRIANGLES, 0, 3);
        }
        return EGL14.eglSwapBuffers(display, surface);
    }

    private void closeNow() {
        if (display == EGL14.EGL_NO_DISPLAY) return;
        // The context takes its textures, buffer and program along.
        EGL14.eglMakeCurrent(display, EGL14.EGL_NO_SURFACE, EGL14.EGL_NO_SURFACE, EGL14.EGL_NO_CONTEXT);
        if (surface != EGL14.EGL_NO_SURFACE) EGL14.eglDestroySurface(display, surface);
        if (context != EGL14.EGL_NO_CONTEXT) EGL14.eglDestroyContext(display, context);
        EGL14.eglReleaseThread();
        EGL14.eglTerminate(display);
        display = EGL14.EGL_NO_DISPLAY;
        context = EGL14.EGL_NO_CONTEXT;
        surface = EGL14.EGL_NO_SURFACE;
        textures.clear();
    }
}
