# PRD: Local Pet Recognition & People / Pets Catalog

## 1. Introduction / Overview

AI Video Cataloger currently detects and groups human faces across videos and photos locally using ONNX Runtime (`YuNet` + `SFace`). Users who catalog family libraries frequently want to browse, name, merge, and search their household pets (dogs and cats) with the same privacy-preserving local workflow — without uploading media to cloud photo services and without running external Python tools.

This feature extends the existing local ONNX subject pipeline and `people` / `face_observations` catalog schema (`SubjectKind = 'face' | 'pet'`) to support **100% offline, Apache-2.0-licensed pet detection and individual pet grouping** across both photos and videos. Pets reuse the proven clustering, naming, merging, pair-review, collection filtering, and full-text search primitives while keeping their own isolated model pack, embedding space (384-d vs 128-d), index state, clustering thresholds, and purge controls.

---

## 2. Goals

- Ship a **permissively licensed (Apache-2.0), 100% local ONNX pet recognition pipeline** running on the existing `onnxruntime-node` dependency — zero Python, zero cloud APIs, zero AGPL or CC-BY-NC weights.
- Detect dogs and cats reliably across both photos (over existing proxies) and videos (over extracted frames) with near-zero false positives on non-pet scenes.
- Group recurring household pets into browsable, nameable, mergeable clusters in the desktop app and CLI while **never mixing pet and human face vectors, clusters, pair reviews, or index state**.
- Provide calibrated pet-specific clustering constants and a **Pair Review ("Same pet?" / "Ten sam zwierzak?")** confirmation workflow so users converge to high household-pet recall without silently merging unfamiliar lookalike animals.
- Keep pet recognition **strictly opt-in** (`pets_enabled`, default `false`) with an independent downloadable model pack (~124 MiB total, SHA-256 pinned), zero overhead when disabled, and lossless database migrations.

---

## 3. User Stories

Every story is RED-first (failing test observed before production code) and must end with `pnpm run check` and `pnpm run smoke` green. Phasing follows the repo versioning policy (patch bump + `CHANGELOG.md` `[Unreleased]` entry per shipped wave).

### US-001: Architecture record, domain types, and pinned pet ONNX artifacts (Phase P0/P1)
**Description:** As a developer, I need `SubjectKind` extended to `'face' | 'pet'`, per-kind embedding dimensions, calibrated `PET_CLUSTERING` constants, and SHA-256-pinned Apache-2.0 pet model artifacts so all downstream layers enforce kind isolation at compile time and runtime.

**Acceptance Criteria:**
- [ ] Add [ADR-0024](../docs/decisions/0024-local-pet-recognition.md) documenting the Apache-2.0 ONNX model selection, embedding isolation, per-kind clustering constants, and database migration strategy before production code lands.
- [ ] Extend `SUBJECT_KINDS` in `core/domain/faces.ts` to `['face', 'pet'] as const` and add `PET_SPECIES = ['dog', 'cat'] as const`.
- [ ] Define `PET_EMBEDDING_DIM = 384`, `EMBEDDING_DIM_BY_KIND = { face: 128, pet: 384 } as const`, `PET_ENGINE_VERSION = 1`, `PET_QUALITY`, and `PET_CLUSTERING` (`reviewBandMin: 0.20`, `clusterCutSimilarity: 0.35`, `minStrongFraction: 0.30`, `autoAssignSimilarity: 0.60`, `autoAssignMargin: 0.08`, `newClusterSimilarity: 0.35`, `newClusterMinObservations: 2`).
- [ ] Update `personSchema` and `faceObservationSchema` to validate `embedding.length === EMBEDDING_DIM_BY_KIND[kind]` and optional `species: petSpeciesSchema.nullable()` (always `null` for `kind === 'face'`).
- [ ] Parameterize `clusterFaceObservations`, `planFaceIdentitiesIncremental`, `classifyFace`, and `findNewClusterSeed` by kind-specific thresholds + embedding dimension, and enforce automatic same-photo `cannot-link` and cross-species (`dog !== cat`) `cannot-link` for `kind === 'pet'`.
- [ ] Register `'pet-detector/dfine-s-coco'` and `'pet-embedder/dinov2-small'` in `FILE_ARTIFACTS` (`core/domain/models.ts`) with pinned URLs, exact byte counts, SHA-256 digests, and `license: 'Apache-2.0'`.
- [ ] Add `pets_enabled` (boolean, default `false`) to `core/domain/config.ts` (`CONFIG_KEYS` and `APP_GLOBAL_CONFIG_KEYS`).
- [ ] Unit tests verify kind-mismatched embedding lengths are rejected by Zod, pet clustering respects `PET_CLUSTERING` + same-photo/species `cannot-link`, and human face clustering tests remain byte-for-byte identical.
- [ ] `pnpm run check` and `pnpm run smoke` pass.

