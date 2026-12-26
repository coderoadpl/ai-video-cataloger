CREATE TABLE photo_analyses (
      fingerprint TEXT NOT NULL, config_id TEXT NOT NULL,
      description TEXT, scene TEXT, quality TEXT,
      language TEXT, analyzer TEXT, model TEXT,
      batch_size INTEGER,
      created_at TEXT NOT NULL, usage_json TEXT, resolved_output_language TEXT, resolved_tag_language TEXT,
      PRIMARY KEY (fingerprint, config_id)
    );

CREATE TABLE photo_analysis_configs (
      config_id TEXT PRIMARY KEY, descriptor_json TEXT, label TEXT NOT NULL,
      first_seen_at TEXT NOT NULL, last_used_at TEXT NOT NULL
    );

CREATE TABLE photo_analysis_errors (
      fingerprint TEXT NOT NULL,
      config_id TEXT NOT NULL,
      error_code TEXT NOT NULL,
      error_message TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (fingerprint, config_id)
    );

CREATE TABLE photo_face_index_state (
      fingerprint TEXT PRIMARY KEY,
      completed_at TEXT NOT NULL, engine_version INTEGER NOT NULL
    );

CREATE TABLE photo_file_tags (
      fingerprint TEXT NOT NULL, config_id TEXT NOT NULL, tag_id INTEGER NOT NULL,
      PRIMARY KEY (fingerprint, config_id, tag_id)
    );

CREATE TABLE photo_folders (
      folder_id     TEXT PRIMARY KEY,
      current_path  TEXT NOT NULL,
      display_name  TEXT NOT NULL,
      first_seen_at TEXT NOT NULL,
      last_seen_at  TEXT NOT NULL,
      default_config_id TEXT
    );

CREATE TABLE photo_paths (
      fingerprint  TEXT NOT NULL,
      current_path TEXT NOT NULL,
      folder_id    TEXT NOT NULL,
      size         INTEGER NOT NULL,
      mtime_ms     REAL NOT NULL,
      last_seen_at TEXT NOT NULL,
      PRIMARY KEY (fingerprint, current_path)
    );

CREATE TABLE photo_pet_index_state (
      fingerprint TEXT PRIMARY KEY,
      completed_at TEXT NOT NULL,
      engine_version INTEGER NOT NULL
    );

CREATE TABLE photo_runs (
      run_id TEXT PRIMARY KEY, root TEXT NOT NULL, stage TEXT NOT NULL,
      started_at TEXT NOT NULL, finished_at TEXT,
      files_total INTEGER NOT NULL, files_done INTEGER NOT NULL,
      files_skipped INTEGER NOT NULL, files_failed INTEGER NOT NULL,
      last_activity_at TEXT NOT NULL, batch_json TEXT
    );

CREATE TABLE photo_search_documents (
      docid INTEGER PRIMARY KEY, fingerprint TEXT NOT NULL UNIQUE,
      file_name TEXT NOT NULL, description TEXT NOT NULL,
      tags_text TEXT NOT NULL, place TEXT NOT NULL DEFAULT ''
    );

CREATE VIRTUAL TABLE photo_search_documents_fts USING fts4(
      content="photo_search_documents",
      file_name, description, tags_text, place, tokenize=unicode61);

CREATE TABLE photo_tag_aliases (alias TEXT PRIMARY KEY, tag_id INTEGER NOT NULL);

CREATE TABLE photo_tags (tag_id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE);

CREATE TABLE photos (
      fingerprint   TEXT PRIMARY KEY,
      folder_id     TEXT NOT NULL,
      file_name     TEXT NOT NULL,
      current_path  TEXT NOT NULL,
      ext           TEXT NOT NULL,
      size          INTEGER NOT NULL,
      width         INTEGER, height INTEGER, orientation INTEGER,
      camera_make   TEXT, camera_model TEXT, lens TEXT,
      iso           INTEGER, f_number REAL, exposure_time REAL,
      exif_rating   INTEGER,
      captured_at   TEXT,
      captured_at_source TEXT,
      gps_lat REAL, gps_lon REAL,
      gps_source TEXT, gps_accuracy_m REAL, gps_interval_kind TEXT, gps_resolved_at TEXT,
      place_name TEXT, place_region TEXT, place_country TEXT,
      place_country_code TEXT, place_distance_m REAL, place_dataset TEXT,
      discovered_at TEXT NOT NULL,
      exif_read_at  TEXT,
      proxy_state   TEXT NOT NULL DEFAULT 'pending',
      proxy_width   INTEGER, proxy_height INTEGER,
      thumb_state   TEXT NOT NULL DEFAULT 'pending',
      missing_at    INTEGER,
      hidden_at     INTEGER,
      selected_config_id TEXT
    );

CREATE TABLE schema_meta (version INTEGER PRIMARY KEY);

CREATE INDEX idx_photo_analyses_config ON photo_analyses(config_id);

CREATE INDEX idx_photo_face_index_engine ON photo_face_index_state(engine_version);

CREATE INDEX idx_photo_file_tags_tag_fp ON photo_file_tags(tag_id, fingerprint, config_id);

CREATE INDEX idx_photo_paths_folder ON photo_paths(folder_id);

CREATE INDEX idx_photo_paths_path   ON photo_paths(current_path);

CREATE INDEX idx_photo_pet_index_engine ON photo_pet_index_state(engine_version);

CREATE INDEX idx_photos_captured_at ON photos(captured_at);

CREATE INDEX idx_photos_collection_all_captured_desc ON photos((captured_at IS NULL), captured_at DESC, file_name ASC, fingerprint ASC);

CREATE INDEX idx_photos_collection_hidden_captured_desc ON photos(hidden_at, (captured_at IS NULL), captured_at DESC, file_name ASC, fingerprint ASC);

CREATE INDEX idx_photos_collection_only_hidden_captured_desc ON photos((captured_at IS NULL), captured_at DESC, file_name ASC, fingerprint ASC) WHERE hidden_at IS NOT NULL;

CREATE INDEX idx_photos_collection_visible_captured_asc ON photos((captured_at IS NULL), captured_at ASC, file_name ASC, fingerprint ASC) WHERE hidden_at IS NULL;

CREATE INDEX idx_photos_collection_visible_captured_desc ON photos((captured_at IS NULL), captured_at DESC, file_name ASC, fingerprint ASC) WHERE hidden_at IS NULL;

CREATE INDEX idx_photos_collection_visible_name_asc ON photos(file_name ASC, fingerprint ASC) WHERE hidden_at IS NULL;

CREATE INDEX idx_photos_current_path ON photos(current_path);

CREATE INDEX idx_photos_folder      ON photos(folder_id);

CREATE INDEX idx_photos_gps_visible ON photos(folder_id) WHERE gps_lat IS NOT NULL AND gps_lon IS NOT NULL AND hidden_at IS NULL;

CREATE INDEX idx_photos_hidden_fingerprint ON photos(fingerprint) WHERE hidden_at IS NOT NULL;

CREATE INDEX idx_photos_proxy_state_path ON photos(proxy_state, current_path);

CREATE INDEX photos_hidden_at_idx ON photos(hidden_at);

INSERT INTO schema_meta (version) VALUES (8);
