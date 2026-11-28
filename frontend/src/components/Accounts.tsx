import { useEffect, useState } from 'react';
import { PasswordInput } from './PasswordInput';
import { ApiError, clearSession, json } from '../lib/api';
import { loginHash, passwordAttributes, unlock } from '../lib/crypto';
import { inviteLink, passwordProblems, pwned, temporaryPassword } from '../lib/password';
import type { Bootstrap, Keys, User } from '../lib/types';
import { Dialog, ErrorMessage, Field, useLanguage, useTask, type T } from '../lib/ui';

const validatePassword = async function (password: string, t: T): Promise<string> {
  const problems = passwordProblems(password);
  if (problems.length) throw new Error('password-policy');
  const result = await pwned(password);
  if (result === 'unavailable') window.dispatchEvent(new Event('vault:password-check-unavailable'));
  if (result === 'breached') throw new Error('password-breached');
  return result === 'unavailable'
    ? t(
        'Die Passwort-Leak-Prüfung war nicht erreichbar. Das Passwort wurde trotzdem zugelassen.',
        'The breached-password check was unavailable. The password was allowed anyway.'
      )
    : '';
};

const PasswordChange = function ({
  user,
  keys,
  config,
  done,
  forced = false,
  initialCurrentPassword = ''
}: {
  user: User;
  keys: Keys;
  config: Bootstrap;
  done: () => Promise<void>;
  forced?: boolean;
  initialCurrentPassword?: string;
}) {
  const { t } = useLanguage(),
    task = useTask(),
    [currentPassword, setCurrentPassword] = useState(initialCurrentPassword),
    [password, setPassword] = useState(''),
    [repeat, setRepeat] = useState(''),
    [warning, setWarning] = useState('');
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void task.run(async () => {
          if (password !== repeat) throw new Error('password-match');
          const notice = await validatePassword(password, t);
          setWarning(notice);
          try {
            await json(
              '/api/user/change/password',
              {
                ...(await passwordAttributes(password, user.username, config.instanceSalt, keys)),
                oldLoginHash: await loginHash(currentPassword, user.username, config.instanceSalt)
              },
              'PATCH'
            );
          } catch (error) {
            if (error instanceof ApiError && error.status === 403) throw new Error('current-password');
            throw error;
          }
          setCurrentPassword('');
          setPassword('');
          setRepeat('');
          clearSession();
          await done();
        });
      }}
    >
      <h3>
        {forced
          ? t('Bitte lege jetzt dein eigenes Passwort fest.', 'Please choose your own password now.')
          : t('Passwort ändern', 'Change password')}
      </h3>
      <p className="muted">
        {t(
          'Mindestens 12 Zeichen; mindestens drei Kategorien: Großbuchstaben, Kleinbuchstaben, Zahlen, Sonderzeichen. Nach der Änderung werden alle deine Sitzungen beendet. Bitte anschließend neu anmelden.',
          'At least 12 characters; at least three categories: uppercase, lowercase, numbers, special characters. Changing your password ends all your sessions. Please sign in again afterwards.'
        )}
      </p>
      <Field label={t('Aktuelles Passwort', 'Current password')}>
        <PasswordInput
          allowReveal={!initialCurrentPassword}
          required
          maxLength={4096}
          autoComplete="current-password"
          value={currentPassword}
          onChange={(event) => setCurrentPassword(event.target.value)}
        />
      </Field>
      <Field label={t('Neues Passwort', 'New password')}>
        <PasswordInput
          required
          minLength={12}
          maxLength={4096}
          autoComplete="new-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
      </Field>
      <Field label={t('Passwort wiederholen', 'Repeat password')}>
        <PasswordInput
          required
          autoComplete="new-password"
          value={repeat}
          onChange={(e) => setRepeat(e.target.value)}
        />
      </Field>
      <ErrorMessage text={task.error} />
      {warning && (
        <p role="status" className="notice warning">
          {warning}
        </p>
      )}
      <button className="primary" disabled={task.pending}>
        {task.pending
          ? t('Prüfen und speichern …', 'Checking and saving …')
          : t('Passwort speichern', 'Save password')}
      </button>
    </form>
  );
};

