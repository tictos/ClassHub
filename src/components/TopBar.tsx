import React from 'react';
import { Download, LogOut, Moon, Sun } from 'lucide-react';
import type { SessionInfo, UserRole } from '../types/mesh.ts';
import type { ThemeMode } from '../hooks/useTheme.ts';
import { PWAInstallButton } from './PWAInstallButton.tsx';

export interface TopBarNavItem {
  id: string;
  label: string;
}

interface TopBarProps {
  session: SessionInfo | null;
  theme: ThemeMode;
  onToggleTheme: () => void;
  onLeaveSession: () => void;
  navItems?: TopBarNavItem[];
  activeNavId?: string;
  onSelectNav?: (id: string) => void;
  socketConnected?: boolean;
  onOpenDownloads?: () => void;
  dynamicDownloadLabel?: string;
  hasWinOverlay?: boolean;
}

const ROLE_META: Record<UserRole, { label: string; style: string }> = {
  host: {
    label: 'Hôte',
    style: 'text-blue-700 dark:text-blue-400',
  },
  teacher: {
    label: 'Professeur',
    style: 'text-amber-700 dark:text-amber-400',
  },
  student: {
    label: 'Étudiant',
    style: 'text-emerald-700 dark:text-emerald-400',
  },
};

export const TopBar: React.FC<TopBarProps> = ({
  session,
  theme,
  onToggleTheme,
  onLeaveSession,
  navItems = [],
  activeNavId,
  onSelectNav,
  socketConnected = false,
  onOpenDownloads,
  dynamicDownloadLabel = 'Télécharger l’app',
  hasWinOverlay = false,
}) => {
  const roleBadge = session ? ROLE_META[session.role] : null;

  return (
    <header
      className={`sticky ${hasWinOverlay ? 'top-9' : 'top-0'} z-30 border-b border-slate-200/80 dark:border-[#1e3056]/80 bg-white/95 dark:bg-[#081022]/90 backdrop-blur-md`}
    >
      <div className="mx-auto flex max-w-7xl items-center justify-between gap-2 sm:gap-6 px-3 sm:px-6 h-14 sm:h-16">
        {/* Zone 1: Brand Icon + Wordmark */}
        <button
          type="button"
          onClick={() => {
            if (!session) return;
            if (navItems[0] && onSelectNav) onSelectNav(navItems[0].id);
          }}
          className="inline-flex items-center gap-2.5 text-base sm:text-lg font-extrabold tracking-tight text-slate-950 dark:text-white whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-blue-500"
        >
          <img
            src="/icon.svg"
            alt=""
            aria-hidden="true"
            className="w-7 h-7 sm:w-8 sm:h-8 rounded-lg shrink-0 ring-1 ring-slate-200/70 dark:ring-[#2955b8]/60"
          />
          <span>ClassMesh</span>
        </button>

        {/* Zone 2: Clean Single-Line Navigation */}
        {navItems.length > 0 && onSelectNav ? (
          <nav
            aria-label="Navigation principale"
            className="hidden md:flex items-center gap-5 lg:gap-6 text-sm font-medium min-w-0"
          >
            {navItems.map((item) => {
              const active = item.id === activeNavId;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onSelectNav(item.id)}
                  aria-current={active ? 'page' : undefined}
                  className={`py-1.5 border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    active
                      ? 'border-blue-600 text-slate-950 dark:border-blue-400 dark:text-white font-semibold'
                      : 'border-transparent text-slate-600 dark:text-slate-400 hover:text-slate-950 dark:hover:text-slate-100'
                  }`}
                >
                  {item.label}
                </button>
              );
            })}
          </nav>
        ) : (
          <div className="hidden md:block flex-1" aria-hidden="true" />
        )}

        {/* Zone 3: Role + Download + Theme Switch + Session Action */}
        <div className="flex items-center gap-1.5 sm:gap-2.5 shrink-0 min-w-0">
          {roleBadge && (
            <span
              data-testid="role-badge"
              title={socketConnected ? 'Connecté au Hub local' : 'Connexion au Hub...'}
              className={`hidden sm:inline-flex items-center px-2 py-1 text-xs font-semibold whitespace-nowrap shrink-0 ${roleBadge.style}`}
            >
              {roleBadge.label}
            </span>
          )}

          {onOpenDownloads && (
            <button
              type="button"
              data-testid="topbar-download-btn"
              onClick={onOpenDownloads}
              aria-label={dynamicDownloadLabel}
              className="inline-flex items-center gap-2 rounded-lg border border-blue-200 dark:border-[#2d5cc9]/80 bg-blue-50/70 dark:bg-[#0f224d]/85 hover:bg-blue-100 dark:hover:bg-[#16306a] px-2.5 py-1.5 sm:px-3.5 sm:py-2 text-xs font-semibold text-blue-900 dark:text-slate-100 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5 text-blue-600 dark:text-blue-300 shrink-0" aria-hidden="true" />
              <span className="sm:hidden">App</span>
              <span className="hidden sm:inline">{dynamicDownloadLabel}</span>
            </button>
          )}

          <PWAInstallButton />

          <button
            type="button"
            onClick={onToggleTheme}
            aria-label={theme === 'dark' ? 'Passer en mode clair' : 'Passer en mode sombre'}
            title={theme === 'dark' ? 'Mode clair (vidéoprojecteur)' : 'Mode sombre'}
            className="inline-flex h-8 w-8 sm:h-9 sm:w-9 items-center justify-center rounded-lg border border-slate-200 dark:border-[#283c63] bg-slate-50 dark:bg-[#0c172e] text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#142547] transition-colors shrink-0 cursor-pointer"
          >
            {theme === 'dark' ? (
              <Sun className="w-4 h-4" aria-hidden="true" />
            ) : (
              <Moon className="w-4 h-4" aria-hidden="true" />
            )}
          </button>

          {session && (
            <button
              type="button"
              onClick={onLeaveSession}
              aria-label={session.role === 'host' ? 'Libérer le Hub' : 'Quitter la session'}
              className="inline-flex h-8 sm:h-9 items-center justify-center gap-1.5 rounded-lg border border-slate-200 dark:border-[#2d3e5e] bg-white dark:bg-[#0f172a] px-2.5 sm:px-3.5 text-xs font-semibold text-slate-700 dark:text-amber-200/90 hover:bg-slate-100 dark:hover:bg-[#1b2438] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5 text-slate-500 dark:text-amber-300/90" aria-hidden="true" />
              <span className="hidden sm:inline">
                {session.role === 'host' ? 'Fermer le Hub' : 'Quitter'}
              </span>
            </button>
          )}
        </div>
      </div>

      {/* Mobile Nav Bar (only when signed in with multiple sections) */}
      {navItems.length > 0 && onSelectNav && (
        <nav
          aria-label="Navigation mobile"
          className="flex md:hidden items-center gap-1 overflow-x-auto border-t border-slate-200 dark:border-[#1e3056]/80 px-3 py-1.5"
        >
          {navItems.map((item) => {
            const active = item.id === activeNavId;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onSelectNav(item.id)}
                className={`rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer ${
                  active
                    ? 'bg-blue-600 text-white'
                    : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-[#152447]'
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </nav>
      )}
    </header>
  );
};
