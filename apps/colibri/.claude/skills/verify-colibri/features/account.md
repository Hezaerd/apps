# Account and Réglages

`Réglages` (`/reglages`, the avatar at the top right of `Aujourd'hui`) shows the household's members under `La maison`, with `C'est toi` beside the signed-in member. Under `Cet appareil` it shows notifications and sync status, with `Se déconnecter` below. Signed out, every tab shows `Bienvenue` with a link to `Réglages`. There a member can sign in with a passkey, join the household with an invitation code, or recover a lost passkey with the recovery code.

## Sub-features

- `account-household` lists the three members, with `C'est toi` on yours.
- `account-sync` shows sync status: `Non connecté`, `Connexion…`, `À jour`, or `Envoi…`.
- `account-notifications` shows the `Notifications` row with `Activer` or `Désactiver`.
- `account-signout` signs out with `Se déconnecter`, which returns the tabs to `Bienvenue`.
- `account-signed-out` shows the `Bienvenue` gate and its link `Créer mon compte ou me connecter`.
- `account-passkey-login` signs in with `Se connecter avec ma clé d'accès`.
- `account-join` joins with `Rejoindre la maison`, using `Code d'invitation`, `Prénom` and `Ma couleur`, then shows the recovery code.
- `account-recover` recovers with `J'ai perdu ma clé d'accès` and `Code de secours`.

## How to get to it (user POV)

- On `Aujourd'hui`, tap the avatar link `Réglages`.
- Open `/reglages` directly.
- Signed out, tap `Créer mon compte ou me connecter` on any tab.

## Driving it with T3 preview

Preconditions:

- Baseline preconditions hold, signed in as `leo` for the first three steps.

- **Household.** Click `a[aria-label="Réglages"]`, then `preview_wait_for` `text: "La maison"`. The list shows `Laura`, `Jules` and `Léo`, with `C'est toi` on `Léo`.
- **Sync status.** The `Synchronisation` row reads `À jour` within a few seconds of load. Tick a chore on `Aujourd'hui` and come back. It is `À jour` again once `H rows` shows the completion.
- **Notifications.** The `Notifications` row shows its state hint, plus `Activer` while off. Don't click `Activer` in a run: it asks the browser for notification permission, which the preview cannot grant on its own. Record it as unverified unless you can grant permission.
- **Sign out.** Sign out as `jules`, never as `leo`: signing out deletes that member's session on the server, and `H doctor`, `H rows` and `H login leo` depend on Léo's. Pass the output of `H login jules` to `preview_evaluate`, reload `/reglages`, then click `button:text-is("Se déconnecter")`. The page shows the signed-out choices. Run `preview_evaluate` `fetch('/api/auth/me').then(r => r.json())`, which returns `{"userId": null}`. Opening `/` shows `Bienvenue`.
- **Signed-out gate.** On `/`, the link `Créer mon compte ou me connecter` leads to `/reglages`, which lists `Se connecter avec ma clé d'accès`, `Rejoindre la maison` and `J'ai perdu ma clé d'accès`.
- **Join panel.** Click `Rejoindre la maison`. The form shows `Code d'invitation`, `Prénom` and the `Ma couleur` swatches. Submitting with the run's `SETUP_CODE` (in `run.json`) is refused with `household_full` by `/api/auth/register/options`, before the browser asks for a passkey, because the seed fills all three places. The page shows `La maison a déjà ses trois membres.` A wrong code shows `Ce code n'est pas le bon.` instead.
- **Proof.** Snapshot `Réglages` signed in and the `Bienvenue` page signed out, and keep both with the `/api/auth/me` result under `evidence/account/`.

## Gotchas

- `H login` sets the session cookie directly. It proves the session works, not that the sign-in UI works. Never report `account-passkey-login`, `account-join` or `account-recover` as verified because of it.
- `account-passkey-login`, a successful `account-join`, and `account-recover` all call WebAuthn (`navigator.credentials`). In the preview on Windows, that opens a Windows Hello dialog on the user's desktop, which an agent cannot complete. Don't trigger it. Report these flows as unverified in the UI. `pnpm smoke` exercises the same server routes with a software passkey, but it is not UI proof.
- A successful join also needs a household with fewer than three members, and the seed always has three. That precondition is missing from the baseline, so report it as such.
- After `Se déconnecter`, that member's seeded cookie is dead for the rest of the run, and `H login <member>` returns `ok: false` for it. Start a new run if you need that member again.
- `document.cookie` cannot overwrite an HttpOnly `colibri_session` that a real sign-in set in the same profile, and cookies ignore the port. `H login` returns `ok: false` when that happens. Usually it means the tab is not in the `incognito` profile. Reopen it there.
- After `Se déconnecter`, the tab's IndexedDB still holds the member's data under `colibri-<userId>`. Signing back in as someone else uses a separate database.
