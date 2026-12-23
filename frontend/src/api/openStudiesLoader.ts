import { ApiError } from './client'
import { nextRetryDelay } from './serverAvailability'
import { getOpenStudies, type StudySummary } from './studies'

const UNAVAILABLE_STATUSES = [408, 502, 503, 504]

function isServerUnavailable(error: unknown): boolean {
  return error instanceof ApiError && UNAVAILABLE_STATUSES.includes(error.status)
}

function waitBeforeRetry(signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const cancel = () => {
      clearTimeout(timer)
      reject(signal.reason)
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', cancel)
      resolve()
    }, nextRetryDelay())
    signal.addEventListener('abort', cancel, { once: true })
  })
}

// 목록 조회는 중복 실행해도 안전하므로 서버가 준비되거나 화면을 떠날 때까지 재시도한다.
export async function loadOpenStudies(signal: AbortSignal): Promise<StudySummary[]> {
  while (true) {
    try {
      return await getOpenStudies(signal)
    } catch (error) {
      signal.throwIfAborted()
      if (!isServerUnavailable(error)) throw error
    }
    await waitBeforeRetry(signal)
  }
}
