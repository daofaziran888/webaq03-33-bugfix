<template>
  <section class="page review-queue-page" data-testid="review-queue-page">
    <header class="page-head">
      <div>
        <h2>复核依据台</h2>
        <p class="page-desc">
          一份分析的每项环境 / 空白异常都是独立复核依据：分别确认、分别撤回，放行只按当前仍生效的依据处理。
        </p>
      </div>
    </header>

    <ReviewerBar />
    <ReviewTodoPanel />
  </section>
</template>

<script setup lang="ts">
import ReviewTodoPanel from '@/components/ReviewTodoPanel.vue'
import ReviewerBar from '@/components/ReviewerBar.vue'
</script>
