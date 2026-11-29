export async function copyClipboardText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    return;
  } catch {
    // HTTP 页面可能没有 Clipboard API，仍可在点击时复制选中的文本。
    const previous = document.activeElement;
    const field = document.createElement('textarea');
    field.value = text;
    field.readOnly = true;
    field.style.position = 'fixed';
    field.style.opacity = '0';
    document.body.appendChild(field);
    try {
      field.focus();
      field.select();
      if (!document.execCommand('copy')) throw new Error('Clipboard write failed');
    } finally {
      field.remove();
      if (previous instanceof HTMLElement) previous.focus({ preventScroll: true });
    }
  }
}

export function clipboardImageUrl(data: string, mimeType?: string): string {
  // 旧设备只回传 Base64。未知格式交给图片解码器识别，避免将 JPEG 等内容当作 PNG 交付。
  const type = mimeType && /^image\/[\w.+-]+$/i.test(mimeType) ? mimeType
    : data.startsWith('iVBORw0KGgo') ? 'image/png'
    : data.startsWith('/9j/') ? 'image/jpeg' : 'application/octet-stream';
  return `data:${type};base64,${data}`;
}

async function imageToPng(source: string): Promise<Blob> {
  const image = new Image();
  image.src = source;
  await image.decode();
  const canvas = document.createElement('canvas');
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas unavailable');
  ctx.drawImage(image, 0, 0);
  return new Promise<Blob>((resolve, reject) => canvas.toBlob(blob => {
    if (blob) resolve(blob);
    else reject(new Error('PNG encoding failed'));
  }, 'image/png'));
}

export async function copyClipboardImage(source: string): Promise<void> {
  if (!navigator.clipboard?.write || typeof ClipboardItem !== 'function') throw new Error('Image clipboard unavailable');
  const png = source.startsWith('data:image/png;base64,iVBORw0KGgo')
    ? fetch(source).then(response => response.blob())
    : imageToPng(source);
  // WebKit 要求写入从点击发起。即使权限被立即拒绝，也要接住之后才发生的解码错误。
  void png.catch(() => {});
  await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
}

export async function readPastedImage(file: File): Promise<string> {
  let blob: Blob = file;
  if (!['image/png', 'image/jpeg'].includes(file.type)) {
    const url = URL.createObjectURL(file);
    try {
      blob = await imageToPng(url);
    } finally {
      URL.revokeObjectURL(url);
    }
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}
