// Runs a tool screen for real in Node, without a browser or React DOM: its hooks are kept by a small
// scheduler, and every import the test does not give is an empty stand-in. What the screen passes
// to ToolScreen (its notice, its Run, its dialogs) is then read and pressed as plain props.
import fs from 'node:fs';
import ts from 'typescript';

type Cell = { value?: unknown; current?: unknown; deps?: unknown[]; cleanup?: (() => void) | undefined };
export type Node = { type: unknown; props: Record<string, any> };

const sameDeps = (a?: unknown[], b?: unknown[]) =>
  Boolean(a && b && a.length === b.length && a.every((item, index) => Object.is(item, b[index])));

/** A module of which every export is a named component or function that does nothing. */
const standIn = (): Record<string, unknown> => {
  const made: Record<string, unknown> = {};
  return new Proxy(made, {
    get: (_, name) => (typeof name === 'string' ? (made[name] ??= Object.defineProperty(() => undefined, 'name', { value: name })) : undefined),
  });
};

/** `modules`: what the screen imports, by file name. A path loads the app's own file (a shared hook) for real. */
export function openScreen(path: string, name: string, modules: Record<string, Record<string, unknown> | string> = {}) {
  const cells: Cell[] = [];
  let cursor = 0;
  let dirty = true;
  let queued: { cell: Cell; run: () => (() => void) | void }[] = [];
  const cell = (make: () => Cell) => (cells[cursor] ??= make(), cells[cursor++]);
  const useMemo = (make: () => unknown, deps: unknown[]) => {
    const kept = cell(() => ({}));
    if (!sameDeps(kept.deps, deps)) Object.assign(kept, { value: make(), deps });
    return kept.value;
  };
  const useEffect = (run: () => (() => void) | void, deps?: unknown[]) => {
    const kept = cell(() => ({}));
    if (!sameDeps(kept.deps, deps)) { kept.deps = deps; queued.push({ cell: kept, run }); }
  };
  const useState = (initial: unknown) => {
    const kept = cell(() => ({ value: typeof initial === 'function' ? initial() : initial }));
    return [kept.value, (next: unknown) => {
      const value = typeof next === 'function' ? next(kept.value) : next;
      if (!Object.is(value, kept.value)) { kept.value = value; dirty = true; }
    }];
  };
  const React: Record<string, unknown> = {
    useState,
    useRef: (current: unknown) => cell(() => ({ current })),
    useMemo,
    useCallback: (fn: unknown, deps: unknown[]) => useMemo(() => fn, deps),
    useEffect,
    useLayoutEffect: useEffect,
    useDeferredValue: (value: unknown) => value,
    memo: (component: unknown) => component,
    createContext: (value: unknown) => ({ value, Provider: 'Provider' }),
    useContext: (context: { value: unknown }) => context.value,
    useId: () => 'id',
    lazy: (load: () => unknown) => Object.defineProperty(() => undefined, 'name', { value: /(\w+)'\)/.exec(String(load))?.[1] ?? 'Lazy' }),
    Fragment: 'Fragment',
    Suspense: 'Suspense',
    createElement: (type: unknown, props: object | null, ...children: unknown[]): Node =>
      ({ type, props: children.length ? { ...props, children } : { ...props } }),
  };
  React.default = React;

  const given: Record<string, Record<string, unknown> | string> = {
    react: React,
    react_i18n: { useI18n: () => undefined },
    useRemembered: {
      useRemembered: (_: string, initial: unknown) => useState(initial),
      useRememberedFields: (initial: unknown) => useState(initial),
    },
    useMediaQuery: { useWide: () => true },
    ...modules,
  };
  const loaded = new Map<string, unknown>();
  const require = (spec: string) => {
    const key = spec.endsWith('i18n/react') ? 'react_i18n' : spec.split('/').at(-1)!.replace(/\.tsx?$/, '');
    const own = given[key];
    if (typeof own === 'object') return own;
    if (!loaded.has(key)) loaded.set(key, own ? load(own) : standIn());
    return loaded.get(key);
  };
  const window = { setTimeout, clearTimeout, addEventListener() {}, removeEventListener() {}, scrollTo() {}, scrollY: 0, innerWidth: 390, location: { pathname: '/' } };
  // Its listeners work, so a test can send it a key.
  const document = Object.assign(new EventTarget(), { activeElement: null, body: { style: { overflow: '' } }, getElementById: () => null });
  const load = (file: string) => {
    const code = ts.transpileModule(fs.readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8'), {
      fileName: file,
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React },
    }).outputText;
    const exports: Record<string, any> = {};
    // `React` too, for a file that writes JSX without importing it.
    new Function('require', 'exports', 'window', 'document', 'console', 'React', code)(require, exports, window, document, { ...console, error() {} }, React);
    return exports;
  };
  const exports = load(path);

  let tree: unknown;
  let props: Record<string, unknown> = {};
  const render = () => {
    for (let round = 0; dirty; round += 1) {
      if (round > 50) throw new Error('The screen did not settle');
      dirty = false;
      cursor = 0;
      tree = exports[name](props);
      const effects = queued;
      queued = [];
      for (const { cell: kept } of effects) { kept.cleanup?.(); kept.cleanup = undefined; }
      for (const { cell: kept, run } of effects) kept.cleanup = run() || undefined;
    }
  };
  /** Every element on the screen whose component or tag has this name. */
  const all = (type: string): Node[] => {
    const found: Node[] = [];
    const seen = new Set<unknown>();
    const walk = (value: unknown) => {
      if (!value || typeof value !== 'object' || seen.has(value)) return;
      seen.add(value);
      if (Array.isArray(value)) { value.forEach(walk); return; }
      const node = value as Node;
      if ('type' in node && 'props' in node) {
        if (node.type === type || (node.type as { name?: string })?.name === type) found.push(node);
        Object.values(node.props).forEach(walk);
      } else if (Object.getPrototypeOf(value) === Object.prototype) Object.values(value).forEach(walk);
    };
    walk(tree);
    return found;
  };
  return {
    document,
    open(next: Record<string, unknown> = {}) { props = next; dirty = true; render(); },
    /** Lets waiting promises finish and draws what they changed, `rounds` times. */
    async settle(rounds = 12) {
      for (let round = 0; round < rounds; round += 1) { await new Promise((resolve) => setImmediate(resolve)); render(); }
    },
    close() { for (const kept of cells) kept.cleanup?.(); },
    all,
    one(type: string): Record<string, any> {
      const [first] = all(type);
      if (!first) throw new Error(`No ${type} on the screen`);
      return first.props;
    },
    /** The words inside an element, in order. */
    text(value: unknown): string {
      if (typeof value === 'string' || typeof value === 'number') return String(value);
      if (Array.isArray(value)) return value.map((item) => this.text(item)).filter(Boolean).join(' ');
      return value && typeof value === 'object' && 'props' in value ? this.text((value as Node).props.children) : '';
    },
  };
}

/** A promise the test settles when it wants to. */
export const later = <T = void>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};
