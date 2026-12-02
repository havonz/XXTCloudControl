import { access, readFile } from 'node:fs/promises';

const locales = [
  {
    locale: 'zh-CN',
    slug: '',
    screenshot: 'screenshot-001',
    docs: 'https://github.com/havonz/XXTCloudControl#readme',
  },
  { locale: 'zh-TW', slug: 'zh-tw', screenshot: 'screenshot-001-en' },
  { locale: 'en-US', slug: 'en', screenshot: 'screenshot-001-en' },
  { locale: 'ja-JP', slug: 'ja', screenshot: 'screenshot-001-en' },
  { locale: 'ko-KR', slug: 'ko', screenshot: 'screenshot-001-en' },
  { locale: 'vi-VN', slug: 'vi', screenshot: 'screenshot-001-en' },
  { locale: 'es-ES', slug: 'es', screenshot: 'screenshot-001-en' },
  { locale: 'pt-BR', slug: 'pt-br', screenshot: 'screenshot-001-en' },
  { locale: 'ru-RU', slug: 'ru', screenshot: 'screenshot-001-en' },
  { locale: 'fr-FR', slug: 'fr', screenshot: 'screenshot-001-en' },
  { locale: 'de-DE', slug: 'de', screenshot: 'screenshot-001-en' },
];

const dist = new URL('../dist/', import.meta.url);
const publicDir = new URL('../public/', import.meta.url);
const repositoryRoot = new URL('../../', import.meta.url);
const rawBase = process.env.SITE_BASE?.trim() || '/';
const base = rawBase === '/' ? '/' : `/${rawBase.replace(/^\/+|\/+$/g, '')}/`;
const languagePreferenceKey = 'xxtouch.release.locale.v1';
const errors = [];
const rootReadme = await readFile(new URL('README.md', repositoryRoot), 'utf8');
const fencedCodePattern = /^[ \t]*```[^\n]*\n([\s\S]*?)^[ \t]*```[ \t]*$/gm;
const rootCodeBlocks = Array.from(rootReadme.matchAll(fencedCodePattern), (match) => match[1]);

const release = JSON.parse(
  await readFile(new URL('../src/generated/latest-release.json', import.meta.url), 'utf8'),
);
const platforms = ['darwin', 'windows', 'linux'].flatMap((os) =>
  ['amd64', 'arm64'].map((arch) => os + '-' + arch),
);
const route = (entry, page) =>
  [entry.slug, page].filter(Boolean).join('/') + (entry.slug || page ? '/' : '');
function expect(html, value, file) {
  if (!html.includes(value)) errors.push(file + ': missing ' + value);
}

for (const entry of locales) {
  const docs =
    entry.docs ||
    `https://github.com/havonz/XXTCloudControl/blob/main/docs/i18n/README.${entry.locale}.md`;
  for (const page of ['', 'download']) {
    const file = route(entry, page) + 'index.html';
    const html = await readFile(new URL(file, dist), 'utf8');
    for (const value of [
      `<html lang="${entry.locale}"`,
      `href="${docs}"`,
      'hreflang="x-default"',
      '<title>',
      '<meta name="description"',
      `data-language-preference-key="${languagePreferenceKey}"`,
    ])
      expect(html, value, file);
    const links = html.match(/<a\b[^>]*>/g) || [];
    for (const alternate of locales) {
      const path = base + route(alternate, page);
      const link = links.find((tag) => tag.includes(`data-language-locale="${alternate.locale}"`)) || '';
      expect(link, `href="${path}"`, file);
      expect(link, `hreflang="${alternate.locale}"`, file);
      if (alternate === entry) expect(link, 'aria-current="page"', file);
    }
    if (entry.slug) {
      if (html.includes('data-language-redirect')) errors.push(file + ': unexpected language redirect');
    } else {
      for (const value of ['data-language-redirect', 'navigator.languages', 'window.location.replace'])
        expect(html, value, file);
    }
    if (!page) {
      const primary = links.find((tag) => /class="[^"]*\bprimary\b[^"]*"/.test(tag)) || '';
      expect(primary, 'data-smart-download', file);
      expect(primary, `href="${base + route(entry, 'download')}"`, file);
      for (const value of [
        `data-src="${base}preview/${entry.locale}/"`,
        entry.screenshot + '.png',
        entry.screenshot + '-dark.png',
      ])
        expect(html, value, file);
    } else {
      for (const platform of platforms) {
        const asset = release.assets.find((item) => item.name.endsWith('-' + platform + '.zip'));
        if (!asset) throw Error('Missing release asset for ' + platform);
        for (const value of [
          `data-platform="${platform}"`,
          `href="${asset.downloadUrl}"`,
          `data-copy="${asset.sha256}"`,
        ])
          expect(html, value, file);
      }
    }
  }
  const previewFile = 'preview/' + entry.locale + '/index.html';
  const preview = await readFile(new URL(previewFile, dist), 'utf8');
  for (const value of [
    `<html lang="${entry.locale}"`,
    `src="${base}console-ui/console.js"`,
    'Content-Security-Policy',
    release.version,
  ])
    expect(preview, value, previewFile);
  const logo = preview.match(/data-logo="([^"]+)"/)?.[1];
  if (logo && logo.startsWith(base)) await access(new URL(logo.slice(base.length), dist));
  else if (!logo?.startsWith('data:image/')) errors.push(previewFile + ': missing console logo');

  if (entry.locale !== 'zh-CN') {
    try {
      const readme = await readFile(
        new URL(`docs/i18n/README.${entry.locale}.md`, repositoryRoot),
        'utf8',
      );
      const translatedCodeBlocks = Array.from(readme.matchAll(fencedCodePattern), (match) => match[1]);
      if (translatedCodeBlocks.length !== rootCodeBlocks.length) {
        errors.push(
          `docs/i18n/README.${entry.locale}.md: expected ${rootCodeBlocks.length} code blocks, found ${translatedCodeBlocks.length}`,
        );
      } else {
        for (let index = 0; index < rootCodeBlocks.length; index += 1) {
          if (translatedCodeBlocks[index] !== rootCodeBlocks[index]) {
            errors.push(
              `docs/i18n/README.${entry.locale}.md: code block ${index + 1} differs from README.md`,
            );
          }
        }
      }
    } catch (error) {
      errors.push(`docs/i18n/README.${entry.locale}.md: missing documentation`);
    }
  }
}

for (const screenshot of [
  'screenshot-001.png',
  'screenshot-001-dark.png',
  'screenshot-001-en.png',
  'screenshot-001-en-dark.png',
]) {
  try {
    await access(new URL(screenshot, publicDir));
  } catch {
    errors.push(`public/${screenshot}: missing screenshot asset`);
  }
}

// Vite's lazy panel imports and their styles resolve relative to the importing chunk.
const consoleRoot = new URL('console-ui/', dist);
const visited = new Set();
async function verifyChunk(file) {
  if (visited.has(file.href)) return;
  visited.add(file.href);
  const source = await readFile(file, 'utf8');
  if (!file.pathname.endsWith('.js')) return;
  for (const [, path] of source.matchAll(/["'](\.{1,2}\/[^"'\s]+?\.(?:js|css))["']/g)) {
    const asset = new URL(path, file);
    if (!asset.href.startsWith(consoleRoot.href)) throw Error('Console asset escaped base: ' + path);
    await verifyChunk(asset);
  }
}
await verifyChunk(new URL('console.js', consoleRoot));

if (errors.length > 0) {
  throw new Error(`Localized site verification failed:\n${errors.join('\n')}`);
}

console.log(
  `Verified ${locales.length} locales across home, downloads and console, plus release assets and lazy resources.`,
);
