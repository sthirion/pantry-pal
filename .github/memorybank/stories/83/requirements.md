# Requirements: 83 — Barcode scanner component

Tracker story: [#83](<https://github.com/sthirion/pantry-pal/issues/83>) | Epic: #68 | Depends on: #82 (merged) | Callers: #84, #85

## Scope Verdict

**Full-stack (frontend-led, with two small server changes).** The scanner is a client-only component, but the server
must change for the WebAssembly decoder to run under the existing headers:

1. `src/pantry-pal/src/app.ts` sets `contentSecurityPolicy: { defaultSrc: ["'self'"], imgSrc: ["'self'", 'blob:'] }`.
   With no `script-src`, `default-src 'self'` applies to scripts, and Chromium blocks WebAssembly compilation unless
   `script-src` contains `'wasm-unsafe-eval'` (or `'unsafe-eval'`, which is not acceptable). A `scriptSrc` directive
   is needed.
2. `src/pantry-pal/src/static.ts` has no `.wasm` entry in `MIME`, so a `.wasm` file is served as
   `application/octet-stream` together with `X-Content-Type-Options: nosniff`. `WebAssembly.instantiateStreaming`
   rejects any type other than `application/wasm`.

No Nginx, reverse-proxy or deploy configuration exists in the repository (only `.github/workflows/ci.yml`); Hono sets
every header. The service worker (`public/sw.js`) needs **no change** (see A-6).

## Comparison With the Story's Current AC

| Story AC (context.md)                          | Refined                         | Change                                                                                       |
| ---------------------------------------------- | ------------------------------- | -------------------------------------------------------------------------------------------- |
| 1. Supported barcode reported once, announced  | AC-1, AC-2, AC-3                | Defines "supported", "once" (single vs continuous), normalized value, format, live region     |
| 2. Closed or unmounted stops the stream        | AC-4                            | Adds Escape, single-mode result, and the unmount-while-starting race                          |
| 3. Denied or no camera: message, photo, manual | AC-5, AC-6                      | Splits the four story messages into testable error states; photo decode and unreadable photo  |
| 4. Invalid typed number: inline error          | AC-7                            | Defines validation (trim, digits, check digit), empty input, keyboard-only                    |
| 5. Offline after used before                   | AC-8                            | Defines "used before"; adds the never-used-offline negative case                              |
| 6. Decoder not in initial bundle               | AC-9                            | Defines how it is verified; self-hosted WASM; CSP and MIME (server)                           |
| 7. Unit, E2E fake camera, axe                  | AC-10, AC-11, Test Matrix       | Splits accessibility; defines per-browser E2E coverage (WebKit has no fake video file)        |
| (none)                                         | AC-12                           | Where the scanner is reachable in this story (Scanner settings screen)                        |

**Tracker verdict: Needed.** The refined AC add server header changes (scope becomes full-stack), a caller contract,
continuous-mode semantics, a caller-owned live region for single-mode announcements, a reported `format`, the entry point on the Scanner settings screen and a per-browser E2E
split that the story text does not state.

## Assumptions

Each assumption names the open category from `plan.md` it resolves. Items marked **(unverified)** could not be checked
in the repository because `barcode-detector` is not installed yet; `@code-frontend` must confirm them against the
package README (Context7) when it adds the dependency.

- **A-1 (caller contract)**: The scanner is a component `BarcodeScanner` in `src/pantry-pal.Frontend/src/components/`
  (with a hook for camera and decoding, e.g. `useBarcodeScanner`). The caller mounts it to open it and unmounts it to
  close it, as `NameDeleteDialog` does. Props: `mode: 'single' | 'continuous'`, `onResult(result)`, `onClose()`.
  `result` is `{ value: string; format: 'ean_13' | 'ean_8' | 'upc_a' | 'upc_e' | null; source: 'camera' | 'photo' | 'manual' }`.
  The scanner knows nothing about lists, items or the barcode registry.
- **A-2 (entry point in this story)**: The coming-soon placeholder at `/settings/scanner` (`App.tsx` line 44, menu link in
  `AppShell.tsx`) becomes a Scanner settings screen with a "Test the scanner" button that opens the scanner in single
  mode and shows the last reported value and source as text. This is how E2E reaches it. #84 and #85 add the real callers.
  `App.settings.test.tsx` must drop `/settings/scanner` from the coming-soon `it.each` table; the "goes to the lists when
  the screen was opened directly" test keeps working because the screen keeps `PageTitleBar`.
- **A-3 (supported formats)**: EAN-13, EAN-8, UPC-A and UPC-E only. The decoder is configured with exactly the
  BarcodeDetector format names `ean_13`, `ean_8`, `upc_a`, `upc_e`; QR and every other symbology are not decoded. Every
  decoded or typed value goes through `normalizeBarcode` from `@pantry-pal/shared`; a value it rejects is never reported.
- **A-4 (UPC-E, #82 OQ-2)**: `value` is the `normalizeBarcode` output: UPC-A becomes 13 digits with a leading `0`, EAN-8
  and UPC-E stay 8 digits as given (not expanded), matching the #82 registry. `format` is reported so a later decision to
  expand UPC-E needs no scanner change. `format` is what the decoder said and is informational only: a UPC-A code may be
  reported as `ean_13` by one decoder and `upc_a` by another, with the same `value`. Callers must key on `value`. Typed
  numbers have `format: null`.
- **A-5 (continuous mode)**: In `continuous` mode the camera stays on after a report. A camera detection is reported only
  if its normalized `value` has not been reported during the current open session; repeats are ignored silently (no
  callback, no announcement), because a code in view is detected many times per second. The set of reported values
  resets when the scanner is unmounted. Photo and manual entries are deliberate actions and are always reported, even
  if the value was reported before. Scanning the same product twice on purpose is a #84/#85 concern (see Discovered
  Requirements).
- **A-6 (offline, "used before")**: `sw.js` serves every same-origin, non-`/api/` GET from `pantry-pal-shell-v1` and
  refreshes it in the background (stale-while-revalidate). The lazy decoder chunk and the self-hosted `.wasm` file are
  such requests, so they are cached the first time they are fetched **while the service worker controls the page**.
  "Used before" therefore means: on this device, since the current app version was deployed, the scanner was opened
  and its decoder loaded at least once while online with the service worker active. A fresh deploy changes the hashed
  file names, so the decoder must be loaded once more online. No `sw.js` change is needed; it does not know hashed names
  at install time, so precaching is out of scope. With the native `BarcodeDetector`, nothing is downloaded and offline
  scanning always works.
- **A-7 (decoder selection)**: The native `BarcodeDetector` is used when it exists and
  `BarcodeDetector.getSupportedFormats()` includes all four formats; otherwise the `barcode-detector` **ponyfill**
  export (not the polyfill, which patches `globalThis`) is loaded with a dynamic `import()`. Desktop Chromium on
  Windows and Linux and WebKit have no native `BarcodeDetector` **(unverified for the exact Playwright builds)**, so
  E2E is expected to exercise the WASM path in both projects. The ponyfill and `zxing-wasm` go into a named lazy chunk
  `barcode-decoder` via the Vite 8 chunk-grouping option, function form or `codeSplitting` (the frontend pins
  `vite ^8.3.8`, where Rolldown replaces Rollup; the object form of `manualChunks` is unsupported and the Rollup-style
  `build.rollupOptions` is a deprecated alias, so neither is required here). `@code-frontend` confirms the exact option
  through Context7. The built file matches `/assets/barcode-decoder-<hash>.js`; the `.wasm` is the only file under
  `/assets/` ending in `.wasm`. Tests recognize the decoder by these two patterns.
- **A-8 (self-hosted WASM)** **(unverified)**: `barcode-detector` wraps `zxing-wasm`, and by default fetches the
  `.wasm` from the jsDelivr CDN. The package exposes an override (`prepareZXingModule({ overrides: { locateFile } })` in
  v3, `setZXingModuleOverrides` in v2) to load it from the app's own origin. The `.wasm` must be bundled by Vite as a
  hashed file under `/assets/` and loaded through that override; no request may leave the origin. The existing CSP
  (`connect-src` falls back to `'self'`) would block a CDN fetch anyway, so a missed override fails closed.
- **A-9 (CSP)**: The server adds `scriptSrc: ["'self'", "'wasm-unsafe-eval'"]`. No other directive is relaxed:
  `'unsafe-eval'` is not allowed. Whether the `zxing-wasm` Emscripten glue needs `eval`, `new Function` or a worker is
  **(unverified)**; E2E asserts that no `securitypolicyviolation` event fires while scanning, which catches this.
  WebKit support for `'wasm-unsafe-eval'` is **(unverified)** for the Playwright WebKit build; the WebKit photo E2E
  covers it. `default-src 'self'` stays, so the existing assertions in `app.test.ts`, `static.test.ts` and
  `api.security.spec.ts` keep passing.
- **A-10 (camera headers)**: No CSP directive governs `getUserMedia`, and assigning a `MediaStream` to `video.srcObject`
  is not subject to `media-src`. Hono `secureHeaders` sends no `Permissions-Policy` unless configured, so the camera is
  not blocked; none may be added that disables `camera`. `getUserMedia` needs a secure context: HTTPS in production,
  `http://127.0.0.1` in E2E (localhost counts as secure).
- **A-11 (MIME)**: The server adds `'.wasm': 'application/wasm'` to the `MIME` table. As an `/assets/` file it gets the
  existing `immutable` cache header.
- **A-12 (dialog and focus)**: The scanner is a native `<dialog>` opened with `showModal()`, following
  `NameDeleteDialog` (fallback to the `open` attribute, `onCancel` with `preventDefault()` then `onClose()` so Escape
  closes). It fills the viewport on the mobile projects. On desktop widths it keeps the existing centred `<dialog>`
  styling of `NameDeleteDialog`; both E2E projects are mobile emulations, so no desktop breakpoint is E2E-tested
  (unit and axe tests do not depend on width). It has an `h2` title "Scan a barcode" (`aria-labelledby`).
  Focus moves to the Close button when it opens. On unmount it restores focus to the element that was focused when it
  opened, if that element is still connected and enabled (the `restoreFocus` pattern of `BackgroundSetting`).
- **A-13 (live region and messages)**: Who announces a result depends on the mode, because a live region that is
  removed in the same update as its text change is usually not read. In **continuous** mode the scanner stays open, so
  a polite `<p role="status">` inside the dialog announces each result (for example "Scanned 4006381333931"), as
  `BackgroundSetting` does. In **single** mode the scanner calls `onResult` and the caller unmounts it, so the scanner
  does not announce; the **caller** owns a persistent polite live region outside the dialog that is rendered (empty)
  before the scanner opens and gets the result text after it closes. On the Scanner settings screen this is the
  "Last scanned" paragraph (AC-12); #84 and #85 must provide their own. Error messages use `<p role="alert"
  className="error-text">`. The inline manual-entry error follows `AddItemForm`: `aria-invalid` plus `aria-describedby`
  pointing at a `role="alert"` paragraph.
- **A-14 (fallbacks always visible)**: The photo input and manual-entry field are always shown below the camera view,
  not only after a camera error. This satisfies story AC 3, lets users enter barcodes the camera cannot read, and gives
  a camera-free keyboard path.
- **A-15 (photo input)**: `<input type="file" accept="image/*">` with a visible `<label>`, without `capture`, so the OS
  offers both taking and choosing a photo. As in `BackgroundSetting`, the field is cleared after each change so the
  same file can be chosen again. The photo is decoded locally and never uploaded. If several supported barcodes are
  found, the first valid one in decoder order is reported. The input is enabled while the decoder is still loading
  (so the Tab order of AC-10 does not depend on load timing); a photo chosen then is held and decoded as soon as the
  decoder is ready (AC-6). Only the latest chosen photo is held.
- **A-16 (manual entry)**: Leading and trailing whitespace is trimmed, then the text goes to `normalizeBarcode`; any
  other non-digit (inner space, hyphen) makes it invalid. Validation runs on submit (Enter or the "Use number" button),
  not on every keystroke. The field uses `inputMode="numeric"` and `autoComplete="off"`.
- **A-17 (camera request)**: Constraints `{ video: { facingMode: { ideal: 'environment' } }, audio: false }`. The
  `<video>` is `muted`, `playsInline` and `autoPlay` (iOS needs `playsInline`) and has `aria-hidden="true"`; the target
  box is decorative. The camera starts when the scanner opens; no separate "start" button.
- **A-18 (i18n)**: The only locale file is `src/pantry-pal.Frontend/src/i18n/en.ts`; all new strings go under a new
  `scanner` key (and `settings.scanner` for the settings screen). No hardcoded user-facing strings.
- **A-19 (authorization)**: No API is called. The scanner is only reachable inside `ProtectedRoute`, like every
  settings screen. No roles exist for this feature.

## Requirements

- **REQ-SCAN-001**: The system shall provide a reusable scanner dialog that reports a validated barcode number to its
  caller through `onResult`. Precondition: the caller has mounted it. Actor: signed-in user. Priority: Must.
- **REQ-SCAN-002**: The system shall decode EAN-13, EAN-8, UPC-A and UPC-E from the live camera, a photo, or a typed
  number, and report only values accepted by `normalizeBarcode`. Actor: signed-in user. Priority: Must.
- **REQ-SCAN-003**: The system shall stop every camera track whenever the scanner closes, unmounts, or finishes in
  single mode. Actor: system. Priority: Must.
- **REQ-SCAN-004**: The system shall load the decoder only when the scanner opens, from the app's own origin, and keep
  it usable offline after one online use. Actor: system. Priority: Must.
- **REQ-SCAN-005**: The server shall allow WebAssembly compilation (`'wasm-unsafe-eval'`) and serve `.wasm` as
  `application/wasm`, without relaxing any other directive. Actor: system. Priority: Must.
- **REQ-SCAN-006**: The scanner shall be operable by keyboard and screen reader (WCAG 2.1 AA). Priority: Must.

## Acceptance Criteria

### AC-1: Single mode reports one camera scan

Given the user opened the scanner in single mode and granted camera permission, when an EAN-13, EAN-8, UPC-A or UPC-E
barcode with a valid check digit is in view, then `onResult` is called exactly once with
`{ value: normalizeBarcode(raw), format, source: 'camera' }`, every camera track is stopped, and no further detection is
reported while the scanner stays open.

- Negative: Given a QR code or any other symbology is in view, when the decoder runs, then `onResult` is not called and
  the camera keeps running.
- Negative: Given the decoder returns a value that `normalizeBarcode` rejects (wrong check digit, wrong length), then
  `onResult` is not called and scanning continues.
- Edge: Given a 12-digit UPC-A code is scanned, then `value` is the 13-digit form with a leading `0`.

### AC-2: Continuous mode reports each distinct code once

Given the scanner is open in continuous mode with the camera running, when barcode A is detected repeatedly, then
`onResult` is called once for A and the camera keeps running; when barcode B is then detected, `onResult` is called once
for B.

- Negative: Given A was reported in this session, when A is detected again by the camera, then `onResult` is not called
  and nothing is announced.
- Edge: Given the scanner was closed and reopened, when A is detected, then A is reported again (the session resets).
- Edge: Given A was reported by the camera, when the user types A or chooses a photo of A, then it is reported again.

### AC-3: The result is announced

Given the scanner is open in **continuous** mode, when a value is reported from any source, then the polite live region
(`role="status"`) inside the scanner contains the translated text `scanner.scanned` with the value (for example
"Scanned 4006381333931") and stays mounted.

Given the scanner is open in **single** mode, when a value is reported from any source, then the scanner does not
announce it (it is about to be unmounted); the caller's persistent polite live region announces it (A-13). On the
Scanner settings screen that region is the "Last scanned" paragraph of AC-12, which is in the DOM before the scanner
opens.

- Negative: Given nothing was reported (ignored duplicate, rejected value), then no live region text changes.

### AC-4: The camera always stops

Given the camera is running, when the user activates Close, presses Escape, the caller unmounts the scanner, or a
single-mode result is reported, then every track of the stream has `readyState === 'ended'`, and on close or unmount
focus returns to the element that had focus when the scanner opened.

- Negative (race): Given the scanner is unmounted while `getUserMedia` is still pending, when the stream resolves
  later, then all its tracks are stopped at once and nothing is reported.
- Negative: Given the opener element is no longer in the document or is disabled, when the scanner closes, then focus
  is not moved to it and no error is thrown.

### AC-5: Camera problems show a message and the fallbacks stay usable

Given the scanner opens, when starting the camera fails, then a `role="alert"` message explains the reason and the
photo input and manual-entry field are available and enabled:

| Condition                                                                                     | Message key                  |
| --------------------------------------------------------------------------------------------- | ---------------------------- |
| `getUserMedia` rejects with `NotAllowedError` (permission denied)                             | `scanner.error.denied`       |
| `getUserMedia` rejects with `NotFoundError` or `OverconstrainedError` (no camera)             | `scanner.error.noCamera`     |
| `navigator.mediaDevices?.getUserMedia` does not exist (unsupported browser or insecure page)  | `scanner.error.unsupported`  |
| Any other rejection, for example `NotReadableError` (camera in use)                            | `scanner.error.cameraFailed` |
| The decoder cannot be loaded (import or WASM failure, for example offline and never used)      | `scanner.error.decoderUnavailable` |

- For `decoderUnavailable`, the photo input is disabled (it needs the decoder) and manual entry stays enabled; the
  camera is stopped.
- Negative: Given the camera started without error, then none of these messages is shown.

### AC-6: A photo is decoded

Given the scanner is open and the decoder is loaded, when the user chooses or takes a photo containing a supported
barcode with a valid check digit, then `onResult` is called with `source: 'photo'` and the value is announced (AC-3).

- Negative: Given the photo has no supported barcode (blank image, QR only, too blurry) or is not a decodable image,
  then the alert `scanner.error.unreadablePhoto` is shown, `onResult` is not called, and the photo input can be used
  again with the same file.
- Edge: Given the user cancels the file chooser, then nothing changes.
- Edge (decoder still loading): Given the scanner is open and the decoder is still loading, when the user chooses a
  photo, then the status `scanner.photo.preparing` is shown, and when loading finishes the photo is decoded with the
  same outcomes as above (reported, or `unreadablePhoto`). If loading fails, only `scanner.error.decoderUnavailable` is
  shown (not `unreadablePhoto`), the photo input becomes disabled and `onResult` is not called. If the scanner is
  unmounted while waiting, nothing is reported.

### AC-7: Manual entry is validated

Given the scanner is open, when the user types a number and submits it (Enter or "Use number"), then if
`normalizeBarcode(trimmed)` returns a value, `onResult` is called with that value, `format: null`, `source: 'manual'`,
and the value is announced.

- Negative: Given the text is invalid (`12345`, `4006381333932` with a wrong check digit, `4006-381333931`, letters),
  then the field gets `aria-invalid="true"`, an inline `role="alert"` error `scanner.manual.invalid` is linked by
  `aria-describedby`, and `onResult` is not called.
- Negative: Given the field is empty or only whitespace, then the inline error `scanner.manual.empty` is shown and
  `onResult` is not called.
- Edge: Given `" 4006381333931 "`, then `4006381333931` is reported.
- Edge: Given the user edits the field after an error, then the error stays until the next submit.

### AC-8: Scanning works offline after one online use

Given the service worker controls the page and the scanner's decoder was loaded once online, when the device is offline
and the app is reloaded and the scanner is opened, then the decoder loads from the cache and a camera or photo scan is
reported (AC-1, AC-6).

- Negative: Given the decoder was never loaded on this device (or not since the last deploy), when the scanner is
  opened offline, then `scanner.error.decoderUnavailable` is shown and manual entry still reports valid numbers.

### AC-9: The decoder is lazy and self-hosted (server changes included)

Given a signed-in user loads any screen, when the scanner has not been opened, then no decoder JavaScript chunk and no
`.wasm` file is requested. When the scanner opens without a native `BarcodeDetector`, then the decoder chunk and the
`.wasm` are requested from the app's origin only. "Decoder chunk" means a request whose URL path matches
`/assets/barcode-decoder-<hash>.js`; "the `.wasm`" means a path ending in `.wasm` (A-7).

- Server: every response has a CSP whose `script-src` is exactly `'self' 'wasm-unsafe-eval'` and still contains
  `default-src 'self'` and `img-src 'self' blob:`; no `'unsafe-eval'` appears.
- Server: `GET /assets/<name>.wasm` returns `200`, `Content-Type: application/wasm`,
  `Cache-Control: public, max-age=31536000, immutable`.
- Negative: no request is made to any other origin (CDN) while the scanner is open, and no `securitypolicyviolation`
  event fires during a scan.
- Negative (server): `GET /assets/missing.wasm` returns the existing JSON `404`.

### AC-10: Keyboard and focus

Given a keyboard-only user on the Scanner settings screen, when they press Enter on "Test the scanner", then the dialog
opens and focus is on Close; Tab reaches the photo input, the manual field and "Use number" in order; Escape closes it
and focus returns to "Test the scanner".

- Negative: Given the dialog is open, then Tab does not move focus to the page behind it (modal `<dialog>`).

### AC-11: Accessibility checks pass

Given the scanner is open in each state (camera running, permission denied, manual error shown, continuous-mode result
announced), and the settings screen after a single-mode result,
when axe runs, then there are no WCAG 2.1 AA violations, and every control (Close, photo input, field, "Use number") has
an accessible name and a touch target of at least 44 by 44 CSS pixels, as in `accessibility.spec.ts`.

- Negative: Given the camera is running, then the `<video>` is `aria-hidden="true"` and axe reports no media or
  name violation for it; the decorative target box has no accessible role.
- Negative: Given an error alert and the manual inline error are shown at the same time, then axe reports no
  violations and each alert is a separate `role="alert"` element.

### AC-12: The scanner is reachable from the Scanner settings screen

Given a signed-in user opens `/settings/scanner` (menu: Settings, Scanner), then the screen shows the title "Scanner",
a short description, a "Test the scanner" button instead of the coming-soon text, and an initially empty polite live
region (`<p role="status">`). When a value is reported (single mode), the scanner closes, focus returns to
"Test the scanner", and the live region shows `settings.scanner.lastScanned` ("Last scanned: <value> (<source>)"),
so a screen reader announces it. `<source>` is the translated label `settings.scanner.source.camera`,
`settings.scanner.source.photo` or `settings.scanner.source.manual`, never the raw `source` value.

- Negative: Given no value was reported since the screen opened, when the user closes the scanner without a result,
  then the live region stays empty and no "Last scanned" text is shown.
- Negative: Given a previous value was reported, when the user closes the scanner without a result, then the
  "Last scanned" text is unchanged.
- Negative: Given a signed-out user opens `/settings/scanner`, then `ProtectedRoute` redirects to `/sign-in` (existing
  behaviour).

## UI Decision Matrix

| State                         | Camera view          | Message                           | Photo input | Manual field | Live region        |
| ----------------------------- | -------------------- | --------------------------------- | ----------- | ------------ | ------------------ |
| Starting (permission pending) | Placeholder box      | `scanner.camera.starting` (status) | Enabled    | Enabled      | Empty              |
| Photo chosen, decoder loading | Unchanged            | `scanner.photo.preparing` (status) | Enabled    | Enabled      | Empty              |
| Camera running                | Video + target box   | None                              | Enabled     | Enabled      | Empty              |
| Single-mode result            | Stopped, dialog unmounted by caller | None               | n/a         | n/a          | None in dialog; caller's region shows the result (AC-3, AC-12) |
| Continuous-mode result        | Running (camera) or unchanged | None                     | Enabled     | Enabled      | "Scanned <value>"  |
| Denied / no camera / unsupported / failed | Hidden   | Alert (AC-5 table)                | Enabled     | Enabled      | Empty              |
| Decoder unavailable           | Hidden               | Alert `decoderUnavailable`        | Disabled    | Enabled      | Empty              |
| Photo unreadable              | Unchanged            | Alert `unreadablePhoto`           | Enabled     | Enabled      | Unchanged          |
| Manual invalid or empty       | Unchanged            | Inline alert under the field      | Enabled     | Enabled      | Unchanged          |

## BDD Scenarios

```gherkin
Feature: Barcode scanner component

  Scenario: Single mode reports a camera scan once and stops the camera
    Given the user opened the scanner in single mode
    And camera permission is granted
    When an EAN-13 barcode "4006381333931" is in view
    Then the scanner reports "4006381333931" with source "camera" exactly once
    And every camera track is stopped
    And the scanner closes
    And the settings screen's live region says "Last scanned: 4006381333931 (camera)"

  Scenario: Continuous mode announces each result inside the scanner
    Given the scanner is open in continuous mode
    When barcode "4006381333931" is reported
    Then the scanner's live region says "Scanned 4006381333931"
    And the scanner stays open

  Scenario: Closing without a result keeps the previous text
    Given the settings screen shows "Last scanned: 96385074 (manual)"
    When the user opens the scanner and closes it without a result
    Then the settings screen still shows "Last scanned: 96385074 (manual)"

  Scenario: A QR code is not reported
    Given the scanner is open with the camera running
    When only a QR code is in view
    Then nothing is reported
    And the camera keeps running

  Scenario: Continuous mode reports each distinct code once
    Given the scanner is open in continuous mode with the camera running
    When barcode "4006381333931" is detected three times
    And barcode "96385074" is detected once
    Then the scanner reports "4006381333931" once and "96385074" once
    And the camera keeps running

  Scenario: Continuous mode resets after reopening
    Given "4006381333931" was reported in continuous mode
    And the scanner was closed and opened again
    When "4006381333931" is detected
    Then it is reported again

  Scenario: Escape closes the scanner and returns focus
    Given the user opened the scanner from the "Test the scanner" button with the keyboard
    When the user presses Escape
    Then the scanner closes
    And every camera track is stopped
    And focus is on the "Test the scanner" button

  Scenario: Unmounting while the camera is starting stops the late stream
    Given the scanner is waiting for camera permission
    When the caller unmounts the scanner
    And the camera stream is granted afterwards
    Then every track of that stream is stopped
    And nothing is reported

  Scenario: Permission denied offers the fallbacks
    Given the camera permission is denied
    When the user opens the scanner
    Then an alert explains that camera access was denied
    And the photo input and the manual field are enabled

  Scenario: No camera offers the fallbacks
    Given the device has no camera
    When the user opens the scanner
    Then an alert explains that no camera was found
    And the photo input and the manual field are enabled

  Scenario: A photo of a barcode is decoded
    Given the scanner is open and the decoder is loaded
    When the user chooses a photo of barcode "4006381333931"
    Then the scanner reports "4006381333931" with source "photo"

  Scenario: An unreadable photo shows an error
    Given the scanner is open and the decoder is loaded
    When the user chooses a photo without a supported barcode
    Then an alert says the photo could not be read
    And nothing is reported

  Scenario: A photo chosen while the decoder loads is decoded when it is ready
    Given the scanner is open and the decoder is still loading
    When the user chooses a photo of barcode "4006381333931"
    Then a status says the photo is being prepared
    When the decoder finishes loading
    Then the scanner reports "4006381333931" with source "photo"

  Scenario: A photo chosen while the decoder fails to load
    Given the scanner is open and the decoder is still loading
    When the user chooses a photo
    And the decoder fails to load
    Then an alert says the scanner is not available
    And no unreadable-photo alert is shown
    And nothing is reported

  Scenario: A valid typed number is reported
    Given the scanner is open
    When the user types " 036000291452 " and presses Enter
    Then the scanner reports "0036000291452" with source "manual" and no format

  Scenario: An invalid typed number shows an inline error
    Given the scanner is open
    When the user types "4006381333932" and presses Enter
    Then the field is marked invalid with an inline error
    And nothing is reported

  Scenario: An empty typed number shows an inline error
    Given the scanner is open
    When the user presses Enter in the empty field
    Then the field is marked invalid with an inline error asking for a number
    And nothing is reported

  Scenario: Scanning works offline after one online use
    Given the service worker controls the app
    And the scanner decoded a photo while online
    When the device goes offline and the app is reloaded
    And the user opens the scanner and chooses a photo of barcode "4006381333931"
    Then the scanner reports "4006381333931"

  Scenario: The decoder is unavailable offline when never used
    Given the decoder was never loaded on this device
    And the device is offline
    When the user opens the scanner
    Then an alert says the scanner is not available offline yet
    And the photo input is disabled
    And a valid typed number is still reported

  Scenario: The decoder is not loaded before the scanner opens
    Given a signed-in user loads the lists screen
    Then no decoder script and no WebAssembly file has been requested
    When the user opens the scanner on a browser without a native BarcodeDetector
    Then the decoder script and WebAssembly file are requested from the app's origin only
```

```gherkin
Feature: Server headers for the barcode decoder

  Scenario: The CSP allows WebAssembly and nothing more
    Given the server is running
    When any page or API path is requested
    Then the Content-Security-Policy contains "default-src 'self'"
    And it contains "script-src 'self' 'wasm-unsafe-eval'"
    And it does not contain "'unsafe-eval'"

  Scenario: A WebAssembly asset has the right content type
    Given the built app contains a hashed ".wasm" file under "/assets/"
    When it is requested
    Then the response is 200 with Content-Type "application/wasm" and an immutable Cache-Control

  Scenario: A missing WebAssembly asset is not found
    When "/assets/missing.wasm" is requested
    Then the response is the JSON 404 error
```

## Test Awareness Matrix

| Category                        | Applicable?    | Notes / What to Test                                                                                                       |
| ------------------------------- | -------------- | -------------------------------------------------------------------------------------------------------------------------- |
| **Unit Tests (Backend)**        | Required       | `static.test.ts`: `.wasm` MIME and cache header; missing `.wasm` gives 404 (AC-9).                                         |
| **Unit Tests (Frontend)**       | Required       | Component and hook with mocked `getUserMedia`, mocked tracks and a mocked detector: AC-1 to AC-8, AC-12.                   |
| **API Integration Tests**       | Required       | `app.test.ts` / `api.security.spec.ts`: CSP has `script-src 'self' 'wasm-unsafe-eval'`, still `default-src 'self'` (AC-9). |
| **E2E / Playwright Tests**      | Required       | Per-browser split below; then the **full** E2E suite in both projects before the PR (header change, #82 lesson).           |
| **Accessibility (WCAG 2.1 AA)** | Required       | Unit axe (`axe-core`) per state; E2E `AxeBuilder` on the open scanner; keyboard path and focus return (AC-10, AC-11).      |
| **Translations / i18n**         | Required       | Unit: all strings come from `en.ts` (`scanner.*`, `settings.scanner.*`); no hardcoded text (A-18).                         |
| **Role-Based / Authorization**  | Not Applicable | No API call and no roles; the route stays behind `ProtectedRoute`, already covered by existing tests (A-19).               |
| **Security (OWASP)**            | Required       | Integration: CSP not relaxed beyond `'wasm-unsafe-eval'`. E2E: no cross-origin request, no CSP violation. Unit: input validation (AC-7). |

### Unit Tests (Frontend) — details

- **What**: single mode reports once and stops tracks; continuous dedupe and reset; QR or rejected value not reported;
  UPC-A normalized to 13 digits; `format` passed through, `null` for manual; every AC-5 error maps to its message and
  keeps fallbacks enabled; `decoderUnavailable` when the dynamic import rejects; unmount-while-pending race (AC-4);
  focus to Close on open and restore on unmount (including a removed opener); Escape calls `onClose`; manual trim,
  empty, invalid, `aria-invalid` and `aria-describedby`; photo success and unreadable; file input cleared after change;
  native `BarcodeDetector` chosen only when all four formats are supported, else the ponyfill import; photo chosen while
  the decoder import is a pending promise (resolve: decoded once and reported; reject: only `decoderUnavailable`, no
  `unreadablePhoto`, input disabled; unmount while pending: nothing reported); single mode renders no result text in the
  dialog, continuous mode writes `scanner.scanned` to the in-dialog `role="status"`; settings screen: empty
  `role="status"` present before opening, filled with the translated source label after a result, unchanged (or still
  empty) after closing without a result.
- **Why**: AC-1 to AC-8, AC-10, AC-12.
- **Continuous mode is unit-tested only**: the only entry point in this story (Scanner settings) opens single mode, so
  AC-2, the continuous half of AC-3 and A-5 have no E2E coverage until #84 or #85 adds a continuous caller.
- **Watch out for**: jsdom has no `<dialog>` `showModal` (use the existing fallback), no `MediaStream`, no
  `BarcodeDetector` and no `createImageBitmap`; mock them at the boundary (`navigator.mediaDevices`, the decoder
  module), not the component's internals. Use fake timers or an injected frame source instead of real
  `requestAnimationFrame` waits. `App.settings.test.tsx` has `/settings/scanner` in the coming-soon table; remove that
  row, do not leave it failing.

### Unit and Integration Tests (Backend) — details

- **What**: CSP `script-src` value, no `'unsafe-eval'`, `default-src 'self'` and `img-src 'self' blob:` unchanged;
  `.wasm` served as `application/wasm` with the immutable header; missing `.wasm` 404.
- **Why**: AC-9, A-9, A-11.
- **Watch out for**: the three existing CSP assertions (`app.test.ts` line 322, `static.test.ts` line 105,
  `api.security.spec.ts` lines 239 and 242) use `toContain`; keep them passing and add new assertions rather than
  rewriting them. Any header change affects every E2E spec, so run the full E2E suite.

### E2E / Playwright — per-browser split

Both projects are mobile emulations: `chromium` (Pixel 7) and `webkit` (iPhone 14). Use `data-testid` locators and
the existing fixtures; mocked-API specs run with `serviceWorkers: 'block'` (`fixtures.ts`), the offline test uses the
journey style with the real server and the service worker.

| Test                                                       | chromium | webkit | How                                                                                                    |
| ---------------------------------------------------------- | -------- | ------ | ------------------------------------------------------------------------------------------------------ |
| Live camera scan, reported once, camera stopped, dialog closed, settings `role="status"` shows "Last scanned" | Yes | Skip | Fake device: `--use-fake-device-for-media-stream`, `--use-fake-ui-for-media-stream`, `--use-file-for-fake-video-capture=<fixture>` (`.y4m` or `.mjpeg` showing an EAN-13). Set with `test.use({ launchOptions })` in this spec only, not in `playwright.config.ts`. WebKit has no fake video file option, so `test.skip` with that reason. |
| Permission denied and no camera                            | Yes      | Yes    | `page.addInitScript` stubs `navigator.mediaDevices.getUserMedia` to reject with `NotAllowedError` / `NotFoundError`. |
| Photo decode and unreadable photo                          | Yes      | Yes    | `setInputFiles` with a committed barcode PNG and a blank PNG. Exercises the WASM decoder and the CSP in both engines. |
| Manual entry valid, invalid, empty (keyboard only)         | Yes      | Yes    | Keyboard only: open with Enter, type, Enter, Escape, focus back on the opener.                         |
| Decoder lazy and same-origin, no CSP violation             | Yes      | Yes    | Record requests from page load; none whose path matches `/assets/barcode-decoder-*.js` or ends in `.wasm` before opening; after a photo decode, all decoder requests are same-origin; a `securitypolicyviolation` listener records none. Guard the "requested after opening" assertion with `!('BarcodeDetector' in window)`. |
| Offline after one use, and never-used offline              | Yes      | Yes    | Service worker allowed; use the photo path so both engines run it.                                     |
| axe and 44px targets on the open scanner                   | Yes      | Yes    | `AxeBuilder` in the running (chromium) or denied (both) state.                                         |

The photo and manual rows also assert the single-mode announcement: after the result the dialog is gone and the
settings screen's `role="status"` contains the "Last scanned" text (AC-3, AC-12). No row covers continuous mode (see
the unit details). No desktop-width project exists, so the desktop dialog layout is not E2E-tested (A-12).

- **Why**: AC-1, AC-3, AC-4 to AC-12; story AC 1 and 7.
- **Watch out for**: `waitForOfflineShell` in `journeys.ts` only waits for `script`, `link` and `css` resources; the
  `.wasm` is a `fetch`, so poll `caches.match` for the `.wasm` URL before going offline. A fake-camera Chromium worker
  must not leak its launch flags into other specs. Do not use `page.waitForTimeout`. Keep the camera fixture small and
  committed under `src/pantry-pal.E2ETests`. Run the full E2E suite in both projects before the PR, because the CSP
  change applies to every page (lesson from #82).

### Accessibility — details

- **What**: focus to Close on open; focus trap of the modal; Escape; focus return; live region text on result; alerts
  for errors; labelled photo input and field; 44 by 44 targets; axe clean in running, denied, error and result states.
- **Why**: AC-3, AC-10, AC-11; story accessibility bullet.
- **Watch out for**: `aria-hidden` on the `<video>` so screen readers do not announce a nameless media element; the
  target box is decorative. Do not announce ignored duplicates in continuous mode.

### Translations — details

- **What**: dialog title, Close, camera states (including `scanner.camera.starting`), five error messages, photo label, unreadable photo, manual label,
  "Use number", invalid and empty errors, "Scanned {{value}}", `scanner.photo.preparing`, settings screen title,
  description, button, "Last scanned" text and the source labels `settings.scanner.source.camera|photo|manual`.
- **Why**: story i18n bullet; A-18; AC-12.
- **Watch out for**: the value and the source label are interpolated, not concatenated; the raw `source` enum is
  never shown.

### Security — details

- **What**: CSP adds only `'wasm-unsafe-eval'`; no third-party origin is contacted (WASM self-hosted, A-8); photos and
  frames are decoded locally and never sent; only `normalizeBarcode`-approved digit strings leave the component.
- **Why**: AC-7, AC-9.
- **Watch out for**: do not add `'unsafe-eval'` to make the Emscripten glue work; if the glue needs it, stop and raise
  it. Do not add a `Permissions-Policy` that blocks `camera`.

## Open Questions

None blocking. The **(unverified)** items in A-7, A-8 and A-9 are facts about `barcode-detector`, `zxing-wasm` and the
Playwright browser builds; `@code-frontend` confirms them when it installs the package, and the E2E rows above detect
them if they are wrong. The same applies to the `barcode-decoder` chunk name (A-7): `@code-frontend` confirms through Context7 which Vite 8
chunk-grouping option (function form or `codeSplitting`) names the chunk; if it cannot keep the chunk lazy and named
`barcode-decoder`, `@code-frontend` picks another stable name pattern and updates AC-9 and the E2E row together.

## Discovered Requirements (out of scope, for separate stories)

- **Stop the camera when the app is hidden**: stop tracks on `visibilitychange` to hidden and restart when visible while
  the scanner is open. Discovered during refinement of #83 (privacy; mobile browsers may otherwise keep the camera
  indicator on).
- **Intentional repeat scans in continuous mode**: #85 or #84 may need "scan the same product twice" (for example two
  identical cans). Decide whether the caller can clear the reported set or whether a time window applies.
- **UPC-E expansion (#82 OQ-2)**: if UPC-E should match its UPC-A form in the registry, change `normalizeBarcode`
  and migrate stored pairings; the scanner already reports `format`.
- **Shell cache grows with every deploy**: `sw.js` stores every same-origin hashed asset in `pantry-pal-shell-v1` and
  never evicts old entries, so each deploy adds another decoder chunk and `.wasm` (hundreds of KB) to the cache. Add
  eviction of assets not referenced by the current build (or a versioned cache name with cleanup on `activate`).
  Discovered during refinement of #83 (A-6).
- **Torch and camera switching**: a flashlight toggle and front/back camera choice for dark cupboards.
