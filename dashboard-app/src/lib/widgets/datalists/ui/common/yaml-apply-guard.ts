import { loadAll, YAMLException } from "js-yaml";

/**
 * Reason the YAML text must not be applied, or null when every document in it parses.
 * Several documents separated by `---` are fine: kubectl applies them all, and the editor's
 * own lint reads the text the same way.
 * js-yaml rejects duplicate keys, while kubectl apply silently keeps the last value,
 * so every Apply path checks the text here before it reaches kubectl.
 */
export function yamlApplyError(yamlText: string): string | null {
  if (!yamlText.trim()) return "YAML is empty.";
  try {
    loadAll(yamlText);
    return null;
  } catch (error) {
    if (error instanceof YAMLException) {
      const line = typeof error.mark.line === "number" ? error.mark.line + 1 : null;
      return line ? `YAML syntax error at line ${line}: ${error.message}` : error.message;
    }
    return error instanceof Error ? error.message : "Invalid YAML syntax.";
  }
}

/**
 * Whether Apply may run in the YAML sheet. The Apply button and the editor's
 * Ctrl/Cmd+S use this one rule, so the shortcut cannot do what the button refuses.
 */
export function canApplyYaml(state: {
  loading: boolean;
  saving: boolean;
  yamlText: string;
  hasChanges: boolean;
  hasSyntaxError: boolean;
  embedded: boolean;
  driftDetected: boolean;
}): boolean {
  return (
    !state.loading &&
    !state.saving &&
    state.yamlText.trim().length > 0 &&
    state.hasChanges &&
    !state.hasSyntaxError &&
    !(state.embedded && state.driftDetected)
  );
}
