import { describe, expect, it } from 'vitest';

import {
  folderOptionLabels,
  offeredLibraryFolders,
  type LibraryFolderFacetLike,
} from './folder-options.js';

const folder = (
  folderId: string,
  displayName: string,
  currentPath: string,
  overrides: Partial<Pick<LibraryFolderFacetLike, 'count' | 'media'>> = {},
): LibraryFolderFacetLike => ({
  folderId,
  displayName,
  currentPath,
  count: 2,
  ...overrides,
});

describe('offeredLibraryFolders', () => {
  it('hides zero-count folders in the normal view while keeping populated ones', () => {
    const folders = [
      folder('f-populated', 'Clips', '/2024/Clips', { count: 3 }),
      folder('f-empty', 'Archive', '/2024/Archive', { count: 0 }),
    ];

    const offered = offeredLibraryFolders(folders, {
      media: 'all',
      selectedFolderId: null,
      hiddenActive: false,
    });

    expect(offered.map((entry) => entry.folderId)).toEqual(['f-populated']);
  });

  it('keeps the currently selected folder even when its count is zero', () => {
    const folders = [
      folder('f-populated', 'Clips', '/2024/Clips', { count: 3 }),
      folder('f-empty-selected', 'Archive', '/2024/Archive', { count: 0 }),
      folder('f-empty-other', 'Other', '/2024/Other', { count: 0 }),
    ];

    const offered = offeredLibraryFolders(folders, {
      media: 'all',
      selectedFolderId: 'f-empty-selected',
      hiddenActive: false,
    });

    expect(offered.map((entry) => entry.folderId)).toEqual(['f-populated', 'f-empty-selected']);
  });

  it('keeps zero-count folders while the hidden view is active', () => {
    const folders = [
      folder('f-populated', 'Clips', '/2024/Clips', { count: 3 }),
      folder('f-empty', 'Archive', '/2024/Archive', { count: 0 }),
    ];

    const offered = offeredLibraryFolders(folders, {
      media: 'all',
      selectedFolderId: null,
      hiddenActive: true,
    });

    expect(offered.map((entry) => entry.folderId)).toEqual(['f-populated', 'f-empty']);
  });

  it('still applies the media filter for unselected folders while preserving the selected one', () => {
    const folders = [
      folder('f-video', 'Clips', '/video/Clips', { count: 2, media: 'video' }),
      folder('f-other-video', 'Takes', '/video/Takes', { count: 2, media: 'video' }),
      folder('f-unlabelled', 'Old', '/video/Old', { count: 2 }),
      folder('f-photo', 'Shots', '/photo/Shots', { count: 2, media: 'photo' }),
      folder('f-both', 'Mixed', '/mixed/Mixed', { count: 2, media: 'both' }),
    ];

    const offered = offeredLibraryFolders(folders, {
      media: 'photo',
      selectedFolderId: 'f-video',
      hiddenActive: false,
    });

    expect(offered.map((entry) => entry.folderId)).toEqual(['f-video', 'f-photo', 'f-both']);
  });
});

describe('folderOptionLabels', () => {
  it('returns plain display names when every offered folder has a unique name', () => {
    const labels = folderOptionLabels([
      folder('f-1', 'Clips', '/media/2024/trip/Clips'),
      folder('f-2', 'Vacation', '/media/2025/trip/Vacation'),
    ]);

    expect(labels.get('f-1')).toBe('Clips');
    expect(labels.get('f-2')).toBe('Vacation');
  });

  it('disambiguates two folders with the same name using the shortest distinguishing parent suffix', () => {
    const labels = folderOptionLabels([
      folder('f-2024', 'Clips', '/archive/2024/trip/Clips'),
      folder('f-2025', 'Clips', '/archive/2025/trip/Clips'),
    ]);

    expect(labels.get('f-2024')).toBe('Clips — 2024/trip');
    expect(labels.get('f-2025')).toBe('Clips — 2025/trip');
  });

  it('disambiguates three folders with the same name where two also share a parent name', () => {
    const labels = folderOptionLabels([
      folder('f-2024-trip', 'Clips', '/archive/2024/trip/Clips'),
      folder('f-2025-trip', 'Clips', '/archive/2025/trip/Clips'),
      folder('f-2024-home', 'Clips', '/archive/2024/home/Clips'),
    ]);

    expect(labels.get('f-2024-trip')).toBe('Clips — 2024/trip');
    expect(labels.get('f-2025-trip')).toBe('Clips — 2025/trip');
    expect(labels.get('f-2024-home')).toBe('Clips — home');
  });

  it('falls back to the full parent path when one path is a suffix of another', () => {
    const labels = folderOptionLabels([
      folder('f-short', 'Clips', '/trip/Clips'),
      folder('f-long', 'Clips', '/archive/2024/trip/Clips'),
    ]);

    expect(labels.get('f-short')).toBe('Clips — /trip');
    expect(labels.get('f-long')).toBe('Clips — 2024/trip');
  });

  it('falls back to the full parent path when two folders share identical paths', () => {
    const labels = folderOptionLabels([
      folder('f-a', 'Clips', '/archive/2024/trip/Clips'),
      folder('f-b', 'Clips', '/archive/2024/trip/Clips'),
    ]);

    expect(labels.get('f-a')).toBe('Clips — /archive/2024/trip');
    expect(labels.get('f-b')).toBe('Clips — /archive/2024/trip');
  });

  it('ignores trailing slashes on currentPath when computing the parent suffix', () => {
    const labels = folderOptionLabels([
      folder('f-2024', 'Clips', '/archive/2024/trip/Clips/'),
      folder('f-2025', 'Clips', '/archive/2025/trip/Clips///'),
    ]);

    expect(labels.get('f-2024')).toBe('Clips — 2024/trip');
    expect(labels.get('f-2025')).toBe('Clips — 2025/trip');
  });

  it('handles root-level and parentless paths without dangling separators', () => {
    const labels = folderOptionLabels([
      folder('f-root', 'Clips', '/Clips'),
      folder('f-nested', 'Clips', '/archive/Clips'),
    ]);
    expect(labels.get('f-root')).toBe('Clips — /');
    expect(labels.get('f-nested')).toBe('Clips — archive');

    const parentless = folderOptionLabels([
      folder('f-a', 'Clips', 'Clips'),
      folder('f-b', 'Clips', 'Clips'),
    ]);
    expect(parentless.get('f-a')).toBe('Clips');
    expect(parentless.get('f-b')).toBe('Clips');
  });

  it('does not add a parent qualifier because of hidden zero-count folders once filtered', () => {
    const offered = offeredLibraryFolders(
      [
        folder('f-active', 'Clips', '/archive/2024/trip/Clips', { count: 4 }),
        folder('f-empty', 'Clips', '/archive/2025/trip/Clips', { count: 0 }),
      ],
      { media: 'all', selectedFolderId: null, hiddenActive: false },
    );

    const labels = folderOptionLabels(offered);
    expect(labels.get('f-active')).toBe('Clips');
    expect(labels.has('f-empty')).toBe(false);
  });
});
