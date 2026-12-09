import { useEffect } from 'react';
import { usePersistentState } from './usePersistentState';

export type Theme = 'dark' | 'light';

// Theme with persistence. Light by default; after the user toggles, their choice sticks.
export function useTheme() {
  const [theme, setTheme] = usePersistentState<Theme>('ui.theme', 'light');

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    // keep the browser chrome (mobile address bar) matching
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', theme === 'light' ? '#ffffff' : '#1b1b1b');
  }, [theme]);

  const toggle = () => setTheme((t) => (t === 'dark' ? 'light' : 'dark'));
  return { theme, toggle };
}
