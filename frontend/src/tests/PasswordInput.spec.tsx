import { expect, test, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { PasswordInput } from '../components/PasswordInput';
import { Field, LanguageProvider } from '../lib/ui';

test('starts masked, preserves input attributes and associates its eye button with the labeled input', () => {
  render(
    <Field label="Passwort">
      <PasswordInput
        defaultValue="Secret123!"
        required
        minLength={12}
        maxLength={4096}
        autoComplete="current-password"
        name="password"
      />
    </Field>
  );
  const input = screen.getByLabelText('Passwort');
  expect(input).toHaveAttribute('type', 'password');
  expect(input).toBeRequired();
  expect(input).toHaveAttribute('minlength', '12');
  expect(input).toHaveAttribute('maxlength', '4096');
  expect(input).toHaveAttribute('autocomplete', 'current-password');
  expect(input).toHaveAttribute('name', 'password');
  expect(input).toHaveAttribute('autocapitalize', 'none');
  expect(input).toHaveAttribute('spellcheck', 'false');
  expect(screen.getByRole('button', { name: 'Passwort anzeigen' })).toHaveAttribute(
    'aria-controls',
    input.id
  );
});

test('reveals and masks without changing the value or submitting the enclosing form, including keyboard use', async () => {
  const submit = vi.fn((event) => event.preventDefault());
  const actor = userEvent.setup();
  render(
    <form onSubmit={submit}>
      <Field label="Passwort">
        <PasswordInput defaultValue="Secret123!" />
      </Field>
    </form>
  );
  const input = screen.getByLabelText('Passwort');
  await actor.click(screen.getByRole('button', { name: 'Passwort anzeigen' }));
  expect(input).toHaveAttribute('type', 'text');
  expect(input).toHaveValue('Secret123!');
  const hide = screen.getByRole('button', { name: 'Passwort verbergen' });
  expect(hide).toHaveAttribute('aria-pressed', 'true');
  hide.focus();
  await actor.keyboard('{Enter}');
  expect(input).toHaveAttribute('type', 'password');
  expect(input).toHaveValue('Secret123!');
  expect(submit).not.toHaveBeenCalled();
});

test('each field has an independent visibility state and a distinct input ID', async () => {
  const actor = userEvent.setup();
  render(
    <>
      <Field label="Neues Passwort">
        <PasswordInput />
      </Field>
      <Field label="Wiederholen">
        <PasswordInput />
      </Field>
    </>
  );
  await actor.click(screen.getAllByRole('button', { name: 'Passwort anzeigen' })[0]);
  const first = screen.getByLabelText('Neues Passwort');
  const second = screen.getByLabelText('Wiederholen');
  expect(first).toHaveAttribute('type', 'text');
  expect(second).toHaveAttribute('type', 'password');
  expect(first.id).not.toBe(second.id);
});

test('uses English labels and tooltips for the selected language', async () => {
  localStorage.setItem('videovault.language', 'en');
  const actor = userEvent.setup();
  render(
    <LanguageProvider>
      <Field label="Password">
        <PasswordInput />
      </Field>
    </LanguageProvider>
  );
  const show = screen.getByRole('button', { name: 'Show password' });
  expect(show).toHaveAttribute('title', 'Show password');
  await actor.click(show);
  expect(screen.getByRole('button', { name: 'Hide password' })).toHaveAttribute('title', 'Hide password');
});

test('keeps an automatically provided temporary credential masked and offers no reveal button', () => {
  render(
    <Field label="Temporary password">
      <PasswordInput allowReveal={false} value="Temporary123!" readOnly />
    </Field>
  );
  expect(screen.getByLabelText('Temporary password')).toHaveAttribute('type', 'password');
  expect(screen.getByLabelText('Temporary password')).toHaveValue('Temporary123!');
  expect(screen.queryByRole('button')).not.toBeInTheDocument();
});

test('masks again when a field is cleared or revealing is disabled', async () => {
  const actor = userEvent.setup();
  const props = { 'aria-label': 'Password', onChange: vi.fn() };
  const { rerender } = render(<PasswordInput {...props} value="Secret123!" />);
  await actor.click(screen.getByRole('button', { name: 'Passwort anzeigen' }));
  rerender(<PasswordInput {...props} value="" />);
  expect(screen.getByLabelText('Password')).toHaveAttribute('type', 'password');
  rerender(<PasswordInput {...props} value="Another123!" />);
  await actor.click(screen.getByRole('button', { name: 'Passwort anzeigen' }));
  rerender(<PasswordInput {...props} value="Temporary123!" allowReveal={false} />);
  expect(screen.getByLabelText('Password')).toHaveAttribute('type', 'password');
  expect(screen.queryByRole('button')).not.toBeInTheDocument();
});

test('disables the eye button together with the input', () => {
  render(<PasswordInput aria-label="Password" disabled />);
  expect(screen.getByLabelText('Password')).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Passwort anzeigen' })).toBeDisabled();
});
