<script lang="ts">
  // Test-only: reads its item once when created, as the cluster cards do with the uuid.
  const { item }: { item: { id: string; name: string } } = $props();
  // svelte-ignore state_referenced_locally
  const createdFor = item.id;
</script>

<div data-testid="card" data-shown={item.id} data-created-for={createdFor}>{item.name}</div>
