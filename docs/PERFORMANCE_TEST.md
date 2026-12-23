# 스터디 목록 API 성능 측정

## 목적

`GET /api/studies`의 로컬 Docker 환경 기준 응답시간과 오류율을 k6로 측정한다. 이 API는 인증 없이
호출할 수 있고 `Controller → Service → Repository → DB` 조회 흐름 전체를 통과하므로 반복 측정의
기준점으로 사용한다.

이 문서의 임계값은 측정 전에 정한 품질 기준이며 실제 측정 결과가 아니다. 결과를 실행 전에
완료형으로 작성하지 않는다.

## 측정 대상

| 항목 | 값 |
| --- | --- |
| API | `GET /api/studies` |
| 환경 | Docker Compose의 Spring Boot + MySQL 8.4 |
| 기본 동시 사용자 | 10 VU |
| 기본 측정 시간 | 30초 |
| 사용자별 요청 간격 | 0.2초 |
| 인증 | 불필요 |
| 스크립트 | `performance/k6/study-list.js` |

스크립트의 `setup` 단계는 readiness를 확인하고 목록 API를 한 번 호출해 애플리케이션과 DB 연결을
워밍업한다. 워밍업 응답의 `openStudyCount`를 출력해 데이터 규모도 결과와 함께 확인할 수 있다.

## 사전 품질 기준

| 지표 | 기준 | 의미 |
| --- | --- | --- |
| `checks` | 성공률 99% 초과 | 상태 코드와 공통 응답 구조가 정상인지 확인 |
| `http_req_failed{endpoint:study-list}` | 실패율 1% 미만 | 목록 측정 요청의 네트워크·HTTP 실패 비율 |
| `http_req_duration{endpoint:study-list}` | p95 1,000ms 미만 | 목록 요청의 95%가 1초 안에 응답 |

이 기준은 로컬 학습 환경의 1차 기준이다. 측정 결과와 서비스 목표가 쌓이면 근거를 남기고 조정한다.

## 실행 절차

### 1. 로컬 서비스 시작

프로젝트 루트에서 실행한다.

```bash
docker compose up -d --build
docker compose ps
curl --fail --silent --show-error http://127.0.0.1:8080/actuator/health/readiness
```

정상 상태:

- `mysql`과 `backend`가 `healthy`이다.
- readiness 응답의 `status`가 `UP`이다.

### 2. k6 실행

k6를 따로 설치하지 않고 같은 버전으로 반복할 수 있도록, digest를 고정한 Docker 이미지를 사용한다.

```bash
docker run --rm \
  --volume "$PWD/performance:/scripts" \
  --workdir /scripts \
  --env BASE_URL=http://host.docker.internal:8080 \
  grafana/k6@sha256:5221b620a4f874faff6e32ba597aa667c058391fe4898b1c6f6377f062c6cdec run \
  --summary-export=/scripts/results/study-list-summary.json \
  /scripts/k6/study-list.js
```

정상 실행 시 시작 부분에 다음 형식의 준비 정보가 표시된다.

```text
측정 준비 완료: baseUrl=..., openStudyCount=..., vus=10, duration=30s
```

마지막 요약에서는 세 threshold가 모두 통과하고
`performance/results/study-list-summary.json`이 생성되어야 한다.

### 3. 조건 변경

환경 변수로 부하 조건을 변경할 수 있다.

```bash
docker run --rm \
  --volume "$PWD/performance:/scripts" \
  --workdir /scripts \
  --env BASE_URL=http://host.docker.internal:8080 \
  --env VUS=20 \
  --env DURATION=1m \
  --env SLEEP_SECONDS=0.2 \
  grafana/k6@sha256:5221b620a4f874faff6e32ba597aa667c058391fe4898b1c6f6377f062c6cdec \
  run /scripts/k6/study-list.js
```

조건을 바꾼 결과는 기본 측정과 섞지 않고 VU·시간·데이터 수를 함께 기록한다.

## 결과 기록

상태: **측정 완료**

