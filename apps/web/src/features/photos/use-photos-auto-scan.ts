import { useEffect, useRef } from 'react';

import type { PhotosFolderState } from './use-photos-analysis.js';

export interface UsePhotosAutoScanInput {
  active: boolean;
  folder: string | null;
  folderState: PhotosFolderState;
  isRootsReady: boolean;
  isBusy: boolean;
  isCheckingFolder?: boolean | undefined;
  scanFolder: () => void;
}

export const usePhotosAutoScan = ({ active, folder, folderState, isRootsReady, isBusy, isCheckingFolder = false, scanFolder }: UsePhotosAutoScanInput): void => {
  const scannedFoldersRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    if (!active || !isRootsReady || isBusy || isCheckingFolder || folder === null || folderState !== 'unscanned') return;
    if (scannedFoldersRef.current.has(folder)) return;
    scannedFoldersRef.current.add(folder);
    scanFolder();
  }, [active, folder, folderState, isBusy, isCheckingFolder, isRootsReady, scanFolder]);
};
