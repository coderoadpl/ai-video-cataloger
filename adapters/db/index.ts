export {
  JsonConfigStore,
  SqliteCatalogRepositoryFactory,
  type SqliteAdapterOptions,
} from './folder-catalog.js';
export {
  config,
  createCatalogSchemaSql,
  createConfigSchemaSql,
  schema,
  videos,
} from './schema.js';
export {
  SqliteGlobalCatalogStore,
  type GlobalCatalogAdapterOptions,
} from './global-catalog.js';
export {
  CatalogAppError,
  HomeLock,
  type CatalogLockFs,
  type HomeLockOptions,
} from './home-lock.js';
export {
  SqlitePhotosStore,
  photosDbPath,
  type PhotosAdapterOptions,
} from './photos-store.js';
export {
  PHOTOS_SCHEMA_VERSION,
  createPhotosSchemaSqlV1,
  photoFolders,
  photoPaths,
  photoRuns,
  photos,
  photosSchema,
} from './photos-schema.js';
export {
  analyses,
  analysisConfigs,
  createGlobalCatalogSchemaSqlV1,
  files,
  folders,
  globalCatalogSchema,
  schemaMeta,
} from './global-catalog-schema.js';