### US-002: Lossless DB migrations and kind-scoped catalog/photo store operations (Phase P1)
**Description:** As a developer, I need isolated pet index-state tables and kind-aware catalog queries so pet indexing, reclustering, merging, and purging never corrupt or reset existing human face data.

**Acceptance Criteria:**
- [ ] Migrate `catalog.db` (`GLOBAL_CATALOG_SCHEMA_VERSION` 19 → 20):
  - Add nullable `species TEXT` column to `face_observations`.
  - Add `pet_index_state (fingerprint TEXT PRIMARY KEY, completed_at TEXT NOT NULL, engine_version INTEGER NOT NULL, FOREIGN KEY (fingerprint) REFERENCES files(fingerprint) ON DELETE CASCADE)`.
  - Add index `idx_people_kind ON people(kind)` and `idx_face_observations_kind ON face_observations(kind)`.
- [ ] Migrate `photos.db` (`PHOTOS_SCHEMA_VERSION` 7 → 8):
  - Add `photo_pet_index_state (fingerprint TEXT PRIMARY KEY, completed_at TEXT NOT NULL, engine_version INTEGER NOT NULL)` and `idx_photo_pet_index_engine`.
- [ ] Lossless migration probe tests prove existing V19 `catalog.db` and v7 `photos.db` fixtures migrate with all human `people`, `face_observations`, `face_index_state`, and `photo_face_index_state` rows untouched.
- [ ] `blobToEmbedding` reads variable float32 length matching `EMBEDDING_DIM_BY_KIND[kind]`.
- [ ] `mergePeople` rejects cross-kind merges (`from.kind !== to.kind`) with a structured `AppError` (`validation` or `conflict`).
- [ ] `replaceFaceClustering`, `purgeFaces`, and pair-candidate queries accept a required `kind: SubjectKind` parameter so reclustering, pair review, and purging `'pet'` never touch `'face'` rows (and vice versa).
- [ ] `pnpm run check` and `pnpm run smoke` pass.

### US-003: Local ONNX pet engine adapter (`D-FINE-S` + `DINOv2-small`) (Phase P2)
**Description:** As a user, I want the desktop app and CLI to detect dogs and cats and compute visual identity embeddings locally using ONNX Runtime without installing Python or third-party runtimes.

**Acceptance Criteria:**
- [ ] Implement `OnnxPetEngineAdapter` (under `adapters/pets/` or alongside `adapters/faces/`) implementing a clean `PetEnginePort` in `core/server/ports.ts`.
- [ ] Detector preprocessing for `D-FINE-S COCO fp32`: decode RGB frame via existing `FfmpegMediaAdapter`, plain resize to `640×640` (no letterbox), normalize `pixel / 255.0` (no mean/std), feed `pixel_values [1, 3, 640, 640]`, apply sigmoid to `logits [1, 300, 80]`, retain COCO classes `cat = 15` and `dog = 16` with score `>= 0.55` and min box dimension `>= 48 px`, run class-agnostic NMS at `IoU = 0.50`, and decode `pred_boxes [1, 300, 4]` (`cx, cy, w, h` normalized `0–1`).
- [ ] Embedder preprocessing for `DINOv2-small fp32`: extract tight pet bbox crop (`0%` margin), aspect-preserving letterbox resize to `224×224` padded with ImageNet mean grey `(124, 116, 104)`, RGB `/ 255.0` + ImageNet mean `[0.485, 0.456, 0.406]` / std `[0.229, 0.224, 0.225]`, feed `pixel_values [1, 3, 224, 224]`, extract CLS token `last_hidden_state[:, 0, :]` (384 floats), and L2-normalize.
- [ ] Write per-observation pet crops (`160 px` max edge JPEG) under `~/.ai-video-cataloger/pets/obs/<fingerprint>/<frameIndex>-<detectionIndex>.jpg` with `obsId = <fingerprint>:pet:<frameIndex>:<detectionIndex>`.
- [ ] Unit tests with fake `OrtSessionFactory` verify D-FINE sigmoid/NMS/class filtering, DINOv2 letterbox padding + ImageNet normalization + CLS L2-normalization, and artifact availability checks.
- [ ] `pnpm run check` and `pnpm run smoke` pass.

