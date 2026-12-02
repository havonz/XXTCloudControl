import { DemoSession, type PreviewData } from './session';

function memoryStorage(initial: Record<string, string> = {}): Storage {
  const map = new Map(Object.entries(initial));
  return {
    get length() {
      return map.size;
    },
    getItem(key) {
      return map.get(String(key)) ?? null;
    },
    setItem(key, value) {
      map.set(String(key), String(value));
    },
    removeItem(key) {
      map.delete(String(key));
    },
    clear() {
      map.clear();
    },
    key(index) {
      return [...map.keys()][index] ?? null;
    },
  };
}

async function start() {
  const data: PreviewData = JSON.parse(document.getElementById('preview-data')!.textContent!);
  const host = window.frameElement ? parent.document.documentElement : null;
  const storage = memoryStorage({
    'xxt-cloud-locale': data.locale,
    'xxt-cloud-theme': host?.dataset.themeMode || 'system',
    // Short demo IDs leave room for the full XXT build in the message column.
    deviceListColumnWidths: JSON.stringify({ udid: 140, message: 260 }),
  });
  Object.defineProperties(window, {
    localStorage: { value: storage },
    sessionStorage: { value: memoryStorage() },
  });
  if (host) {
    const alignFrame = () =>
      requestAnimationFrame(() => {
        const frame = window.frameElement;
        if (!frame || navigator.userActivation?.hasBeenActive === false) return;
        const bounds = frame.getBoundingClientRect();
        const height = parent.visualViewport?.height || parent.innerHeight;
        // Scroll the outer page after the gesture so the tap still reaches its original control.
        if (bounds.height <= height && (bounds.bottom > height || bounds.top < 0))
          frame.scrollIntoView({ block: 'nearest', behavior: 'instant' });
      });
    // Mobile WebKit only synthesizes clicks on delegated controls when a DOM ancestor listens.
    for (const event of ['click', 'contextmenu', 'focusin'])
      document.body.addEventListener(event, alignFrame, true);
  }

  const sockets = new Set<PreviewSocket>();
  const session = new DemoSession(data, (message) => {
    const packet = JSON.stringify(message);
    for (const socket of sockets) socket.onmessage?.(new MessageEvent('message', { data: packet }));
  });
  class PreviewSocket {
    static readonly OPEN = 1;
    static readonly CLOSED = 3;
    readyState = 0;
    onopen?: (event: Event) => void;
    onmessage?: (event: MessageEvent) => void;
    onclose?: (event: CloseEvent) => void;
    constructor(url: string) {
      const address = new URL(url);
      queueMicrotask(() => {
        if (this.readyState !== 0) return;
        if (address.hostname !== 'console.example' || address.pathname !== '/api/ws') {
          this.close();
          return;
        }
        this.readyState = PreviewSocket.OPEN;
        sockets.add(this);
        this.onopen?.(new Event('open'));
      });
    }
    send(value: string) {
      const message = JSON.parse(value);
      queueMicrotask(() => {
        if (sockets.has(this)) void session.socket(message);
      });
    }
    close() {
      if (this.readyState === PreviewSocket.CLOSED) return;
      sockets.delete(this);
      this.readyState = PreviewSocket.CLOSED;
      this.onclose?.(new CloseEvent('close', { code: 1000 }));
    }
  }

  const nativeFetch = window.fetch.bind(window);
  Object.defineProperty(window, 'WebSocket', { value: PreviewSocket });
  window.fetch = async (input, init) => {
    const request = new Request(input instanceof Request ? input : new URL(input, location.href), init);
    const url = new URL(request.url);
    if (url.protocol === 'blob:' || url.protocol === 'data:') return nativeFetch(request);
    request.signal.throwIfAborted();
    if (
      (url.hostname === 'console.example' || url.origin === location.origin) &&
      url.pathname.startsWith('/api/')
    ) {
      try {
        return await session.http(request);
      } catch (error) {
        return Response.json(
          { error: error instanceof Error ? error.message : String(error) },
          { status: 400 },
        );
      }
    }
    return Response.json({ error: data.copy.requiresServer }, { status: 501 });
  };
  async function download(url: URL, name?: string) {
    const response = await window.fetch(url);
    if (!response.ok) return;
    const link = document.createElement('a');
    link.href = URL.createObjectURL(await response.blob());
    link.download = name || decodeURIComponent(url.pathname.split('/').pop()!);
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  }
  window.open = (target) => {
    const url = new URL(String(target || ''), location.href);
    if (url.hostname === 'console.example')
      void download(
        url,
        url.pathname.endsWith('/download-bind-script') ? 'XXTCloudControl-demo.lua' : undefined,
      );
    return null;
  };
  document.addEventListener(
    'click',
    (event) => {
      const link = event.target instanceof Element && event.target.closest('a[href]');
      if (!(link instanceof HTMLAnchorElement)) return;
      const url = new URL(link.href);
      if (url.protocol === 'blob:' || url.protocol === 'data:') return;
      event.preventDefault();
      if (url.hostname === 'console.example') void download(url, link.download);
    },
    true,
  );

  // The compatibility click after a long press can land on the backdrop that just opened.
  const menuSelector = '[class*="contextBackdrop"]';
  let menuAtTouchStart: Element | null = null;
  document.addEventListener(
    'touchstart',
    () => {
      menuAtTouchStart = document.querySelector(menuSelector);
    },
    { capture: true, passive: true },
  );
  document.addEventListener(
    'touchend',
    (event) => {
      if (!menuAtTouchStart && event.cancelable && document.querySelector(menuSelector))
        event.preventDefault();
    },
    { capture: true, passive: false },
  );

  const root = document.getElementById('root')!;
  const mounted = new MutationObserver(() => {
    if (root.querySelector('main button')) {
      mounted.disconnect();
      if (host) parent.postMessage('cloud-preview-ready', location.origin);
    }
  });
  mounted.observe(root, { subtree: true, childList: true });
  await import('cloud-console-entry');
}

void start().catch((error) => {
  console.error('Cloud console preview', error);
  if (window.parent !== window) parent.postMessage('cloud-preview-failed', location.origin);
});
