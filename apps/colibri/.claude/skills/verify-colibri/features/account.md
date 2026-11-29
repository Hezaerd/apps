# Account and Réglages

`Réglages` (`/reglages`, the avatar at the top right of `Aujourd'hui`) shows the household's members under its name (`La maison` in the seed), with `C'est toi` beside the signed-in member, then `Inviter quelqu'un`. The owner (Laura in the seed) also sees `Retirer` beside every other member and `Renommer la maison`; other members see `Gère la maison` beside the owner. Under `Cet appareil` it shows notifications and sync status, with `Se déconnecter` below. Signed out, every tab shows `Bienvenue` with a link to `Réglages`. There a person can sign in with a passkey, create a household, join one with an invitation code, or recover a lost passkey with the recovery code. An invitation link (`/rejoindre/<code>`) opens the join form with the code filled in.

## Sub-features

- `account-household` lists the members under the household's name, with `C'est toi` on yours.
- `account-invite` shows the invitation: QR code, code, expiry, `Partager le lien`, and for the owner `Annuler l'invitation`.
- `account-remove` lets the owner remove a member with `Retirer`.
- `account-rename` lets the owner rename the household.
- `account-invite-link` opens `/rejoindre/<code>` with the join form filled in, or a notice when already signed in.
- `account-sync` shows sync status: `Non connecté`, `Connexion…`, `À jour`, or `Envoi…`.
- `account-notifications` shows the `Notifications` row with `Activer` or `Désactiver`.
- `account-signout` signs out with `Se déconnecter`, which returns the tabs to `Bienvenue`.
- `account-signed-out` shows the `Bienvenue` gate and its link `Créer mon compte ou me connecter`.
- `account-passkey-login` signs in with `Se connecter avec ma clé d'accès`.
- `account-create` starts a household with `Créer une maison`, using `Nom de la maison`, `Prénom` and `Ma couleur`, then shows the recovery code.
- `account-join` joins with `Rejoindre une maison`, using `Code d'invitation`, `Prénom` and `Ma couleur`, then shows the recovery code.
- `account-recover` recovers with `J'ai perdu ma clé d'accès` and `Code de secours`.

## How to get to it (user POV)

- On `Aujourd'hui`, tap the avatar link `Réglages`.
- Open `/reglages` directly.
- Signed out, tap `Créer mon compte ou me connecter` on any tab.

## Driving it with T3 preview

Preconditions:

- Baseline preconditions hold, signed in as `leo` for the first three steps.

- **Household.** Click `a[aria-label="Réglages"]`, then `preview_wait_for` `text: "La maison"`. The list shows `Laura`, `Jules` and `Léo`, with `C'est toi` on `Léo` and `Gère la maison` on `Laura`.
- **Invite.** Click `button:text-is("Inviter quelqu'un")`. The panel shows an `img.qr` (alt `QR code de l'invitation`), the code in `output.recovery` (`XXXX-XXXX`) and `Valable jusqu'au <date>`. Every member sees the same code; the owner also sees `Annuler l'invitation`. Don't click `Partager le lien` in a run: it opens the system share sheet or writes the clipboard.
- **Remove (owner).** Sign in as `laura`. Clicking `Retirer` asks `confirm()`; accept it with `preview_dialog`. The member leaves the list, and `H rows members` shows their row with `"v": null`. Their turns pass to the others (`H rows chores vaisselle` shows the shorter `rotation`). Their seeded cookie is dead afterwards, so start a new run if you need them again.
- **Invitation link.** Open `/rejoindre/<code>`. Signed in, the page keeps `Réglages` and shows the notice `Ce lien sert à rejoindre une maison, et ce compte en a déjà une.` Signed out, the title is `Rejoindre` and the join form has the code filled in.
- **Sync status.** The `Synchronisation` row reads `À jour` within a few seconds of load. Tick a chore on `Aujourd'hui` and come back. It is `À jour` again once `H rows` shows the completion.
- **Notifications.** The `Notifications` row shows its state hint, plus `Activer` while off. Don't click `Activer` in a run: it asks the browser for notification permission, which the preview cannot grant on its own. Record it as unverified unless you can grant permission.
- **Sign out.** Sign out as `jules`, never as `leo`: signing out deletes that member's session on the server, and `H doctor`, `H rows` and `H login leo` depend on Léo's. Pass the output of `H login jules` to `preview_evaluate`, reload `/reglages`, then click `button:text-is("Se déconnecter")`. The page shows the signed-out choices. Run `preview_evaluate` `fetch('/api/auth/me').then(r => r.json())`, which returns `{"userId": null}`. Opening `/` shows `Bienvenue`.
- **Signed-out gate.** On `/`, the link `Créer mon compte ou me connecter` leads to `/reglages`, which lists `Se connecter avec ma clé d'accès`, `Créer une maison`, `Rejoindre une maison` and `J'ai perdu ma clé d'accès`.
- **Create and join panels.** `Créer une maison` shows `Nom de la maison`, `Prénom` and the `Ma couleur` swatches, submitted with `Créer la maison et ma clé`. `Rejoindre une maison` shows `Code d'invitation` instead of the household name. A wrong or revoked code is refused by `/api/auth/register/options` before the browser asks for a passkey, and the page shows `Ce code n'est pas le bon, ou il a expiré.` A right code goes on to the passkey prompt, which a run cannot complete (see Gotchas).
- **Proof.** Snapshot `Réglages` signed in and the `Bienvenue` page signed out, and keep both with the `/api/auth/me` result under `evidence/account/`.

## Gotchas

- `H login` sets the session cookie directly. It proves the session works, not that the sign-in UI works. Never report `account-passkey-login`, `account-join` or `account-recover` as verified because of it.
- `account-passkey-login`, a successful `account-create` or `account-join`, and `account-recover` all call WebAuthn (`navigator.credentials`). In the preview on Windows, that opens a Windows Hello dialog on the user's desktop, which an agent cannot complete. Don't trigger it. Report these flows as unverified in the UI. `bun run smoke` exercises the same server routes with a software passkey, but it is not UI proof.
- A household holds six members at most. The seed has three, so joining is not blocked by size.
- In the preview, a hidden T3 Code window produces no screenshot frames, and `preview_act` clicks can time out without landing. Show the window before driving; a DOM `click()` through `preview_evaluate` is weaker evidence than a tap, so say so if you fall back to it.
- After `Se déconnecter`, that member's seeded cookie is dead for the rest of the run, and `H login <member>` returns `ok: false` for it. Start a new run if you need that member again.
- `document.cookie` cannot overwrite an HttpOnly `colibri_session` that a real sign-in set in the same profile, and cookies ignore the port. `H login` returns `ok: false` when that happens. Usually it means the tab is not in the `incognito` profile. Reopen it there.
- After `Se déconnecter`, the tab's IndexedDB still holds the member's data under `colibri-<userId>`. Signing back in as someone else uses a separate database.
