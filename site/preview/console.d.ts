declare module 'cloud-console-entry' {}

declare module 'cloud-console-theme' {
  export const ThemeProvider: typeof import('../../frontend/src/components/ThemeContext').ThemeProvider;
  export const useTheme: typeof import('../../frontend/src/components/ThemeContext').useTheme;
}
