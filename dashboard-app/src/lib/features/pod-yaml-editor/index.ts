export {
  resolveEditableTarget,
  kindToResource,
  type EditablePodRef,
  type EditableTarget,
} from "./model/resolve-edit-target";
export {
  checkYamlDrift,
  buildDriftMessage,
  yamlAfterApply,
  manifestForApply,
  type DriftCheckResult,
} from "./model/drift-guard";
