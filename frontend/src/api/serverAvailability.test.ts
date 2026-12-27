import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

function readyResponse(): Response {
  return new Response(JSON.stringify({ success: true, data: [] }), {
    headers: { 'Content-Type': 'application/json' },
  })
}

beforeEach(() => {
  vi.resetModules()
  vi.useFakeTimers()
  vi.stubEnv('VITE_API_BASE_URL', 'https://backend.example.test')
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe('첫 접속 서버 준비', () => {
  it('로컬 개발에서는 준비 확인 요청을 보내지 않는다', async () => {
    vi.stubEnv('VITE_API_BASE_URL', '')
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const { waitForServer, getServerStatus } = await import('./serverAvailability')

    await waitForServer()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(getServerStatus()).toBe('idle')
  })

  it('동시 요청은 준비 확인을 공유하고, 5초 뒤 안내 후 정상 응답에서 해제된다', async () => {
    let respond: (response: Response) => void = () => {}
    const fetchMock = vi.fn().mockImplementation(() => new Promise<Response>((resolve) => {
      respond = resolve
    }))
    vi.stubGlobal('fetch', fetchMock)
    const { waitForServer, getServerStatus } = await import('./serverAvailability')
    const first = waitForServer()
    const second = waitForServer()

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(getServerStatus()).toBe('checking')
    await vi.advanceTimersByTimeAsync(5_000)
    expect(getServerStatus()).toBe('waking')
    respond(readyResponse())
    await Promise.all([first, second])
    expect(getServerStatus()).toBe('ready')
    await waitForServer()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('기동 중 HTML 응답은 조회만 재시도하고 로그인 POST는 준비 후 한 번만 보낸다', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response('Application loading', { status: 503 }))
      .mockResolvedValueOnce(readyResponse())
      .mockResolvedValueOnce(new Response(JSON.stringify({ success: true, data: { accessToken: 'token' } })))
    vi.stubGlobal('fetch', fetchMock)
    const { apiRequest } = await import('./client')
    const request = apiRequest('/api/auth/login', { method: 'POST', body: { email: 'demo', password: 'test' } })

    await vi.advanceTimersByTimeAsync(3_000)
    await expect(request).resolves.toEqual({ accessToken: 'token' })
    expect(fetchMock.mock.calls.map(([url, options]) => [url, options.method ?? 'GET'])).toEqual([
      ['https://backend.example.test/api/studies', 'GET'],
      ['https://backend.example.test/api/studies', 'GET'],
      ['https://backend.example.test/api/auth/login', 'POST'],
    ])
  })

  it('실패할수록 재시도 간격을 늘리고 30초를 넘기지 않는다', async () => {
    const startedAt = Date.now()
    const requestedAt: number[] = []
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => {
      requestedAt.push((Date.now() - startedAt) / 1_000)
      throw new TypeError('Failed to fetch')
    }))
    const { waitForServer } = await import('./serverAvailability')
    const outcome = waitForServer().catch((error: unknown) => error)

    await vi.advanceTimersByTimeAsync(300_000)
    expect(await outcome).toBeInstanceOf(Error)
    expect(requestedAt).toEqual([0, 3, 9, 21, 45, 75, 105, 135, 165, 195, 225, 255, 285])
  })

  it('응답이 늦어도 1분까지는 요청을 끊지 않고 기다린다', async () => {
    const fetchMock = vi.fn().mockImplementation((_url: string, options: RequestInit) =>
      new Promise<Response>((resolve, reject) => {
        setTimeout(() => resolve(readyResponse()), 50_000)
        options.signal?.addEventListener('abort', () => reject(options.signal?.reason), { once: true })
      }))
    vi.stubGlobal('fetch', fetchMock)
    const { waitForServer, getServerStatus } = await import('./serverAvailability')
    const outcome = waitForServer()

    await vi.advanceTimersByTimeAsync(50_000)
    await outcome
    expect(getServerStatus()).toBe('ready')
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('네트워크 오류가 지속되면 5분 안에 종료하고 이후 다시 연결할 수 있다', async () => {
    const fetchMock = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'))
    vi.stubGlobal('fetch', fetchMock)
    const { waitForServer, getServerStatus } = await import('./serverAvailability')
    const outcome = waitForServer().catch((error: unknown) => error)

    await vi.advanceTimersByTimeAsync(300_000)
    expect(await outcome).toBeInstanceOf(Error)
    expect(getServerStatus()).toBe('error')
    expect(vi.getTimerCount()).toBe(0)
    fetchMock.mockResolvedValue(readyResponse())
    await waitForServer()
    expect(getServerStatus()).toBe('ready')
  })

  it('화면 요청을 취소해도 다른 요청의 서버 준비 확인은 유지한다', async () => {
    let respond: (response: Response) => void = () => {}
    const fetchMock = vi.fn().mockImplementation(() => new Promise<Response>((resolve) => {
      respond = resolve
    }))
    vi.stubGlobal('fetch', fetchMock)
    const { waitForServer, getServerStatus } = await import('./serverAvailability')
    const controller = new AbortController()
    const cancelled = waitForServer(controller.signal).catch((error: unknown) => error)
    const active = waitForServer()
    controller.abort()

    expect(await cancelled).toMatchObject({ name: 'AbortError' })
    respond(readyResponse())
    await active
    expect(getServerStatus()).toBe('ready')
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('쓰기 요청이 시간 초과되어도 다시 전송하지 않는다', async () => {
    vi.stubEnv('VITE_API_BASE_URL', '')
    const fetchMock = vi.fn().mockImplementation((_url: string, options: RequestInit) => {
      return new Promise<Response>((_resolve, reject) => {
        options.signal?.addEventListener('abort', () => reject(options.signal?.reason), { once: true })
      })
    })
    vi.stubGlobal('fetch', fetchMock)
    const { apiRequest } = await import('./client')
    const outcome = apiRequest('/api/studies', { method: 'POST', body: { title: '테스트' } })
      .catch((error: unknown) => error)

    await vi.advanceTimersByTimeAsync(30_000)
    expect(await outcome).toMatchObject({ name: 'ApiError', status: 408 })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('준비 확인 요청이 멈춰도 각 요청을 취소하고 전체 대기는 5분 안에 끝낸다', async () => {
    const fetchMock = vi.fn().mockImplementation((_url: string, options: RequestInit) => {
      return new Promise<Response>((_resolve, reject) => {
        options.signal?.addEventListener('abort', () => reject(options.signal?.reason), { once: true })
      })
    })
    vi.stubGlobal('fetch', fetchMock)
    const { waitForServer, getServerStatus } = await import('./serverAvailability')
    const outcome = waitForServer().catch((error: unknown) => error)

    await vi.advanceTimersByTimeAsync(300_000)
    expect(await outcome).toBeInstanceOf(Error)
    expect(getServerStatus()).toBe('error')
    expect(fetchMock.mock.calls.every(([, options]) => options.signal.aborted)).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('페이지를 오래 열어둔 뒤 다음 작업에서는 서버 준비를 다시 확인한다', async () => {
    const fetchMock = vi.fn().mockImplementation(() => Promise.resolve(readyResponse()))
    vi.stubGlobal('fetch', fetchMock)
    const { waitForServer } = await import('./serverAvailability')
    await waitForServer()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(fetchMock).toHaveBeenCalledTimes(1)

    await waitForServer()
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('서버가 준비되지 않으면 회원가입 요청을 전송하지 않는다', async () => {
    const fetchMock = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'))
    vi.stubGlobal('fetch', fetchMock)
    const { apiRequest } = await import('./client')
    const outcome = apiRequest('/api/auth/signup', { method: 'POST', body: { email: 'demo' } })
      .catch((error: unknown) => error)

    await vi.advanceTimersByTimeAsync(300_000)
    expect(await outcome).toMatchObject({ name: 'ApiError', status: 503 })
    expect(fetchMock.mock.calls.every(([url, options]) =>
      url.endsWith('/api/studies') && options.method === undefined,
    )).toBe(true)
  })
})
