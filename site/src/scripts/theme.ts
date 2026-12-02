export function setSiteTheme(mode: 'system' | 'light' | 'dark') {
  const root = document.documentElement;
  root.dataset.themeMode = mode;
  root.dataset.theme =
    mode === 'system' ? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light') : mode;
  try {
    if (mode === 'system') localStorage.removeItem('xxt-release-theme');
    else localStorage.setItem('xxt-release-theme', mode);
  } catch {
    /* Theme selection also works without persistent storage. */
  }
}
