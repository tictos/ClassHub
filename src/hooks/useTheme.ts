import { useEffect, useState } from 'react';

export type ThemeMode = 'light' | 'dark';

interface DesktopBridge {
  isElectron?: boolean;
  platform?: string;
  hasWinTitleBarOverlay?: boolean;
  setTheme?: (theme: ThemeMode) => void;
}

export function useTheme() {
  const [theme, setTheme] = useState<ThemeMode>(() => {
    if (typeof window === 'undefined') return 'light';
    const saved = window.localStorage.getItem('classmesh-theme');
    if (saved === 'dark' || saved === 'light') return saved;
    return 'light';
  });

  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') {
      root.classList.add('dark');
      root.style.colorScheme = 'dark';
    } else {
      root.classList.remove('dark');
      root.style.colorScheme = 'light';
    }

    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) {
      metaTheme.setAttribute('content', theme === 'dark' ? '#020617' : '#F8FAFC');
    }

    const desktop = (window as unknown as { classMeshDesktop?: DesktopBridge }).classMeshDesktop;
    desktop?.setTheme?.(theme);

    try {
      window.localStorage.setItem('classmesh-theme', theme);
    } catch {
      // Ignore private browsing storage error
    }
  }, [theme]);

  const toggleTheme = () => setTheme((prev) => (prev === 'light' ? 'dark' : 'light'));

  return { theme, setTheme, toggleTheme };
}
