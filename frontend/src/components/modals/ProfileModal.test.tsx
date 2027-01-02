import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { emptyProfile } from '../../constants';
import { ProfileModal } from './ProfileModal';

describe('ProfileModal shortcuts', () => {
  it('does not save the obscured profile while the discard confirmation is open', () => {
    const onSave = vi.fn();
    render(
      <ProfileModal
        profile={emptyProfile()}
        profiles={[]}
        language="en"
        onClose={vi.fn()}
        onSave={onSave}
        onPickKey={async () => ''}
        onDelete={vi.fn()}
        onDuplicate={vi.fn()}
      />,
    );

    fireEvent.change(screen.getByLabelText('Host'), { target: { value: 'example.test' } });
    const closeButton = document.querySelector<HTMLButtonElement>('.profile-modal-header button');
    expect(closeButton).not.toBeNull();
    fireEvent.click(closeButton!);
    expect(screen.getByText('Discard your unsaved edits?')).toBeInTheDocument();

    const blockedSave = new KeyboardEvent('keydown', {
      key: 's',
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    window.dispatchEvent(blockedSave);

    expect(blockedSave.defaultPrevented).toBe(true);
    expect(onSave).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.keyDown(window, { key: 's', ctrlKey: true });

    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave.mock.calls[0][0]).toMatchObject({ host: 'example.test' });
  });

  // Description has to stay a multiline control. An <input> silently strips CR/LF
  // from its value, so swapping one in to compact the form would quietly discard
  // the line breaks of any existing profile the moment it was reopened and saved.
  it('keeps line breaks in the description field', () => {
    const onSave = vi.fn();
    // Mutate rather than spread: Profile is a class and spreading drops its
    // convertValues method.
    const profile = emptyProfile();
    profile.description = 'first line\nsecond line';
    render(
      <ProfileModal
        profile={profile}
        profiles={[]}
        language="en"
        onClose={vi.fn()}
        onSave={onSave}
        onPickKey={async () => ''}
        onDelete={vi.fn()}
        onDuplicate={vi.fn()}
      />,
    );

    fireEvent.change(screen.getByLabelText('Host'), { target: { value: 'example.test' } });
    fireEvent.click(screen.getByRole('tab', { name: 'Advanced' }));
    const description = screen.getByLabelText('Description');
    expect(description.tagName).toBe('TEXTAREA');
    expect((description as HTMLTextAreaElement).value).toBe('first line\nsecond line');

    fireEvent.keyDown(window, { key: 's', ctrlKey: true });

    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave.mock.calls[0][0]).toMatchObject({ description: 'first line\nsecond line' });
  });

  // The full editor is the only place a saved profile's jump can be viewed,
  // changed, or cleared — a compact-layout pass once deleted the selector,
  // leaving the jump settable only at creation time. The option list must also
  // exclude self-reference and profiles that jump themselves (chains cycle).
  it('edits the proxy jump without offering self-reference or chains', () => {
    const onSave = vi.fn();
    const editing = emptyProfile();
    editing.id = 'p-self';
    editing.name = 'Self';
    editing.host = 'self.test';
    const plain = emptyProfile();
    plain.id = 'p-plain';
    plain.name = 'Plain';
    plain.host = 'plain.test';
    const jumper = emptyProfile();
    jumper.id = 'p-jump';
    jumper.name = 'Jumper';
    jumper.host = 'jump.test';
    jumper.proxyJumpId = 'p-plain';

    render(
      <ProfileModal
        profile={editing}
        profiles={[editing, plain, jumper]}
        language="en"
        onClose={vi.fn()}
        onSave={onSave}
        onPickKey={async () => ''}
        onDelete={vi.fn()}
        onDuplicate={vi.fn()}
      />,
    );

    const select = screen.getByLabelText('Proxy Jump') as HTMLSelectElement;
    expect(Array.from(select.options).map((option) => option.value)).toEqual(['', 'p-plain']);

    fireEvent.change(select, { target: { value: 'p-plain' } });
    fireEvent.keyDown(window, { key: 's', ctrlKey: true });

    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave.mock.calls[0][0]).toMatchObject({ proxyJumpId: 'p-plain' });
  });

  it('does not let a profile already used as a jump host start a second hop', () => {
    const jump = emptyProfile();
    jump.id = 'p-jump';
    jump.name = 'Jump';
    jump.host = 'jump.test';
    const target = emptyProfile();
    target.id = 'p-target';
    target.name = 'Target';
    target.host = 'target.test';
    target.proxyJumpId = jump.id;
    const edge = emptyProfile();
    edge.id = 'p-edge';
    edge.name = 'Edge';
    edge.host = 'edge.test';

    render(
      <ProfileModal
        profile={jump}
        profiles={[jump, target, edge]}
        language="en"
        onClose={vi.fn()}
        onSave={vi.fn()}
        onPickKey={async () => ''}
        onDelete={vi.fn()}
        onDuplicate={vi.fn()}
      />,
    );

    const select = screen.getByLabelText('Proxy Jump') as HTMLSelectElement;
    expect(select).toBeDisabled();
    expect(select).toHaveAttribute('title', expect.stringContaining('one jump hop'));
  });

  it('reports only real edits as dirty and clears the state on unmount', () => {
    const onDirtyChange = vi.fn();
    const view = render(
      <ProfileModal
        profile={emptyProfile()}
        profiles={[]}
        language="en"
        onClose={vi.fn()}
        onSave={vi.fn()}
        onPickKey={async () => ''}
        onDelete={vi.fn()}
        onDuplicate={vi.fn()}
        onDirtyChange={onDirtyChange}
      />,
    );

    expect(onDirtyChange).toHaveBeenLastCalledWith(false);
    fireEvent.change(screen.getByLabelText('Host'), { target: { value: 'edited.test' } });
    expect(onDirtyChange).toHaveBeenLastCalledWith(true);
    view.unmount();
    expect(onDirtyChange).toHaveBeenLastCalledWith(false);
  });
});

