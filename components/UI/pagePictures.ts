import type { PDFDocumentProxy } from 'pdfjs-dist';
import { renderPageAsImage } from '../../services/pdfLazy';

export interface PagePicture {
  page: number;
  scale: number;
  url: string;
  /** Width by height. */
  shape: number;
  /** The decoded picture itself, so it can be shown without a blank moment. */
  node: HTMLImageElement;
}

/** The pages drawn for the large preview: the one in view and its neighbours, so the next press turns at once. */
export class PagePictures {
  private readonly doc: PDFDocumentProxy;
  private held = new Map<number, PagePicture>();
  private drawing = new Map<string, Promise<PagePicture | null>>();
  private centre = 0;
  private closed = false;
  /** How long the last page took: a file that is slow to draw is not drawn ahead. */
  took = 0;

  constructor(doc: PDFDocumentProxy) { this.doc = doc; }

  at(page: number): PagePicture | null { return this.held.get(page) ?? null; }

  /** The page asked for now. Pages further than one away are let go, but for the ones still on the screen. */
  around(page: number, onScreen: Array<PagePicture | null>) {
    this.centre = page;
    this.held.forEach((picture) => {
      if (Math.abs(picture.page - page) <= 1 || onScreen.includes(picture)) return;
      this.held.delete(picture.page);
      URL.revokeObjectURL(picture.url);
    });
  }

  /** Draws and decodes a page. Null when the person has left it, or the preview, meanwhile. */
  draw(page: number, scale: number): Promise<PagePicture | null> {
    const held = this.held.get(page);
    if (held && held.scale >= scale) return Promise.resolve(held);
    const name = `${page} ${scale}`;
    const running = this.drawing.get(name);
    if (running) return running;
    const job = this.make(page, scale).finally(() => this.drawing.delete(name));
    this.drawing.set(name, job);
    return job;
  }

  private async make(page: number, scale: number): Promise<PagePicture | null> {
    const began = performance.now();
    const { objectUrl: url } = await renderPageAsImage(this.doc, page, { scale, format: 'image/jpeg', quality: 0.92 });
    const left = () => {
      if (!this.closed && Math.abs(page - this.centre) <= 1) return false;
      URL.revokeObjectURL(url);
      return true;
    };
    // A page the person has already left is not worth decoding.
    if (left()) return null;
    // Decoded before it is shown, so the page does not start to turn over a blank one.
    const node = new Image();
    node.src = url;
    node.alt = '';
    node.decoding = 'sync';
    await node.decode?.().catch(() => undefined);
    if (left()) return null;
    this.took = performance.now() - began;
    const old = this.held.get(page);
    const picture = { page, scale, url, shape: node.naturalWidth / (node.naturalHeight || 1), node };
    this.held.set(page, picture);
    // The one on the screen is replaced in a moment.
    if (old) window.setTimeout(() => URL.revokeObjectURL(old.url), 1000);
    return picture;
  }

  close() {
    this.closed = true;
    const urls = [...this.held.values()].map(({ url }) => url);
    this.held.clear();
    // The page still shrinks back to its small one after the preview has closed.
    window.setTimeout(() => urls.forEach((url) => URL.revokeObjectURL(url)), 1000);
  }
}
