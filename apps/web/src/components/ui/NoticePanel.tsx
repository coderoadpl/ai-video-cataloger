import { type ReactNode } from 'react';
import { Box, LinearProgress, Paper, Typography } from '@mui/material';

import { InfoIcon } from './icons.js';

interface NoticePanelProps {
  message: string;
  testId: string;
  action?: ReactNode;
  progress?: { current: number; total: number; label: string };
}

export const NoticePanel = ({ message, testId, action, progress }: NoticePanelProps) => (
  <Paper
    variant="outlined"
    data-testid={testId}
    role="status"
    sx={{ p: 1.5, display: 'flex', alignItems: 'center', gap: 1.5 }}
  >
    <InfoIcon fontSize="small" sx={{ color: 'status.notTracked.main' }} />
    <Typography variant="body2" color="text.secondary" sx={progress === undefined ? { flex: 1, minWidth: 0 } : { flexShrink: 0 }}>
      {message}
    </Typography>
    {progress === undefined ? null : (
      <>
        <LinearProgress
          variant="determinate"
          aria-label={message}
          value={progress.total === 0 ? 0 : Math.min(100, (progress.current / progress.total) * 100)}
          sx={{ flex: 1, minWidth: 0 }}
        />
        <Typography variant="body2" color="text.secondary" sx={{ flexShrink: 0 }}>{progress.label}</Typography>
      </>
    )}
    {action === undefined ? null : <Box sx={{ display: 'flex' }}>{action}</Box>}
  </Paper>
);