describe('ProfileModal full CLI trust', () => {
  function renderProfile(mode?: string) {
    const profile = emptyProfile();
    profile.host = 'example.test';
    profile.cliEnabled = true;
    profile.cliAlias = 'prod';
    profile.cliTrustMode = mode;
    if (mode) profile.cliTrustUntil = new Date(Date.now() + 30 * 60 * 1000).toISOString();
    const onSave = vi.fn();
    render(<ProfileModal profile={profile} profiles={[]} language="zh-CN" onClose={vi.fn()} onSave={onSave} onPickKey={async () => ''} onDelete={vi.fn()} onDuplicate={vi.fn()} />);
    fireEvent.click(screen.getByRole('tab', { name: '高级选项' }));
    return { onSave, select: screen.getByLabelText('外部 AI 限时信任') };
  }

  it('offers the five approval choices and saves a one-hour full trust deadline', () => {
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now);
    const { onSave, select } = renderProfile();
    expect(Array.from((select as HTMLSelectElement).options, option => option.value)).toEqual(['off', '1', '12', 'full-1', 'full-session']);
    fireEvent.change(select, { target: { value: 'full-1' } });
    expect(select).toHaveDisplayValue(/完全信任生效至/);
    fireEvent.keyDown(window, { key: 's', ctrlKey: true });
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave.mock.calls[0][0].cliTrustMode).toBe('full');
    expect(Date.parse(onSave.mock.calls[0][0].cliTrustUntil)).toBe(now + 60 * 60 * 1000);
  });

  it('replaces a deadline with a session-only choice', () => {
    const { onSave, select } = renderProfile('full');
    fireEvent.change(select, { target: { value: 'full-session' } });
    fireEvent.keyDown(window, { key: 's', ctrlKey: true });
    expect(onSave.mock.calls[0][0]).toMatchObject({ cliTrustMode: 'full-session', cliTrustUntil: undefined });
  });

  it.each(['off', '12'])('clears full-trust mode when selecting %s', (duration) => {
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now);
    const { onSave, select } = renderProfile('full');
    fireEvent.change(select, { target: { value: duration } });
    fireEvent.keyDown(window, { key: 's', ctrlKey: true });
    expect(onSave.mock.calls[0][0].cliTrustMode).toBeUndefined();
    if (duration === 'off') expect(onSave.mock.calls[0][0].cliTrustUntil).toBeUndefined();
    else expect(Date.parse(onSave.mock.calls[0][0].cliTrustUntil)).toBe(now + 12 * 60 * 60 * 1000);
  });

  it('clears both the mode and deadline when disabling CLI access', () => {
    const { onSave } = renderProfile('full');
    fireEvent.click(screen.getByLabelText('允许外部 AI 访问'));
    fireEvent.keyDown(window, { key: 's', ctrlKey: true });
    expect(onSave.mock.calls[0][0]).toMatchObject({ cliEnabled: false, cliTrustMode: undefined, cliTrustUntil: undefined });
  });
});

