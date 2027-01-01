# Local unlock for offline access

- **Research date:** 2027-01-01
- **Result:** **Do not implement**

This document answers story #93: should pantry-pal offer an optional unlock (fingerprint, face, Windows Hello or another platform passkey through WebAuthn) before it shows lists offline?

## Main reasons

1. **A simple unlock only hides the screen.** The lists and the stored session are plain records in the browser database. A lock screen in front of them does not change that.
2. **It mostly repeats the device's own lock.** The platform prompt accepts the same face, fingerprint or PIN that unlocks the device. Anyone who can unlock the device can usually pass it too.
3. **Real protection costs too much for shopping lists.** It means encrypting the local database with a key tied to a passkey. Without a second recovery key, losing that passkey would lose changes that were not yet sent to the server.
4. **There is no good offline fallback.** Only the server can check the password. If the prompt fails offline, the member is either locked out or let in without a check.
5. **The need is small.** Story #92 recorded that shopping lists are not very sensitive and that devices are not shared between users.

Uncertain platform support is not one of these reasons. See [Platform support](#platform-support).

## How this was researched

This is desk research and code reading. **Nothing was tested on a real device.** Every web source was consulted on 2027-01-01; the full list is under [Sources](#sources). "Not confirmed" means that no source or device test settled the point.

## Threat model

There are two ways to build a local unlock:

- **Screen lock only:** the app asks for the platform prompt and then shows the lists. The data stays readable in the browser database.
- **Encryption:** the WebAuthn PRF extension returns a secret tied to a passkey, and the specification names [encrypting user data](https://www.w3.org/TR/webauthn-3/#prf-extension) as a use for it. The data stays unreadable until the passkey is used.

| Situation                                             | What the device already does                                                                    | What a screen lock adds                                        | What encryption adds                                  |
| ----------------------------------------------------- | ----------------------------------------------------------------------------------------------- | -------------------------------------------------------------- | ----------------------------------------------------- |
| Lost device, locked                                   | The finder must pass the device lock. Storage protection also depends on it, as described below | Almost nothing                                                 | A second layer if the device protection fails         |
| Lost device, unlocked                                 | Nothing until it locks again                                                                    | Hides the lists from a casual finder who does not know the PIN | Also protects the stored data while the app is locked |
| Shared device, the other person knows the PIN         | Nothing                                                                                         | Nothing: the same PIN usually passes the prompt                | Nothing, for the same reason                          |
| Shared device, the other person does not know the PIN | Nothing while it is unlocked                                                                    | Hides the lists from a casual look                             | Also protects the stored data while the app is locked |

Facts behind the table:

- The prompt accepts the device's own unlock method. This is documented for [iOS](https://passkeys.dev/docs/reference/ios) (an available screen unlock method), [Android](https://support.google.com/chrome/answer/13168025?hl=en&co=GENIE.Platform%3DDesktop) (the lock screen PIN, pattern or password protects Google Password Manager passkeys) and [Windows Hello](https://support.microsoft.com/en-us/windows/configure-windows-hello-dae28983-8242-bb2a-d3d1-87c9d265a5f0) (face, fingerprint or PIN).
- WebAuthn user verification [does not tell the app who the person is](https://www.w3.org/TR/webauthn-3/#user-verification). It cannot tell two people with the same PIN apart.
- iOS and Android tie stored app data to the device credential. iOS keeps third-party app data [protected until the first unlock after a restart](https://support.apple.com/guide/security/data-protection-classes-secb010e978a/web) by default. Android makes credential encrypted storage [available only after the user has unlocked the device](https://source.android.com/docs/security/features/encryption/file-based).
- Windows turns on [device encryption](https://support.microsoft.com/en-us/windows/device-encryption-in-windows-cf7e2b6f-3e70-4882-9532-18633605b7df) during setup with a Microsoft, work or school account, but not with a local account.
- Chrome treats a person who can already use the unlocked device as [outside its threat model](https://chromium.googlesource.com/chromium/src/+/main/docs/security/faq.md), because no application can defend against them. A lock screen written in JavaScript cannot do better.
- WebAuthn expects the challenge to come from [an environment the relying party trusts](https://www.w3.org/TR/webauthn-3/#sctn-cryptographic-challenges), such as the server. Offline, the app would create and check its own challenge, so the result is a convenience check, not proof of identity.

**Conclusion:** a screen lock hides the lists from someone who is holding an unlocked device and does not know its PIN. It does not protect the stored data. Only encryption does, and that gain is small for shopping lists on personal devices.

## Platform support

The table is about an **installed PWA**, not a browser tab.

| Platform                                   | Platform authenticator available    | Unlock works offline |
| ------------------------------------------ | ----------------------------------- | -------------------- |
| Android Chrome                             | Supported                           | Not confirmed        |
| iOS Safari (Home Screen web app)           | Supported (third-party source only) | Not confirmed        |
| Windows Hello on desktop (Chrome and Edge) | Supported                           | Not confirmed        |

### Evidence for the authenticator

- **Browsers in general:** [browser compatibility data](https://raw.githubusercontent.com/mdn/browser-compat-data/main/api/PublicKeyCredential.json) lists the platform authenticator check from Chrome 67, Chrome for Android 70, Edge 18 and Safari 13, including iOS. MDN names [Face ID and Touch ID, Windows Hello and Android device unlock](https://developer.mozilla.org/en-US/docs/Web/API/PublicKeyCredential/isUserVerifyingPlatformAuthenticatorAvailable_static) as common platform authenticators.
- **Android, installed:** the installed app [opens in Chrome](https://web.dev/articles/webapks), and [Chrome on Android 9 or later supports passkeys](https://developers.google.com/identity/passkeys/supported-environments). "Supported" combines these two facts.
- **iOS, installed:** a third-party guide states that [WebAuthn works in Home Screen web apps](https://progressivewebapps.com/platforms/ios-safari/). No Apple or WebKit statement about installed web apps was found.
- **Windows, installed:** an installed PWA [runs by using the device's web browser](https://learn.microsoft.com/en-us/microsoft-edge/progressive-web-apps/how-to/), and Windows offers Windows Hello to [any browser that supports the WebAuthn APIs](https://learn.microsoft.com/en-us/windows/security/identity-protection/hello-for-business/webauthn-apis). A third-party guide also says passkeys [work in installed PWAs](https://progressivewebapps.com/capabilities/authentication/) in general. The vendor page about installed apps covers Edge; no equivalent page for Chrome on Windows was found. Chrome can also save a passkey in [Google Password Manager instead of Windows Hello](https://support.google.com/chrome/answer/13168025?hl=en&co=GENIE.Platform%3DDesktop).

### Evidence for offline use

- User verification is done [locally by the authenticator](https://www.w3.org/TR/webauthn-3/#user-verification), and a third-party guide describes an offline app lock that [needs no server](https://progressivewebapps.com/capabilities/authentication/). This suggests that it can work.
- No vendor page was found that confirms it for an installed PWA on any of the three platforms. Microsoft's WebAuthn page mentions [offline scenarios](https://learn.microsoft.com/en-us/windows/security/identity-protection/hello-for-business/webauthn-apis), but as a feature of authenticators, not of PWAs.
- A public PWA demo says [authentication will not work offline](https://whatpwacando.today/authentication). It does not say whether the browser or the demo itself is the cause.

### Known risks

- WebKit has an open report that passkey calls [sometimes never finish](https://bugs.webkit.org/show_bug.cgi?id=273712). One comment says the problem was gone in an iOS 18.1 beta; the report is still open.
- Encryption needs the PRF extension, and its support is newer. For Windows Hello it needs a [February 2026 Windows 11 update](https://www.corbado.com/blog/passkeys-prf-webauthn), according to a third-party article.
- Sources disagree about PRF on iOS. The same article lists it from Safari 18, while [compatibility data](https://raw.githubusercontent.com/mdn/browser-compat-data/main/api/CredentialsContainer.json) lists it for creating a passkey but not for using one. Using it on iOS is therefore **Not confirmed**.

**Conclusion:** the prompt itself is available on all three platforms, with weaker evidence for iOS. Offline use in an installed PWA is unknown until it is tested on devices. This does not affect the result, which rests on the threat model, the cost and the fallback. It would have to be settled before any later decision to build this.

## Self-hosting

- WebAuthn is a [W3C standard](https://www.w3.org/TR/webauthn-3/) built into browsers. A local unlock needs no paid service.
- The passkey's private key [stays with the authenticator](https://www.w3.org/TR/webauthn-3/#sctn-credential-loss-key-mobility) or in the platform's password manager. The app would keep only a credential ID on the device, and for encryption also a random salt and a wrapped key. None of these is a server secret.
- No API change is needed for an unlock that never signs in to the server. Using passkeys for sign-in would be a different feature, with server-side public keys and new routes.
- Passkeys may be synced through the member's [Apple](https://progressivewebapps.com/capabilities/authentication/) or [Google](https://developers.google.com/identity/passkeys/supported-environments) account. That is the member's platform choice, not a service the project runs or pays for.

**Conclusion:** it can be self-hosted without a paid service or new server-side secrets. Self-hosting is not an obstacle.

## UX

This is the least intrusive design that was found. It is recorded to show the cost, not as a plan.

- **Opt-in:** off by default, one switch per device under Settings. Show it only when the browser reports [an available platform authenticator](https://developer.mozilla.org/en-US/docs/Web/API/PublicKeyCredential/isUserVerifyingPlatformAuthenticatorAvailable_static). Turn it on only after one successful prompt. The text must say that it hides the lists and does not encrypt them.
- **How often to prompt:** when the app starts, and when it returns after at least 15 minutes in the background. Prompting on every return would interrupt shopping, where the phone is locked and unlocked many times.
- **Start of the prompt:** from an "Unlock" button. WebKit's original guidance [required a user gesture](https://webkit.org/blog/11312/meet-face-id-and-touch-id-for-the-web/) for Face ID and Touch ID.

| Problem                                      | Online fallback                                     | Offline fallback                                   |
| -------------------------------------------- | --------------------------------------------------- | -------------------------------------------------- |
| Cancelled                                    | Stay locked; offer "Try again" and password sign-in | Stay locked; offer "Try again"                     |
| Failed or timed out                          | The same                                            | The same, and no other way to prove who it is      |
| Authenticator unavailable or passkey deleted | Password sign-in, then turn the lock off            | Locked out until online, or let in without a check |

- A cancelled prompt is reported as [`NotAllowedError`](https://developer.mozilla.org/en-US/docs/Web/API/CredentialsContainer/get), which is also used for other causes. The app could not always explain what went wrong.
- Google's re-authentication guide says to [always offer another sign-in option](https://developers.google.com/codelabs/webauthn-reauth) and falls back to the password. Offline, pantry-pal cannot do that because only the server checks passwords.
- A separate app PIN would fill the gap, but it adds another secret to remember. Story #92 already rejected a PIN as little real protection.

**Conclusion:** the online flow is acceptable. Offline, which is the purpose of this feature, every fallback is poor: it either locks members out of their own shopping list or bypasses the lock.

## Interaction with the offline session

This section follows the code on the story branch, read on 2027-01-01 and not run. Frontend paths are relative to `src/pantry-pal.Frontend/src/`, backend paths to `src/pantry-pal/src/`.

It assumes the lock screen would sit between `ProtectedRoute` and `AppShell` (`App.tsx`), so that the session check keeps running behind it.

| Topic                     | What the code does today                                                                                                                                                                                           | Effect of a local unlock                                                                                                                                                                                                                              |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Opening online            | `useSession` opens the app from the `current` record in the `sessions` store without waiting for `/api/me`                                                                                                         | The lock adds a step before the lists. The server check continues behind it                                                                                                                                                                           |
| Opening offline           | The same record opens the app while `sessionExpiresAt` is in the future on the device clock. Without a record, the error screen shows                                                                              | The lock adds a step and has no server to fall back to. It cannot open the app when there is no record                                                                                                                                                |
| Expiry                    | A server session lasts 90 days. A request made at least a day after the last renewal extends it to 90 days again, and the device learns this from `/api/me`. At the stored expiry the app shows the expired screen | None. An unlock must not extend the session. Renewal depends on server use, not on unlocking. The expired screen comes before the lock                                                                                                                |
| Reconnect                 | `/api/me` is checked again. A 401 or 403 clears the session record but not the stored lists. A 401 leads to sign-in and a 403 to the error screen. Other failures use the stored session                           | The server answer wins: after a 401 or 403 an unlock must not open the app. `AppShell` starts the sync engine, so queued changes would wait until the member unlocks                                                                                  |
| Sign-out online           | After the server confirms, `clearLocalData` removes user data, including the session record. It keeps device preferences and item names still awaiting preservation                                                | The lock setting and credential ID should be removed too. They would survive if stored in the device preferences. The passkey itself stays, because it [is not in the web app's storage](https://progressivewebapps.com/capabilities/authentication/) |
| Sign-out offline          | It fails with an error and all local data stays                                                                                                                                                                    | The lock stays on. The sign-out button is inside `AppShell`, so a locked member could not reach it without a second button on the lock screen                                                                                                         |
| A different user signs in | This needs the server. `getVerifiedMe` stores the new user's session first. Then `syncEngine.resume` sees another user ID and calls `clearUserStores`, which also clears the `sessions` store                      | The lock must belong to a user ID, or the new user meets the previous user's lock. `clearUserStores` does not touch `localStorage`, so a setting stored there would remain                                                                            |

**Stored session record after a user switch:** when the previous user did not sign out, the clean-up also removes the record that was just stored for the new user. The app keeps working from memory, and the next successful `/api/me` stores the record again. If the app is closed first and reopened offline, it finds no session and shows the error screen. An unlock cannot repair this. It was found by reading and has not been reproduced.

**Encryption** would reach much further than the lock screen. All 14 stores in `services/db.ts` hold plain records, and the sync engine reads and writes them while it runs. The outbox holds changes the server has not received, so [losing the passkey](https://www.w3.org/TR/webauthn-3/#sctn-credential-loss-key-mobility) would lose those changes unless the app also kept a second recovery key.

### Differences from the earlier descriptions

- PR #94 says the device stays usable "until the server session expires (90 days, device clock)". In the code, the 90 days are not fixed from sign-in: server use renews them, and an offline device uses the last expiry it stored.
- PR #94 says a new sign-in does not reuse the previous user's cached session. That holds for a successful check. It does not mention that the new user's own record can then be cleared, as described above.
- PR #94 lists one remaining gap, and it is still in the code: if the check right after sign-in fails for a reason other than 401 or 403, the previous user's record stays and can open the app.
- Story #92 says sign-out clears the user data on the device. The code keeps item names still awaiting preservation, and device preferences.

### Source files

- `App.tsx`, `components/ProtectedRoute.tsx`, `components/AppShell.tsx`
- `hooks/useSession.ts`, `hooks/useSignIn.ts`, `hooks/useSignOut.ts`, `hooks/useSyncEngine.ts`
- `services/authService.ts`, `services/db.ts`, `services/localData.ts`, `services/devicePreferences.ts`, `services/sync-engine.ts`
- Backend: `auth.ts`, `auth-routes.ts`, `middleware.ts`, `api.auth.spec.ts` (renewal test)

**Conclusion:** a local unlock can sit on top of the offline session without changing its rules, but it strengthens none of them. It adds new cases for sync, sign-out and user switching.

## When to look at this again

Reopen the question if at least one of these becomes true:

- The app starts to store more sensitive data, such as payment, health or address details.
- Members regularly use one device and one operating system account together, and ask for privacy from each other.
- Members ask for an app lock after being told that it only hides the screen.
- Passkey sign-in is added for other reasons, which would make a local unlock cheaper to add.

Before building anything, test an installed PWA in airplane mode on a real Android phone, an iPhone and a Windows computer with Chrome and Edge. For encryption, also confirm the PRF extension on each of them.

## Sources

All sources were consulted on 2027-01-01.

| Source                                                                                                                                                         | Type                                               |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| [Web Authentication Level 3](https://www.w3.org/TR/webauthn-3/)                                                                                                | Specification (W3C Recommendation, 25 August 2026) |
| [PublicKeyCredential compatibility data](https://raw.githubusercontent.com/mdn/browser-compat-data/main/api/PublicKeyCredential.json)                          | Browser compatibility data                         |
| [CredentialsContainer compatibility data](https://raw.githubusercontent.com/mdn/browser-compat-data/main/api/CredentialsContainer.json)                        | Browser compatibility data                         |
| [MDN: platform authenticator check](https://developer.mozilla.org/en-US/docs/Web/API/PublicKeyCredential/isUserVerifyingPlatformAuthenticatorAvailable_static) | Browser documentation                              |
| [MDN: CredentialsContainer get()](https://developer.mozilla.org/en-US/docs/Web/API/CredentialsContainer/get)                                                   | Browser documentation                              |
| [Apple: Data Protection classes](https://support.apple.com/guide/security/data-protection-classes-secb010e978a/web)                                            | Vendor documentation                               |
| [WebKit: Face ID and Touch ID for the web](https://webkit.org/blog/11312/meet-face-id-and-touch-id-for-the-web/)                                               | Vendor article                                     |
| [WebKit bug 273712](https://bugs.webkit.org/show_bug.cgi?id=273712)                                                                                            | Vendor bug tracker                                 |
| [Google: passkey supported environments](https://developers.google.com/identity/passkeys/supported-environments)                                               | Vendor documentation                               |
| [Google: manage passkeys in Chrome](https://support.google.com/chrome/answer/13168025?hl=en&co=GENIE.Platform%3DDesktop)                                       | Vendor documentation                               |
| [Google: WebAuthn re-authentication codelab](https://developers.google.com/codelabs/webauthn-reauth)                                                           | Vendor documentation                               |
| [web.dev: WebAPKs on Android](https://web.dev/articles/webapks)                                                                                                | Vendor documentation                               |
| [Chromium security FAQ](https://chromium.googlesource.com/chromium/src/+/main/docs/security/faq.md)                                                            | Vendor documentation                               |
| [Android: file-based encryption](https://source.android.com/docs/security/features/encryption/file-based)                                                      | Vendor documentation                               |
| [Microsoft: WebAuthn APIs](https://learn.microsoft.com/en-us/windows/security/identity-protection/hello-for-business/webauthn-apis)                            | Vendor documentation                               |
| [Microsoft: get started with PWAs in Edge](https://learn.microsoft.com/en-us/microsoft-edge/progressive-web-apps/how-to/)                                      | Vendor documentation                               |
| [Microsoft: configure Windows Hello](https://support.microsoft.com/en-us/windows/configure-windows-hello-dae28983-8242-bb2a-d3d1-87c9d265a5f0)                 | Vendor documentation                               |
| [Microsoft: device encryption](https://support.microsoft.com/en-us/windows/device-encryption-in-windows-cf7e2b6f-3e70-4882-9532-18633605b7df)                  | Vendor documentation                               |
| [passkeys.dev: iOS reference](https://passkeys.dev/docs/reference/ios)                                                                                         | Community reference                                |
| [progressivewebapps.com: iOS and iPadOS](https://progressivewebapps.com/platforms/ios-safari/)                                                                 | Third-party guide                                  |
| [progressivewebapps.com: authentication](https://progressivewebapps.com/capabilities/authentication/)                                                          | Third-party guide                                  |
| [What PWA Can Do Today: authentication](https://whatpwacando.today/authentication)                                                                             | Third-party demo                                   |
| [Corbado: passkeys and PRF](https://www.corbado.com/blog/passkeys-prf-webauthn)                                                                                | Third-party article                                |
