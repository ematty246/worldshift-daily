export type Disposable = { dispose(): void };

/**
 * Owns GPU resources and event subscriptions created by a subsystem.
 * Everything registered here is released exactly once, in reverse order.
 */
export class DisposalManager {
  private readonly items: (() => void)[] = [];
  private disposed = false;

  track<T extends Disposable>(item: T): T {
    this.items.push(() => item.dispose());
    return item;
  }

  onDispose(callback: () => void): void {
    this.items.push(callback);
  }

  listenWindow<K extends keyof WindowEventMap>(
    type: K,
    handler: (event: WindowEventMap[K]) => void,
    options?: AddEventListenerOptions,
  ): void {
    window.addEventListener(type, handler, options);
    this.items.push(() => window.removeEventListener(type, handler, options));
  }

  listenDocument<K extends keyof DocumentEventMap>(
    type: K,
    handler: (event: DocumentEventMap[K]) => void,
    options?: AddEventListenerOptions,
  ): void {
    document.addEventListener(type, handler, options);
    this.items.push(() => document.removeEventListener(type, handler, options));
  }

  listen<K extends keyof HTMLElementEventMap>(
    target: HTMLElement,
    type: K,
    handler: (event: HTMLElementEventMap[K]) => void,
    options?: AddEventListenerOptions,
  ): void {
    target.addEventListener(type, handler, options);
    this.items.push(() => target.removeEventListener(type, handler, options));
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (let i = this.items.length - 1; i >= 0; i -= 1) {
      try {
        this.items[i]?.();
      } catch (error) {
        console.warn('Disposal step failed', error);
      }
    }
    this.items.length = 0;
  }
}
