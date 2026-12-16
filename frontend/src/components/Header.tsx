import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useLanguage } from '../lib/ui';
import { ThemeSelect } from './ThemeSelect';

const security = { de: 'https://video-vault.de/de/sicherheit.html', en: 'https://video-vault.de/en/security.html' };

const Header = function ({ title, name, username, children, signOut }: { title: string; name: string; username: string; children: ReactNode; signOut?: ReactNode }) {
  const { t, language, setLanguage } = useLanguage();
  const [open, setOpen] = useState(false);
  const nav = useRef<HTMLElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const outside = function (event: Event) {
      if (!nav.current?.contains(event.target as Node)) setOpen(false);
    };

    document.addEventListener('pointerdown', outside);
    document.addEventListener('focusin', outside);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('focusin', outside);
    };
  }, [open]);

  return (
    <header className="site-header signed-in">
      <a className="brand" href="/" onClick={(event) => event.preventDefault()}>
        <img src="/logo.png" alt="" />
        <span>{title}</span>
      </a>
      <nav
        ref={nav}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && open) {
            setOpen(false);
            trigger.current?.focus();
          }
        }}
      >
        <button ref={trigger} className="account-trigger" aria-expanded={open} aria-controls="account-panel" aria-label={t('Benutzermenü', 'User menu')} onClick={() => setOpen(!open)}>
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
            <g className="person">
              <circle cx="12" cy="8" r="4" />
              <path d="M4 21a8 8 0 0 1 16 0" />
            </g>
            <path className="hamburger" d="M2 5h20M2 12h20M2 19h20" />
          </svg>
          <span>{name}</span>
          <svg className="person" width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
            <path fill="none" stroke="currentColor" strokeWidth="2" d="m3 6 5 5 5-5" />
          </svg>
        </button>
        <div id="account-panel" className="account-panel" data-open={open}>
          <div
            className="account-items"
            hidden={!open}
            onClick={(event) => {
              if ((event.target as Element).closest('button,a')) setOpen(false);
            }}
          >
            <strong>{name}</strong>
            <small>@{username}</small>
            {children}
            <a href={security[language]} target="_blank" rel="noreferrer">
              {t('Sicherheitsarchitektur', 'Security architecture')} ↗
            </a>
            {signOut}
          </div>
          <div className="preferences">
            <button className="language" aria-label={t('Sprache wechseln', 'Change language')} onClick={() => setLanguage(language === 'de' ? 'en' : 'de')}>
              {language === 'de' ? 'EN' : 'DE'}
            </button>
            <ThemeSelect />
          </div>
        </div>
      </nav>
    </header>
  );
};

export { Header };
