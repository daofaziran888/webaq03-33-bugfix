<template>
  <div class="reviewer-bar" data-testid="reviewer-bar">
    <label class="reviewer-field">
      <span>当前复核席 / 复核人</span>
      <input
        :value="reviewer"
        data-testid="current-reviewer"
        type="text"
        placeholder="例如：复核员甲"
        autocomplete="off"
        @input="onInput"
      />
    </label>
    <p class="reviewer-hint">领取、签收、结清与放行都会记录到这个真实责任人名下；切换身份后可由下一席继续领取。</p>
  </div>
</template>

<script setup lang="ts">
import { useReviewSession } from '@/composables/use-review-session'

const { reviewer, updateReviewer } = useReviewSession()

function onInput(event: Event) {
  updateReviewer((event.target as HTMLInputElement).value)
}
</script>
