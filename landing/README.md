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

To preview the static export under a sub-path, set `LANDING_BASE_PATH` to a path such as `/preview`; links, fonts, frames and blog images then resolve below it. Leave it unset for the production build.

```sh
LANDING_BASE_PATH=/preview pnpm build
```

## Deploy

```sh
bun scripts/deploy.ts
```

## macOS download and first-open guidance

`IS_NOTARIZED` in `components/landing/first-open.tsx` describes the [public DMG](https://github.com/coderoadpl/ai-video-cataloger/releases/latest/download/AI-Video-Cataloger-arm64.dmg), not the ad-hoc default for [local builds](../docs/qa/release-readiness.md#signing-notarization-and-oauth-build-time-configuration).

On 17 December 2026 the public download matched the [v0.6.48 release](https://github.com/coderoadpl/ai-video-cataloger/releases/tag/v0.6.48) asset (SHA-256 `0790c999cfcb360d8de06fa5ede77aaaed75ae13f55b2c426837af19dbca9dc9`). Its signature and stapled ticket validated, and Gatekeeper returned `accepted` with `source=Notarized Developer ID`. `electron-builder.config.js` pins `dmg.artifactName` to `AI-Video-Cataloger-${arch}.dmg` so releases keep this stable download filename, and `landing/scripts/verify-download.mjs` runs during CI builds (`CI=true` or `VERIFY_DOWNLOAD=1`) to verify that the URL resolves. This is why the site and getting-started guide omit the workaround for unsigned builds.

To verify a replacement download on macOS, compare its digest with the release asset and check the downloaded file without opening it:

```sh
dmg=AI-Video-Cataloger-arm64.dmg
shasum -a 256 "$dmg"
codesign --verify --verbose=2 "$dmg"
xcrun stapler validate "$dmg"
spctl --assess --type open --context context:primary-signature -vv "$dmg"
```

## Showcase photography

The ferry, crossing, deck, Vernazza and four traveller portraits are AI-generated illustrations of a fictional trip. Video results use illustrative stills, not playable recordings. The map demo uses locally rendered shaded relief from [Mapzen Terrain Tiles](https://registry.opendata.aws/terrain-tiles/) with illustrative locations. Europe terrain data produced using Copernicus data and information funded by the European Union – EU-DEM layers; SRTM data courtesy of the U.S. Geological Survey. [Data credits](https://github.com/tilezen/joerd/blob/master/docs/attribution.md).

The original filmstrip and other examples use locally cropped, compressed stock photographs under the [Unsplash License](https://unsplash.com/license), not user media. Sources:

- [Jellyfish](https://images.unsplash.com/photo-1532191343016-47bf741b8b3c)
- [Lake](https://images.unsplash.com/photo-1470770841072-f978cf4d019e)
- [Canyon](https://images.unsplash.com/photo-1500530855697-b586d89ba3ee)
- [City](https://images.unsplash.com/photo-1519501025264-65ba15a82390)
- [Forest](https://images.unsplash.com/photo-1473448912268-2022ce9509d8)
- [Sunset](https://images.unsplash.com/photo-1500534623283-312aade485b7)
- [Coast](https://images.unsplash.com/photo-1516483638261-f4dbaf036963)
- [Stars](https://images.unsplash.com/photo-1519681393784-d120267933ba)
- [Harbour at dusk](https://images.unsplash.com/photo-1499678329028-101435549a4e)
- [Sailing](https://images.unsplash.com/photo-1540946485063-a40da27545f8)
- [Boat under the stars](https://images.unsplash.com/photo-1534447677768-be436bb09401)

Large covers use separate high-resolution crops. The Riviera cover uses the Coast source.
