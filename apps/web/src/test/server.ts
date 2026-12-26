import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';

export const server = setupServer(
  http.get('/api/pets/status', () => HttpResponse.json({
    ok: true,
    data: {
      enabled: false,
      artifactsInstalled: false,
      videosIndexed: 0,
      videosProcessed: 0,
      photosWithPets: 0,
      photosProcessed: 0,
      staleVideoFiles: 0,
      stalePhotoFiles: 0,
      petCount: 0,
      observationCount: 0,
    },
  })),
);
