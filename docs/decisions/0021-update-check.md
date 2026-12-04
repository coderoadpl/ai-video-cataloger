# ADR-0021: Opt-in desktop update checks

Date: 2026-12-04 - Status: accepted

## Decision

The macOS app menu always offers a manual check and an option to check once
per launch after the first window loads. The launch option is off by default
and stored in local Electron preferences. Without a manual action or opt-in,
no update request is sent.

Each check makes one unauthenticated GET to the GitHub Releases API's
`releases/latest` endpoint from the Electron main process. It sends a GitHub
JSON `Accept` header and a `User-Agent` of `AI-Video-Cataloger/<version>`, with
no cookies, catalog data, device identifiers, or telemetry. The app validates
the response and times out after ten seconds. An unavailable service does not
affect local functionality: manual checks explain the failure, while automatic
checks show a dialog only for an available update.

For now, the installer interface opens the release's DMG link in the browser
on request, falling back to the release page if no DMG is listed. No install or
download runs in the background. Once Developer ID-signed and notarized builds
are available, replace the browser installer through the same interface with
an electron-updater or Sparkle implementation.