### US-004: Pet indexing, reclustering, management use-cases, and HTTP contract (Phase P2/P3)
**Description:** As a user, I want pet indexing across videos and photos, pet reclustering, naming, merging, forgetting, purging, and automatic best-effort chaining during `drive` and `photos process`.

**Acceptance Criteria:**
- [ ] Add pet model artifact endpoints and use-cases mirroring faces: `GET /api/models/pets`, `POST /api/models/pets/install`, `DELETE /api/models/pets`.
- [ ] Add pet indexing & management routes in `core/contract/routes.ts` (either under `/api/pets/*` or parameterized `?kind=face|pet` where additive and backwards-compatible — see Decision D4):
  - `GET /api/pets/status` (mirrors `facesStatus`: `enabled`, `artifactsInstalled`, `videosIndexed`, `photosWithPets`, `photosProcessed`, `staleVideoFiles`, `stalePhotoFiles`, `petCount`, `observationCount`)
  - `POST /api/pets/index` (indexes both video frames and photo proxies under a root, marks zero-pet files complete in `pet_index_state` / `photo_pet_index_state`, uses dedicated `resourceKey: 'faces-write'`)
  - `POST /api/pets/recluster` (reclusters ONLY `kind === 'pet'` with `PET_CLUSTERING` + automatic same-photo & cross-species `cannot-link`)
  - `POST /api/pets/purge` (deletes ONLY `kind === 'pet'` rows, crops under `pets/obs/`, and pet index state)
- [ ] `GET /api/faces/people` returns `kind: 'face' | 'pet'` (and optional `species`) on every item, with optional `?kind=face|pet|all` filter (default `'all'` for backwards compatibility with existing callers; existing human-only tests continue passing).
- [ ] `GET /api/faces/pairs` and `POST /api/faces/pairs/decide` accept `kind: 'face' | 'pet'` (default `'face'`) and generate pet pair candidates within the pet review band (`[0.20, 0.60)`), strictly excluding cross-kind and cross-species pairs.
- [ ] Naming or merging a pet syncs its `displayName` into video `search_documents_fts`, and collection filtering by `people=<personId>` works identically for both humans and pets across videos and photos.
- [ ] `drive` and `photos process` auto-chain the pet indexing pass best-effort when `pets_enabled === true` and pet models are installed (ADR-0011 skip-event semantics; opt-out via `--skip-pets`).
- [ ] `pnpm run check` and `pnpm run smoke` pass.

### US-005: CLI commands for pets & pet models (Phase P3)
**Description:** As a CLI user, I want `models pets` and `pets` subcommands with the same NDJSON event contract and taxonomy exit codes as `faces`.

**Acceptance Criteria:**
- [ ] Add `ai-video-cataloger models pets status|install|remove` mirroring `models faces`.
- [ ] Add `ai-video-cataloger pets status|index|recluster|list|name|merge|forget|purge` mirroring `faces`.
- [ ] Add `--skip-pets` flag to `drive` and `photos process` (matching `--skip-faces`).
- [ ] Smoke tests exercise `models pets status` and `pets status` against the in-process app, asserting JSON envelope shapes and exit codes.
- [ ] `pnpm run check` and `pnpm run smoke` pass.

### US-006: Settings & Model Manager UI for pet recognition (Phase P4)
**Description:** As a desktop user, I want to opt into local pet recognition and download/remove the Apache-2.0 pet model pack (~124 MiB) from Settings and Model Manager.

**Acceptance Criteria:**
- [ ] Add a **Pet recognition (opt-in)** toggle (`pets_enabled`) in Settings right alongside the existing face grouping controls, with clear localized copy (PL + EN) explaining that processing stays 100% local and detects dogs & cats.
- [ ] Show pet model pack status (installed / missing, disk size ~124 MiB, Apache-2.0, Install / Remove buttons with progress) in Model Manager and/or Settings, matching the face model install UX.
- [ ] Disabling `pets_enabled` does not delete existing pet clusters; purging pets requires explicit confirmation dialog and leaves human face data untouched.
- [ ] All renderer calls go through bound actions (`apps/web/src/api.ts`); no raw `fetch`/`ipcRenderer`, no inline query keys.
- [ ] `pnpm run check` and `pnpm run smoke` pass.
- [ ] Verified in the running app (skills `run` / `codex-computer-use`).

