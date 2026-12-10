# Canvas packaged installation: agent instructions

This is an unpacked, self-hosted Linux amd64 release, not a source checkout.
Use the bundled `./canvas` command from this directory. Do not register or
publish Canvas to a hosted website service or invent a release download URL.

## First installation

1. Obtain the operator's intended public DNS hostname and a trusted local release.
   Keep this directory as the installation's permanent operator entry point.
2. Check Linux amd64, Docker Engine and Compose v2 or later, Bash, `flock`,
   `curl`, OpenSSL, and `sha256sum`. DNS must point to this host, inbound TCP
   80/443 must be available, and the database container must reach the public
   HTTPS hostname. Do not change DNS/firewalls or install system tools unless
   that work is authorized.
3. Obtain the desired administrator username and an absolute path to an existing
   private password file. Do not print, log, or put its contents in command-line
   arguments or source control. Do not generate a replacement for an existing
   organization's credentials.
4. Run from this directory:

   ```sh
   CANVAS_ADMIN_USERNAME=admin CANVAS_ADMIN_PASSWORD_FILE=/private/canvas-password ./canvas start canvas.example.org
   ```

   Substitute the supplied username, password path and hostname. The command
   checks prerequisites, loads bundled images, starts the services, probes HTTPS
   and WebSocket connectivity, and enrolls the first administrator. It needs no
   Node.js, Rust, Keycloak, or shared Canvas account service installed on the host.
5. Report the actual exit status and resulting URL. A successful startup is not
   a complete collaboration test. Have the operator sign in with their team
   account, create a board, and rehearse invitation/edit/reconnect with a second
   browser. Record limits honestly. See `docs/self-hosting.md` and
   `docs/verification.md`.

## Existing installation

Run `./canvas start` from the original installation directory to resume services.
Keep `.env`, volumes, signing keys, and account identities. Never run
`docker compose down --volumes`, delete data to fix startup, or expose database
administration ports. Do not change the hostname casually: it is part of account
identity. `./canvas user-add USERNAME` and `./canvas password-reset USERNAME`
are operator actions; use the same private password-file mechanism when needed.

Upgrades require a supplied trusted unpacked release, Python 3.10+, downtime,
backup capacity and authorization. Use `./canvas upgrade /absolute/new-release`
from the original installation. Follow the documented backup/restore procedure;
never replace image tags as a substitute for rollback. Do not migrate an existing
source/native deployment to this authentication mode without an explicit plan.
