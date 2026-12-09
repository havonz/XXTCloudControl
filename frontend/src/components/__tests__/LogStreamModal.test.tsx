// @vitest-environment happy-dom
import '../../i18n/__tests__/preloadLocales';
import { render } from 'solid-js/web';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../../i18n';
import type { Device } from '../../services/AuthService';
import type { WebSocketService } from '../../services/WebSocketService';
import LogStreamModal from '../LogStreamModal';
import { ToastProvider } from '../ToastContext';

describe('LogStreamModal 虚拟行渲染与环形缓冲', () => {
  let rafQueue: Array<FrameRequestCallback | undefined> = [];
  let notifyResize: (() => void) | undefined;

  beforeEach(() => {
    rafQueue = [];
    notifyResize = undefined;
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      rafQueue.push(cb);
      return rafQueue.length;
    });
    vi.stubGlobal('cancelAnimationFrame', (id: number) => { delete rafQueue[id - 1]; });
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: () => void) { notifyResize = callback; }
      observe() {}
      disconnect() { notifyResize = undefined; }
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    document.body.innerHTML = '';
  });

  const flushRaf = () => {
    const pending = rafQueue.splice(0, rafQueue.length);
    for (const cb of pending) cb?.(performance.now());
  };

  it('高吞吐日志只渲染视口附近的行，仍可滚到底部并复制整个缓冲区', async () => {
    let listener: ((chunk: string) => void) | null = null;
    const unsubscribe = vi.fn();
    const wsMock = {
      watchDeviceLog: vi.fn((_udid: string, cb: (chunk: string) => void) => {
        listener = cb;
        return unsubscribe;
      }),
    } as unknown as WebSocketService;

    const host = document.createElement('div');
    document.body.appendChild(host);
    const device: Device = { udid: 'udid-1', system: { name: 'iPhone-001' } };
    const clipboard = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();

    const dispose = render(() => (
      <I18nProvider defaultLocale="zh-CN">
        <ToastProvider>
          <LogStreamModal
            isOpen={true}
            device={device}
            onClose={() => {}}
            webSocketService={wsMock}
          />
        </ToastProvider>
      </I18nProvider>
    ), host);

    try {
      const viewport = host.querySelector('[role="log"]') as HTMLDivElement;
      expect(viewport).toBeTruthy();
      const canvas = viewport.firstElementChild as HTMLDivElement;
      let height = 360;
      Object.defineProperties(viewport, {
        clientHeight: { get: () => height },
        scrollHeight: { get: () => Math.max(height, parseInt(canvas.style.height, 10) + 24) },
      });
      notifyResize!();

      const bulk = Array.from({ length: 5000 }, (_, i) => `line-${i + 1}`).join('\n') + '\n';
      listener!(bulk);
      flushRaf();

      const renderedLines = viewport.querySelectorAll('[role="log"] > div > div > div');
      expect(renderedLines.length).toBeGreaterThan(0);
      expect(renderedLines.length).toBeLessThan(120);
      expect(viewport.textContent).toContain('line-5000');
      expect(renderedLines[0].textContent).not.toBe('line-1');
      expect(viewport.scrollTop).toBe(5000 * 18 + 24 - height);

      height = 250;
      notifyResize!();
      expect(viewport.scrollTop).toBe(5000 * 18 + 24 - height);

      const autoScroll = host.querySelector('input[type="checkbox"]') as HTMLInputElement;
      autoScroll.click();
      viewport.scrollTop = 0;
      viewport.dispatchEvent(new Event('scroll'));

      const buttons = [...host.querySelectorAll('button')];
      const copyBtn = buttons.find(b => b.textContent === '复制全部')!;
      listener!('queued-line\n');
      copyBtn.click();
      await Promise.resolve();
      flushRaf();
      expect(clipboard).toHaveBeenCalledExactlyOnceWith(`${bulk}queued-line\n`);
      expect(viewport.scrollTop).toBe(0);
      autoScroll.click();
      expect(viewport.scrollTop).toBe(5001 * 18 + 24 - height);

      // Pause ignores incoming chunks
      const pauseBtn = buttons.find(b => b.textContent?.includes('暂停'))!;
      pauseBtn.click();
      listener!('ignored-line\n');
      flushRaf();
      expect(viewport.textContent).not.toContain('ignored-line');

      // Clear resets buffer
      const clearBtn = buttons.find(b => b.textContent?.includes('清空'))!;
      clearBtn.click();
      flushRaf();
      expect(viewport.querySelectorAll('[role="log"] > div > div > div')).toHaveLength(0);
      expect(copyBtn.disabled).toBe(true);
    } finally {
      dispose();
      host.remove();
    }

    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });
});
