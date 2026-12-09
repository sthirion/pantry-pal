# Pantry Pal

Pantry Pal is a self-hosted shopping-list app for a household. It is an installable
web app with local offline changes and synchronization when connectivity returns.

## Offline use

Sign in and open your lists while connected at least once after installing or
updating the app. The app saves the verified session and shopping data on that
device so it can reopen offline; signing out clears that local session. Reopening
uses the saved session immediately while checking with the server in the
background. An unavailable connection does not block cached lists, even if the
browser still reports a network connection; a server rejection still blocks access.
Offline access is limited to the session expiry issued by the server, not a new
90-day period on each reopening. After expiry, the app asks you to go online to
renew the session. Household permission is rechecked when connectivity returns.

Online sessions last 90 days and are renewed during authenticated activity at
most once a day. Expired or revoked sessions require signing in again when online.

To test, open a list, enable airplane mode (with Wi-Fi also off), then close and
reopen the installed app. Cached lists should load, the wireless icon should show
offline, and a brief offline notice should appear. Tap the offline icon to show
the notice again. Changes made offline are queued for synchronization when the
connection returns, when the session is checked with the server again.
While the app is open, a browser offline event, failed API connection, or lost
realtime stream updates the icon and shows the notice without reopening the app.
The saved background remains visible offline, but changing the household's
background still requires a connection.

## Prerequisites

- Node.js 22 and npm; `.nvmrc` and `package.json` specify the supported version.
- A C++ build toolchain for native dependencies if your platform cannot use their
  bundled binaries. On Windows, this includes the Visual Studio C++ build tools.
- Chromium and WebKit for browser tests. Docker is optional and only needed for
  the [WireMock frontend stubs](src/pantry-pal.Frontend/wiremock/README.md).

From the repository root, install the locked dependencies and build all workspaces:

```powershell
npm ci
npm run build
```

If `npm ci` fails while rebuilding `better-sqlite3`, install the native build
prerequisites and retry. The currently pinned version also bundles prebuilt
binaries; the [operations runbook](docs/runbook.md) documents the deployment's
`npm ci --ignore-scripts` exception. Recheck that exception when dependencies
change; skipping scripts is not a general substitute for required build tools.
For the currently documented exception:

```powershell
npm ci --ignore-scripts
```

## Run locally

The app does not load an `.env` file automatically. Set environment variables in
the terminal that launches each process. The following PowerShell example uses
the default disposable development database and a real local API.

In the first terminal, from the repository root:

```powershell
$env:PUBLIC_ORIGIN = 'http://localhost:5173'
npm run start --workspace=@pantry-pal/api
```

In a second terminal, from the same directory:

```powershell
$env:API_PROXY_TARGET = 'http://127.0.0.1:3100'
npm run dev --workspace=@pantry-pal/frontend -- --host localhost --port 5173 --strictPort
```

Open <http://localhost:5173>. If either port is unavailable, choose free ports
and update `PUBLIC_ORIGIN`, `PORT`, and `API_PROXY_TARGET` consistently. The
public origin must match the browser's origin, including host and port.

There is no automatic development-user seed. After the build, create a disposable
household and user from another terminal. Replace the household ID with the ID
printed by the first command; the second prompts for a password without echoing it.
Do not pass passwords on the command line.

```powershell
npm run admin --workspace=@pantry-pal/api -- household:create --name "Test household"
npm run admin --workspace=@pantry-pal/api -- user:create --email test@example.invalid --name "Test user" --household "<household-id>"
```

Use the same `DB_PATH` for the API and admin commands if overriding the default.
The [WireMock guide](src/pantry-pal.Frontend/wiremock/README.md) describes an
optional frontend-only workflow that does not use a real API.

## Configuration

| Variable                                               | Purpose and default                                                                                                                 |
| ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------- |
| `PORT`                                                 | API port; `3100` by default.                                                                                                        |
| `HOST`                                                 | API bind address; defaults to `127.0.0.1`. Production requires that loopback address.                                               |
| `DB_PATH`                                              | SQLite database path; defaults to `src/pantry-pal/data/pantry.db`.                                                                  |
| `STATIC_DIR`                                           | Optional path to the built frontend to serve from the API; unset by default.                                                        |
| `PUBLIC_ORIGIN`                                        | Browser-visible HTTP(S) origin; defaults to `http://localhost:3100`. Set it to the frontend origin when using Vite.                 |
| `BETTER_AUTH_URL`                                      | Authentication origin; defaults to `PUBLIC_ORIGIN` and must match it.                                                               |
| `BETTER_AUTH_SECRET`                                   | Authentication secret. Production requires a secret of at least 32 characters; development has a built-in non-production fallback.  |
| `NODE_ENV`                                             | Set to `production` for production validation; leave unset for the local example.                                                   |
| `API_PROXY_TARGET`                                     | Vite's API proxy target; defaults to `http://localhost:8080` for WireMock.                                                          |
| `E2E_DB_PATH`, `E2E_CONTROL_PORT`, `E2E_CONTROL_TOKEN` | Optional browser-test server overrides; normally the test configuration creates these automatically. Use disposable test data only. |

Never put real secrets in source files or command arguments. Set production
configuration securely as described in the [operations runbook](docs/runbook.md);
`<production-secret>` is a placeholder, not a usable secret.

## Checks and tests

From the repository root:

```powershell
npm run build
npm run lint
npm run audit
```

`audit` uses the repository's production-dependency audit gate. For browser tests,
install Playwright's Chromium and WebKit browsers and build the app first:

```powershell
npx playwright install chromium webkit
```

Human operators can run each complete suite using `--scope all` and approving
the runner's prompt:

```powershell
node .github\scripts\test\test.mjs unit --scope all
node .github\scripts\test\test.mjs integration --scope all
node .github\scripts\test\test.mjs frontend --scope all
node .github\scripts\test\test.mjs e2e --scope all --repeat 3
```

For work in progress, `--scope created` runs only added or changed tests; on a
clean checkout it may select no tests.

The E2E server uses a disposable SQLite database and local ports. Do not run
multiple local E2E suites concurrently.
CI uploads `e2e-diagnostics` with the runner's progress log, JSON results when
available, and failure traces from `.github/memorybank/test-runs/e2e/`. The
progress log is retained even if the suite reaches its timeout.

## Development data and production

The default development database is `src/pantry-pal/data/pantry.db`; SQLite may
also create `pantry.db-wal` and `pantry.db-shm` alongside it. Local test data is
disposable. To reset only a disposable development database, stop the app and
remove those three development files, then create a new test household and user.
Never use that procedure on production data.

Do not commit database files, backups, `.env` files, or secrets. Production uses
persistent data and a separate deployment process; see the [operations runbook](docs/runbook.md)
for deployment, backups, rollback, restore, and administrator procedures. Local
development commands are not production deployment commands.

## Third-party licenses

The back icon uses [Font Awesome Free](https://fontawesome.com/) by Fonticons,
Inc., licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
The [Font Awesome Free license](src/pantry-pal.Frontend/public/licenses/font-awesome-free.txt)
is also included in the deployed app under `/licenses/`.

## License

[MIT](LICENSE)
