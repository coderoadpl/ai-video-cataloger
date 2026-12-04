const APPLE_ID_VARIABLES = ['APPLE_ID', 'APPLE_APP_SPECIFIC_PASSWORD', 'APPLE_TEAM_ID'];
const APPLE_API_VARIABLES = ['APPLE_API_KEY', 'APPLE_API_KEY_ID', 'APPLE_API_ISSUER'];

export const resolveMacSigning = (env) => {
  const missingAppleId = APPLE_ID_VARIABLES.filter((name) => !env[name]);
  const missingAppleApi = APPLE_API_VARIABLES.filter((name) => !env[name]);
  const notarize = missingAppleId.length === 0 || missingAppleApi.length === 0;
  const missingCredentials = [
    ...(missingAppleId.length < APPLE_ID_VARIABLES.length ? missingAppleId : []),
    ...(missingAppleApi.length < APPLE_API_VARIABLES.length ? missingAppleApi : []),
  ];
  const warnings = !notarize && missingCredentials.length > 0
    ? [`Skipping macOS notarization: missing ${missingCredentials.join(', ')}.`]
    : [];

  if (!env.CSC_LINK && !env.CSC_NAME) {
    const notarizationEnvPresent = notarize || missingCredentials.length > 0 || env.APPLE_KEYCHAIN_PROFILE;
    return {
      mac: { identity: '-', hardenedRuntime: true, ...(notarizationEnvPresent ? { notarize: false } : {}) },
      warnings,
      ignorePartialAppleId: false,
    };
  }

  return {
    mac: {
      ...(env.CSC_NAME ? { identity: env.CSC_NAME } : {}),
      hardenedRuntime: true,
      type: 'distribution',
      forceCodeSigning: true,
      notarize,
    },
    warnings,
    ignorePartialAppleId: notarize && missingAppleId.length > 0
      && Boolean(env.APPLE_ID || env.APPLE_APP_SPECIFIC_PASSWORD),
  };
};