### US-007: People & Pets catalog view, Pair Review, and Collection integration (Phase P4)
**Description:** As a desktop user, I want to switch cleanly between People and Pets in the People & Pets tab, review suggested pet merges ("Same pet?"), name/merge/forget pets, and filter my Collection by any pet.

**Acceptance Criteria:**
- [ ] Update the People view (`apps/web/src/features/people/PeopleView.tsx`) to support a segmented kind toggle (**Osoby** / **Zwierzęta** in PL; **People** / **Pets** in EN) with item counts on each pill.
  - When `pets_enabled` is `false` and zero pet clusters exist, default to **Osoby** and keep the header uncluttered (no broken empty pet banner).
  - When `pets_enabled` is `true` or at least one `kind === 'pet'` exists, display the **Osoby | Zwierzęta** switcher clearly.
- [ ] In the **Zwierzęta / Pets** view:
  - Cards show pet crops, name (or localized fallback e.g. `Zwierzak 1` / `Pet 1`), photo/video counts, rename/merge/forget/hide/trash menu actions, and click-through to Collection filtered by that pet.
  - Header exposes **Indeksuj zwierzęta** / **Przegrupuj** and **Sprawdź podobne zwierzęta** (opening `PairReview` scoped to `kind: 'pet'` with localized pet copy: `Ten sam zwierzak?` / `Same pet?`).
  - Multi-select merge only allows merging subjects of the same `kind`.
- [ ] Collection sidebar facets and photo/video detail panels display named/detected pets cleanly alongside or below people, and clicking a pet filters the Collection across both photos and videos.
- [ ] Update `apps/web/visual.html` harness and `visual/__screenshots__/` baselines if visual layout shifts (two-step commit per ADR-0005).
- [ ] Add a real-UI e2e test (`pnpm run test:e2e:pets` or pet leg in `test:e2e:people`) driving the Pets toggle, indexing/seeded pet cards, rename, merge, and pair review through real clicks.
- [ ] `pnpm run check`, `pnpm run smoke`, and `pnpm run test:e2e:prerelease` pass.
- [ ] Verified in the running app (skills `run` / `codex-computer-use`).

---

## 4. Functional Requirements

