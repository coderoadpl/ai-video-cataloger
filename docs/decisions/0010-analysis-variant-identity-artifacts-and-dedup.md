# ADR-0010: Analysis variants use configuration identity and shared artifacts

Date: 2026-08-03 · Status: accepted (owner decisions, 2026-08-02) · Refines
[architecture.md Delta 3](../architecture.md#delta-3--persistence) and
[ADR-0002](0002-global-catalog-layer.md).

## Context

The catalog previously stored one analysis per content fingerprint. A second
run of the same content was skipped unless `--force` replaced the existing
result, even when the analyzer, transcription source, frame count, output
language, or prompt had changed. Supporting several analyses per file requires
stable configuration identity, artifact reuse without changing the established
name-based paths, and a skip rule that addresses one variant rather than the
whole file.

## Decision

### 1. Configuration identity is closed and content-derived

An analysis variant is identified by `(fingerprint, configId)`. The `configId`
is `cfg_` plus the first 12 hexadecimal characters of SHA-256 over canonical
JSON for a normalized config descriptor. Canonical JSON sorts keys and contains
no insignificant whitespace. Defaults are materialized and legacy analyzer
aliases fold into their explicit provider descriptors before hashing.

The strict descriptor includes:

- analyzer `family`, `providerId`, and the family's result-shaping fields:
  `model` or `modelTag`, `maxImageDetail`, `promptStyle`, and
  `reasoningEffort` where applicable;
- the transcription source: `whisper_mode` and its local model or API endpoint
  and model, or the native Gemini provider and model;
- for `api`, `harness`, and `local`, either `frames` (fixed mode, with no
  mode or rate fields), or `frames_mode: 'rate'` and `frames_rate: {
  interval_seconds, min, max }` (with no `frames`); `gemini-native` and
  translation use neither shape;
- `output_language`;
- `tag_language`, omitted only when it and `output_language` both resolve to
  the literal `auto` token, so those descriptors keep their historical ids;
- `promptVersion`, an integer next to each prompt template that is bumped when
  the template changes.

Fixed remains the default. Existing descriptors, canonical JSON, hashes,
`configId`s, and prompt versions remain unchanged. The inactive fixed count
or rate profile is excluded. The rate profile defaults to one frame per 30
seconds, minimum 3 and maximum 24, and neither new configuration key is
persisted by a read or upgrade.

Secrets and operational settings are excluded. `apiKeyRef` and credential
values cannot enter identity. `whisper_binary_path` is machine-local. `timeout`,
`skip_rename`, `faces_enabled`, `gemini_batch_mode`, and
`gemini_monthly_budget_usd` do not shape the analysis result. `ui_language` is
also excluded even though it supplies the request-time response language when
`output_language` or `tag_language` is the literal `auto` token: stored
descriptors and labels deliberately retain `auto`, and changing the app UI
language never rewrites or rehashes an existing variant. A new config key must
be explicitly classified before it can join or remain outside identity.

The analysis row records the resolved output and tag languages in two nullable,
additive provenance columns alongside that unchanged descriptor identity. For
an automatic dimension, this provenance participates in freshness rather than
identity: a non-forced run is skipped only when the stored resolution matches
the currently resolved app UI language. Explicit language dimensions ignore
the provenance comparison. Rows created before these columns were introduced
have `null` provenance and are treated as current, deliberately avoiding a
surprise mass re-analysis during migration.

Pre-feature analyses use the reserved `legacy` sentinel. The app cannot safely
derive a real configId because their transcription and frame inputs were never
persisted.

### 2. Shared inputs are content-addressed and legacy names project selection

Shared frames and transcripts are stored by fingerprint and the settings that
shape their bytes:

```text
.ai-video-cataloger/artifacts/frames/{fingerprint}/{framesKey}/frame-NNN.jpg
.ai-video-cataloger/artifacts/transcripts/{fingerprint}/{transcriptKey}.txt|.json
```

The frame cache uses the same key function in both modes: fixed and rate
sampling share the same artifact when the fingerprint and requested count
match. After the skip decision, rate sampling probes the source and computes
`min(max, max(min, ceil(duration / interval_seconds)))` for a positive finite
duration. A failed rate probe fails the analysis. If the duration cannot be
determined when frames must be extracted, both modes fail with
`processing_error` (`Could not determine video duration`). Returning the
profile minimum for an unusable duration keeps the count calculator total;
it does not let extraction proceed. The ceiling of 24 bounds the number of
images per request, not their total bytes: frames are extracted at source
resolution, so a local model or a size-limited endpoint may need a lower
maximum. The count follows from the descriptor and source duration but is not
part of `configId`.

Variant-specific outputs are stored separately:

```text
.ai-video-cataloger/variants/{fingerprint}/{configId}/summary.txt|summary.json|debug.log
```

Rate variants record the requested count as `frameCount` in `summary.json`.
Offline consumers use that count, not the current configuration or duration.
An unreadable count leaves the frame path unknown and prevents deletion of
potentially shared frames. Fixed summaries stay unchanged.

The established `frames/{base}/`, `transcripts/{base}.txt`, and
`summaries/{base}.*` paths project the selected variant. Projection uses hard
links with a copy fallback and is replaced atomically when selection changes.
A `legacy` variant carries no artifacts, so it cannot be projected; processing
a new configuration for such a file takes selection instead of leaving the
name-based paths empty.

This is chosen over variant-only directories with legacy names pinned to the
first result, because those names would stop meaning the file's active analysis.
It is also chosen over keeping a complete input copy inside every variant,
because repeated frame extraction and transcription would waste storage and
repeat the most expensive pipeline work.

### 3. Deduplication and force operate per pair

The global-index skip is evaluated on `(fingerprint, configId)`. A run skips
when that pair exists and any automatic language dimensions are current under
the provenance rule above. Changing the UI language therefore re-runs an
automatic descriptor and replaces that same pair without creating a new
identity; explicit language descriptors remain skipped. A different configId
for the same content runs and adds another variant. `--force` bypasses the
skip and replaces only the addressed pair; it does not delete or overwrite
other variants.

This is chosen over fingerprint-only skipping, which would require `--force`
for every new configuration and would destroy the previous result. An
interactive prompt is not an option because processing has a non-interactive
NDJSON contract. The CLI therefore remains single-configuration-per-run;
multiple variants come from multiple runs.

## Consequences

- Configuration identity is portable and deterministic, with golden vectors
  guarding it from accidental drift. Changing only `output_language`,
  `tag_language`, or `promptVersion` intentionally creates a new variant.
- Changing `ui_language` re-analyzes only rows whose corresponding descriptor
  language is automatic and whose non-null resolved provenance is stale; it
  does not change `configId`.
- Files remain one row per fingerprint, so duplicate copies of the same content
  share their variant set and explicit selection.
- Shared inputs are reused only after their key and on-disk presence are
  verified. Removing a variant removes a shared artifact only after its last
  reference disappears.
- Search and the name-based paths expose exactly the resolved selected variant.
- A script that assumed every second run of the same content was a no-op now
  sees processing when the configuration changed. Existing NDJSON changes are
  additive so consumers that ignore unknown fields and steps continue to work.
