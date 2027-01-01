# Changelog

All notable changes to this project are documented in this file.

## [1.1.4] — 2027-01-01

### Changed
- **Simultaneous events extend the reaction instead of being dropped** — when several events of the same type arrive while a Twitch reaction is active (e.g. a gift train of 5 subs), the preset is no longer re-applied and the extra events are no longer discarded: each one extends the total duration by one base duration (base × (1 + extra events)), capped at 3× the base duration and 120 s. The original snapshot is captured once and restored once, on the extended deadline; `applyPresetWithRestore` now returns an `extend(totalDurationSec)` handle for this. Events of a different type while a reaction is active are still ignored.

### Fixed
- **Loading spinner during EventSub re-authentication** — the yellow re-authentication banners (top of the dashboard and Twitch panel) now show a spinning loader and a busy title ("Re-authenticating EventSub…") while EventSub is being re-authenticated. Previously the spinner only appeared for the HTTP call, while `POST /twitch/test` only schedules the reconnect (WebSocket + subscriptions), so the banner looked frozen for several seconds. The client now polls until the alert actually clears (max ~15 s) and keeps the loading state in the meantime.

## [1.1.3] — 2026-12-22

### Added
- **Presets live on the light cards** — every preset (simple, linked and unique-per-light) is created, applied, edited and grouped from the LEFT / RIGHT light cards; there is no global Presets section. A preset now shows on any card whose light is among its targets, so a grouped preset stays reachable and applies to the whole group from any of its lights.
- **"Create a grouped preset"** (on the cards) — creates a multi-light preset with an independent color + brightness per light, even when the lights are not linked. The dialog lets you pick the included lights and pre-fills each row with the light's current state; editing supports the same, including adding/removing lights (single-light edit converts the preset back to a simple one).
- **Linked presets with a unique configuration per light** — presets can now carry a `states` map (one config per device id, `state` kept as shared fallback). Creation: when lights are linked, a switch in the create dialog shows one row per light (own color + brightness, prefilled from each light's current state). Chips show a palette icon with a hover tooltip and can be edited per light. `applyPreset` applies each light its own state; fully backward compatible (`preset-apply.js`).
- **Green chips for linked presets** — chips that target the linked group use the light `success` styling, like the linked-lights badge.
- **Preset editing** — a pencil button on each preset chip now opens a dialog to edit a preset without recreating it. Backed by the existing `PATCH /api/presets/:id`.

### Removed
- **Header "Linked lights" button** — the top-right link/unlink button is gone; linking state is already shown on each light card (green border + linked-count badge) and linking/unlinking is done with the link icon on each card. Removed the now-dead `handleHeaderLink`/`unlinkAll` helpers and the `app.linkLights`/`app.linkTitle`/`app.unlinkTitle` i18n keys.

### Changed
- **Per-light display while linked** — `getState` now returns each light's own real state instead of the shared `linkedState`, so cards show their true color/brightness even when linked (e.g. "Police Red/Blue": LEFT red 34 %, RIGHT blue 60 %). `patchState` no longer broadcasts a patch to the whole group, and applying a preset patches each target light with its own `states` entry. Group controls (power/brightness/color/effects) still broadcast to all linked lights via `control()` + live refresh. `linkedState` remains the primary light's snapshot for persistence/restore.
- **Green border on linked light cards** — `DeviceCard` gets a `border-success/60` border while linked (replacing the primary-color border used for a single selection).
- **Effect presets now have editable brightness** — editing a scene/effect preset (e.g. "Rainbow-B - 63%") used to expose only the name; the dialog now shows each target light with a brightness slider prefilled with the preset's saved level, so Left and Right can carry different brightness values. On save, the preset stores a per-light `states` map (each light keeps the shared effect config — activeFx/commands/kelvin — with its own brightness); applying it sets each light's brightness before sending the effect commands. Color stays read-only for effect presets.
- **Linked / Grouped badges on preset chips** — after the preset label, a small highlighted badge now states the preset's reach: **"Grouped"** (green pill + highlighted palette icon) for unique-per-light presets on 2+ lights, or **"Linked"** (primary pill + highlighted link icon) for shared-state presets covering multiple lights. Simple single-light presets stay plain. Previously every chip on a linked context was uniformly green.
- **Grouping an existing preset** — each preset chip gets a "Group" (combine) icon and the card edit dialogs now include a "Target lights" checklist, so one "Apply" button drives all of the group's lights at once (simple presets become per-light configs when 2+ lights are selected; effect/scene presets keep their shared effect and simply change their targets).
- Wording: "unique config per light" renamed to **"Unique effect on multiple lights"** (icon tooltip, create switch).
- **Link + last known state are restored at startup before any network access** (`LinkContext`): linked lights and the last persisted state (on / brightness / color / activeFx) are applied immediately from `settings.json`; a live status probe then runs in the background. If the probe fails (UDP 4002 busy, lights unreachable), the restored state is kept — the offline badge only appears when a probe **completes** and a light fails to answer, instead of wiping everything to defaults.
- Device states are persisted in full on every change (`linkedState` / `deviceStates` in `settings.json`), keeping compatibility with the legacy string-only `activeFx` format.
- `applyPresetWithRestore` snapshots are compatible with both state formats.

### Fixed
- **Linked lights were not remembered across restarts** — root cause: `toggleLinked` scheduled a debounced PATCH for the `link` state, but adding the second light also called `setLinkedState`, whose persist effect cleared the pending timer and replaced the patch — so only the first light was ever saved (`settings.json` ended with `enabled: false` and a single `deviceId`). `persist` now merges pending patches into one request instead of discarding them, and `toggleLinked` no longer performs side effects inside the state updater. The restore path in `LinkContext` already read `settings.link.deviceIds` correctly.
- **Browser opened twice at startup** — two causes fixed: (1) `start.ps1` launched `npm run dev` (`node --watch`), so any watch restart could fire the browser open again; the launcher now uses `npm start` (stable server, watch stays available for development). (2) `openBrowser` used `exec` + an `explorer.exe` fallback on any exit error, which could open a second tab; Chrome is now launched with a detached `spawn` (no error callback, no fallback), and a once-per-process guard prevents any duplicate open.
- **Edit (pencil) button crashed the whole page** — preset states store colors as `{r,g,b}` objects (server format), but the edit dialog's `describeCurrent` called `.toUpperCase()` on the raw value, throwing and unmounting the app. Color handling in the preset components now accepts both hex strings and `{r,g,b}` objects (`rgbToHex` normalizes, `describeCurrent`/`colorName` use the normalized value), and the edit dialog tolerates presets without a shared `state`. Affects the card preset chips.
- **Lights wrongly shown "Offline" while reachable** — root cause: another program (e.g. the Stream Deck plugin *Govee Light Management*) holds the Govee LAN reply port (UDP 4002) exclusively, so the dashboard server could never receive scan/devStatus responses. Fixes:
  - Explicit `govee.udpPortInUse` error surfaced on `/api/devices/sync-ips` and `/api/devices/status` instead of silently showing every light offline, and displayed in the dashboard banner (`err.key` present).
  - Server logs a clear warning at startup when UDP 4002 is already occupied.
  - Also fixed a pre-existing crash in the `/sync-ips` error path (`respondError(req, ...)` referenced an undefined `req`).

---

## [1.1.1] — 2026-08-01

### Fixed
- **EventSub listener now auto-enables when connecting Twitch** — the OAuth callback (`/api/twitch/callback`) sets `enabled: true` on a successful connection. Previously, a fresh install would connect Twitch successfully but the listener stayed disabled (`EventSub not started — config incomplete or disabled`), because the `enabled` flag was never set during OAuth and the "Test connection" button does not enable it.

---

## [1.1.0] — 2026-08-01

### Added
- **Full Twitch OAuth flow** — the dashboard now obtains and manages its own Twitch access token, replacing the external token generator.
  - New **Connect with Twitch** button in the Twitch panel (`GET /api/twitch/auth` → Twitch authorization → `GET /api/twitch/callback`).
  - **Client Secret** field added alongside Client ID.
  - **Disconnect Twitch** button (`DELETE /api/twitch/oauth`) removes the refresh token.
  - The OAuth redirect URI is exposed to the UI (`oauthRedirectUri`) so it can be registered in the Twitch Developer Console.
- **Automatic token refresh** — when the token expires, the server refreshes it transparently via the stored refresh token (`ensureValidConfig()`, called on every Helix request and on connection test).
- **HTTPS dashboard** — the server now serves the app over HTTPS with an auto-generated self-signed certificate.
  - Certificate auto-generated on first run in `server/data/server.crt` / `server.key` (SAN: `localhost`, `127.0.0.1`, valid 10 years) — no manual step required.
  - Optional one-time trust: `certutil -addstore Root "server\data\server.crt"` (admin) to silence the browser warning.
- **Readable EventSub errors** — subscription failures now show the real Twitch error message (e.g. *"Client ID and OAuth token do not match"*) instead of a generic message.
- **Step-based Twitch panel UI** — the panel is organized in two clear steps: *1. Application credentials* (Client ID / Client Secret / Channel name + save) and *2. Connect to Twitch* (connect button, status, redirect URI hint), with the save notification next to its button.

### Changed
- Dashboard URL is now **`https://localhost:3001`** (was `http://localhost:3001`).
- Backup export (`GET /api/backup/export` and `scripts/export-data.ps1`) **strips secrets** (`clientId`, `clientSecret`, `accessToken`, `refreshToken`, `tokenExpiresAt`) — exported archives no longer contain Twitch credentials.
- Removed all references to **twitchtokengenerator.com** from the UI and documentation.

### Fixed
- EventSub subscriptions now fail with the real reason instead of a generic `twitch.helixError`, making mismatches (e.g. token belonging to another Client ID) easy to diagnose.

### Security notes
- `server/data/twitch.json` contains the access token, refresh token and client secret — **never share or commit it** (it is gitignored).
- Secrets are never sent to the client (masked as `••••`).

---

## [1.0.x] — previous releases

Token generated externally via **twitchtokengenerator.com**; dashboard served over plain HTTP. See git history for details.
