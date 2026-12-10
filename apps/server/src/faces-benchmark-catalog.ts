import { z } from 'zod';

import { openReadOnlyDatabase } from '@adapters/db/sqlite-client.js';
import { appError, err, nativeObservationSchema, ok, type AppError, type NativeObservation, type Result } from '@core/domain/index.js';

const sqlRowSchema = z.tuple([
  z.string().min(1),
  z.string().min(1),
  z.string(),
  z.instanceof(Uint8Array),
  z.number(),
]);

export const readFacesBenchmarkCatalog = (catalogPath: string): Result<NativeObservation[], AppError> => {
  try {
    const client = openReadOnlyDatabase(catalogPath);
    try {
      const rows = client.exec('SELECT obs_id, fingerprint, bbox_json, embedding, quality FROM face_observations WHERE media = \'photo\' ORDER BY obs_id')[0]?.values ?? [];
      return ok(rows.map((row) => nativeFromSqlRow(sqlRowSchema.parse(row))));
    } finally {
      client.close();
    }
  } catch (error) {
    return err(appError('validation', error instanceof Error ? error.message : String(error)));
  }
};

const nativeFromSqlRow = (row: z.output<typeof sqlRowSchema>): NativeObservation => {
  const [obsId, fingerprint, bboxJson, embeddingBlob, quality] = row;
  const bbox = nativeObservationSchema.shape.bbox.parse(JSON.parse(bboxJson));
  return nativeObservationSchema.parse({
    obsId,
    fingerprint,
    bbox,
    embedding: blobToEmbedding(embeddingBlob),
    quality,
  });
};

const blobToEmbedding = (value: Uint8Array): number[] => {
  const bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  return [...new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength))];
};
