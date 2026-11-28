import { useEffect, useId, useState, type InputHTMLAttributes } from 'react';
import { useLanguage } from '../lib/ui';

type PasswordInputProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> & { allowReveal?: boolean };

/** Passwords stay masked by default; invitation/reset credentials can explicitly disable revealing. */
const PasswordInput = function ({ allowReveal = true, id, disabled, value, ...props }: PasswordInputProps) {
  const { t } = useLanguage();
  const generatedId = useId();
  const inputId = id ?? generatedId;
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    if (!allowReveal || disabled || value === '') setVisible(false);
  }, [allowReveal, disabled, value]);

  const input = (
    <input
      autoCapitalize="none"
      autoCorrect="off"
      spellCheck={false}
      {...props}
      id={inputId}
      disabled={disabled}
      value={value}
      type={allowReveal && visible ? 'text' : 'password'}
    />
  );
  if (!allowReveal) return input;
  const label = visible ? t('Passwort verbergen', 'Hide password') : t('Passwort anzeigen', 'Show password');
  return (
    <div className="password-input">
      {input}
      <button
        className="password-toggle"
        type="button"
        aria-label={label}
        title={label}
        aria-controls={inputId}
        aria-pressed={visible}
        disabled={disabled}
        onClick={() => setVisible((current) => !current)}
      >
        <svg
          viewBox="0 0 24 24"
          width="22"
          height="22"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
          focusable="false"
        >
          <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z" />
          <circle cx="12" cy="12" r="3" />
          {visible && <path d="m3 3 18 18" />}
        </svg>
      </button>
    </div>
  );
};

export { PasswordInput };
