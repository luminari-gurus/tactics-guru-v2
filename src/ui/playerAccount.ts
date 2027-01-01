import { workshopReminder } from '../app/newDungeonEntry';
import { createDungeonStorage } from '../persistence/dungeonStorage';
import type { AccountCallback } from '../accounts/links';
import { AccountError, type PlayerAccount, type PlayerProfile } from '../accounts/playerAccount';
import { setNotice } from './notice';

const messages: Record<string, string> = {
  accountDeleted: 'This leaderboard profile has been deleted.',
  alreadySignedIn: 'An account is already signed in here. Sign out before using another email address.',
  aliasTaken: 'That public alias is already in use. Choose another.',
  invalidAlias: 'Use 3–24 letters, numbers, spaces, hyphens or underscores. Start and end with a letter or number.',
  invalidLink: 'This sign-in link has expired or can’t be used. Request a new link below.',
  linkStorage: 'Sign-in needs browser storage. Check your settings or try another browser.',
  missingLink: 'Open the newest link in the same browser where you requested it, or request a new one below.',
  rateLimit: 'Please wait before requesting another link.',
  reservedAlias: 'That public alias is reserved. Choose another.',
  sendFailed: 'The link couldn’t be sent. Check the address and try again.',
  sessionEnded: 'Your session has ended. Request a new link to sign in again.',
  sessionStorageUnavailable: 'Leaderboard account storage is temporarily unavailable. Retry the connection.',
};

const aliasFaults = new Set(['aliasTaken', 'invalidAlias', 'reservedAlias']);
const aliasFault = (error: unknown) => error instanceof AccountError && error.code !== undefined && aliasFaults.has(error.code);

function element<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  return node;
}

function field(label: string, input: HTMLInputElement) {
  const node = element('label', label);
  node.append(input);
  return node;
}

function button(label: string, type: 'button' | 'submit' = 'button') {
  const node = element('button', label);
  node.type = type;
  return node;
}

type AccountControls = Pick<PlayerAccount, 'canConnect' | 'sessionUnavailable' | 'recheckSession' |
  'onSessionChanged' | 'expiresAt' | 'sessionRevision' | 'inventoryNeedsRetry' | 'profile' |
  'saveAlias' | 'deleteProfile' | 'signOut' | 'sendLink' | 'finishLink'>;

