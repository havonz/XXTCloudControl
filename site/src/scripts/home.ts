import { setSiteTheme } from './theme';

interface PlatformHints {
  platform?: string;
  mobile?: boolean;
  getHighEntropyValues: (
    names: string[],
  ) => Promise<{ architecture?: string; bitness?: string; wow64?: boolean }>;
}

export async function matchDownload() {
  const hints = (navigator as Navigator & { userAgentData?: PlatformHints }).userAgentData;
  if (!hints || hints.mobile) return;
  const platforms: Record<string, string> = { macOS: 'darwin', Windows: 'windows', Linux: 'linux' };
  const os = platforms[hints.platform || ''];
  if (!os) return;
  try {
    const { architecture, bitness, wow64 } = await hints.getHighEntropyValues([
      'architecture',
      'bitness',
      'wow64',
    ]);
    if (bitness !== '64' || wow64 || !['arm', 'x86'].includes(architecture || '')) return;
    const arch = architecture === 'arm' ? 'arm64' : 'amd64';
    const dataEl = document.getElementById('downloads');
    if (!dataEl?.textContent) return;
    const assets = JSON.parse(dataEl.textContent) as Array<{
      name: string;
      downloadUrl: string;
      platform: string;
    }>;
    const asset = assets.find((a) => a.name.endsWith('-' + os + '-' + arch + '.zip'));
    if (!asset) return;
    for (const link of document.querySelectorAll<HTMLAnchorElement>('[data-smart-download]')) {
      link.href = asset.downloadUrl;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      const tpl = link.dataset.detectedTpl;
      const label = link.querySelector<HTMLElement>('[data-smart-download-label]');
      if (tpl && label) {
        label.textContent = tpl.replace('{platform}', asset.platform);
      }
    }
  } catch {
    /* Without reliable client hints the link opens the platform list. */
  }
}

export function startShowcase() {
  const showcase = document.querySelector<HTMLElement>('[data-showcase]');
  if (!showcase) return;
  const frame = showcase.querySelector('iframe');
  const retry = showcase.querySelector<HTMLButtonElement>('button');
  if (!frame || !retry) return;
  let timeout: number;
  function failed() {
    clearTimeout(timeout);
    showcase!.classList.remove('live');
    retry!.hidden = false;
  }
  function start() {
    retry!.hidden = true;
    clearTimeout(timeout);
    frame!.src = frame!.dataset.src!;
    timeout = window.setTimeout(failed, 15000);
  }
  window.addEventListener('message', (event) => {
    if (event.origin !== location.origin || event.source !== frame.contentWindow) return;
    if (event.data?.type === 'cloud-preview-theme') {
      const mode = event.data.mode;
      if (mode === 'dark' || mode === 'light' || mode === 'system') setSiteTheme(mode);
    }
    if (event.data === 'cloud-preview-failed') failed();
    if (event.data === 'cloud-preview-ready') {
      clearTimeout(timeout);
      retry.hidden = true;
      showcase.classList.add('live');
    }
  });
  retry.addEventListener('click', start);
  frame.addEventListener('error', failed);
  start();
}
