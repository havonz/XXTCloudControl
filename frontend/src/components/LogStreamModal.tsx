import { Component, Index, Show, createEffect, createMemo, createSignal, onCleanup } from 'solid-js';
import { Device } from '../services/AuthService';
import { WebSocketService } from '../services/WebSocketService';
import { IconXmark } from '../icons';
import { useI18n } from '../i18n';
import styles from './LogStreamModal.module.css';

interface LogStreamModalProps {
  isOpen: boolean;
  device: Device | null;
  onClose: () => void;
  webSocketService: WebSocketService | null;
}

const MAX_LOG_LENGTH = 8 * 1024 * 1024;
const TRIM_TARGET_LENGTH = 4 * 1024 * 1024;
const MAX_LOG_LINES = 50_000;
const TRIM_TARGET_LINES = 30_000;
const COMPACT_HEAD_THRESHOLD = 4096;
const LOG_LINE_HEIGHT = 18;
const LOG_OVERSCAN = 20;
const FALLBACK_VIEWPORT_HEIGHT = LOG_LINE_HEIGHT * 40;

const LogStreamModal: Component<LogStreamModalProps> = (props) => {
  const { t } = useI18n();
  const [paused, setPaused] = createSignal(false);
  const [autoScroll, setAutoScroll] = createSignal(true);
  const [statusKey, setStatusKey] = createSignal('log.status_not_connected');
  const [lineCount, setLineCount] = createSignal(0);
  const [logRevision, setLogRevision] = createSignal(0);
  const [scrollTop, setScrollTop] = createSignal(0);
  const [viewportHeight, setViewportHeight] = createSignal(0);

  let logViewportRef: HTMLDivElement | undefined;
  let viewportResizeObserver: ResizeObserver | null = null;
  let logLines: string[] = [];
  let lineHead = 0;
  let totalLogLength = 0;
  let pendingLogBuffer = '';
  let flushFrameId: number | null = null;
  let scrollFrameId: number | null = null;

  const activeLineCount = () => logLines.length - lineHead;

  const syncScrollTopImmediate = (nextTop: number) => {
    setScrollTop(Math.max(0, nextTop));
  };

  const scrollToBottom = () => {
    if (!logViewportRef) {
      return;
    }

    const totalHeight = activeLineCount() * LOG_LINE_HEIGHT;
    const targetTop = Math.max(0, totalHeight - (logViewportRef.clientHeight || 0));
    logViewportRef.scrollTop = targetTop;
    syncScrollTopImmediate(targetTop);
  };

  const cancelScheduledFlush = () => {
    if (flushFrameId !== null) {
      cancelAnimationFrame(flushFrameId);
      flushFrameId = null;
    }
    if (scrollFrameId !== null) {
      cancelAnimationFrame(scrollFrameId);
      scrollFrameId = null;
    }
  };

  const detachViewportObserver = () => {
    viewportResizeObserver?.disconnect();
    viewportResizeObserver = null;
  };

  const resetLogState = () => {
    cancelScheduledFlush();
    logLines = [];
    lineHead = 0;
    totalLogLength = 0;
    pendingLogBuffer = '';
    setLineCount(0);
    setLogRevision(v => v + 1);
    if (logViewportRef) {
      logViewportRef.scrollTop = 0;
    }
    setScrollTop(0);
  };

  const trimLogsIfNeeded = () => {
    if (totalLogLength <= MAX_LOG_LENGTH && activeLineCount() <= MAX_LOG_LINES) {
      return;
    }

    while (
      lineHead < logLines.length &&
      (totalLogLength > TRIM_TARGET_LENGTH || activeLineCount() > TRIM_TARGET_LINES)
    ) {
      totalLogLength -= logLines[lineHead].length + 1;
      lineHead++;
    }

    if (lineHead >= COMPACT_HEAD_THRESHOLD || lineHead > (logLines.length >> 1)) {
      logLines = logLines.slice(lineHead);
      lineHead = 0;
    }
  };

  const pushChunkLines = (chunk: string) => {
    let start = 0;
    const len = chunk.length;
    while (start < len) {
      const nl = chunk.indexOf('\n', start);
      if (nl === -1) {
        const tail = chunk.slice(start);
        if (tail.length > 0) {
          logLines.push(tail);
          totalLogLength += tail.length + 1;
        }
        break;
      }
      const lineEnd = nl > start && chunk.charCodeAt(nl - 1) === 13 ? nl - 1 : nl;
      const line = chunk.slice(start, lineEnd);
      logLines.push(line);
      totalLogLength += line.length + 1;
      start = nl + 1;
    }
  };

  const flushPendingLogs = () => {
    flushFrameId = null;
    if (!pendingLogBuffer) {
      return;
    }

    const nextChunk = pendingLogBuffer;
    pendingLogBuffer = '';
    pushChunkLines(nextChunk);
    trimLogsIfNeeded();

    const count = activeLineCount();
    setLineCount(count);
    setLogRevision(v => v + 1);

    if (autoScroll()) {
      scrollToBottom();
    }
  };

  const scheduleFlush = () => {
    if (flushFrameId !== null) {
      return;
    }

    flushFrameId = requestAnimationFrame(flushPendingLogs);
  };

  const appendLog = (message: string) => {
    if (!message) {
      return;
    }

    pendingLogBuffer += message;
    scheduleFlush();
  };

  const visibleRange = createMemo(() => {
    const total = lineCount();
    if (total === 0) {
      return { start: 0, end: 0 };
    }
    const effectiveHeight = viewportHeight() > 0 ? viewportHeight() : FALLBACK_VIEWPORT_HEIGHT;
    const currentTop = scrollTop();
    const visibleRows = Math.ceil(effectiveHeight / LOG_LINE_HEIGHT);
    const start = Math.max(0, Math.floor(currentTop / LOG_LINE_HEIGHT) - LOG_OVERSCAN);
    const end = Math.min(total, start + visibleRows + LOG_OVERSCAN * 2);
    return { start, end };
  });

  const visibleLines = createMemo(() => {
    // Subscribe to logRevision so head-trimmed ring buffers refresh even when total lineCount stabilizes.
    logRevision();
    const { start, end } = visibleRange();
    if (end <= start) {
      return [] as string[];
    }
    return logLines.slice(lineHead + start, lineHead + end);
  });

  const handleViewportScroll = () => {
    if (!logViewportRef || scrollFrameId !== null) {
      return;
    }
    scrollFrameId = requestAnimationFrame(() => {
      scrollFrameId = null;
      if (logViewportRef) {
        syncScrollTopImmediate(logViewportRef.scrollTop);
      }
    });
  };

  createEffect(() => {
    if (!props.isOpen || !props.device || !props.webSocketService) {
      return;
    }

    const udid = props.device.udid;
    resetLogState();
    setPaused(false);
    setAutoScroll(true);
    setStatusKey('log.status_connecting');

    const unsubscribe = props.webSocketService.watchDeviceLog(udid, (chunk) => {
      if (!paused()) {
        appendLog(chunk.endsWith('\n') ? chunk : `${chunk}\n`);
      }
      setStatusKey(paused() ? 'log.status_paused' : 'log.status_connected');
    });

    onCleanup(() => {
      unsubscribe();
      cancelScheduledFlush();
      detachViewportObserver();
      setStatusKey('log.status_disconnected');
    });
  });

  createEffect(() => {
    if (!props.isOpen || !autoScroll() || !logViewportRef) {
      return;
    }

    lineCount();
    scrollToBottom();
  });

  onCleanup(() => {
    cancelScheduledFlush();
    detachViewportObserver();
  });

  const handleTogglePause = () => {
    setPaused((prev) => {
      const next = !prev;
      setStatusKey(next ? 'log.status_paused' : 'log.status_connected');
      return next;
    });
  };

  const attachViewportRef = (el: HTMLDivElement) => {
    detachViewportObserver();
    logViewportRef = el;
    setViewportHeight(el.clientHeight);
    if (typeof ResizeObserver !== 'undefined') {
      viewportResizeObserver = new ResizeObserver(() => {
        if (logViewportRef) {
          setViewportHeight(logViewportRef.clientHeight);
        }
      });
      viewportResizeObserver.observe(el);
    }
    if (autoScroll()) {
      scrollToBottom();
    }
  };

  return (
    <Show when={props.isOpen}>
      <div class={styles.overlay} onClick={props.onClose}>
        <div class={styles.modal} onClick={(e) => e.stopPropagation()}>
          <div class={styles.header}>
            <h2>{t('log.title', { name: props.device?.system?.name || t('device.unknown') })}</h2>
            <div class={styles.headerRight}>
              <div class={styles.status}>{t(statusKey())}</div>
              <button class={styles.closeButton} onClick={props.onClose}>
                <IconXmark size={18} />
              </button>
            </div>
          </div>

          <div class={styles.body}>
            <div class={styles.toolbar}>
              <button class={styles.button} onClick={handleTogglePause}>
                {paused() ? t('log.resume') : t('log.pause')}
              </button>
              <button class={styles.button} onClick={resetLogState}>{t('log.clear')}</button>
              <div class={styles.flexSpacer} />
              <label class={styles.autoScrollLabel}>
                <input
                  type="checkbox"
                  class="themed-checkbox"
                  checked={autoScroll()}
                  onChange={(e) => setAutoScroll(e.currentTarget.checked)}
                />
                <span>{t('log.auto_scroll')}</span>
              </label>
            </div>
            <div
              ref={attachViewportRef}
              class={styles.logArea}
              role="log"
              aria-live="off"
              tabIndex={0}
              onScroll={handleViewportScroll}
            >
              <div
                class={styles.logCanvas}
                style={{ height: `${lineCount() * LOG_LINE_HEIGHT}px` }}
              >
                <div
                  class={styles.logWindow}
                  style={{ transform: `translateY(${visibleRange().start * LOG_LINE_HEIGHT}px)` }}
                >
                  <Index each={visibleLines()}>
                    {(line) => <div class={styles.logLine}>{line()}</div>}
                  </Index>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </Show>
  );
};

export default LogStreamModal;