describe('ProfileModal connection test', () => {
  function setup(onTest: NonNullable<Parameters<typeof ProfileModal>[0]['onTestConnection']>) {
    const onSave = vi.fn();
    render(<ProfileModal profile={emptyProfile()} profiles={[]} language="en" onClose={vi.fn()}
      onSave={onSave} onTestConnection={onTest} onPickKey={async () => ''} onDelete={vi.fn()} onDuplicate={vi.fn()} />);
    return { onSave, test: screen.getByRole('button', { name: 'Test connection' }), host: screen.getByLabelText('Host') };
  }

  it('reveals all missing fields, focuses the first one and preserves edits on other tabs', () => {
    const { onSave } = setup(vi.fn());
    fireEvent.change(screen.getByLabelText('Username'), { target: { value: ' ' } });
    fireEvent.change(screen.getByLabelText('Port'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('tab', { name: 'Advanced' }));
    fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'keep this' } });
    fireEvent.click(screen.getByRole('checkbox', { name: /external AI/i }));
    fireEvent.keyDown(window, { key: 's', ctrlKey: true });
    expect(screen.getByLabelText('Host')).toHaveFocus();
    expect(screen.getByLabelText('Host')).toHaveAccessibleDescription('Host is required');
    expect(screen.getByLabelText('Port')).toHaveValue('');
    expect(screen.getByLabelText('Port')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByLabelText('Username')).toHaveAttribute('aria-invalid', 'true');
    fireEvent.change(screen.getByLabelText('Host'), { target: { value: 'host.test' } });
    expect(screen.getByLabelText('Host')).not.toHaveAttribute('aria-invalid');
    fireEvent.change(screen.getByLabelText('Username'), { target: { value: ' user ' } });
    fireEvent.change(screen.getByLabelText('Port'), { target: { value: '2222' } });
    fireEvent.keyDown(window, { key: 's', ctrlKey: true });
    expect(screen.getByRole('tab', { name: 'Advanced' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByLabelText('Description')).toHaveValue('keep this');
    expect(document.activeElement).toHaveAttribute('aria-invalid', 'true');
    expect(onSave).not.toHaveBeenCalled();
    fireEvent.change(document.activeElement!, { target: { value: 'worker' } });
    fireEvent.keyDown(window, { key: 's', ctrlKey: true });
    expect(onSave.mock.calls[0][0]).toMatchObject({ host: 'host.test', port: 2222, username: 'user', description: 'keep this' });
  });

  it('prevents duplicate copies and saves until the first copy completes', async () => {
    const profile = emptyProfile();
    profile.id = 'saved';
    profile.host = 'saved.test';
    const onSave = vi.fn();
    let finish!: () => void;
    const onDuplicate = vi.fn(() => new Promise<void>(resolve => { finish = resolve; }));
    render(<ProfileModal profile={profile} profiles={[profile]} language="en" onClose={vi.fn()}
      onSave={onSave} onPickKey={async () => ''} onDelete={vi.fn()} onDuplicate={onDuplicate} />);
    const duplicate = screen.getByRole('button', { name: 'Duplicate' });
    fireEvent.click(duplicate);
    fireEvent.click(duplicate);
    fireEvent.keyDown(window, { key: 's', ctrlKey: true });
    expect(duplicate).toBeDisabled();
    expect(onDuplicate).toHaveBeenCalledExactlyOnceWith('saved');
    expect(onSave).not.toHaveBeenCalled();
    await act(async () => finish());
    expect(duplicate).toBeEnabled();
  });

  it('validates the draft, reports failures and retries without saving', async () => {
    const onTest = vi.fn().mockRejectedValueOnce(new Error('authentication refused')).mockResolvedValueOnce(undefined);
    const { onSave, test, host } = setup(onTest);
    fireEvent.click(test);
    expect(host).toHaveFocus();
    expect(host).toHaveAccessibleDescription('Host is required');
    expect(screen.getAllByText('Host is required')).toHaveLength(1);
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
    expect(onTest).not.toHaveBeenCalled();
    fireEvent.change(host, { target: { value: 'example.test' } });
    fireEvent.click(test);
    await screen.findByText('Connection failed: authentication refused');
    fireEvent.click(test);
    await screen.findByText('SSH authentication succeeded');
    expect(onTest.mock.calls[1][0]).toMatchObject({ host: 'example.test', username: 'root', port: 22 });
    fireEvent.change(screen.getByLabelText('Name', { exact: true }), { target: { value: 'My server' } });
    expect(screen.getByRole('status')).toHaveTextContent('SSH authentication succeeded');
    fireEvent.change(screen.getByLabelText('Port'), { target: { value: '2222' } });
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
    expect(onSave).not.toHaveBeenCalled();
  });

  it('cancels an outdated handshake and ignores its late result', async () => {
    let finish!: () => void;
    const onTest = vi.fn((_profile: ReturnType<typeof emptyProfile>, _signal: AbortSignal) =>
      new Promise<void>(resolve => { finish = resolve; }));
    const { test, host } = setup(onTest);
    fireEvent.change(host, { target: { value: 'first.test' } });
    fireEvent.click(test);
    fireEvent.click(test);
    expect(onTest).toHaveBeenCalledTimes(1);
    expect(test).toBeDisabled();
    expect(screen.getByRole('status')).toHaveTextContent('Testing SSH connection');
    fireEvent.change(host, { target: { value: 'second.test' } });
    expect(onTest.mock.calls[0][1].aborted).toBe(true);
    await act(async () => { finish(); });
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
    expect(test).toBeEnabled();
    fireEvent.click(test);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onTest.mock.calls[1][1].aborted).toBe(true);
    await act(async () => { finish(); });
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
  });
});

describe('ProfileModal standalone window chrome', () => {
  it('omits the duplicate inner close button when rendered in a native sub-window', () => {
    render(
      <ProfileModal
        profile={emptyProfile()}
        profiles={[]}
        language="en"
        standalone
        onClose={vi.fn()}
        onSave={vi.fn()}
        onPickKey={async () => ''}
        onDelete={vi.fn()}
        onDuplicate={vi.fn()}
      />,
    );

    expect(document.querySelector('.profile-modal-header button')).toBeNull();
    expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument();
  });
});
