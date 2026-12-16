import { useMemo, useState, type ReactNode } from 'react';
import { browse, suggestions, type SelectionMap } from '../lib/browse';
import { excerpt, formatValue } from '../lib/catalog';
import type { Bootstrap, PlainVideo } from '../lib/types';
import { useLanguage, Field } from '../lib/ui';
import { Icon } from './Icon';
import { PlaybackMarker } from './PlaybackMarker';
import { VideoGrid } from './VideoGrid';
import './gallery.css';

interface GalleryProps {
  videos: PlainVideo[];
  meta: Bootstrap['meta'];
  namespace: string;
  ready: boolean;
  canAdd: boolean;
  favorites: Set<string>;
  toggle: (id: string) => void;
  open: (v: PlainVideo, play: boolean) => void;
  thumbnail: (v: PlainVideo) => ReactNode;
  children?: ReactNode;
}

const useFavorites = function (namespace: string) {
  const key = namespace + 'favorites';
  const [favorites, setFavorites] = useState<Set<string>>(() => {
    try {
      const ids = JSON.parse(localStorage.getItem(key) ?? '[]');
      return new Set<string>(Array.isArray(ids) ? ids : []);
    } catch {
      return new Set<string>();
    }
  });

  const toggle = function (id: string) {
    const next = new Set(favorites);
    if (!next.delete(id)) next.add(id);
    localStorage.setItem(key, JSON.stringify([...next]));
    setFavorites(next);
  };
  return { favorites, toggle };
};

