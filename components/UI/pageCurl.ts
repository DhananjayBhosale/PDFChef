/**
 * A sheet of paper turning: the page rolls over a soft fold, its white back shows a trace of the
 * print, light runs along the fold and the sheet's shadow falls on the page under it.
 *
 * One canvas over the preview, one draw per sheet in the air. The page under the sheet is the
 * ordinary picture in the page, so only the sheet itself is a texture. For each pixel the shader asks
 * what part of a sheet wrapped around a cylinder lies there: the flat front, the front rising into the
 * fold, or the back coming over the top.
 */

/** How the paper behaves. Lengths are shares of the page's width. */
export const PAPER = {
  /** How far the fold leans, in radians: the sheet is picked up by a corner. */
  tilt: 0.2,
  /** The roundness of the fold. */
  radius: 0.115,
} as const;

/** From this point the part of the sheet that lies beside the page fades: on a phone the screen's edge has cut it off by then. */
const FADE_FROM = 0.72;

export interface Fold {
  /** Unit vector across the fold, towards the corner that is lifted. */
  x: number;
  y: number;
  /** Where the sheet leaves the stack, measured along that vector from the page's top corner. */
  lift: number;
  radius: number;
  /** How much of the sheet, measured the same way, is past that line. */
  over: number;
}

/**
 * The fold at `t`: 0 is a sheet lying flat, 1 one that has left the page. It starts as a leaning fold
 * at one corner (`corner` 1 the bottom one, -1 the top one) and ends parallel to the page's side.
 */
export const foldAt = (t: number, width: number, height: number, corner: number, paper: { tilt: number; radius: number } = PAPER): Fold => {
  const angle = paper.tilt * corner * (1 - t);
  const x = Math.cos(angle);
  const y = Math.sin(angle);
  const radius = width * paper.radius * (0.6 + 0.4 * Math.sin(Math.PI * Math.min(1, Math.max(0, t))));
  const far = width * x + Math.max(0, height * y);
  const near = Math.min(0, height * y) - radius * 1.2;
  const lift = far + (near - far) * t;
  return { x, y, lift, radius, over: far - lift };
};

/** How far the sheet's free edge has come across the page at `t`, at the height `y`, in the units of `width`. */
const edgeAt = (t: number, width: number, height: number, corner: number, y: number): number => {
  const fold = foldAt(t, width, height, corner);
  const past = width * fold.x + y * fold.y - fold.lift;
  if (past <= 0) return 0;
  // Still on its way round the fold, or over it and flat again.
  const across = past < Math.PI * fold.radius ? past - fold.radius * Math.sin(past / fold.radius) : 2 * past - Math.PI * fold.radius;
  return across * fold.x;
};

/** Which corner a finger at the height `y` lifts: 1 the bottom one, -1 the top one, 0 neither. */
const cornerAt = (y: number, height: number) => Math.max(-1, Math.min(1, (y - height / 2) / (height * 0.4)));

/** How far through the turn a finger at the height `y` has pulled the sheet. Forward it holds the free edge; back, it holds the fold. */
export const pullTo = (travel: number, y: number, { width, height }: { width: number; height: number }, forward: boolean): number => {
  if (!forward) return Math.max(0, 1 - (Math.max(0, travel) * 1.3) / (width * (1 + 1.2 * PAPER.radius)));
  if (travel <= 0) return 0;
  const at = Math.max(0, Math.min(height, y));
  let [low, high] = [0, 1];
  for (let look = 0; look < 14; look += 1) {
    const t = (low + high) / 2;
    if (edgeAt(t, width, height, cornerAt(at, height), at) < travel) low = t; else high = t;
  }
  return high;
};

const VERTEX = `
attribute vec2 a;
uniform vec2 uView;
varying vec2 vPx;
void main() { vPx = vec2(a.x * .5 + .5, .5 - a.y * .5) * uView; gl_Position = vec4(a, 0., 1.); }`;

const FRAGMENT = `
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
}`;

interface Box { x: number; y: number; width: number; height: number }