const Account = function ({
  user,
  keys,
  config,
  close,
  updated,
  logout
}: {
  user: User;
  keys: Keys;
  config: Bootstrap;
  close: () => void;
  updated: () => Promise<void>;
  logout: () => void;
}) {
  const { t } = useLanguage(),
    task = useTask(),
    [name, setName] = useState(user.displayName),
    [username, setUsername] = useState(user.username),
    [password, setPassword] = useState(''),
    [deletePassword, setDeletePassword] = useState(''),
    [done, setDone] = useState(false);
  return (
    <Dialog title={t('Mein Konto', 'My account')} close={close}>
      <ErrorMessage text={task.error} />
      {done && <p role="status">{t('Gespeichert.', 'Saved.')}</p>}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void task.run(async () => {
            await json(`/api/user/change/displayname/${encodeURIComponent(name)}`, undefined, 'PATCH');
            await updated();
            setDone(true);
          });
        }}
      >
        <Field label={t('Anzeigename', 'Display name')}>
          <input value={name} required onChange={(e) => setName(e.target.value)} />
        </Field>
        <button disabled={task.pending}>{t('Anzeigename speichern', 'Save display name')}</button>
      </form>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const normalizedUsername = String(new FormData(e.currentTarget).get('username') ?? username).trim();
          setUsername(normalizedUsername);
          void task.run(async () => {
            await unlock(password, user);
            try {
              await json(
                `/api/user/change/username/${encodeURIComponent(normalizedUsername)}`,
                {
                  loginHash: await loginHash(password, normalizedUsername, config.instanceSalt),
                  oldLoginHash: await loginHash(password, user.username, config.instanceSalt)
                },
                'PATCH'
              );
            } catch (error) {
              if (error instanceof ApiError && error.status === 403) throw new Error('current-password');
              throw error;
            }
            setPassword('');
            clearSession();
          });
        }}
      >
        <Field label={t('Benutzername', 'Username')}>
          <input
            name="username"
            required
            minLength={3}
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            value={username}
            onBlur={(e) => setUsername(e.target.value.trim())}
            onChange={(e) => setUsername(e.target.value)}
          />
        </Field>
        <Field
          label={t(
            'Aktuelles Passwort zur Neuberechnung des Login-Hashes',
            'Current password to derive the new login hash'
          )}
        >
          <PasswordInput
            required
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </Field>
        <p className="muted">
          {t(
            'Nach der Änderung werden alle deine Sitzungen beendet. Bitte mit dem neuen Benutzernamen neu anmelden.',
            'Changing your username ends all your sessions. Please sign in again with the new username.'
          )}
        </p>
        <button disabled={task.pending}>{t('Benutzername speichern', 'Save username')}</button>
      </form>
      <PasswordChange
        user={user}
        keys={keys}
        config={config}
        done={async () => {
          close();
        }}
      />
      <hr />
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (
            !confirm(
              t(
                'Eigenes Konto löschen und alle eigenen Kommentare als gelöscht markieren?',
                'Delete your account and mark all your comments as deleted?'
              )
            )
          )
            return;
          void task.run(async () => {
            const oldLoginHash = await loginHash(deletePassword, user.username, config.instanceSalt);
            try {
              await json('/api/user/delete', { oldLoginHash }, 'DELETE');
            } catch (error) {
              if (error instanceof ApiError && error.status === 403) throw new Error('current-password');
              throw error;
            }
            setDeletePassword('');
            logout();
          });
        }}
      >
        <Field
          label={t('Aktuelles Passwort zum Löschen des Kontos', 'Current password to delete your account')}
        >
          <PasswordInput
            required
            maxLength={4096}
            autoComplete="current-password"
            value={deletePassword}
            onChange={(event) => setDeletePassword(event.target.value)}
          />
        </Field>
        <button type="submit" className="danger" disabled={task.pending}>
          {t('Konto löschen', 'Delete account')}
        </button>
      </form>
    </Dialog>
  );
};

