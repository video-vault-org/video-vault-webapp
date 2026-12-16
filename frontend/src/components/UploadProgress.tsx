import { useEffect } from 'react';
import { encryptedFileSize } from '../lib/crypto';
import type { UploadProgress as Progress } from '../lib/uploadFiles';
import { useLanguage } from '../lib/ui';
import './upload.css';

const totalSize = (...files: (File | undefined)[]) =>
  files.reduce((total, file) => total + (file ? encryptedFileSize(file.size) : 0), 0);

const useLeaveWarning = function (active: boolean) {
  useEffect(() => {
    if (!active) return;
    const warn = function (event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = true;
    };

    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [active]);
};

const UploadProgress = function ({ progress, total, start }: { progress: Progress; total: number; start: number }) {
  const { t, language } = useLanguage();
  const number = new Intl.NumberFormat(language === 'de' ? 'de-DE' : 'en-GB', { maximumFractionDigits: 1 });
  const received = total * progress.uploaded;
  const speed =
    Math.max(0, received - (progress.resumedBytes ?? 0)) / Math.max(0.1, (performance.now() - start) / 1000);
  const remaining = Math.ceil((total - received) / speed);
  return (
    <section className="upload-progress" aria-label={t('Übertragung', 'Transfer')}>
      {[
        [t('Verschlüsseln', 'Encrypting'), progress.encrypted],
        [t('Hochladen', 'Uploading'), progress.uploaded]
      ].map(([label, fraction]) => (
        <label key={label}>
          {label}: {Math.floor(Number(fraction) * 100)}%
          <progress value={fraction} max={1} />
        </label>
      ))}
      <small>
        {number.format(received / 1e6)} {t('von', 'of')} {number.format(total / 1e6)} MB
        {speed > 0 &&
          remaining > 0 &&
          ` · ${number.format(speed / 1e6)} MB/s · ${t('Noch ca.', 'About')} ${remaining} s`}
      </small>
    </section>
  );
};

export { UploadProgress, totalSize, useLeaveWarning };
