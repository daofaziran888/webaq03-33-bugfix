import { ref } from 'vue'

import { getCurrentReviewer, setCurrentReviewer } from '@/domain/review-case'

// 全局共享的「当前复核席」身份，复核工作台与更正明细共用。
const reviewer = ref<string>(getCurrentReviewer())

export function useReviewSession() {
  function updateReviewer(name: string) {
    reviewer.value = name
    setCurrentReviewer(name)
  }
  /** 打开案例时，若尚未选择身份，可由当前在办受理人带入 */
  function seedReviewer(name?: string | null) {
    if (!reviewer.value && name) {
      reviewer.value = name
      setCurrentReviewer(name)
    }
  }
  return { reviewer, updateReviewer, seedReviewer }
}