export interface SheetStart {
  /** The picture on the sheet: the page being left going forward, the page coming back otherwise. */
  url: string;
  forward: boolean;
  /** Pages run from right to left. */
  mirror: boolean;
  /** Which corner is picked up: 1 the bottom one, -1 the top one. */
  corner?: number;
  /** The page inside the host, in CSS px. */
  box: Box;
  /** The page to show under the sheet until it is down, where the preview itself shows another one. */
  under?: HTMLImageElement;
}

interface Sheet extends SheetStart {
  corner: number;
  /** How far through the turn it is; `foldAt` draws it. */
  t: number;
  /** Moves the sheet on by this many ms; true once it has arrived. Null while a finger has it. */
  step: ((ms: number) => boolean) | null;
  /** For a sheet that turns by itself: its share of the turn per ms. */
  rate: number;
  down: boolean;
}

/** A sheet in the person's fingers. */
export interface HeldSheet {
  /** `travel`: how far the finger has pulled the sheet its way. `y`: how far down the page it is. In CSS px. */
  move(travel: number, y: number): void;
  /** Lets go. `speed`: the finger's, in px per ms, its way. True when the page turns, false when it falls back. */
  release(speed: number): boolean;
}

/** The first 38% of the time lifts the sheet through 40% of its way; the two parts meet at one speed. */
const PICKED = 0.38;
const LAID = 0.6;
const PICK = 1.5;
const SETTLE = (PICK * (1 - LAID) * (1 - PICKED)) / (LAID * PICKED);
/** Eases like a hand: quick to pick up, so the press is answered at once, and slow to lay down. */
const ease = (x: number) => (x < PICKED ? (1 - LAID) * (x / PICKED) ** PICK : 1 - LAID * ((1 - x) / (1 - PICKED)) ** SETTLE);

/** How briskly a sheet that was let go finds its place, per ms. */
const SPRING = 0.0115;
/** At most this many sheets in the air: a person holding the arrow gets the pages, not a blizzard. */
const MOST_SHEETS = 3;
/** Frames slower than this, on average, in two turns one after the other: this device turns its pages flat from then on. */
const SLOW_FRAME_MS = 45;
let slowTurns = 0;
/** Canvas pixels per CSS px: the screen's own, up to 3. */
const dots = () => Math.min(3, window.devicePixelRatio || 1);

export class PageCurl {
  private readonly host: HTMLElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly gl: WebGLRenderingContext;
  private readonly at: Record<string, WebGLUniformLocation | null> = {};
  private program: WebGLProgram | null = null;
  private opened = false;
  private textures = new Map<string, { texture: WebGLTexture | null; ready: Promise<boolean>; width: number }>();
  private sheets: Sheet[] = [];
  private under: HTMLImageElement | null = null;
  private frame = 0;
  private last = 0;
  private drawn = { frames: 0, ms: 0 };
  private dot = 1;
  private dead = false;

  /** Null where the graphics chip cannot draw it: the page then turns flat (pageTurn.ts). */
  static on(host: HTMLElement): PageCurl | null {
    if (slowTurns >= 2) return null;
    try {
      const canvas = document.createElement('canvas');
      const gl = canvas.getContext('webgl', { alpha: true, antialias: false, depth: false, stencil: false, failIfMajorPerformanceCaveat: true });
      return gl ? new PageCurl(host, canvas, gl) : null;
    } catch {
      return null;
    }
  }

