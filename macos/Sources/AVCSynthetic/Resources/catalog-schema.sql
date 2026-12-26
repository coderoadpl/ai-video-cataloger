CREATE TABLE analyses (
      fingerprint TEXT NOT NULL,
      config_id TEXT NOT NULL,
      final_name TEXT,
      description TEXT,
      transcript TEXT,
      language TEXT,
      config_json TEXT,
      analyzer TEXT,
      model TEXT,
      created_at TEXT NOT NULL,
      usage_json TEXT, resolved_output_language TEXT, resolved_tag_language TEXT,
      PRIMARY KEY (fingerprint, config_id),
      FOREIGN KEY (fingerprint) REFERENCES files(fingerprint) ON DELETE CASCADE,
      FOREIGN KEY (config_id) REFERENCES analysis_configs(config_id)
    );

CREATE TABLE analysis_configs (
      config_id TEXT PRIMARY KEY,
      descriptor_json TEXT,
      label TEXT NOT NULL,
      first_seen_at TEXT NOT NULL,
      last_used_at TEXT NOT NULL
    );

CREATE TABLE drive_runs (
      run_id TEXT PRIMARY KEY,
      root TEXT NOT NULL,
      started_at TEXT NOT NULL,
      finished_at TEXT,
      folders_total INTEGER NOT NULL,
      folders_done INTEGER NOT NULL,
      files_done INTEGER NOT NULL,
      files_skipped INTEGER NOT NULL,
      files_failed INTEGER NOT NULL,
      last_activity_at TEXT NOT NULL
    , batch_json TEXT);

CREATE TABLE face_index_state (
      fingerprint TEXT PRIMARY KEY,
      completed_at TEXT NOT NULL,
      engine_version INTEGER NOT NULL,
      FOREIGN KEY (fingerprint) REFERENCES files(fingerprint) ON DELETE CASCADE
    );

CREATE TABLE face_observations (
      obs_id TEXT PRIMARY KEY,
      fingerprint TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'face',
      frame_ts_s REAL,
      bbox_json TEXT,
      embedding BLOB,
      quality REAL,
      person_id TEXT,
      crop_path TEXT, media TEXT NOT NULL DEFAULT 'video', species TEXT,
      FOREIGN KEY (fingerprint) REFERENCES files(fingerprint) ON DELETE CASCADE,
      FOREIGN KEY (person_id) REFERENCES people(person_id) ON DELETE SET NULL
    );

CREATE TABLE file_tags (
      fingerprint TEXT NOT NULL,
      config_id TEXT NOT NULL,
      tag_id INTEGER NOT NULL,
      PRIMARY KEY (fingerprint, config_id, tag_id),
      FOREIGN KEY (fingerprint, config_id) REFERENCES analyses(fingerprint, config_id) ON DELETE CASCADE,
      FOREIGN KEY (tag_id) REFERENCES tags(tag_id) ON DELETE CASCADE
    );

CREATE TABLE files (
      fingerprint TEXT PRIMARY KEY,
      folder_id TEXT NOT NULL,
      file_name TEXT NOT NULL,
      size INTEGER NOT NULL,
      duration_s REAL,
      processed_at TEXT NOT NULL,
      analyzer TEXT,
      model TEXT
    , gps_lat REAL, gps_lon REAL, missing_at INTEGER, selected_config_id TEXT, captured_at TEXT, captured_at_source TEXT, gps_source TEXT, gps_accuracy_m REAL, gps_interval_kind TEXT, gps_resolved_at TEXT, place_name TEXT, place_region TEXT, place_country TEXT, place_country_code TEXT, place_distance_m REAL, place_dataset TEXT, width INTEGER, height INTEGER, hidden_at INTEGER);

CREATE TABLE folders (
      folder_id TEXT PRIMARY KEY,
      current_path TEXT NOT NULL,
      display_name TEXT NOT NULL,
      first_seen_at TEXT NOT NULL,
      last_seen_at TEXT NOT NULL
    , default_config_id TEXT);

CREATE TABLE grid_thumbnail_state (output_path TEXT PRIMARY KEY, generation_version INTEGER NOT NULL, source_path TEXT NOT NULL, source_kind TEXT NOT NULL, is_primary INTEGER NOT NULL);

CREATE TABLE pending_face_crop_cleanup (crop_path TEXT PRIMARY KEY, person_id TEXT);

