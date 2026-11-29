// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { clipboardImageUrl, copyClipboardImage, copyClipboardText } from '../clipboard';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('准备图片期间仍从点击回调发起系统写入', async () => {
  let resolve!: (value: Blob) => void;
  const png = new Promise<Blob>(done => { resolve = done; });
  vi.stubGlobal('fetch', vi.fn(async () => ({ blob: () => png })));
  class Item {
    constructor(readonly parts: Record<string, Promise<Blob>>) {}
  }
  vi.stubGlobal('ClipboardItem', Item);
  const write = vi.fn(async ([item]: Item[]) => { await item.parts['image/png']; });
  vi.stubGlobal('navigator', { clipboard: { write } });
  const copying = copyClipboardImage(clipboardImageUrl('iVBORw0KGgo='));
  expect(write).toHaveBeenCalledTimes(1);
  resolve(new Blob([], { type: 'image/png' }));
  await copying;
});

it('文本备用复制被拒绝时向调用方报告失败并清理临时选区', async () => {
  vi.stubGlobal('navigator', { clipboard: {} });
  Object.defineProperty(document, 'execCommand', { configurable: true, value: () => false });
  try {
    await expect(copyClipboardText('sample')).rejects.toThrow('Clipboard write failed');
    expect(document.querySelector('textarea')).toBeNull();
  } finally {
    Reflect.deleteProperty(document, 'execCommand');
  }
});
