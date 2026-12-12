<script lang="ts">
  import Info from "@lucide/svelte/icons/info";
  import InlineNotice from "$shared/ui/inline-notice.svelte";
  import { Button } from "$shared/ui/button";
  import { openExternalUrl } from "$shared/api/in-app-browser";
  import {
    FEEDBACK_EMAIL,
    dismissFeedbackPrompt,
    feedbackMailOpened,
    feedbackMailto,
    feedbackOsLabel,
    feedbackPromptVisible,
    markFeedbackMailOpened,
  } from "$shared/lib/feedback-prompt";

  function writeToUs() {
    const os =
      typeof navigator === "undefined" ? "unknown OS" : feedbackOsLabel(navigator.userAgent);
    markFeedbackMailOpened();
    void openExternalUrl(feedbackMailto(__APP_VERSION__, os));
  }
</script>

{#if $feedbackPromptVisible}
  <InlineNotice
    class="mb-3"
    role="region"
    ariaLabel="Feedback"
    dismissible
    dismissLabel="Close"
    onDismiss={dismissFeedbackPrompt}
  >
    <!-- The live region is there from the start, so the text after the click is announced.
         min-h-7 is the button height: the row keeps its height when the button goes. -->
    <span class="flex min-h-7 flex-wrap items-center gap-x-3 gap-y-1" aria-live="polite">
      <Info class="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      {#if $feedbackMailOpened}
        <span class="min-w-0 flex-1 text-foreground"
          >Opened in your mail app. Nothing opened? Write to <span class="select-all"
            >{FEEDBACK_EMAIL}</span
          ></span
        >
      {:else}
        <span class="font-medium text-foreground">What was unclear?</span>
        <Button type="button" size="sm" variant="outline" class="h-7" onclick={writeToUs}>
          Write to us
        </Button>
        <span class="text-muted-foreground"
          >or email <span class="select-all text-foreground">{FEEDBACK_EMAIL}</span></span
        >
      {/if}
    </span>
  </InlineNotice>
{/if}
