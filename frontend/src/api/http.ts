export function resolveApiUrl(path: string): string {
  const baseUrl = import.meta.env.VITE_API_BASE_URL?.replace(/\/+$/, '')
  return baseUrl ? `${baseUrl}${path.startsWith('/') ? path : `/${path}`}` : path
}

export async function fetchJson(path: string, options: RequestInit, timeoutMs: number) {
  const controller = new AbortController()
  const cancel = () => controller.abort(options.signal?.reason)
  options.signal?.throwIfAborted()
  options.signal?.addEventListener('abort', cancel, { once: true })
  const timer = setTimeout(
    () => controller.abort(new DOMException('응답 대기 시간이 초과되었습니다.', 'TimeoutError')),
    timeoutMs,
  )

  try {
    const response = await fetch(resolveApiUrl(path), { ...options, signal: controller.signal })
    controller.signal.throwIfAborted()
    const payload: unknown = await response.json().catch((error: unknown) => {
      controller.signal.throwIfAborted()
      if (error instanceof SyntaxError) return null
      throw error
    })
    controller.signal.throwIfAborted()
    return { response, payload }
  } finally {
    clearTimeout(timer)
    options.signal?.removeEventListener('abort', cancel)
  }
}