- **FR-1:** `SubjectKind` must be `'face' | 'pet'`. Every `people` row and `face_observations` row must store its `kind`.
- **FR-2:** Embedding dimensionality must be enforced per `kind`: `128` floats (512 bytes) for `'face'`, `384` floats (1,536 bytes) for `'pet'`. Cross-kind cosine comparison must never occur.
- **FR-3:** Pet detection must use `D-FINE-S COCO fp32` (`onnx-community/dfine_s_coco-ONNX`, Apache-2.0) at confidence threshold `0.55`, minimum box size `48 px`, COCO contiguous classes `cat = 15` and `dog = 16`, and class-agnostic NMS `IoU = 0.50`.
- **FR-4:** Pet embedding extraction must use `DINOv2-small fp32` (`onnx-community/dinov2-small`, Apache-2.0), CLS token (`last_hidden_state[:, 0, :]`), L2-normalized, over a tight bounding-box crop aspect-preserving letterboxed to `224×224` with RGB pad `(124, 116, 104)` and ImageNet mean/std normalization.
- **FR-5:** Both pet ONNX artifacts must be downloaded on demand via `ModelDownloadPort` with SHA-256 verification and stored in the app's managed model directory (never bundled inside the DMG).
- **FR-6:** Pet observations must store `obsId = <fingerprint>:pet:<frameIndex>:<detectionIndex>`, `species = 'dog' | 'cat'`, normalized `0–1` `bbox_json`, and crop files under `~/.ai-video-cataloger/pets/obs/<fingerprint>/<frameIndex>-<detectionIndex>.jpg`.
- **FR-7:** Pet clustering must use `PET_CLUSTERING` constants (`reviewBandMin = 0.20`, `clusterCutSimilarity = 0.35`, `minStrongFraction = 0.30`, `autoAssignSimilarity = 0.60`, `autoAssignMargin = 0.08`, `newClusterSimilarity = 0.35`, `newClusterMinObservations = 2`) rather than `FACE_CLUSTERING`.
- **FR-8:** Pet clustering and incremental assignment must automatically inject hard `cannot-link` constraints between (a) distinct pet detections on the same photo (`media === 'photo'`, same `fingerprint`) and (b) detections with different `species` (`dog` vs `cat`).
- **FR-9:** Incremental pet auto-assignment must never auto-assign an observation below `0.60` cosine similarity or with runner-up margin below `0.08`; candidates in `[0.20, 0.60)` must remain unassigned or seed conservative clusters surfaced through Pair Review.
- **FR-10:** Pet index progress must be tracked independently in `pet_index_state` (`catalog.db`) and `photo_pet_index_state` (`photos.db`) gated by `PET_ENGINE_VERSION = 1`, recording completion even when zero pets are detected in a file.
- **FR-11:** Reclustering, pair review, and purging must be strictly scoped by `kind`: operating on `'pet'` must never delete, rename, re-ID, or alter `'face'` records or crops (and vice versa).
- **FR-12:** Merging two subjects with different `kind` values must fail cleanly with an `AppError`.
- **FR-13:** `pets_enabled` must default to `false`. When disabled, `drive` and `photos process` must perform zero pet inference and emit no error.
- **FR-14:** When `pets_enabled` is `true` and pet models are installed, `drive` and `photos process` must auto-chain pet indexing best-effort unless `--skip-pets` is passed.
- **FR-15:** The People view must expose an `Osoby` / `Zwierzęta` (EN: `People` / `Pets`) switcher whenever `pets_enabled` is `true` or at least one pet exists, with localized fallback labels (`Zwierzak N` / `Pet N`) and pet-specific Pair Review copy (`Ten sam zwierzak?` / `Same pet?`).
- **FR-16:** Named pets must be searchable via full-text search and filterable in Collection across both videos and photos using the existing person/subject filter mechanics.
- **FR-17:** All new UI strings must be localized in both Polish and English (`apps/web/src/i18n/dictionary.ts`).
- **FR-18:** Existing human-only API callers, CLI scripts, and databases must continue working without breaking changes.

---

## 5. Non-Goals (Out of Scope)

- **No wildlife / exotic species** beyond domestic `dog` and `cat` in v1 (COCO classes `bird`, `horse`, `sheep`, `cow` are excluded to avoid noisy scenery/farm clusters; can be added later as an optional setting).
- **No dedicated pet-face keypoint alignment model** in v1 (tight full-body/head bbox from D-FINE-S + DINOv2-small letterbox already achieves 0.929 AUC between distinct household pets without maintaining a custom-trained detector).
- **No cloud APIs, Python runtimes, or non-commercial weights** (specifically excluding AGPL Ultralytics YOLO and CC-BY-NC MegaDescriptor).
- **No automatic cross-species or breed classification UI** beyond storing `species: 'dog' | 'cat'` internally for `cannot-link` and optional display.
- **No native SwiftUI (`macos/`) pet UI changes** in this PRD — the read-only prototype under `macos/` should only be checked to ensure it does not crash if `people` contains `kind = 'pet'` rows; dedicated SwiftUI pet tabs are a separate follow-up.
- **No migration of third-party external pet tags** into synthetic pet observations without bounding boxes.

---

## 6. Design Considerations

- **Navigation footprint:** Reuse the existing People navigation slot (label updated to **Osoby i zwierzęta** / **People & Pets** when pets are enabled, or **Osoby** with an internal **Osoby | Zwierzęta** segmented control) rather than adding a fourth top-level library tab.
- **Reused components:** `PeopleGrid`, `PeopleHeaderActions`, `PairReview`, `MediaFilterToggle`, `ConfirmDialog`, `TrashConfirmationDialog`, and `ModelManagerModal` should be parameterized by `kind: SubjectKind` rather than duplicated.
- **Expectation setting in UI copy:** Because visual embeddings for animals naturally split a single pet across lighting/pose variations into 2–3 initial clusters, the empty/banner helper text in the Pets view should gently guide users to name and merge their pet's top 2–3 clusters (or click **Sprawdź podobne zwierzęta**) to lock in high-accuracy grouping.
- **Crop framing:** Use `object-fit: cover` on pet cards (matching `PeopleGrid`) with the tight D-FINE-S crop (`160 px` max edge).

---

## 7. Technical Considerations

### Verified Apache-2.0 ONNX Models (Benchmarked on `onnxruntime` CPU)

