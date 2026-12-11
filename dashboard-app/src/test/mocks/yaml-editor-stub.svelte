<script lang="ts">
  // Stands in for the CodeMirror YAML editor in component tests: a textarea with the same
  // value and onChange, so a test can type an edit. Ctrl/Cmd+S calls onSave, as the real
  // editor's Mod-s binding does.
  let {
    value = "",
    readonly = false,
    onChange,
    onSave,
  }: {
    value?: string;
    readonly?: boolean;
    onChange?: (next: string) => void;
    onSave?: () => void;
  } = $props();
</script>

<textarea
  aria-label="YAML editor"
  {value}
  {readonly}
  oninput={(event) => onChange?.((event.currentTarget as HTMLTextAreaElement).value)}
  onkeydown={(event) => {
    if ((event.ctrlKey || event.metaKey) && event.key === "s") {
      event.preventDefault();
      onSave?.();
    }
  }}
></textarea>