CREATE TABLE people (
      person_id TEXT PRIMARY KEY,
      display_name TEXT,
      kind TEXT NOT NULL DEFAULT 'face',
      created_at TEXT NOT NULL,
      centroid BLOB,
      exemplar_count INTEGER NOT NULL DEFAULT 0
    );

CREATE TABLE people_pair_decisions (
    obs_a_id TEXT NOT NULL,
    obs_b_id TEXT NOT NULL,
    person_a_id TEXT,
    person_b_id TEXT,
    decision TEXT NOT NULL,
    decided_at TEXT NOT NULL,
    source TEXT NOT NULL,
    PRIMARY KEY (obs_a_id, obs_b_id)
  );

CREATE TABLE pet_index_state (
      fingerprint TEXT PRIMARY KEY,
      completed_at TEXT NOT NULL,
      engine_version INTEGER NOT NULL,
      FOREIGN KEY (fingerprint) REFERENCES files(fingerprint) ON DELETE CASCADE
    );

CREATE TABLE schema_meta (version INTEGER PRIMARY KEY);

CREATE TABLE search_documents (
      docid INTEGER PRIMARY KEY,
      fingerprint TEXT NOT NULL UNIQUE,
      file_name TEXT NOT NULL,
      final_name TEXT NOT NULL,
      description TEXT NOT NULL,
      transcript TEXT NOT NULL,
      tags_text TEXT NOT NULL
    , place TEXT NOT NULL DEFAULT '');

CREATE VIRTUAL TABLE search_documents_fts USING fts4(
      content="search_documents",
      file_name,
      final_name,
      description,
      transcript,
      tags_text,
      place,
      tokenize=unicode61
    );

CREATE TABLE tag_aliases (
      alias TEXT PRIMARY KEY,
      tag_id INTEGER NOT NULL,
      FOREIGN KEY (tag_id) REFERENCES tags(tag_id) ON DELETE CASCADE
    );

CREATE TABLE tags (
      tag_id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE
    );

CREATE INDEX files_hidden_at_idx ON files(hidden_at);

CREATE INDEX idx_analyses_fingerprint ON analyses(fingerprint);

CREATE INDEX idx_face_observations_fingerprint ON face_observations(fingerprint);

CREATE INDEX idx_face_observations_kind ON face_observations(kind);

CREATE INDEX idx_face_observations_person ON face_observations(person_id);

CREATE INDEX idx_face_observations_person_fingerprint ON face_observations(person_id, fingerprint);

CREATE INDEX idx_file_tags_tag_id ON file_tags(tag_id);

CREATE INDEX idx_files_captured_at ON files(captured_at);

CREATE INDEX idx_files_collection_all_captured_desc ON files((captured_at IS NULL), captured_at DESC, file_name ASC, fingerprint ASC);

CREATE INDEX idx_files_collection_hidden_captured_desc ON files(hidden_at, (captured_at IS NULL), captured_at DESC, file_name ASC, fingerprint ASC);

CREATE INDEX idx_files_collection_only_hidden_captured_desc ON files((captured_at IS NULL), captured_at DESC, file_name ASC, fingerprint ASC) WHERE hidden_at IS NOT NULL;

CREATE INDEX idx_files_collection_visible_captured_asc ON files((captured_at IS NULL), captured_at ASC, file_name ASC, fingerprint ASC) WHERE hidden_at IS NULL;

CREATE INDEX idx_files_collection_visible_captured_desc ON files((captured_at IS NULL), captured_at DESC, file_name ASC, fingerprint ASC) WHERE hidden_at IS NULL;

CREATE INDEX idx_files_folder_id ON files(folder_id);

CREATE INDEX idx_files_gps_visible ON files(folder_id) WHERE gps_lat IS NOT NULL AND gps_lon IS NOT NULL AND hidden_at IS NULL;

CREATE INDEX idx_files_hidden_fingerprint ON files(fingerprint) WHERE hidden_at IS NOT NULL;

CREATE INDEX idx_files_place_name ON files(place_name);

CREATE INDEX idx_people_kind ON people(kind);

CREATE INDEX people_pair_decisions_person_a_idx ON people_pair_decisions(person_a_id);

CREATE INDEX people_pair_decisions_person_b_idx ON people_pair_decisions(person_b_id);

INSERT INTO schema_meta (version) VALUES (20);
