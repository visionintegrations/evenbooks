/** Splits a comma-separated setting: values trimmed, empty ones dropped. */
export const castCommaListEnvVarToArray = (envVar: string): Array<string> => {
  return envVar
    ? envVar
        .split(',')
        .map((value) => value.trim())
        .filter(Boolean)
    : [];
};
