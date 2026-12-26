/** Minimal Cloudflare Workers ambient runtime declarations for worker.ts typechecking. */

interface CacheStorage {
  readonly default: Cache;
}

interface HTMLRewriterElement {
  getAttribute(name: string): string | null;
  hasAttribute(name: string): boolean;
  setAttribute(name: string, value: string): HTMLRewriterElement;
  removeAttribute(name: string): HTMLRewriterElement;
  before(content: string, options?: { html?: boolean }): HTMLRewriterElement;
  after(content: string, options?: { html?: boolean }): HTMLRewriterElement;
  prepend(content: string, options?: { html?: boolean }): HTMLRewriterElement;
  append(content: string, options?: { html?: boolean }): HTMLRewriterElement;
  replace(content: string, options?: { html?: boolean }): HTMLRewriterElement;
  setInnerContent(content: string, options?: { html?: boolean }): HTMLRewriterElement;
  remove(): HTMLRewriterElement;
  removeAndKeepContent(): HTMLRewriterElement;
}

interface HTMLRewriterElementContentHandlers {
  element?(element: HTMLRewriterElement): void | Promise<void>;
}

declare class HTMLRewriter {
  constructor();
  on(selector: string, handlers: HTMLRewriterElementContentHandlers): HTMLRewriter;
  transform(response: Response): Response;
}
