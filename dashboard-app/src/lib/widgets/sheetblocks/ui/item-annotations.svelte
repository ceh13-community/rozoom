<script lang="ts">
  import { writable } from "svelte/store";
  import { ChevronDown, ChevronUp } from "$shared/ui/icons";
  import * as Table from "$shared/ui/table";
  import { formatMetadataValue } from "$shared/lib/metadata-value-format";

  export let selectedItem;

  const expandedFields = writable(new Set<string>());

  function toggleExpand(field: string) {
    expandedFields.update((set) => {
      const newSet = new Set(set);
      if (newSet.has(field)) {
        newSet.delete(field);
      } else {
        newSet.add(field);
      }
      return newSet;
    });
  }
</script>

{#if selectedItem?.metadata?.annotations}
  <Table.Row onclick={() => toggleExpand("annotations")} class="cursor-pointer">
    <Table.Cell>
      <div class="flex items-center">
        <span>Annotations</span>
        {#if Object.keys(selectedItem.metadata.annotations).length > 0}
          {#if $expandedFields.has("annotations")}
            <ChevronUp class="h-4 w-4" />
          {:else}
            <ChevronDown class="h-4 w-4" />
          {/if}
        {/if}
      </div>
    </Table.Cell>
    <Table.Cell>
      {#if $expandedFields.has("annotations")}
        <div class="space-y-1 font-mono text-xs">
          {#each Object.entries(selectedItem.metadata.annotations) as [key, value] (key)}
            {@const formatted = formatMetadataValue(value)}
            <div class="break-all">
              <span class="font-medium">{key}:</span>
              {#if formatted.json}
                <pre class="mt-1 whitespace-pre-wrap break-all">{formatted.text}</pre>
              {:else}
                {formatted.text}
              {/if}
            </div>
          {/each}
        </div>
      {:else}
        {Object.keys(selectedItem.metadata.annotations).length}
      {/if}
    </Table.Cell>
  </Table.Row>
{/if}
