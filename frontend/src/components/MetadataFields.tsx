import { useMemo, useId } from 'react';
import { suggestions as catalogSuggestions } from '../lib/browse';
import type { MetaField, PlainVideo } from '../lib/types';
import { Field, useLanguage } from '../lib/ui';

const MetadataFields = function ({
  fields,
  videos = [],
  value,
  onChange
}: {
  fields: MetaField[];
  videos?: PlainVideo[];
  value: Record<string, unknown>;
  onChange: (value: Record<string, unknown>) => void;
}) {
  const { t, language } = useLanguage();
  const suggestions = useMemo(
    () =>
      new Map(
        fields.map((field) => [
          field.key,
          field.options || field.type === 'boolean' ? [] : catalogSuggestions(videos, field)
        ])
      ),
    [fields, videos]
  );

  return (
    <>
      {fields.map((field) => (
        <Field key={field.key} label={`${field.name[language]}${field.required ? ' *' : ''}`}>
          <MetaInput
            suggestions={suggestions.get(field.key)}
            field={field}
            value={value[field.key]}
            onChange={(v) => onChange({ ...value, [field.key]: v })}
          />
          {field.multiple && !field.options && <small>{t('Ein Wert pro Zeile.', 'One value per line.')}</small>}
        </Field>
      ))}
    </>
  );
};

const MetaInput = function ({
  field,
  suggestions = [],
  value,
  onChange,
  id
}: {
  field: MetaField;
  suggestions?: readonly string[];
  id?: string;
  value: unknown;
  onChange: (value: unknown) => void;
}) {
  const { t, language } = useLanguage();
  const list = useId();
  if (field.options) {
    if (field.multiple) {
      const selected = Array.isArray(value) ? value : [];
      return (
        <details className="metadata-select">
          <summary id={id} aria-label={`${field.name[language]}${field.required ? ' *' : ''}`}>
            {selected.length ? selected.join(', ') : t('Bitte auswählen', 'Please select')}
          </summary>
          <div role="group" aria-label={field.name[language]}>
            {field.options.map((option) => (
              <label key={option}>
                <input
                  type="checkbox"
                  checked={selected.includes(option)}
                  onChange={(event) =>
                    onChange(
                      field.options!.filter((item) =>
                        item === option ? event.target.checked : selected.includes(item)
                      )
                    )
                  }
                />
                {option}
              </label>
            ))}
          </div>
        </details>
      );
    }
    return (
      <select
        id={id}
        required={field.required}
        value={typeof value === 'string' ? value : ''}
        onChange={(event) => onChange(event.target.value)}
      >
        <option value="">{t('Bitte auswählen', 'Please select')}</option>
        {field.options.map((option) => (
          <option key={option} value={option}>
            {option}
          </option>
        ))}
      </select>
    );
  }
  if (field.multiple) {
    const lines: string[] = Array.isArray(value) ? value.map(String) : [];
    const query = lines.at(-1)?.trim().toLowerCase() ?? '';
    const matches = suggestions
      .filter((item) => item.toLowerCase().includes(query) && !lines.includes(item))
      .slice(0, 6);
    return (
      <>
        <textarea
          id={id}
          aria-label={`${field.name[language]}${field.required ? ' *' : ''}`}
          required={field.required}
          value={Array.isArray(value) ? value.join('\n') : ''}
          onChange={(e) => onChange(e.target.value.split('\n'))}
          onBlur={() =>
            onChange(
              (Array.isArray(value) ? value : [])
                .map((v) => String(v).trim())
                .filter(Boolean)
                .map((v) => (field.type === 'number' ? Number(v) : v))
            )
          }
        />
        {matches.length > 0 && (
          <div className="meta-suggestions">
            {matches.map((item) => (
              <button
                key={item}
                type="button"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => {
                  const previous = query && !suggestions.includes(lines.at(-1)!) ? lines.slice(0, -1) : lines;
                  onChange([...previous.filter(Boolean), item, '']);
                }}
              >
                {item}
              </button>
            ))}
          </div>
        )}
      </>
    );
  }
  if (field.type === 'boolean')
    return (
      <select
        id={id}
        required={field.required}
        value={value === undefined ? '' : String(value)}
        onChange={(e) => onChange(e.target.value === '' ? undefined : e.target.value === 'true')}
      >
        <option value="">—</option>
        <option value="true">{t('Ja', 'Yes')}</option>
        <option value="false">{t('Nein', 'No')}</option>
      </select>
    );
  return (
    <>
      <input
        list={suggestions.length ? list : undefined}
        id={id}
        required={field.required}
        type={
          field.type === 'number'
            ? 'number'
            : field.type === 'date'
              ? 'date'
              : field.type === 'datetime'
                ? 'datetime-local'
                : 'text'
        }
        step={field.type === 'number' ? 'any' : field.type === 'datetime' ? '1' : undefined}
        value={
          field.type === 'datetime' && value && Number.isFinite(Date.parse(String(value)))
            ? new Date(Date.parse(String(value)) - new Date(String(value)).getTimezoneOffset() * 60000)
                .toISOString()
                .slice(0, 19)
            : String(value ?? '')
        }
        onChange={(e) =>
          onChange(
            field.type === 'number' && e.target.value !== ''
              ? Number(e.target.value)
              : field.type === 'datetime' && e.target.value
                ? new Date(e.target.value).toISOString()
                : e.target.value
          )
        }
      />
      {suggestions.length > 0 && (
        <datalist id={list}>
          {suggestions.map((item) => (
            <option key={item} value={item} />
          ))}
        </datalist>
      )}
    </>
  );
};

const validateMetadata = function (fields: MetaField[], meta: Record<string, unknown>) {
  const result: Record<string, unknown> = { ...meta };
  for (const f of fields) {
    let value = meta[f.key];
    const blank =
      value === undefined || value === '' || (Array.isArray(value) && !value.some((v) => String(v).trim() !== ''));
    if (blank) {
      if (f.required) throw new Error('metadata');
      delete result[f.key];
      continue;
    }
    if (f.options) {
      const selected = f.multiple ? value : [value];
      if (
        !Array.isArray(selected) ||
        !selected.every((item) => typeof item === 'string' && f.options!.includes(item)) ||
        new Set(selected).size !== selected.length
      )
        throw new Error('metadata');
      result[f.key] = value;
      continue;
    }
    if (f.multiple) {
      if (!Array.isArray(value)) throw new Error('metadata');
      value = value
        .map((v) => String(v).trim())
        .filter(Boolean)
        .map((v) => (f.type === 'number' ? Number(v) : v));
    }
    const values = f.multiple ? (value as unknown[]) : [value];
    if (
      !values.every((v) =>
        f.type === 'number'
          ? typeof v === 'number' && Number.isFinite(v)
          : f.type === 'boolean'
            ? typeof v === 'boolean'
            : f.type === 'date' || f.type === 'datetime'
              ? typeof v === 'string' &&
                Number.isFinite(Date.parse(v)) &&
                (f.type !== 'date' || (/^\d{4}-\d{2}-\d{2}$/.test(v) && new Date(v).toISOString().startsWith(v)))
              : typeof v === 'string'
      )
    )
      throw new Error('metadata');
    result[f.key] =
      f.type === 'datetime'
        ? f.multiple
          ? (value as string[]).map((v) => new Date(v).toISOString())
          : new Date(value as string).toISOString()
        : value;
  }
  return result;
};

export { MetadataFields, MetaInput, validateMetadata };