const UserManagement = function ({
  current,
  keys,
  config,
  close,
  updated
}: {
  current: User;
  keys: Keys;
  config: Bootstrap;
  close: () => void;
  updated: () => Promise<void>;
}) {
  const { t } = useLanguage(),
    task = useTask();
  const [users, setUsers] = useState<User[]>([]),
    [selected, setSelected] = useState<User>(),
    [create, setCreate] = useState(false),
    [name, setName] = useState(''),
    [username, setUsername] = useState(''),
    [roles, setRoles] = useState({ admin: false, editor: false, moderator: false }),
    [link, setLink] = useState(''),
    [copiedLink, setCopiedLink] = useState(''),
    [warning, setWarning] = useState(''),
    [adminPassword, setAdminPassword] = useState('');

  const load = async () => {
    setUsers(await json<User[]>('/api/user/all'));
  };

  useEffect(() => {
    void task.run(load);
  }, []);

  const select = function (user?: User) {
    setSelected(user);
    setCreate(!user);
    setName(user?.displayName ?? '');
    setUsername(user?.username ?? '');
    setRoles({
      admin: user?.admin ?? false,
      editor: user?.editor ?? false,
      moderator: user?.moderator ?? false
    });
    setLink('');
    setCopiedLink('');
    setAdminPassword('');
  };

  const withAdminPassword = async function (action: (oldLoginHash: string) => Promise<void>) {
    if (!adminPassword) throw new Error('current-password');
    const oldLoginHash = await loginHash(adminPassword, current.username, config.instanceSalt);
    try {
      await action(oldLoginHash);
      setAdminPassword('');
    } catch (error) {
      if (error instanceof ApiError && error.status === 403) throw new Error('current-password');
      throw error;
    }
  };

  const issue = async function (
    user: User,
    type: 'invite' | 'reset',
    oldLoginHash: string,
    targetUsername = user.username
  ) {
    const password = temporaryPassword();
    setWarning(await validatePassword(password, t));
    const attrs = await passwordAttributes(password, targetUsername, config.instanceSalt, keys);
    if (type === 'invite') {
      await json('/api/user/add', { ...user, ...attrs, oldLoginHash });
    } else {
      if (targetUsername !== user.username)
        await json(
          `/api/user/change/username/${user.userId}/${encodeURIComponent(targetUsername)}`,
          { loginHash: attrs.loginHash, oldLoginHash },
          'PATCH'
        );
      await json(`/api/user/change/password/${user.userId}`, { ...attrs, oldLoginHash }, 'PATCH');
    }
    setLink(inviteLink({ type, username: targetUsername, password }));
  };

  return (
    <Dialog title={t('Benutzerverwaltung', 'User management')} close={close}>
      <ErrorMessage text={task.error} />
      <div className="user-layout">
        <nav className="user-list">
          <button className="primary" onClick={() => select()}>
            {t('Nutzer hinzufügen', 'Add user')}
          </button>
          {users.map((u) => (
            <button key={u.userId} onClick={() => select(u)}>
              {u.displayName}
              <small>@{u.username}</small>
            </button>
          ))}
        </nav>
        <div>
          {(selected || create) && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const normalizedUsername = String(new FormData(e.currentTarget).get('username') ?? username).trim();
                setUsername(normalizedUsername);
                void task.run(() =>
                  withAdminPassword(async (oldLoginHash) => {
                    if (selected?.userId === current.userId && normalizedUsername !== selected.username)
                      throw new Error('own-username');
                    if (create) {
                      const user: User = {
                        userId: crypto.randomUUID(),
                        username: normalizedUsername,
                        displayName: name,
                        ...roles,
                        userKey: '',
                        passwordKeySalt: ''
                      };
                      await issue(user, 'invite', oldLoginHash);
                      setCreate(false);
                    } else if (selected) {
                      await json(
                        `/api/user/change/displayname/${selected.userId}/${encodeURIComponent(name)}`,
                        { oldLoginHash },
                        'PATCH'
                      );
                      for (const role of ['admin', 'editor', 'moderator'] as const)
                        if (roles[role] !== selected[role])
                          await json(
                            `/api/user/change/${role}/${selected.userId}`,
                            { [role]: roles[role], oldLoginHash },
                            'PATCH'
                          );
                      if (normalizedUsername !== selected.username) {
                        await issue(selected, 'reset', oldLoginHash, normalizedUsername);
                      }
                    }
                    await updated();
                    if (selected?.userId !== current.userId || roles.admin) await load();
                    setSelected(undefined);
                  })
                );
              }}
            >
              <Field label={t('Anzeigename', 'Display name')}>
                <input required value={name} onChange={(e) => setName(e.target.value)} />
              </Field>
              <Field label={t('Benutzername', 'Username')}>
                <input
                  required
                  minLength={3}
                  name="username"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  value={username}
                  onBlur={(e) => setUsername(e.target.value.trim())}
                  onChange={(e) => setUsername(e.target.value)}
                />
              </Field>
              {!create && (
                <p className="muted">
                  {t(
                    'Das Ändern des Benutzernamens erzeugt auch ein temporäres Passwort und einen Reset-Link. Eigene Änderungen bitte unter „Mein Konto“.',
                    'Changing a username also creates a temporary password and reset link. Use “My account” for your own changes.'
                  )}
                </p>
              )}
              {(selected || create) && (
                <>
                  <Field label={t('Dein aktuelles Admin-Passwort', 'Your current admin password')}>
                    <PasswordInput
                      autoComplete="current-password"
                      maxLength={4096}
                      required
                      value={adminPassword}
                      onChange={(event) => setAdminPassword(event.target.value)}
                    />
                  </Field>
                  <small className="muted">
                    {t(
                      'Für alle schreibenden Admin-Aktionen erforderlich. Nach erfolgreicher Änderung wird das Feld geleert.',
                      'Required for all administrative changes. The field is cleared after a successful change.'
                    )}
                  </small>
                </>
              )}
              <div className="actions">
                {(['admin', 'editor', 'moderator'] as const).map((role) => (
                  <label key={role}>
                    <input
                      type="checkbox"
                      checked={roles[role]}
                      onChange={(e) => setRoles({ ...roles, [role]: e.target.checked })}
                    />
                    {role === 'admin'
                      ? t('Administrator', 'Administrator')
                      : role === 'editor'
                        ? t('Redakteur', 'Editor')
                        : t('Moderator', 'Moderator')}
                  </label>
                ))}
              </div>
              <button className="primary" disabled={task.pending}>
                {t('Speichern', 'Save')}
              </button>
              {selected && (
                <div className="actions">
                  <button
                    type="button"
                    disabled={task.pending || selected.userId === current.userId}
                    onClick={() =>
                      void task.run(() =>
                        withAdminPassword(async (oldLoginHash) => {
                          await issue(selected, 'reset', oldLoginHash);
                          await load();
                        })
                      )
                    }
                  >
                    {t('Passwort zurücksetzen & Link erzeugen', 'Reset password & create link')}
                  </button>
                  <button
                    className="danger"
                    type="button"
                    disabled={task.pending || selected.userId === current.userId}
                    onClick={() => {
                      if (
                        confirm(
                          t(
                            'Nutzer löschen und Kommentare als gelöscht markieren?',
                            'Delete user and mark their comments as deleted?'
                          )
                        )
                      )
                        void task.run(() =>
                          withAdminPassword(async (oldLoginHash) => {
                            await json(`/api/user/delete/${selected.userId}`, { oldLoginHash }, 'DELETE');
                            setSelected(undefined);
                            await load();
                          })
                        );
                    }}
                  >
                    {t('Nutzer löschen', 'Delete user')}
                  </button>
                </div>
              )}
            </form>
          )}
          {warning && <p className="notice warning">{warning}</p>}
          {link && (
            <section className="notice">
              <h3>{t('Einmalig angezeigter Zugangslink', 'Access link shown once')}</h3>
              <p>
                {t(
                  'Der Link enthält ein temporäres Passwort. Nur über einen vertraulichen Kanal weitergeben.',
                  'The link contains a temporary password. Share it through a confidential channel only.'
                )}
              </p>
              <textarea
                readOnly
                value={link}
                aria-label={t('Einladungs- oder Reset-Link', 'Invitation or reset link')}
              />
              <button
                type="button"
                disabled={task.pending}
                onClick={() => {
                  setCopiedLink('');
                  void task.run(async () => {
                    try {
                      await navigator.clipboard.writeText(link);
                    } catch {
                      throw new Error('clipboard');
                    }
                    setCopiedLink(link);
                  });
                }}
              >
                {t('Link kopieren', 'Copy link')}
              </button>
              {copiedLink === link && <p role="status">{t('Link wurde kopiert.', 'Link copied.')}</p>}
            </section>
          )}
        </div>
      </div>
    </Dialog>
  );
};

export { validatePassword, PasswordChange, Account, UserManagement };