| 항목 | 실제 결과 |
| --- | --- |
| 측정 일시 | 2026-08-29 03:45 KST |
| 실행 환경 | macOS Docker Desktop, Docker Compose Spring Boot + MySQL 8.4 |
| k6 이미지 | `grafana/k6@sha256:5221b620...c6cdec` |
| 부하 조건 | 10 VU, 30초, 요청 간격 0.2초 |
| 열린 스터디 수 | 2개 |
| 본 측정 요청 수 | 1,420건 |
| 본 측정 처리량 | 47.17 req/s |
| 평균 응답시간 | 10.38ms |
| 중앙값 | 10.84ms |
| p95 응답시간 | 14.38ms |
| p99 응답시간 | 16.18ms |
| 최대 응답시간 | 18.45ms |
| HTTP 실패율 | 0.00% (`0 / 1,420`) |
| checks 성공률 | 100.00% (`4,260 / 4,260`) |
| threshold 통과 여부 | 3개 모두 통과 |

위 응답시간은 `endpoint:study-list` 태그의 값이다. 전체 HTTP 요청은 readiness 1건과 워밍업 1건을
포함해 1,422건이며, 본 측정에서는 한 iteration에 목록 요청을 한 번 수행하므로 iteration 처리율을
목록 API 처리량으로 기록했다.

처리량은 서버의 최대 성능이 아니다. 사용자 10명이 요청마다 0.2초를 쉬므로 이 조건에서는 응답이 아무리
빨라도 약 50 req/s를 넘을 수 없다. 최대 처리량을 확인하려면 부하를 단계적으로 늘리는 별도 측정이 필요하다.
열린 스터디도 2개뿐이므로 데이터가 많을 때의 조회 성능은 이 결과로 판단하지 않는다.

## 반복 측정 비교

같은 조건으로 두 번 연속 실행했다. 두 실행 모두 실패 없이 threshold를 통과했다.

| 실행 | 본 측정 요청 | 처리량 | 평균 | p95 | p99 | 최대 | 실패율 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1차 | 1,390건 | 46.06 req/s | 14.87ms | 21.39ms | 24.21ms | 28.25ms | 0.00% |
| 2차 | 1,420건 | 47.17 req/s | 10.38ms | 14.38ms | 16.18ms | 18.45ms | 0.00% |

2차 실행은 동일한 JVM과 DB 컨테이너가 더 충분히 워밍업된 상태에서 수행됐다. 두 결과의 차이는
로컬 JVM JIT, 컨테이너 스케줄링, 시스템 부하의 영향을 포함하므로 단일 숫자를 운영 환경의 성능
보장값으로 해석하지 않는다. 1차 실행의 원본 JSON은 남아 있지 않다. 포트폴리오 대표값은 최종 실행이자 원본 JSON이 남은 2차 결과를 사용한다.

측정 직전 서비스 시작 명령 직후의 첫 readiness `curl`은 백엔드 health가 `starting`인 시점이라 빈
응답으로 끝났다. 이후 k6 `setup` 단계의 readiness와 워밍업이 성공한 뒤에만 본 측정이 시작됐으므로
이 시작 구간 오류는 성능 결과에 포함되지 않았다.

## 결과 해석 원칙

- 응답시간과 실패율은 워밍업을 제외한 `endpoint:study-list` 태그의 요약값을 기록한다.
- 전체 `http_reqs`에는 readiness와 워밍업 요청이 각각 1건 포함된다는 점을 함께 고려한다.
- 측정이 실패하면 실패 사실과 원인을 숨기지 않는다.
- 데이터 수, VU, 측정 시간을 제외한 응답시간 숫자만 비교하지 않는다.
- 로컬 결과를 실제 운영 트래픽의 처리 능력으로 표현하지 않는다.
- 무료 Render 배포 환경은 cold start와 외부 네트워크 영향을 받으므로 로컬 기준 결과와 섞지 않는다.

## 원본 결과

최종 실행의 k6 요약 원본은
[`performance/results/study-list-summary.json`](../performance/results/study-list-summary.json)에 보관한다.

원본 JSON의 `thresholds` 값 `false`는 기준을 위반하지 않았다는 뜻이며, 측정 실패를 의미하지 않는다.
