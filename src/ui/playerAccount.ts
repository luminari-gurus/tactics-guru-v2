import { isAllowedAuthRedirectOrigin, type AccountCallback } from '../accounts/links';
import { AccountError, type PlayerAccount, type PlayerProfile } from '../accounts/playerAccount';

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
};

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

export function mountPlayerAccount(container: HTMLElement, account?: PlayerAccount, callback?: AccountCallback, onProfile?: (profile?: PlayerProfile) => void) {
  const section = element('section');
  section.className = 'player-account';
  section.setAttribute('aria-label', 'Leaderboard account');
  section.append(element('h3', 'Leaderboard account'));
  container.append(section);
  if (!account) {
    section.append(element('p', 'Leaderboard sign-in is unavailable.'));
    return () => {};
  }

  const client = account;
  const canRequestLink = isAllowedAuthRedirectOrigin(location.origin);
  const status = element('p');
  status.setAttribute('role', 'status');
  status.tabIndex = -1;
  const controls = element('div');
  section.append(status, controls);
  let live = true;
  let busy = false;
  let profile: PlayerProfile | undefined;
  let emailSent = false;
  let needsNewLink = false;
  let expiryTimer: ReturnType<typeof setTimeout> | undefined;

  function expire() {
    client.expire();
  }

  const unsubscribe = client.onSessionEnded(() => {
    profile = undefined;
    onProfile?.();
    if (!busy && live) {
      status.textContent = messages.sessionEnded;
      render();
    }
  });

  function scheduleExpiry() {
    clearTimeout(expiryTimer);
    const expiresAt = client.expiresAt;
    if (expiresAt !== undefined) expiryTimer = setTimeout(expire, Math.min(2 ** 31 - 1, Math.max(0, expiresAt - Date.now())));
  }

  async function update(action: () => Promise<string>, working: string) {
    if (busy || !live) return;
    const focused = controls.contains(document.activeElement);
    busy = true;
    status.textContent = working;
    for (const control of controls.querySelectorAll<HTMLInputElement | HTMLButtonElement>('input, button')) {
      control.disabled = true;
    }
    try {
      const message = await action();
      if (live) status.textContent = message;
    } catch (error) {
      if (live) {
        const code = error instanceof AccountError ? error.code : undefined;
        needsNewLink ||= code === 'invalidLink' || code === 'missingLink';
        status.textContent = (code ? messages[code] : undefined) ?? 'Leaderboard sign-in is temporarily unavailable. Try again.';
      }
    }
    if (!live) return;
    if (client.expiresAt === undefined) profile = undefined;
    busy = false;
    render();
    scheduleExpiry();
    if (focused && (document.activeElement === document.body || controls.contains(document.activeElement))) status.focus();
  }

  async function refreshProfile() {
    profile = await client.profile();
    return profile.alias ? '' : 'Choose a public alias for your leaderboard profile.';
  }

  function render() {
    onProfile?.(profile);
    const previousEmail = controls.querySelector<HTMLInputElement>('input[type=email]')?.value ?? '';
    const previousAlias = controls.querySelector<HTMLInputElement>('input[name=alias]')?.value;
    controls.replaceChildren();
    if (client.expiresAt !== undefined) {
      if (profile) {
        if (profile.alias) controls.append(element('p', `Signed in as ${profile.alias}.`));
        controls.append(element('p', `Leaderboard player ID: ${profile.id}`));
        const form = element('form');
        const alias = element('input');
        alias.name = 'alias';
        alias.autocomplete = 'off';
        alias.required = true;
        alias.maxLength = 64;
        alias.value = previousAlias ?? profile.alias ?? '';
        form.append(field('Public alias', alias), button('Save alias', 'submit'));
        form.onsubmit = event => {
          event.preventDefault();
          void update(async () => {
            profile = await client.saveAlias(alias.value);
            alias.value = profile.alias ?? '';
            return `Public alias saved as ${profile.alias}.`;
          }, 'Saving public alias…');
        };
        controls.append(form);
        const deletion = button('Delete leaderboard profile');
        deletion.onclick = () => {
          if (controls.querySelector('[data-confirm-profile-deletion]')) return;
          const confirmation = element('section');
          confirmation.dataset.confirmProfileDeletion = '';
          confirmation.setAttribute('aria-label', 'Confirm leaderboard profile deletion');
          const confirm = button('Confirm profile deletion');
          confirm.onclick = () => { void update(async () => {
            await client.deleteProfile();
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
      } else {
        const retry = button('Retry account connection');
        retry.onclick = () => { void update(refreshProfile, 'Connecting to your account…'); };
        controls.append(retry);
      }
      const signOut = button('Sign out');
      signOut.onclick = () => {
        void update(async () => {
          profile = undefined;
          emailSent = false;
          const signOut = client.signOut();
          controls.replaceChildren();
          const confirmed = await signOut;
          if (!confirmed) return 'Signed out in this tab. The server could not confirm sign-out.';
          return canRequestLink ? 'Signed out. Enter an email address to sign in again.' : 'Signed out.';
        }, 'Signing out…');
      };
      controls.append(signOut);
      return;
    }

    if (!canRequestLink) {
      controls.append(element('p', 'Leaderboard sign-in is unavailable on this site.'));
      return;
    }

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
  window.addEventListener('pageshow', expire);
  window.addEventListener('focus', expire);
  if (account.expire()) {
    status.textContent = messages.sessionEnded;
    render();
  }
  if (callback && (callback.code || !account.canConnect)) {
    void update(async () => {
      profile = await account.finishLink(callback);
      return profile.alias ? '' : 'Choose a public alias for your leaderboard profile.';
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
    clearTimeout(expiryTimer);
    unsubscribe();
    window.removeEventListener('pageshow', expire);
    window.removeEventListener('focus', expire);
  };
}
