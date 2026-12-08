// @vitest-environment happy-dom
import '../../i18n/__tests__/preloadLocales';
import { render } from 'solid-js/web';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../../i18n';
import type { Device } from '../../services/AuthService';
import type { WebSocketService } from '../../services/WebSocketService';
import LogStreamModal from '../LogStreamModal';

describe('LogStreamModal 虚拟行渲染与环形缓冲', () => {
  let rafQueue: FrameRequestCallback[] = [];

  beforeEach(() => {
    rafQueue = [];
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      rafQueue.push(cb);
      return rafQueue.length;
    });
    vi.stubGlobal('cancelAnimationFrame', vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    document.body.innerHTML = '';
  });

  const flushRaf = () => {
    const pending = rafQueue.splice(0, rafQueue.length);
    for (const cb of pending) cb(performance.now());
  };

  it('高吞吐 5,000 行日志仅挂载视口窗口内的少量 DOM 节点，并支持暂停与清空', () => {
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

    const dispose = render(() => (
      <I18nProvider defaultLocale="zh-CN">
        <LogStreamModal
          isOpen={true}
          device={device}
          onClose={() => {}}
          webSocketService={wsMock}
        />
      </I18nProvider>
    ), host);

    try {
      const viewport = host.querySelector('[role="log"]') as HTMLDivElement;
      expect(viewport).toBeTruthy();
      Object.defineProperty(viewport, 'clientHeight', { configurable: true, value: 360 });

      const bulk = Array.from({ length: 5000 }, (_, i) => `line-${i + 1}`).join('\n') + '\n';
      listener!(bulk);
      flushRaf();

      const renderedLines = viewport.querySelectorAll('[role="log"] > div > div > div');
      expect(renderedLines.length).toBeGreaterThan(0);
      expect(renderedLines.length).toBeLessThan(120);
      expect(viewport.textContent).toContain('line-5000');
      expect(viewport.textContent).not.toContain('line-1\n');

      // Pause ignores incoming chunks
      const buttons = [...host.querySelectorAll('button')];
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
    } finally {
      dispose();
      host.remove();
    }

    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });
});
