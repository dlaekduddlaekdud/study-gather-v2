import { fetchJson } from './http'

type ServerStatus = 'idle' | 'checking' | 'waking' | 'ready' | 'error'

const CHECK_TIMEOUT_MS = 60_000
// 무료 서버 기동이 3분을 넘기도 해, 켜지는 중에 오류로 안내하지 않도록 여유를 둔다.
const SERVER_WAIT_LIMIT_MS = 300_000
const MIN_RETRY_DELAY_MS = 3_000
const MAX_RETRY_DELAY_MS = 30_000

let status: ServerStatus = 'idle'
let failureCount = 0
let pending: Promise<void> | null = null
let lastReadyAt = 0
const listeners = new Set<() => void>()

export function subscribeToServer(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function getServerStatus(): ServerStatus {
  return status
}

function updateStatus(next: ServerStatus) {
  status = next
  listeners.forEach((listener) => listener())
}

// 잦은 재시도로 호스팅의 요청 제한에 걸리지 않도록 실패할수록 간격을 늘린다.
export function nextRetryDelay(): number {
  const delay = Math.min(MIN_RETRY_DELAY_MS * 2 ** failureCount, MAX_RETRY_DELAY_MS)
  failureCount += 1
  return delay
}

function isReadyPayload(payload: unknown): boolean {
  return typeof payload === 'object' && payload !== null &&
    'success' in payload && payload.success === true &&
    'data' in payload && Array.isArray(payload.data)
}

async function checkServer(): Promise<void> {
  // 재확인 중에 지연 안내가 사라졌다 나타나지 않도록 준비될 때까지 유지한다.
  if (status !== 'error') updateStatus('checking')
  const noticeTimer = setTimeout(() => {
    if (status === 'checking') updateStatus('waking')
  }, 5_000)
  const deadline = Date.now() + SERVER_WAIT_LIMIT_MS

  try {
    while (Date.now() < deadline) {
      try {
        // 기존 공개 API를 사용해 CORS 설정 변경 없이 DB 조회까지 확인한다.
        const { response, payload } = await fetchJson('/api/studies', {
          cache: 'no-store',
        }, Math.min(CHECK_TIMEOUT_MS, deadline - Date.now()))
        if (response.ok && isReadyPayload(payload)) {
          lastReadyAt = Date.now()
          failureCount = 0
          updateStatus('ready')
          return
        }
      } catch {
        // 서버 기동 중의 네트워크 오류와 시간 초과에는 조회만 재시도한다.
      }
      const remaining = deadline - Date.now()
      if (remaining > 0) {
        await new Promise<void>((resolve) => setTimeout(resolve, Math.min(nextRetryDelay(), remaining)))
      }
    }
    updateStatus('error')
    throw new Error('서버 연결이 지연되고 있습니다. 잠시 후 다시 시도해 주세요.')
  } finally {
    clearTimeout(noticeTimer)
  }
}

function ensureServer(): Promise<void> {
  if (!import.meta.env.VITE_API_BASE_URL?.trim() ||
    (status === 'ready' && Date.now() - lastReadyAt < 60_000)) {
    return Promise.resolve()
  }
  // 화면 이동이나 동시 요청에도 서버 준비 확인은 하나만 실행한다.
  if (!pending) {
    pending = checkServer().finally(() => { pending = null })
  }
  return pending
}

export function waitForServer(signal?: AbortSignal | null): Promise<void> {
  if (!signal) return ensureServer()
  signal.throwIfAborted()

  return new Promise<void>((resolve, reject) => {
    const cancel = () => reject(signal.reason)
    signal.addEventListener('abort', cancel, { once: true })
    ensureServer().then(resolve, reject).finally(() => {
      signal.removeEventListener('abort', cancel)
    })
  })
}

export function warmUpServer() {
  void waitForServer().catch(() => {
    // 자동 시작 실패는 공통 안내와 각 화면의 오류 처리로 전달한다.
  })
}
