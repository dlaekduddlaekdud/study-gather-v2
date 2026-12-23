import http from 'k6/http'
import { check, sleep } from 'k6'

const baseUrl = (__ENV.BASE_URL || 'http://localhost:8080').replace(/\/+$/, '')
const virtualUsers = parsePositiveInteger(__ENV.VUS, 10)
const duration = __ENV.DURATION || '30s'
const sleepSeconds = parseNonNegativeNumber(__ENV.SLEEP_SECONDS, 0.2)

export const options = {
  vus: virtualUsers,
  duration,
  thresholds: {
    checks: ['rate>0.99'],
    'http_req_failed{endpoint:study-list}': ['rate<0.01'],
    'http_req_duration{endpoint:study-list}': ['p(95)<1000'],
  },
  summaryTrendStats: ['avg', 'med', 'p(90)', 'p(95)', 'p(99)', 'max'],
}

export function setup() {
  const readinessResponse = http.get(`${baseUrl}/actuator/health/readiness`, {
    tags: { endpoint: 'readiness' },
  })

  if (readinessResponse.status !== 200) {
    throw new Error(`백엔드 readiness 확인 실패: HTTP ${readinessResponse.status}`)
  }

  const warmupResponse = requestStudyList('warmup')
  const warmupBody = parseJson(warmupResponse)

  if (!isSuccessfulStudyList(warmupResponse, warmupBody)) {
    throw new Error(`스터디 목록 워밍업 실패: HTTP ${warmupResponse.status}`)
  }

  console.log(
    `측정 준비 완료: baseUrl=${baseUrl}, openStudyCount=${warmupBody.data.length}, ` +
      `vus=${virtualUsers}, duration=${duration}`,
  )
}

export default function () {
  const response = requestStudyList()
  const body = parseJson(response)

  check(response, {
    '응답 상태가 200이다': (result) => result.status === 200,
    '공통 응답 success가 true다': () => body?.success === true,
    '스터디 목록 data가 배열이다': () => Array.isArray(body?.data),
  })

  sleep(sleepSeconds)
}

function requestStudyList(endpoint = 'study-list') {
  return http.get(`${baseUrl}/api/studies`, {
    headers: { Accept: 'application/json' },
    tags: { endpoint },
  })
}

function parseJson(response) {
  try {
    return response.json()
  } catch {
    return null
  }
}

function isSuccessfulStudyList(response, body) {
  return response.status === 200 && body?.success === true && Array.isArray(body?.data)
}

function parsePositiveInteger(value, fallback) {
  if (value === undefined) return fallback

  const parsed = Number.parseInt(value, 10)
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback
}

function parseNonNegativeNumber(value, fallback) {
  if (value === undefined) return fallback

  const parsed = Number.parseFloat(value)
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback
}
