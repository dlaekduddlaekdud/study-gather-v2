import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const study = {
  id: 1,
  ownerId: 1,
  title: '테스트 스터디',
  capacity: 5,
  approvedCount: 1,
  recruitmentDeadline: '2099-12-31T23:59:00',
  status: 'OPEN',
}

function studiesResponse(): Response {
  return new Response(JSON.stringify({ success: true, data: [study] }))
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

describe('서버 기동 중 스터디 목록 조회', () => {
  it('서버 기동이 2분을 넘겨도 준비되면 목록을 반환한다', async () => {
    const readyAt = Date.now() + 200_000
    const fetchMock = vi.fn().mockImplementation(async () => {
      if (Date.now() < readyAt) throw new TypeError('Failed to fetch')
      return studiesResponse()
    })
    vi.stubGlobal('fetch', fetchMock)
    const { loadOpenStudies } = await import('./openStudiesLoader')
    const { getServerStatus } = await import('./serverAvailability')
    const outcome = loadOpenStudies(new AbortController().signal)
      .catch((error: unknown) => error)

    await vi.advanceTimersByTimeAsync(130_000)
    expect(getServerStatus()).toBe('error')
    await vi.advanceTimersByTimeAsync(100_000)
    expect(await outcome).toEqual([study])
    // 2분이 지난 뒤에도 짧은 간격으로 되돌아가지 않아야 한다.
    expect(fetchMock.mock.calls.length).toBeLessThanOrEqual(12)
    expect(getServerStatus()).toBe('ready')
    expect(vi.getTimerCount()).toBe(0)
  })

  it.each([
    ['네트워크 오류', () => Promise.reject(new TypeError('Failed to fetch'))],
    ['502 HTML 응답 오류', () => Promise.resolve(new Response('Bad Gateway', { status: 502 }))],
  ])('준비 확인 직후 실제 조회가 %s로 실패해도 다시 조회한다', async (_name, fail) => {
    vi.stubGlobal('fetch', vi.fn()
      .mockImplementationOnce(() => Promise.resolve(studiesResponse()))
      .mockImplementationOnce(fail)
      .mockImplementation(() => Promise.resolve(studiesResponse())))
    const { loadOpenStudies } = await import('./openStudiesLoader')
    const outcome = loadOpenStudies(new AbortController().signal)
      .catch((error: unknown) => error)

    await vi.advanceTimersByTimeAsync(5_000)
    expect(await outcome).toEqual([study])
  })

  it('서버가 응답한 일반 오류는 재시도하지 않고 전달한다', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(studiesResponse())
      .mockResolvedValueOnce(new Response(
        JSON.stringify({ success: false, message: '서버 오류', data: null }),
        { status: 500 },
      ))
    vi.stubGlobal('fetch', fetchMock)
    const { loadOpenStudies } = await import('./openStudiesLoader')

    await expect(loadOpenStudies(new AbortController().signal))
      .rejects.toMatchObject({ status: 500, message: '서버 오류' })
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('재시도 대기 중 화면을 떠나면 조회를 중단한다', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(studiesResponse())
      .mockRejectedValue(new TypeError('Failed to fetch'))
    vi.stubGlobal('fetch', fetchMock)
    const { loadOpenStudies } = await import('./openStudiesLoader')
    const controller = new AbortController()
    const outcome = loadOpenStudies(controller.signal).catch((error: unknown) => error)

    await vi.advanceTimersByTimeAsync(1_000)
    controller.abort()
    expect(await outcome).toMatchObject({ name: 'AbortError' })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(vi.getTimerCount()).toBe(0)
  })
})
