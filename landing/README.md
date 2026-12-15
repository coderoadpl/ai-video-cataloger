# AI Video Cataloger Landing

This folder contains the static Next.js landing page for AI Video Cataloger.

## Development

```sh
pnpm install
pnpm dev
```

## Build

```sh
pnpm build
```

## Deploy

```sh
bun scripts/deploy.ts
```

## macOS download and first-open guidance

`IS_NOTARIZED` in `components/landing/first-open.tsx` describes the [public DMG](https://github.com/coderoadpl/ai-video-cataloger/releases/latest/download/AI-Video-Cataloger-arm64.dmg), not the ad-hoc default for [local builds](../docs/qa/release-readiness.md#signing-notarization-and-oauth-build-time-configuration).

On 15 December 2026 the public download matched the [v0.6.44 release](https://github.com/coderoadpl/ai-video-cataloger/releases/tag/v0.6.44) asset (SHA-256 `20dec2ee0e8b2191104ba3196113e4b90e54bf59a5f5d3ff79f351ab0c187fd2`). Its signature and stapled ticket validated, and Gatekeeper returned `accepted` with `source=Notarized Developer ID`. This is why the site and getting-started guide omit the workaround for unsigned builds.

To verify a replacement download on macOS, compare its digest with the release asset and check the downloaded file without opening it:

```sh
dmg=AI-Video-Cataloger-arm64.dmg
shasum -a 256 "$dmg"
codesign --verify --verbose=2 "$dmg"
xcrun stapler validate "$dmg"
spctl --assess --type open --context context:primary-signature -vv "$dmg"
```

## Showcase photography

The interactive examples use locally cropped, compressed stock photographs under the [Unsplash License](https://unsplash.com/license), not user media. Sources:

- [Jellyfish](https://images.unsplash.com/photo-1532191343016-47bf741b8b3c)
- [Lake](https://images.unsplash.com/photo-1470770841072-f978cf4d019e)
- [Canyon](https://images.unsplash.com/photo-1500530855697-b586d89ba3ee)
- [City](https://images.unsplash.com/photo-1519501025264-65ba15a82390)
- [Forest](https://images.unsplash.com/photo-1473448912268-2022ce9509d8)
- [Sunset](https://images.unsplash.com/photo-1500534623283-312aade485b7)
- [Coast](https://images.unsplash.com/photo-1516483638261-f4dbaf036963)
- [Stars](https://images.unsplash.com/photo-1519681393784-d120267933ba)
