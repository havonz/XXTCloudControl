import { createEffect, onCleanup, type ParentProps } from 'solid-js';
import { ThemeProvider as ConsoleThemeProvider, useTheme } from 'cloud-console-theme';

function SiteThemeSync(props: ParentProps) {
  const host = window.frameElement ? parent.document.documentElement : null;
  const { themeMode, setThemeMode } = useTheme();
  if (host) {
    const observer = new MutationObserver(() => {
      const mode = host.dataset.themeMode;
      if (mode === 'light' || mode === 'dark' || mode === 'system') setThemeMode(mode);
    });
    observer.observe(host, { attributes: true, attributeFilter: ['data-theme-mode'] });
    onCleanup(() => observer.disconnect());
    createEffect(() => {
      const mode = themeMode();
      if (mode !== host.dataset.themeMode)
        parent.postMessage({ type: 'cloud-preview-theme', mode }, location.origin);
    });
  }
  return props.children;
}

export function ThemeProvider(props: ParentProps) {
  return (
    <ConsoleThemeProvider>
      <SiteThemeSync>{props.children}</SiteThemeSync>
    </ConsoleThemeProvider>
  );
}