export function mountPlayerAccount(container: HTMLElement, account?: AccountControls, callback?: AccountCallback, onProfile?: (profile?: PlayerProfile) => void, manage = false) {
  const section = element('section');
  section.className = 'player-account';
  section.setAttribute('aria-label', 'Leaderboard account');
  if (manage) section.append(element('h3', 'Leaderboard account'));
  container.append(section);
  if (!account) {
    section.append(element('p', 'Global leaderboards are unavailable for this player.'));
    return () => {};
  }

  const client = account;
  const status = element('p');
  status.setAttribute('role', 'status');
  status.tabIndex = -1;
  const controls = element('div');
  controls.className = 'player-account-controls';
  section.append(status, controls);
  let live = true;
  let busy = false;
  let profile: PlayerProfile | undefined;
  let emailSent = false;
  let needsNewLink = false;
  let sharedChange = false;
  let connectionFailed = false;
  let aliasRefused = false;
  const subscriptions = new AbortController();

  let reconnectPending = false;

  function recoverConnection() {
    if (!live || busy || (!connectionFailed && !client.sessionUnavailable)) return;
    if (client.sessionUnavailable) void update(async () => {
      await client.recheckSession();
      return client.canConnect ? refreshProfile() : '';
    }, 'Checking account storage…');
    else if (client.canConnect) showCurrentSession();
  }

  window.addEventListener('online', () => {
    if (busy) {
      reconnectPending = true;
      return;
    }
    recoverConnection();
  }, { signal: subscriptions.signal });

  function showCurrentSession() {
    if (client.sessionUnavailable) {
      connectionFailed = true;
      setNotice(status, messages.sessionStorageUnavailable, true);
      render();
    } else if (client.canConnect) void update(refreshProfile, 'Connecting to your account…');
    else {
      setNotice(status, messages.sessionEnded, true);
      render();
    }
  }

  const unsubscribe = client.onSessionChanged(source => {
    profile = undefined;
    connectionFailed = false;
    // A session notification is not a connectivity event. Retain the
    // pending recovery until the active operation has settled.
    emailSent = needsNewLink = false;
    controls.replaceChildren();
    onProfile?.();
    if (!busy) showCurrentSession();
    else if (source === 'shared') sharedChange = true;
  });

  async function update(action: () => Promise<string>, working: string) {
    if (busy || !live) return;
    const focused = controls.contains(document.activeElement);
    busy = true;
    connectionFailed = false;
    aliasRefused = false;
    setNotice(status, working);
    // A retry is not available while its replacement request is in flight.
    controls.querySelector('[data-account-retry]')?.remove();
    for (const control of controls.querySelectorAll<HTMLInputElement | HTMLButtonElement>('input, button')) {
      control.disabled = true;
    }
    try {
      const message = await action();
      if (live) setNotice(status, message);
    } catch (error) {
      if (live) {
        const code = error instanceof AccountError ? error.code : undefined;
        connectionFailed = client.canConnect && !profile || client.sessionUnavailable;
        needsNewLink ||= code === 'invalidLink' || code === 'missingLink';
        aliasRefused = aliasFault(error);
        setNotice(status, !navigator.onLine && connectionFailed
          ? 'You’re offline. Account connection will retry when you reconnect.'
          : (code ? messages[code] : undefined) ?? 'Leaderboard sign-in is temporarily unavailable. Try again.', true);
      }
    }
    if (!live) return;
    if (client.expiresAt === undefined) profile = undefined;
    busy = false;
    const reconnect = reconnectPending;
    reconnectPending = false;
    if (sharedChange) {
      sharedChange = false;
      profile = undefined;
      connectionFailed = false;
      showCurrentSession();
      // Restarting against the current authority already consumes the event,
      // unless storage is still unavailable and no request was started.
      if (reconnect && navigator.onLine && !busy && client.sessionUnavailable) recoverConnection();
      return;
    }
    render();
    if (reconnect && navigator.onLine && (connectionFailed || client.sessionUnavailable)) {
      recoverConnection();
      return;
    }
    if (focused && (document.activeElement === document.body || controls.contains(document.activeElement))) status.focus();
  }

  async function refreshProfile() {
    profile = await client.profile();
    return manage || profile.alias ? '' : 'Choose a public alias for your leaderboard profile.';
  }

  function aliasForm(revision: number, value: string, modal?: HTMLDialogElement, notice?: HTMLElement) {
    const form = element('form');
    const alias = element('input');
    alias.name = 'alias';
    alias.autocomplete = 'off';
    alias.required = true;
    alias.maxLength = 64;
    alias.value = value;
    if (!modal && aliasRefused) alias.setAttribute('aria-invalid', 'true');
    const save = button('Save alias', 'submit');
    form.append(field('Public alias', alias), save);
    form.onsubmit = event => {
      event.preventDefault();
      if (!modal || !notice) {
        void update(async () => {
          profile = await client.saveAlias(alias.value, revision);
          return '';
        }, 'Saving public alias…');
        return;
      }
      save.disabled = true;
      alias.readOnly = true;
      const cancel = modal.querySelector<HTMLButtonElement>('button[type=button]')!;
      cancel.disabled = true;
      modal.oncancel = event => event.preventDefault();
      setNotice(notice, 'Saving public alias…');
      alias.removeAttribute('aria-invalid');
      void client.saveAlias(alias.value, revision).then(next => {
        if (!live || revision !== client.sessionRevision) return;
        profile = next;
        modal.close();
        render();
        controls.querySelector('a')?.focus();
      }).catch(error => {
        if (!modal.isConnected) return;
        setNotice(notice, (error instanceof AccountError && messages[error.code]) || 'Could not save your alias. Try again.', true);
        if (aliasFault(error)) alias.setAttribute('aria-invalid', 'true');
        save.disabled = false;
        alias.readOnly = false;
        cancel.disabled = false;
        modal.oncancel = null;
      });
    };
    return form;
  }

  function render() {
    onProfile?.(profile);
    const previousEmail = controls.querySelector<HTMLInputElement>('input[type=email]')?.value ?? '';
    const previousAlias = controls.querySelector<HTMLInputElement>('input[name=alias]')?.value;
    controls.replaceChildren();
    if (client.sessionUnavailable) {
      connectionFailed = true;
      if (busy) return;
      const retry = button('Retry account connection');
      retry.dataset.accountRetry = '';
      retry.onclick = () => { void update(async () => {
        await client.recheckSession();
        return client.canConnect ? refreshProfile() : '';
      }, 'Checking account storage…'); };
      controls.append(retry);
      if (!busy) setNotice(status, messages.sessionStorageUnavailable, true);
      return;
    }
    if (client.canConnect) {
      const revision = client.sessionRevision;
      if (profile) {
        if (client.inventoryNeedsRetry) {
          const retry = button('Retry inventory sync');
          retry.onclick = () => void update(refreshProfile, 'Checking your saved inventory…');
          controls.append(element('p', 'Guest inventory was not transferred. Reconnect and retry. To repair a damaged save, sign out and open Materials in your saved dungeon.'), retry);
        }
        if (!manage) {
          if (profile.alias) {
            const change = element('a', 'Change alias');
            change.href = '#change-alias';
            controls.append(element('strong', profile.alias), document.createTextNode(' '), change);
            change.onclick = event => {
              event.preventDefault();
              const modal = element('dialog');
              modal.className = 'menu-dialog terrain';
              modal.setAttribute('aria-labelledby', 'change-alias-title');
              const title = element('h2', 'Change alias');
              title.id = 'change-alias-title';
              const notice = element('p');
              notice.setAttribute('role', 'status');
              const cancel = button('Cancel');
              cancel.onclick = () => modal.close();
              modal.append(title, aliasForm(revision, profile?.alias ?? '', modal, notice), notice, cancel);
              modal.onclose = () => {
                modal.remove();
                controls.querySelector('a')?.focus();
              };
              controls.append(modal);
              modal.showModal();
            };
          } else controls.append(aliasForm(revision, previousAlias ?? ''));
          return;
        }
        controls.append(element('p', `Leaderboard player ID: ${profile.id}`));
        const deletion = button('Delete leaderboard profile');
        deletion.className = 'tile-harm';
        deletion.onclick = () => {
          if (controls.querySelector('[data-confirm-profile-deletion]')) return;
          const confirmation = element('section');
          confirmation.dataset.confirmProfileDeletion = '';
          confirmation.setAttribute('aria-label', 'Confirm leaderboard profile deletion');
          const confirm = button('Confirm profile deletion');
          confirm.className = 'tile-harm';
          confirm.onclick = () => { void update(async () => {
            await client.deleteProfile(revision);
            emailSent = false;
            return 'Leaderboard profile deleted.';
          }, 'Deleting leaderboard profile…'); };
          const cancel = button('Cancel deletion');
          cancel.onclick = () => { confirmation.remove(); deletion.focus(); };
          confirmation.append(element('p', 'This removes your public alias and scores, closes unfinished ranked attempts, and removes access to your ranked history. Device records stay on this browser.'), confirm, cancel);
          controls.append(confirmation);
          confirm.focus();
        };
        controls.append(deletion);
      } else if (connectionFailed && !busy) {
        const retry = button('Retry account connection');
        retry.dataset.accountRetry = '';
        retry.onclick = () => { void update(refreshProfile, 'Connecting to your account…'); };
        controls.append(retry);
      }
      if (!manage) return;
      const signOut = button('Sign out');
      signOut.onclick = () => {
        void update(async () => {
          profile = undefined;
          emailSent = false;
          const signOut = client.signOut(revision);
          controls.replaceChildren();
          const confirmed = await signOut;
          return confirmed ? 'Signed out. Enter an email address to sign in again.'
            : 'Signed out in this browser. The server could not confirm sign-out.';
        }, 'Signing out…');
      };
      controls.append(signOut);
      return;
    }

    if (manage) return;
    const form = element('form');
    const email = element('input');
    email.type = 'email';
    email.name = 'email';
    email.autocomplete = 'email';
    email.maxLength = 254;
    email.required = true;
    email.value = previousEmail;
    let sendLabel = 'Send sign-in link';
    if (emailSent) sendLabel = 'Resend sign-in link';
    else if (needsNewLink) sendLabel = 'Send a new link';
    const send = button(sendLabel, 'submit');
    const reminder = workshopReminder(createDungeonStorage().inspect());
    if (reminder) form.append(element('p', reminder));
    form.append(field('Email address', email), send);
    form.onsubmit = event => {
      event.preventDefault();
      void update(async () => {
        await client.sendLink(email.value.trim());
        emailSent = true;
        needsNewLink = false;
        return 'Check your email. Open the newest link in this browser to finish signing in.';
      }, 'Requesting a sign-in link…');
    };
    controls.append(form);
  }

  render();
  if (callback && (callback.cookie || callback.code || !account.canConnect)) {
    void update(async () => {
      profile = await account.finishLink(callback);
      return manage || profile.alias ? '' : 'Choose a public alias for your leaderboard profile.';
    }, 'Verifying your sign-in link…');
  } else if (account.canConnect) {
    void update(async () => {
      const message = await refreshProfile();
      return callback
        ? ['This sign-in link can’t be used. You’re still signed in.', message].filter(Boolean).join(' ')
        : message;
    }, 'Connecting to your account…');
  }
  return () => {
    live = false;
    subscriptions.abort();
    unsubscribe();
  };
}
