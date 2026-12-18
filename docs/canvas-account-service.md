# Canvas account service pilot

The Canvas-operated service provides accounts, saved backend addresses, AI credit balances, and inference. Canvas identities on each self-hosted backend continue to control board access. The account also holds a [key vault](#key-vault), encrypted in the browser, so the same identity can be used from another device. The account service saves the backend’s address and instance ID when a user chooses **Save connected backend**. It uses the ID to detect a different database at the saved address. Board contents stay with the user's backend. Backend keys leave the browser only inside the encrypted vault. The inference service receives the entered prompt and the instructions for generating a starter board.

## Key vault

A browser's access to a backend is a database identity token kept in that browser. **Save current instance** (or **Save key**) adds that token to the account's vault. Signing in elsewhere restores it, with the same boards and roles.

- **Derivation.** The browser runs PBKDF2-SHA256 (600,000 iterations, salted with the email address) on the password, then HKDF splits the result into a sign-in key and a wrapping key. The service receives the sign-in key and stores a scrypt hash of it. It does not receive the password or the wrapping key.
- **Encryption.** A random AES-256-GCM vault key is stored wrapped by the wrapping key, and encrypts the list of backend tokens.
- **Locking.** The decrypted vault is held in memory. After a reload, enter the password again to save, forget or restore keys.
- **Restoring.** Unlocking adds keys the browser does not have. If the browser already has a different identity for a backend, it is replaced only when the user selects **Use saved key**; the old token is kept under `canvas.token-backup:` in browser storage.
- **Changing the password** needs the current one. The browser re-wraps the same vault key under the new password, so the vault itself is not re-encrypted, and the service ends every other sign-in.
- **Recovery key.** **Create recovery key** generates 32 random bytes in the browser and shows them once as 43 characters. The browser derives a second sign-in key and wrapping key from it with HKDF. The service stores a scrypt hash of that sign-in key and a second wrapped copy of the vault key. With the email address and recovery key, **Forgot your password?** sets a new password and keeps the saved keys; it ends all other sign-ins. Creating a new recovery key replaces the old one. The recovery key is not stored in the browser, so Canvas cannot show it again.
- **Signing out** removes the tokens that the vault brought to that browser.
- **Older accounts** send the password once more at their next sign-in, and are then converted. An older account service cannot sign in a converted account, so restore `accounts.sqlite` from a backup if you roll the service back.

What this does not protect:

- A stolen account database can be attacked by guessing passwords. A weak password can be found.
- Whoever serves the frontend can change its code and capture passwords or tokens.
- Without a recovery key, a forgotten password loses the vault. Anyone who holds the recovery key and the email address can take over the account, so keep it somewhere private. Browsers that already hold the tokens keep working, and a backend's operator or board owners can grant a new identity access.
- A vault token grants that identity until the backend revokes its access.
- Only the database's own identities are stored. Sign-in tokens from an identity provider expire and are left out.

## Explore locally

Build Canvas using the native toolchain described in the [verification record](verification.md), then start the loopback pilot.

```sh
npm run build:all
npm run pilot
```

Open `http://127.0.0.1:3140`, choose **Canvas account → Create an account**, and create a test account with a throwaway password. In the account dialog, choose **Connect to an instance → I have a server address**. Connect to `http://127.0.0.1:3143` and enter a display name. Canvas returns you to the account dialog, where you can select **Save current instance**. If you want to start an independent backend, run `npm run pilot:backend` in a second terminal and connect to `http://127.0.0.1:3146` from the same frontend. Each command uses its own data directory under `work/`, which the command prints. Both addresses are specific to the machine running the pilot.

On either backend, open **Create board → Create with AI** and generate a preview. The demo returns a sample retrospective and gives each account ten demo credits. A successful preview consumes one credit. You can check the balance under **Canvas account**. The demo operates with no provider credentials and no monetary charges. To test a separate machine, use a public HTTPS backend or the [remote sharing pilot](remote-sharing.md).

If Windows blocks a locally built executable, keep Windows protections enabled and run the backend with Linux Docker Compose. `node scripts/pilot-frontend.mjs` starts just the browser frontend and local account service for that setup. Build the frontend first and set `CANVAS_FRONTEND_ORIGIN=http://127.0.0.1:3140` on the test backend gateway. The main frontend can then connect to the backend's loopback HTTP address.

## Run the account service

Use Node.js 24. Give the service a private persistent SQLite path via `CANVAS_CONTROL_DB`, then run `node scripts/control-plane.mjs serve`. It binds to `127.0.0.1:8096` by default. Use one service process per database. Serve the frontend and proxy `/control/v1/*` on the same HTTPS origin. The Canvas frontend can also run with backend identities alone.

For a restricted pilot, use `openssl rand -hex 24` to generate `CANVAS_CONTROL_SIGNUP_CODE`. Share the setup code privately with pilot participants. Set `CANVAS_CONTROL_REQUIRE_SIGNUP_CODE=1` to fail startup if the code is missing or invalid. The code gates new Canvas accounts. Returning users sign in with their password and board owners issue separate board invitations.

Set `CANVAS_CF_AI_ACCOUNT_ID` and `CANVAS_CF_AI_API_TOKEN` on the **account service process** to enable live inference. New accounts start with zero live credits. For a controlled pilot, the operator can grant credits from the server with `node scripts/control-plane.mjs grant EMAIL CREDITS` using the same `CANVAS_CONTROL_DB` path. Use the same production credentials for testing only when you intend to incur any applicable Workers AI usage. [Workers AI REST setup](https://developers.cloudflare.com/workers-ai/get-started/rest-api/)

The service stores successful generation counts and any reported input and output token usage. It refunds failed previews and keeps successful previews for ten minutes to handle duplicate request IDs. Each successful preview consumes one credit even if the user closes the dialog before saving a board. Account and ledger state belong on a backed-up private volume.

The private VPS rehearsal serves the frontend and routes the account API on the same origin. The optional tunnel provisioner can run on the same host as a separate process. The pilot has password sign-in and an operator credit grant. Public enrollment still needs email verification or an identity provider, account recovery, and payment collection with an explicit price and credit policy.
