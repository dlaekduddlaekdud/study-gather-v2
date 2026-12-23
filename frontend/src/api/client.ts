import type { ApiResponse } from './types'
import { fetchJson } from './http'
import { waitForServer } from './serverAvailability'

export class ApiError extends Error {
  readonly status: number

  constructor(message: string, status: number) {
    super(message)
    this.name = 'ApiError'
    this.status = status
  }
}

interface RequestOptions extends Omit<RequestInit, 'body'> {
  body?: unknown
  token?: string
}

export async function apiRequest<T>(path: string, options: RequestOptions = {}): Promise<T> {
  try {
    await waitForServer(options.signal)
  } catch (error) {
    if (options.signal?.aborted) throw error
    throw new ApiError('서버 연결이 지연되고 있습니다. 잠시 후 다시 시도해 주세요.', 503)
  }
  // 쓰기 요청은 서버 준비 후 한 번만 전송해 중복 생성을 방지한다.
  try {
    return await sendRequest<T>(path, options)
  } catch (error) {
    if (error instanceof DOMException && error.name === 'TimeoutError') {
      throw new ApiError('서버 응답이 늦어지고 있습니다. 저장 작업은 반영 여부를 먼저 확인해 주세요.', 408)
    }
    // fetch는 연결 실패를 TypeError로 던지므로 서버 연결 오류로 통일한다.
    if (error instanceof TypeError) {
      throw new ApiError('서버와 연결이 끊어졌습니다. 잠시 후 다시 시도해 주세요.', 503)
    }
    throw error
  }
}

async function sendRequest<T>(path: string, options: RequestOptions): Promise<T> {
  const { body, token, headers, ...requestInit } = options
  const { response, payload: rawPayload } = await fetchJson(path, {
    ...requestInit,
    headers: {
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  }, 30_000)

  const payload = rawPayload as ApiResponse<T> | null

  if (!response.ok || !payload?.success) {
    throw new ApiError(
      payload?.message ?? '요청을 처리하는 중 문제가 발생했습니다.',
      response.status,
    )
  }

  return payload.data
}
