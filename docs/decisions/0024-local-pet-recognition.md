# ADR-0024: Pets share the identity pool with people but never its evidence

Date: 2026-12-26 · Status: accepted · Refines [ADR-0012](0012-face-clustering-symmetry-and-recluster.md), [ADR-0011](0011-faces-pass-in-drive-runs.md), [ADR-0016](0016-photos-catalog-foundations.md), [ADR-0018](0018-unified-people.md)

## Context

The catalog recognizes human faces only: `subjectKindSchema` is a one-member enum, every
embedding is 128 floats, and every clustering, purge and pair-review query assumes that a
row in `people` or `face_observations` is human. Dogs and cats are the next most frequent
recurring subject in home libraries, and the specification
([tasks/prd-pet-recognition.md](../../tasks/prd-pet-recognition.md)) asks for the same
find, name, merge and filter flow for them, local and offline.

Three facts shape the design:

- YuNet and SFace do not see animals. A pet needs its own detector and its own embedding
  space, and a cosine between the two spaces is a meaningless number, not a low one.
- A general visual embedding separates individual animals far less sharply than SFace
  separates people. At face thresholds the clusters of one animal fragment; at pet
  thresholds two different people would collapse into one.
- Existing catalogs carry names and pair decisions the owner made by hand. Nothing that
  happens to a pet may re-mint, rename or delete a human identity.

## Decision

- **Models are pinned, Apache-2.0, fp32 and downloaded on demand.** Detection is D-FINE-S
  trained on COCO (`pet-detector/dfine-s-coco`, 41,535,197 bytes), embedding is
  DINOv2-small (`pet-embedder/dinov2-small`, 88,532,934 bytes). Both are ordinary
  `FILE_ARTIFACTS` entries with a revision-pinned URL and a SHA-256, never part of the
  DMG. The precision is part of the decision: on the CPU provider of `onnxruntime` the
  fp16 detector returns no detections, the quantized detector is slower with lower recall,
  and the int8 embedder does not load.
- **The preprocessing is part of the model.** Detector: plain resize to 640×640, scaled to
  0–1, sigmoid over the class logits, COCO contiguous classes cat = 15 and dog = 16,
  class-agnostic NMS at IoU 0.50, score at least 0.55, box at least 48 px. Embedder: tight
  box without margin, aspect-preserving letterbox to 224×224 padded with (124, 116, 104),
  ImageNet normalization, CLS token, L2-normalized to 384 floats. Changing any of these
  bumps `PET_ENGINE_VERSION`.
- **One identity pool, a mandatory kind.** Pets are rows of the existing `people` and
  `face_observations` tables with `kind = 'pet'`, so naming, search, facets, hiding and
  trash keep one implementation. `EMBEDDING_DIM_BY_KIND` fixes the dimension per kind and
  the schemas reject a mismatch. Every store operation that reads the pool for clustering,
  rebuilds it, purges it or lists its pair decisions takes a **required** `kind`; a caller
  that forgets it does not compile. A merge across kinds is a `validation` error.
- **Identifiers do not collide.** A pet observation is
  `<fingerprint>:pet:<frame>:<detection>`, and a pet identity minted from it starts with
  `pet-` where a human one starts with `person-`. Crops live under `pets/obs/`, next to
  `faces/obs/`.
- **Thresholds are a profile per kind.** The clustering functions take a profile holding the
  thresholds and the embedding dimension; the face profile is the default and holds today's
  constants, so human results are unchanged. `PET_CLUSTERING` cuts at 0.35 with a strong
  fraction of 0.30, reviews from 0.20, and assigns incrementally only from 0.60 with a
  margin of 0.08. Unfamiliar animals of a similar coat reach the band just below 0.60, so
  that band goes to pair review instead of being assigned silently.
- **Two constraints are automatic for pets.** Two detections on one photo are two animals,
  and a dog is never a cat. Both are hard `cannot-link` constraints applied inside
  clustering. They are derived, not stored: they are not decisions, are not counted as
  applied or conflicting decisions, and the same-photo rule does not extend to video,
  where consecutive frames show the same animal. An explicit "same" decision on a pair
  that these rules forbid loses to the rule.
- **Index progress is separate.** `pet_index_state` in `catalog.db` and
  `photo_pet_index_state` in `photos.db` record completion per file and engine version,
  including files without a pet. Enabling pets never re-indexes a face, and a pet engine
  bump never purges one.
- **The migrations only add.** `catalog.db` V19 → V20 adds a nullable
  `face_observations.species`, `pet_index_state` and two indexes on `kind`; `photos.db`
  v7 → v8 adds `photo_pet_index_state` and its engine index. No existing row is rewritten.
- **Opt-in, app-global.** `pets_enabled` defaults to `false`, ignores folder overrides like
  `faces_enabled`, and is independent of it. When it is on and both models are installed, a
  drive run and a photos run chain the pet pass best-effort, with the ADR-0011 semantics
  and a `--skip-pets` flag.
- **The model pack is locked while it is read.** A pet pass claims `faces-write` first and
  the pet pack second, so removing the pack during a pass or a download is a `conflict`
  instead of deleting files under a loaded session, and a pass started during a download
  waits for it (`pets_waiting`). A pass in another process is seen through the catalog lease
  it holds: the removal takes that lease too and answers `conflict` when it cannot.
- **Stored pets outlive the switch.** `pets_enabled` gates indexing and regrouping. Listing,
  naming, merging, forgetting, purging and pair review also work while any pet data is
  stored, so switching recognition off never strands it. People keep the `faces_enabled` gate.
- **People operations gate on the target.** Naming, merging and forgetting check the switch
  of the kind the target belongs to, so pets work with faces off. A caller that means one kind,
  such as a CLI command group, names it, and a target of the other kind is a `validation` error. The species of a pet is
  the most frequent one among its observations, so a cat merged by hand into a dog, which
  repairs a detector mistake, keeps one species. The merge is allowed, but the next regroup
  separates the two again by the rule above.
- **Pair review of pets uses the centroid.** A pair is offered when the similarity of the
  two centroids is at least 0.20 and below 0.60; a single similar frame does not pull in a
  pair from below, and pairs from 0.60 are left to regrouping or a manual merge.
  `faces_pair_scope` does not apply.
- **A disabled pet pass is silent.** With `pets_enabled` off neither a drive run nor a
  photos run reports a pet event, so the output of existing setups does not change.

## Alternatives rejected

- **Separate `pets` and `pet_observations` tables.** Clean isolation, but it duplicates
  search synchronization, facets, trash, hiding and pair review, and every later fix has to
  land twice. The required `kind` parameter gives the isolation without the copy.
- **One threshold set for both kinds.** Any value that holds one animal together merges
  different people.
- **Ultralytics YOLO or MegaDescriptor weights.** Their AGPL and non-commercial licenses do
  not fit the distribution of this app.
- **YOLOX-S or RT-DETRv2-R18 as the detector.** The first missed more animals in the
  evaluation, the second was markedly slower with no gain.
- **DINOv2-base as the embedder.** Marginally better separation for four times the size and
  three times the latency.
- **Storing automatic constraints as pair decisions.** They grow quadratically with the
  animals on a photo and would be reported as answers the owner never gave.
- **Every COCO animal.** Birds and livestock in scenery flood the grid with one-off
  clusters; the species enum can grow later.
