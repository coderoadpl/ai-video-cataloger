import { useId } from 'react';
import { Box, FormLabel, TextField, ToggleButton, ToggleButtonGroup } from '@mui/material';

import { MAX_FRAME_INTERVAL_SECONDS, MAX_RATE_FRAMES, frameSamplingModeSchema } from '@core/domain/index.js';

import { SliderField } from '../../components/ui/SliderField.js';
import { useDictionary } from '../../i18n/use-dictionary.js';
import type { SettingsDraft } from './settings-model.js';

interface FrameSamplingSettingsProps {
  draft: SettingsDraft;
  intervalInput: string;
  intervalInvalid: boolean;
  onIntervalChange: (raw: string) => void;
  onChange: (patch: Partial<SettingsDraft>) => void;
}

export const FrameSamplingSettings = ({
  draft, intervalInput, intervalInvalid, onIntervalChange, onChange,
}: FrameSamplingSettingsProps) => {
  const labelId = useId();
  const { settingsModal } = useDictionary();
  const { frames_rate: rate, frames_mode: mode } = draft;

  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}>
      <Box>
        <FormLabel id={labelId} sx={{ typography: 'subtitle2', display: 'block' }}>
          {settingsModal.frameSamplingMode}
        </FormLabel>
        <ToggleButtonGroup
          size="small"
          exclusive
          value={mode}
          aria-labelledby={labelId}
          onChange={(_event, value: unknown) => {
            const parsed = frameSamplingModeSchema.safeParse(value);
            if (parsed.success) onChange({ frames_mode: parsed.data });
          }}
        >
          <ToggleButton value="fixed">{settingsModal.frameSamplingFixed}</ToggleButton>
          <ToggleButton value="rate">{settingsModal.frameSamplingRate}</ToggleButton>
        </ToggleButtonGroup>
      </Box>
      {mode === 'fixed' ? (
        <SliderField
          label={settingsModal.frameCount}
          valueLabel={settingsModal.frameCountValue(draft.frames)}
          helper={settingsModal.frameCountHelper}
          testId="frames-slider"
          min={1}
          max={10}
          step={1}
          value={draft.frames}
          onChange={(value) => onChange({ frames: value })}
        />
      ) : (
        <>
          <TextField
            fullWidth
            size="small"
            label={settingsModal.frameRateInterval}
            value={intervalInput}
            error={intervalInvalid}
            onChange={(event) => onIntervalChange(event.target.value)}
            helperText={intervalInvalid
              ? settingsModal.frameRateIntervalInvalid(MAX_FRAME_INTERVAL_SECONDS)
              : settingsModal.frameRateHelper}
            slotProps={{ htmlInput: { inputMode: 'numeric' } }}
          />
          <SliderField
            label={settingsModal.frameRateMin}
            valueLabel={settingsModal.frameCountValue(rate.min)}
            testId="frames-rate-min-slider"
            min={1}
            max={rate.max}
            step={1}
            value={rate.min}
            onChange={(min) => onChange({ frames_rate: { ...rate, min } })}
          />
          <SliderField
            label={settingsModal.frameRateMax}
            valueLabel={settingsModal.frameCountValue(rate.max)}
            testId="frames-rate-max-slider"
            min={rate.min}
            max={MAX_RATE_FRAMES}
            step={1}
            value={rate.max}
            onChange={(max) => onChange({ frames_rate: { ...rate, max } })}
          />
        </>
      )}
    </Box>
  );
};
