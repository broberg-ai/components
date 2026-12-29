# Security review 2026-W53 — the three high findings

Card: components-card-f6d852265b16. Code: eadf31fa. Releases: @broberg/chat 0.11.2, @broberg/sso 0.31.0, @broberg/auth 0.8.0.

## Scope

Only the findings marked high. The medium and low ones stay in the report in cardmem.

## What and why

- **chat (H1).** The Excel reader worked on a cell's value at every closing cell tag. Now a cell ends once: a closing tag with no open cell does nothing.
- **sso (H2).** With a `tokenStore`, «Log ud» and a refusal from BID delete the stored row. The browser's cookie is only a copy, so a cookie whose row is gone no longer counts.
- **auth (H3).** Better Auth asks for the second factor only after a password. `buildTwoFactorPlugin` now runs the same check after a magic link, a code by mail or phone, and a social login.

## Decisions

- **sso: a missing row means ended, not unknown.** The row is written before the cookie and is deleted only when the session ends. That is why the package had to stop deleting it for other reasons: BID being down, or an app without a refresh token, keeps the row. A row in use is written again every hour, so a purge by age does not end a live session.
- **sso: a renewal never recreates a row.** Otherwise a renewal under way during «Log ud» would undo it. A window of one read and one write in the store is left.
- **sso: a refusal is recognised by the error's name.** The app's client can come from the package's other bundle, where the class is another copy.
- **auth: Better Auth's own check is reused, not copied.** If a later version moves it, the package throws at boot.
- **auth: a page load is redirected.** JSON would be shown as text. `challengeURL` names the app's page; without it the user lands where the login was going, not signed in.
- **auth: passkeys are not asked for a code.** With `requireUserVerification` a passkey is two factors by itself.

## Not covered

- sso without a `tokenStore`: the cookie is all there is, so an old copy works until it expires. The back channel ends it.
- auth: Better Auth's own `twoFactor()` used directly, an app's own sign-in endpoints, and automatic sign-in after e-mail verification.

## Reuse

The three packages own these areas themselves. No other package in Discovery covers them.

## Proof

Tests red first in all three packages. Every fix removed by hand reddens a test. auth runs on better-auth 1.7.28 and on the oldest supported, 1.6.22. The same tests are run against the packages from npm.