An internal multi-pet evaluation benchmark (covering two distinct household dogs, multi-pet co-occurrence frames, unfamiliar same-species lookalikes, and non-pet negative scenes on `onnxruntime` CPU) established the exact model and precision choices:

| Artifact ID | Model | License | Exact Bytes | Pinned URL | SHA-256 | CPU Latency |
|---|---|---|---|---|---|---|
| `pet-detector/dfine-s-coco` | D-FINE-S COCO fp32 | Apache-2.0 | `41,535,197` | `https://huggingface.co/onnx-community/dfine_s_coco-ONNX/resolve/a3cf03147a9b86c78475139115c8ac142577352d/onnx/model.onnx` | `cd8a49a945feda6d28c6304ae8ae85c2759ba1d78a5a83a22c5ce8db82ef7238` | ~90 ms/image |
| `pet-embedder/dinov2-small` | DINOv2-small fp32 | Apache-2.0 | `88,532,934` | `https://huggingface.co/onnx-community/dinov2-small/resolve/8b1f705a3a7f6f062f6bdd21986c1583d3ef105d/onnx/model.onnx` | `f22797eabf810a75e41de68d378541ebea372122b25c4ce3ef25ff618250c20a` | ~41 ms/crop |

**Critical runtime findings from the benchmark (MUST be preserved by implementation):**
1. **Use `fp32` for both models — do NOT swap to `fp16` or `int8`:**
   - `D-FINE-S fp16` returned **0 detections** on `onnxruntime` CPU.
   - `D-FINE-S uint8` was slower (117 ms vs 90 ms) with lower recall.
   - `DINOv2-small int8` fails to load (`ConvInteger` operator unimplemented in CPU provider), and `fp16` is slower on CPU (50 ms vs 41 ms) for identical embeddings.
2. **D-FINE-S outperformed YOLOX-S and RT-DETRv2-R18:** 100% recall on target household pets, 90–95% ≥2-pet detection on co-occurrence frames, and 0 false positives on negative scenes across thresholds `0.45–0.65` (recommended default: `0.55`), whereas YOLOX-S missed 4–7% of pets and RT-DETRv2-R18 took 154 ms/image.
3. **Crop & embedding recipe:** Tight pet bbox (0% margin) + aspect-preserving letterbox to `224×224` with ImageNet mean grey `(124, 116, 104)` + `DINOv2-small` CLS token (`[:, 0]`) achieved **0.929 ROC-AUC** between distinct household pets (outperforming square +8% margin crops at 0.921, and matching DINOv2-base 0.943 at 1/4 the model size and 1/3 the latency).
4. **Why pet clustering constants MUST differ from face constants:**
   - At face thresholds (`0.45–0.75`), DINOv2-small pet clusters over-fragment (recall drops to 0.38–0.58).
   - At `reviewBandMin = 0.20`, `clusterCutSimilarity = 0.35`, `minStrongFraction = 0.30` with same-photo `cannot-link`, distinct household pets achieve **0 cross-pet false merges** and **0.62–0.80 recall / 0.82–0.83 purity**, and nearest-centroid assignment reaches **98% accuracy** once a user names/merges 3–10 examples.
   - Unfamiliar same-breed/same-coat animals can score `0.55–0.73` against a household pet centroid; keeping `autoAssignSimilarity = 0.60` (and surfacing `[0.20, 0.60)` in Pair Review rather than auto-merging) prevents silent contamination.

### Key Codebase Integration Sites

| Area | Primary Files |
|---|---|
| Domain types, schemas, clustering | `core/domain/faces.ts`, `core/domain/models.ts`, `core/domain/config.ts`, `core/domain/global-catalog.ts` |
| Ports & use-cases | `core/server/ports.ts`, `core/server/usecases/faces.ts`, `core/server/usecases/models.ts`, `core/server/usecases/photos.ts`, `core/server/usecases/collection.ts` |
| HTTP contract & server | `core/contract/routes.ts`, `apps/server/src/` |
| ONNX adapter | `adapters/faces/index.ts`, new `adapters/pets/index.ts` |
| SQLite schemas & migrations | `adapters/db/global-catalog-schema.ts`, `adapters/db/global-catalog.ts`, `adapters/db/photos-schema.ts`, `adapters/db/photos-store.ts` |
| CLI | `apps/cli/src/main.ts` |
| Desktop UI & i18n | `apps/web/src/features/people/`, `apps/web/src/features/models/`, `apps/web/src/features/settings/`, `apps/web/src/features/collection/`, `apps/web/src/i18n/dictionary.ts` |