  private constructor(host: HTMLElement, canvas: HTMLCanvasElement, gl: WebGLRenderingContext) {
    this.host = host;
    this.canvas = canvas;
    this.gl = gl;
    canvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;visibility:hidden';
    host.append(canvas);
    // Compiled while nothing waits for it: the driver works on, and `open` asks for the answer later.
    this.program = gl.createProgram();
    for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]] as const) {
      const shader = gl.createShader(type)!;
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(this.program!, shader);
    }
    gl.linkProgram(this.program!);
    canvas.addEventListener('webglcontextlost', () => { this.dead = true; this.finish(); });
  }

  /**
   * Hands the graphics chip a page's picture at the size it has on the screen. The picture is decoded
   * and scaled away from the main thread; the pictures not in `keep` are let go.
   */
  prepare(url: string, width: number, height: number, keep: string[]): Promise<boolean> {
    this.textures.forEach((held, name) => {
      if (name === url || keep.includes(name) || this.sheets.some((sheet) => sheet.url === name)) return;
      this.textures.delete(name);
      if (held.texture) this.gl.deleteTexture(held.texture);
    });
    const made = this.textures.get(url);
    // The window may have grown since.
    if (made && Math.abs(width / made.width - 1) < 0.1) return made.ready;
    const entry = { texture: made?.texture ?? null, width, ready: Promise.resolve(false) };
    entry.ready = this.upload(url, width, height, entry);
    this.textures.set(url, entry);
    return entry.ready;
  }

  private async upload(url: string, width: number, height: number, entry: { texture: WebGLTexture | null }): Promise<boolean> {
    try {
      const blob = await (await fetch(url)).blob();
      const dot = dots();
      const bitmap = await createImageBitmap(blob, { resizeWidth: Math.round(width * dot), resizeHeight: Math.round(height * dot), resizeQuality: 'high' });
      // Let go, or the screen closed, while it was decoded.
      if (this.dead || this.textures.get(url) !== entry || !this.open()) { bitmap.close(); return false; }
      const { gl } = this;
      const texture = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, bitmap);
      for (const [name, value] of [[gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE], [gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR]]) gl.texParameteri(gl.TEXTURE_2D, name, value);
      bitmap.close();
      if (entry.texture) gl.deleteTexture(entry.texture);
      entry.texture = texture;
      return true;
    } catch {
      this.textures.delete(url);
      return false;
    }
  }

  private open(): boolean {
    if (this.opened) return true;
    const { gl, program } = this;
    if (!program || !gl.getProgramParameter(program, gl.LINK_STATUS)) { this.dead = true; return false; }
    gl.useProgram(program);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const corners = gl.getAttribLocation(program, 'a');
    gl.enableVertexAttribArray(corners);
    gl.vertexAttribPointer(corners, 2, gl.FLOAT, false, 0, 0);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    for (const name of ['uView', 'uBox', 'uDir', 'uLift', 'uR', 'uOver', 'uMirror', 'uFade', 'uDot']) this.at[name] = gl.getUniformLocation(program, name);
    this.opened = true;
    return true;
  }

  /** It can draw paper, but not at a speed worth looking at. */
  get tooSlow(): boolean { return slowTurns >= 2 && !this.sheets.length; }

  /** Whether this page can turn now. */
  has(url: string): boolean { return !this.dead && Boolean(this.textures.get(url)?.texture); }

  /** Turns the sheet by itself. Sheets already in the air going the same way go on, at this pace or faster, so none is overtaken. */
  turn(start: SheetStart, ms: number) {
    if (this.sheets.some((sheet) => sheet.forward !== start.forward || !sheet.step || !sheet.rate)) this.finish();
    while (this.sheets.length >= MOST_SHEETS) this.sheets.shift();
    for (const sheet of this.sheets) sheet.rate = Math.max(sheet.rate, 1 / ms);
    const sheet = this.add(start);
    sheet.rate = 1 / ms;
    let x = 0;
    sheet.step = (passed) => {
      x = Math.min(1, x + passed * sheet.rate);
      sheet.t = start.forward ? ease(x) : 1 - ease(x);
      return x >= 1;
    };
    this.draw();
  }

  /** The finger has the sheet. */
  pull(start: SheetStart): HeldSheet {
    this.finish();
    const { box, forward } = start;
    const sheet = this.add(start);
    this.draw();
    let gone = 0;
    let height = box.height / 2;
    return {
      move: (travel, y) => {
        [gone, height] = [travel, y];
        sheet.t = pullTo(travel, y, box, forward);
        sheet.corner = cornerAt(y, box.height);
        this.wake();
      },
      release: (speed) => {
        const turns = speed > 0.3 || (speed > -0.15 && gone > box.width * 0.32);
        const to = turns === forward ? 1 : 0;
        // A critically damped spring takes over at the finger's own speed, so nothing jumps.
        let velocity = ((pullTo(gone + 4, height, box, forward) - pullTo(gone, height, box, forward)) / 4) * speed;
        sheet.step = (passed) => {
          for (let left = passed; left > 0; left -= 4) {
            const ms = Math.min(4, left);
            velocity += (SPRING * SPRING * (to - sheet.t) - 2 * SPRING * velocity) * ms;
            sheet.t = Math.min(1, Math.max(0, sheet.t + velocity * ms));
          }
          return Math.abs(sheet.t - to) < 0.004;
        };
        this.wake();
        return turns;
      },
    };
  }

  /** Every sheet is where it was going, now. */
  finish() {
    if (!this.sheets.length) return;
    this.sheets = [];
    this.draw();
  }

  destroy() {
    this.dead = true;
    cancelAnimationFrame(this.frame);
    this.sheets = [];
    this.under?.remove();
    this.canvas.remove();
    this.gl.getExtension('WEBGL_lose_context')?.loseContext();
  }

  private add(start: SheetStart): Sheet {
    const sheet: Sheet = { ...start, corner: start.corner ?? 1, t: start.forward ? 0 : 1, step: null, rate: 0, down: false };
    // The oldest one stays: it is what lay there before the first of these sheets.
    if (start.under && !this.under) {
      const { x, y, width, height } = start.box;
      this.under = start.under;
      this.under.style.cssText = `position:absolute;left:${x}px;top:${y}px;width:${width}px;height:${height}px;background:#fff`;
      this.host.prepend(this.under);
    }
    this.sheets.push(sheet);
    const { canvas, gl } = this;
    this.dot = dots();
    const width = Math.round(canvas.clientWidth * this.dot);
    const height = Math.round(canvas.clientHeight * this.dot);
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
      gl.viewport(0, 0, width, height);
    }
    return sheet;
  }

  private wake() { this.frame ||= requestAnimationFrame(this.tick); }

  private tick = (now: number) => {
    this.frame = 0;
    if (this.dead) return;
    // By the clock, so a turn takes its time and no longer where frames are slow; only a long pause is not caught up with.
    const passed = this.last ? Math.min(100, now - this.last) : 0;
    if (this.last) { this.drawn.frames += 1; this.drawn.ms += now - this.last; }
    this.last = now;
    for (const sheet of this.sheets) if (sheet.step && !sheet.down) sheet.down = sheet.step(passed);
    // A page that came back lies there until the ones above it are down too.
    const still = this.sheets.filter((sheet) => !sheet.down);
    if (!still.length || still[0].forward) this.sheets = still;
    if (!this.sheets.length) this.judge();
    this.draw();
  };

  private judge() {
    const { frames, ms } = this.drawn;
    this.drawn = { frames: 0, ms: 0 };
    if (frames >= 4) slowTurns = ms / frames > SLOW_FRAME_MS ? slowTurns + 1 : 0;
  }

  private draw() {
    const { gl, canvas, at, dot } = this;
    const shown = this.sheets.length > 0 && !this.dead;
    canvas.style.visibility = shown ? 'visible' : 'hidden';
    if (!shown) {
      this.last = 0;
      this.under?.remove();
      this.under = null;
      return;
    }
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.uniform2f(at.uView, canvas.width, canvas.height);
    gl.uniform1f(at.uDot, dot);
    // Going forward the page left first lies on top; going back, the page that came last does.
    for (const { url, box, mirror, corner, t } of this.sheets[0].forward ? [...this.sheets].reverse() : this.sheets) {
      const texture = this.textures.get(url)?.texture;
      if (!texture) continue;
      // On whole pixels, as the browser draws the picture itself, so the page does not go soft as it lifts.
      const left = Math.round(box.x * dot);
      const top = Math.round(box.y * dot);
      const width = Math.round((box.x + box.width) * dot) - left;
      const height = Math.round((box.y + box.height) * dot) - top;
      const fold = foldAt(t, width, height, corner);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.uniform4f(at.uBox, left, top, width, height);
      gl.uniform2f(at.uDir, fold.x, fold.y);
      gl.uniform1f(at.uLift, fold.lift);
      gl.uniform1f(at.uR, fold.radius);
      gl.uniform1f(at.uOver, fold.over);
      gl.uniform1f(at.uMirror, mirror ? 1 : 0);
      gl.uniform1f(at.uFade, t < FADE_FROM ? 1 : 1 - ((t - FADE_FROM) / (1 - FADE_FROM)) ** 2);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    if (this.sheets.some((sheet) => sheet.step && !sheet.down)) this.wake();
    else this.last = 0;
  }
}
