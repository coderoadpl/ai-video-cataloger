export interface AnalysisProvenance {
  readonly label: string;
  readonly createdAt: string;
}

export interface AnalysisProvenanceCopy {
  readonly provider: Readonly<Record<string, string>>;
  readonly language: Readonly<Record<string, string>>;
  readonly imported?: string | undefined;
}

const SEGMENT_SEPARATOR = ' · ';
const IMPORTED_PREFIX = 'Imported (';

const isEpochZeroTimestamp = (iso: string): boolean => {
  const parsed = Date.parse(iso);
  return !Number.isFinite(parsed) || parsed <= 0;
};

const titleCaseToken = (token: string): string => token
  .split(/[-_]/)
  .map((segment) => {
    const first = segment[0];
    return first === undefined ? segment : `${first.toLocaleUpperCase()}${segment.slice(1)}`;
  })
  .join(' ');

const namedLabel = (label: string, copy: AnalysisProvenanceCopy): string => {
  if (copy.imported !== undefined && label.startsWith(IMPORTED_PREFIX)) {
    return `${copy.imported}${label.slice('Imported'.length)}`;
  }
  const segments = label.split(SEGMENT_SEPARATOR);
  const [providerId, model, outputLanguage] = segments;
  if (segments.length !== 3 || providerId === undefined || model === undefined || outputLanguage === undefined) {
    return label;
  }
  return [
    copy.provider[providerId] ?? titleCaseToken(providerId),
    model,
    copy.language[outputLanguage] ?? outputLanguage,
  ].join(SEGMENT_SEPARATOR);
};

export const analysisProvenanceLine = (
  provenance: AnalysisProvenance,
  copy: AnalysisProvenanceCopy,
  formatTimestamp: (iso: string) => string | null,
): string => {
  const label = namedLabel(provenance.label, copy);
  if (isEpochZeroTimestamp(provenance.createdAt)) return label;
  const timestamp = formatTimestamp(provenance.createdAt);
  return timestamp === null ? label : `${label}${SEGMENT_SEPARATOR}${timestamp}`;
};