### Performance & Packaging Constraints
- Pet models total ~124 MiB on disk and are downloaded on demand (same as YuNet/SFace and Whisper) so the macOS DMG size does not grow.
- `pnpm run verify:package` remains green (no new native binaries beyond the existing `onnxruntime-node` binding).
- `planFaceIdentitiesIncremental` yielding (`#166`) applies equally to pet clustering so large libraries stay responsive.

---

## 8. Success Metrics

- **Detection quality:** ≥95% detection recall on clear dog/cat photos and ≤2% false-positive rate on non-pet scenes at `score >= 0.55`.
- **Identity separation:** 0 cross-pet false merges on multi-pet co-occurrence frames (enforced by same-photo `cannot-link`), 0 cross-species (`dog` ↔ `cat`) merges, and 0 cross-kind (`face` ↔ `pet`) merges.
- **Zero regression on human faces:** 100% of existing face indexing, clustering, migration, and pair-review tests pass unchanged; enabling, reclustering, or purging pets leaves human clusters intact.
- **Performance:** ≤150 ms/photo median total pet inference time (detection + 1 crop embedding) on Apple Silicon CPU; 0 ms overhead when `pets_enabled = false`.
- **Gate compliance:** `pnpm run check`, `pnpm run smoke`, `pnpm run test:e2e:prerelease`, and `pnpm run verify:package` all pass cleanly.

---

## 9. Decisions Taken for the Owner

- **D1. Scope of species in v1:** `dog` and `cat` only (alternatives: A dogs only, B all COCO animals including bird/horse/sheep/cow). Why: covers the vast majority of household pets while avoiding farm/scenery noise; easy to expand via a config list later. Revert: `"cofnij D1 → wszystkie zwierzęta COCO"`.
- **D2. Model pack selection & precision:** `D-FINE-S COCO fp32` + `DINOv2-small fp32` (alternatives: A YOLOX-S + DINOv2-small, B D-FINE-S + DINOv2-base, C quantized fp16/int8). Why: benchmarked 100% recall / 0 FP with Apache-2.0 license and pinned HuggingFace ONNX URLs; fp16 D-FINE-S returned 0 detections and int8 DINOv2-small failed to load on `onnxruntime` CPU; DINOv2-base gave only +0.014 AUC at 4× disk size. Revert: `"cofnij D2 → YOLOX-S"` or `"cofnij D2 → DINOv2-base"`.
- **D3. Opt-in toggle & default:** Independent `pets_enabled` config key defaulting to `false` (alternatives: A tied to `faces_enabled`, B enabled by default). Why: avoids forcing a 124 MiB download and ~130 ms/photo inference on users who only want human faces. Revert: `"cofnij D3 → połącz z faces_enabled"`.
- **D4. Storage & API architecture:** Extend existing `people` / `face_observations` tables with `kind = 'pet'` + nullable `species`, plus separate `pet_index_state` / `photo_pet_index_state` tables and dedicated `/api/pets/*` lifecycle endpoints while sharing `/api/faces/people` (with `?kind=`) and `/api/faces/pairs` (with `kind`) (alternatives: A fully duplicated `pets` / `pet_observations` tables, B shared `face_index_state` with composite PK). Why: reuses the entire Collection filter, FTS4, rename, merge, hide/trash, and Pair Review stack while keeping human index state and purge completely isolated and lossless. Revert: `"cofnij D4 → osobne tabele pets"`.
- **D5. UI placement:** Keep a single People & Pets navigation destination with an internal **Osoby | Zwierzęta** (**People | Pets**) segmented switcher (alternatives: A separate top-level "Zwierzęta" tab in the main header, B mixed single list without a switcher). Why: keeps top-bar navigation uncluttered and cleanly separates human and pet pair-review/recluster workflows. Revert: `"cofnij D5 → osobna zakładka w nawigacji"`.
- **D6. Native macOS SwiftUI prototype (`macos/`):** Out of scope for v1 except verifying read-only compatibility when `kind = 'pet'` rows exist (alternatives: A build SwiftUI pet tabs in the same wave). Why: keeps the Electron + CLI feature focused and shippable in tight phases. Revert: `"cofnij D6 → dołącz SwiftUI"`.