const Gallery = function ({
  videos,
  meta,
  namespace,
  ready,
  canAdd,
  favorites,
  toggle,
  open,
  thumbnail,
  children
}: GalleryProps) {
  const { t, language } = useLanguage();
  const [query, setQuery] = useState('');
  const [expanded, setExpanded] = useState(false);
  const [onlyStars, setOnlyStars] = useState(false);
  const [filters, setFilters] = useState<Record<string, string>>({});
  const [groups, setGroups] = useState<SelectionMap>({});
  const [order, setOrder] = useState(() => localStorage.getItem(namespace + 'order') ?? '');
  const random = useMemo(
    () => new Map(videos.map((v) => [v.videoId, order === 'random' ? Math.random() : 0])),
    [videos, order]
  );
  const filtered = useMemo(
    () =>
      browse(
        onlyStars ? videos.filter((v) => favorites.has(v.videoId)) : videos,
        meta,
        query,
        filters,
        groups,
        order,
        random
      ),
    [videos, meta, query, filters, groups, order, onlyStars, favorites, random]
  );
  const fields = useMemo(
    () =>
      meta.fields
        .filter((f) => f.useAsFilter)
        .map((field) => ({ field, choices: field.options ?? suggestions(videos, field) })),
    [meta, videos]
  );
  const update = (key: string, value: string) => setFilters((old) => ({ ...old, [key]: value }));
  const clear = function () {
    setQuery('');
    setFilters({});
    setGroups({});
    setOnlyStars(false);
  };
  const from = t('Aufgezeichnet ab', 'Recorded from'),
    to = t('bis', 'to');
  const chips = Object.entries(filters)
    .filter(([, value]) => value)
    .map(([key, value]) => {
      const f = meta.fields.find((field) => 'meta:' + field.key === key);
      const label = key === 'recordedFrom' ? from : key === 'recordedTo' ? to : f?.name[language];
      return {
        text: label + ' · ' + (f?.type === 'boolean' ? formatValue(value === 'true', f, language) : value),
        remove: () => update(key, '')
      };
    });
  for (const { field: f } of fields) {
    const group = groups[f.key];
    for (const value of group?.values ?? [])
      chips.push({
        text: f.name[language] + ' · ' + value,
        remove: () => setGroups({ ...groups, [f.key]: { ...group, values: group.values.filter((v) => v !== value) } })
      });
  }
  const sort = t('Sortierung', 'Sort order');
  return (
    <>
      <section className="browse" aria-label={t('Suche und Filter', 'Search and filters')}>
        <div className="browse-tools">
          <label className="search">
            <Icon name="search" />
            <input
              type="search"
              aria-label={t('Videos durchsuchen', 'Search videos')}
              placeholder={t('In deinem Archiv suchen …', 'Search your archive …')}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </label>
          <button aria-expanded={expanded} aria-controls="catalog-filters" onClick={() => setExpanded(!expanded)}>
            <Icon name="filters" />
            Filter{language === 'en' ? 's' : ''}
            {chips.length ? ' (' + chips.length + ')' : ''}
          </button>
          <button
            aria-label={t('Favoriten', 'Favorites')}
            title={t('Nur Favoriten', 'Favorites only')}
            aria-pressed={onlyStars}
            onClick={() => setOnlyStars(!onlyStars)}
          >
            <Icon name="favorite" filled={onlyStars} />
          </button>
          <label className={'sort-picker' + (order ? ' active' : '')} title={sort}>
            <Icon name="sort" />
            <select
              aria-label={sort}
              value={order}
              onChange={(event) => {
                setOrder(event.target.value);
                localStorage.setItem(namespace + 'order', event.target.value);
              }}
            >
              <option value="">{t('Archivstandard', 'Archive default')}</option>
              <option value="-recorded">{t('Aufzeichnung ↓', 'Recorded ↓')}</option>
              <option value="+recorded">{t('Aufzeichnung ↑', 'Recorded ↑')}</option>
              <option value="+title">{t('Titel', 'Title')} A–Z</option>
              <option value="-title">{t('Titel', 'Title')} Z–A</option>
              <option value="-modified">{t('Zuletzt geändert', 'Recently modified')}</option>
              <option value="random">{t('Zufällig', 'Shuffle')}</option>
              <option value="+duration">{t('Dauer ↑', 'Duration ↑')}</option>
              <option value="-duration">{t('Dauer ↓', 'Duration ↓')}</option>
              {meta.fields.flatMap((f) =>
                ['+', '-'].map((sign) => (
                  <option key={sign + f.key} value={sign + 'meta:' + f.key}>
                    {f.name[language]} {sign === '+' ? '↑' : '↓'}
                  </option>
                ))
              )}
            </select>
          </label>
        </div>
        <div id="catalog-filters" hidden={!expanded}>
          <div className="filter-bar">
            {meta.recorded.useAsFilter && (
              <>
                <Field label={from}>
                  <input
                    type="date"
                    value={filters.recordedFrom ?? ''}
                    onChange={(e) => update('recordedFrom', e.target.value)}
                  />
                </Field>
                <Field label={to}>
                  <input
                    type="date"
                    value={filters.recordedTo ?? ''}
                    onChange={(e) => update('recordedTo', e.target.value)}
                  />
                </Field>
              </>
            )}
            {fields.map(({ field: f, choices }) => {
              const key = 'meta:' + f.key,
                value = filters[key] ?? '',
                name = f.name[language];
              const group = groups[f.key] ?? { values: [], all: true };
              const add = function (next: string) {
                if (!next.trim()) return;
                setGroups({ ...groups, [f.key]: { ...group, values: [...new Set([...group.values, next.trim()])] } });
                update(key, '');
              };
              return (
                <div key={key} className="facet">
                  <Field label={name}>
                    {f.options || f.type === 'boolean' ? (
                      <select
                        value={value}
                        onChange={(e) => (f.multiple ? add(e.target.value) : update(key, e.target.value))}
                      >
                        <option value="">{f.multiple ? t('Wert hinzufügen', 'Add value') : t('Alle', 'All')}</option>
                        {f.type === 'boolean' ? (
                          <>
                            <option value="true">{t('Ja', 'Yes')}</option>
                            <option value="false">{t('Nein', 'No')}</option>
                          </>
                        ) : (
                          choices.map((choice) => <option key={choice}>{choice}</option>)
                        )}
                      </select>
                    ) : (
                      <input
                        type={f.type === 'text' ? 'search' : f.type === 'datetime' ? 'datetime-local' : f.type}
                        list={'values-' + f.key}
                        step="any"
                        value={value}
                        onChange={(e) => update(key, e.target.value)}
                        onKeyDown={(e) => {
                          if (f.multiple && e.key === 'Enter') {
                            e.preventDefault();
                            add(value);
                          }
                        }}
                      />
                    )}
                  </Field>
                  {!f.options && f.type !== 'boolean' && (
                    <datalist id={'values-' + f.key}>
                      {choices.map((choice) => (
                        <option key={choice} value={choice} />
                      ))}
                    </datalist>
                  )}
                  {f.multiple && !f.options && (
                    <button
                      className="commit-value"
                      aria-label={name + t(' hinzufügen', ' add')}
                      disabled={!value.trim()}
                      onClick={() => add(value)}
                    >
                      <Icon name="add" />
                    </button>
                  )}
                  {group.values.length > 0 && (
                    <select
                      aria-label={name + t(' verknüpfen', ' match')}
                      value={group.all ? 'all' : 'any'}
                      onChange={(e) => setGroups({ ...groups, [f.key]: { ...group, all: e.target.value === 'all' } })}
                    >
                      <option value="all">{t('Alle (UND)', 'All (AND)')}</option>
                      <option value="any">{t('Mindestens eins (ODER)', 'Any (OR)')}</option>
                    </select>
                  )}
                </div>
              );
            })}
          </div>
        </div>
        {(expanded || chips.length > 0 || query || onlyStars) && (
          <div className="chips">
            {chips.map(({ text, remove }, i) => (
              <button key={i} onClick={remove}>
                {text}
                <Icon name="close" />
              </button>
            ))}
            <button className="link-button" onClick={clear}>
              {t('Zurücksetzen', 'Reset')}
            </button>
          </div>
        )}
      </section>
      {children}
      <div className="result-heading">
        <span>{onlyStars ? t('FAVORITEN', 'FAVORITES') : t('ALLE AUFNAHMEN', 'ALL RECORDINGS')}</span>
        <span>
          {filtered.length} / {videos.length}
        </span>
      </div>
      <VideoGrid items={filtered}>
        {(v, index) => {
          const starred = favorites.has(v.videoId);
          return (
            <article
              className="video-card"
              key={v.videoId}
              style={{ animationDelay: index < 9 ? index * 35 + 'ms' : '0ms' }}
            >
              <div className="preview-wrap">
                <button
                  className="tile-preview"
                  onClick={() => open(v, true)}
                  aria-label={t('Abspielen', 'Play') + ': ' + v.plainTitle}
                >
                  {thumbnail(v)}
                  <span className="play-glyph">
                    <Icon name="play" filled />
                  </span>
                  <PlaybackMarker namespace={namespace} videoId={v.videoId} duration={v.meta.__duration} />
                </button>
                <button
                  className="star"
                  aria-label={t('Favorit', 'Favorite') + ': ' + v.plainTitle}
                  aria-pressed={starred}
                  onClick={() => toggle(v.videoId)}
                >
                  <Icon name="favorite" filled={starred} />
                </button>
              </div>
              <div className="card-body">
                <small className="recorded">
                  {formatValue(v.recorded, { type: meta.recorded.withTime ? 'datetime' : 'date' }, language)}
                </small>
                <h2>
                  <button className="title-link" onClick={() => open(v, false)}>
                    {v.plainTitle}
                  </button>
                </h2>
                <p>{excerpt(v.plainDescription)}</p>
                <button className="link-button" onClick={() => open(v, false)}>
                  {t('Mehr Details', 'More details')}
                  <Icon name="arrow" />
                </button>
              </div>
            </article>
          );
        }}
      </VideoGrid>
      {ready && !filtered.length && (
        <div className="empty">
          <h2>
            {videos.length
              ? t('Keine passenden Videos', 'No matching videos')
              : t('Platz für deine Erinnerungen.', 'Room for your memories.')}
          </h2>
          <p>
            {videos.length
              ? t('Ändere die Suche oder setze die Filter zurück.', 'Change your search or reset the filters.')
              : canAdd
                ? t('Füge dein erstes Video hinzu.', 'Add your first video.')
                : t('Hier sind noch keine Aufnahmen verfügbar.', 'No recordings are available yet.')}
          </p>
        </div>
      )}
    </>
  );
};

export { Gallery, useFavorites };
