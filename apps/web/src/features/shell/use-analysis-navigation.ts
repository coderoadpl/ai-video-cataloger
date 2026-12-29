import { useCallback, useEffect, useRef, useState } from 'react';

import type { AnalysisMedia } from '../../components/ui/AnalysisMediaToggle.js';
import type { AppMode } from '../../components/ui/ModeSwitcher.js';
import type { SelectFolderOptions, ShellState } from './use-shell.js';

interface Options {
  currentFolder: string | null;
  selectRecentFolder: (folder: string, options?: SelectFolderOptions) => void;
  revealKey: (key: string) => void;
  photosSelectFingerprint: (fingerprint: string) => void;
  setMode: (mode: AppMode) => void;
  mode: AppMode;
  setAnalysisMedia: (media: AnalysisMedia) => void;
  folderAcceptedToken: ShellState['folderAcceptedToken'];
}

export const useAnalysisNavigation = ({ currentFolder, selectRecentFolder, revealKey,
  photosSelectFingerprint, setMode, mode, setAnalysisMedia, folderAcceptedToken }: Options) => {
  const [pendingSelection, setPendingSelection] = useState<{ folderPath: string; videoPath: string } | null>(null);
  const openInAnalysis = useCallback(
    (folderPath: string, videoPath: string) => {
      setMode('analysis');
      setAnalysisMedia('videos');
      if (currentFolder === folderPath) {
        revealKey(videoPath);
        return;
      }
      setPendingSelection({ folderPath, videoPath });
      selectRecentFolder(folderPath, { skipNestedCheck: true });
    },
    [currentFolder, revealKey, selectRecentFolder, setAnalysisMedia, setMode],
  );
  useEffect(() => {
    if (pendingSelection === null || currentFolder !== pendingSelection.folderPath) return;
    revealKey(pendingSelection.videoPath);
    setPendingSelection(null);
  }, [pendingSelection, currentFolder, revealKey]);
  const openPhotoInAnalysis = useCallback(
    (root: string, fingerprint: string) => {
      setMode('analysis');
      setAnalysisMedia('photos');
      selectRecentFolder(root, { skipNestedCheck: true });
      photosSelectFingerprint(fingerprint);
    },
    [photosSelectFingerprint, selectRecentFolder, setAnalysisMedia, setMode],
  );
  const previousFolderAcceptedTokenRef = useRef(folderAcceptedToken);
  useEffect(() => {
    if (folderAcceptedToken === previousFolderAcceptedTokenRef.current) return;
    previousFolderAcceptedTokenRef.current = folderAcceptedToken;
    if (mode === 'library') setMode('analysis');
    setPendingSelection((current) =>
      current !== null && current.folderPath !== currentFolder ? null : current,
    );
  }, [folderAcceptedToken, mode, setMode, currentFolder]);
  return { openInAnalysis, openPhotoInAnalysis };
};
