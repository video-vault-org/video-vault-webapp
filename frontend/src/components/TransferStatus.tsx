import { useLanguage } from '../lib/ui';

const TransferStatus = function ({
  received,
  total,
  startedAt
}: {
  received: number;
  total: number;
  startedAt?: number;
}) {
  const { t, language } = useLanguage();
  const elapsed = startedAt ? (Date.now() - startedAt) / 1000 : 0;
  const speed = elapsed >= 0.25 ? received / elapsed : 0;
  const seconds = speed ? Math.ceil((total - received) / speed) : 0;
  const mb = (size: number) =>
    (size / 1e6).toLocaleString(language === 'en' ? 'en-GB' : 'de-DE', { maximumFractionDigits: 2 });
  return (
    <div className="transfer-info">
      <progress aria-label={t('Download-Fortschritt', 'Download progress')} value={received} max={total || 1} />
      <small>
        {mb(received)} MB {t('von', 'of')} {mb(total)} MB
        {speed > 0 && ` · ${mb(speed)} MB/s · ${t('Noch etwa', 'About')} ${seconds} ${t('Sekunden', 'seconds left')}`}
      </small>
    </div>
  );
};

export { TransferStatus };
