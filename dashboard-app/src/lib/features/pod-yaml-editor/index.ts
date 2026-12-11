export {
  resolveEditableTarget,
  kindToResource,
  type EditablePodRef,
  type EditableTarget,
} from "./model/resolve-edit-target";
export {
  checkYamlDrift,
  buildDriftMessage,
  conflictDriftMessage,
  isApplyConflict,
  yamlAfterApply,
  manifestForApply,
  type DriftCheckResult,
} from "./model/drift-guard";
