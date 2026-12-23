# 스터디 승인 동시성 테스트 결과

## 목적

스터디의 마지막 한 자리에 여러 신청이 동시에 승인될 때 정원을 초과하지 않는지 검증한다. 승인 도중
멤버 저장이 실패할 경우 신청 상태, 승인 인원, 멤버 데이터가 모두 rollback되는지도 함께 확인한다.
승인이 신청 취소, 스터디 수정, 모집 마감과 겹칠 때 데이터가 어긋나지 않는지도 검증한다.

이 테스트는 처리량을 측정하는 성능 테스트가 아니라 경쟁 상태와 트랜잭션 원자성을 재현하는 통합
테스트다.

## 검증 환경

동시 승인과 rollback 테스트의 최초 실행 환경이다. 승인과 다른 요청의 경합 테스트는
[별도 항목](#승인과-다른-요청의-경합-테스트)에 기록한다.

| 항목 | 값 |
| --- | --- |
| 실행 일시 | 2026-08-28 23:50 KST |
| Java | 21.0.12.1 |
| Spring Boot | 4.1.1 |
| Database | MySQL 8.4.11 |
| 트랜잭션 격리 수준 | `REPEATABLE_READ` |
| DB 스키마 | Flyway 버전 4, 마이그레이션 4개 검증 완료 |
| 동시 실행 스레드 | 20개 |
| 반복 횟수 | 20회 |

실행 결과는 Gradle이 생성한 다음 XML에서 확인했다.

- `backend/build/test-results/test/TEST-com.studygather.application.service.StudyApprovalConcurrencyTest.xml`
- `backend/build/test-results/test/TEST-com.studygather.application.service.StudyApplicationRollbackIntegrationTest.xml`

`build/` 결과물은 저장소에 커밋하지 않으므로, 재현 가능한 테스트 코드와 이 문서에 실행 조건과 결과를
남긴다.

## 동시 승인 시나리오

각 반복은 다른 테스트 데이터와 트랜잭션으로 다음 순서를 수행한다.

1. 정원 2명인 스터디를 만들고 개설자를 첫 번째 멤버로 저장한다.
2. 서로 다른 사용자 20명이 `PENDING` 신청을 생성한다.
3. 크기 20의 스레드 풀과 `CountDownLatch`로 승인 시작 시점을 맞춘다.
4. 20개 요청이 서로 다른 신청을 동시에 승인한다.
5. 모든 요청이 종료된 뒤 반환 결과와 DB 최종 상태를 조회한다.

승인 Service는 신청 행을 먼저 잠근 뒤 같은 스터디 행을 `SELECT ... FOR UPDATE`로 잠근다. 서로 다른 신청
행은 동시에 잠글 수 있지만, 같은 스터디 행을 잠그는 시점부터 요청이 직렬화된다.

## 반복별 기대 결과

| 검증 항목 | 기대값 |
| --- | ---: |
| 승인 성공 | 1건 |
| 정원 초과 예외 | 19건 |
| DB의 `APPROVED` 신청 | 1건 |
| 최종 `approved_count` | 2명 |
| 최종 스터디 멤버 | 2명 |

위 검증을 한 번만 성공시키지 않고 `@RepeatedTest(20)`으로 반복한다. 전체 실행으로 환산하면 독립된
20개 시나리오에서 승인 시도 400건을 발생시키며, 매 반복의 DB 최종 상태를 다시 검증한다.

## 실행 결과

### 동시성 테스트

| 항목 | 결과 |
| --- | ---: |
| 반복 테스트 | 20건 |
| 성공 | 20건 |
| 실패 | 0건 |
| 오류 | 0건 |
| skip | 0건 |
| 테스트 스위트 시간 | 2.605초 |

20회 모두에서 정확히 1건만 승인되고 19건은 정원 초과로 종료됐다. 저장된 승인 신청은 1건,
`approved_count`와 개설자를 포함한 멤버 수는 모두 2명으로 일치했다. 정원을 넘어 저장된 승인 결과는
없었다.

### rollback 테스트

| 항목 | 결과 |
| --- | ---: |
| 테스트 | 1건 |
| 성공 | 1건 |
| 실패·오류·skip | 0건 |
| 테스트 스위트 시간 | 1.182초 |

`StudyMemberRepository.saveAndFlush`에서 예외를 강제로 발생시킨 뒤 DB를 다시 조회해 다음 상태를
확인했다.

- 신청 상태: `PENDING`
- `approved_count`: 1명
- 신청자의 멤버 데이터: 없음

신청 승인과 승인 인원 증가는 멤버 저장과 같은 트랜잭션에 있으므로, 중간 저장 실패 시 부분 반영 없이
함께 rollback됐다.

### 승인과 다른 요청의 경합 테스트

| 항목 | 값 |
| --- | --- |
| 실행 일시 | 2026-12-23 16:25 KST |
| Database | MySQL 8.4.11 |
| 테스트 | 3건 |
| 성공 | 3건 |
| 실패·오류·skip | 0건 |
| 테스트 스위트 시간 | 1.055초 |

이 테스트는 스레드 실행 시점에 기대지 않고 다음 순서를 고정한다.

1. 취소·수정·마감 중 하나를 실행하고, 대상 행을 조회한 직후 멈춘다.
2. 다른 트랜잭션에서 `FOR UPDATE SKIP LOCKED`로 그 행이 잠겼는지 확인한다.
3. 잠기지 않았으면 승인을 commit까지 끝낸다. 잠겼으면 승인을 시작만 한다.
4. 멈춘 요청을 재개하고, 두 요청이 끝난 뒤 DB 최종 상태를 조회한다.

| 승인과 겹친 요청 | 잠금 적용 전 | 잠금 적용 후 |
| --- | --- | --- |
| 신청 취소 | `CANCELED` 신청자가 멤버로 등록됨 | 승인이 거부되고 멤버 없음 |
| 스터디 수정 | 멤버 2명, `approved_count` 1명 | 제목 변경, 둘 다 2명 |
| 모집 마감 | 멤버 2명, `approved_count` 1명 | `CLOSED`, 둘 다 2명 |

수정 과정에서는 로컬 MySQL 9.5.0으로 경로별 3회씩 실행해, 잠금 적용 전에는 3회 모두 실패하고 적용
후에는 3회 모두 통과하는 것을 확인했다. 위 표의 최종 실행은 CI와 같은 MySQL 8.4.11에서 전체 테스트
130건과 함께 수행했으며 모두 통과했다.

## 결론

현재 구현은 테스트한 조건에서 다음 불변식을 유지했다.

```text
approved_count <= capacity
승인된 신청 수 = 새로 추가된 MEMBER 수
approved_count = 개설자를 포함한 멤버 수
승인 트랜잭션 실패 시 부분 데이터 없음
```

비관적 잠금이 마지막 자리의 승인 요청을 DB 수준에서 직렬화하고, `@Transactional`이 신청·스터디·멤버
변경의 원자성을 보장한다는 것을 확인했다. 같은 행을 변경하는 취소·수정·마감도 같은 잠금을 사용해야
승인 결과가 유지된다는 것도 확인했다.

## 한계

- 로컬 단일 애플리케이션 프로세스와 MySQL 환경에서 수행한 기능 검증이다.
- 20개 동시 요청은 경쟁 상태 재현 조건이며 운영 환경의 최대 처리량을 뜻하지 않는다.
- 잠금 대기 시간이나 처리량은 이 테스트가 아니라 별도 성능 측정 대상으로 다뤄야 한다.
- DB 종류나 격리 수준을 변경하면 같은 시나리오를 다시 실행해야 한다.

## 재현 방법

MySQL 컨테이너가 `healthy`인 상태에서 프로젝트의 `backend` 디렉터리로 이동해 실행한다.

```bash
cd backend
set -a
source ../.env
set +a
./gradlew test \
  --tests 'com.studygather.application.service.StudyApprovalConcurrencyTest' \
  --tests 'com.studygather.application.service.ApprovalRaceConditionTest' \
  --tests 'com.studygather.application.service.StudyApplicationRollbackIntegrationTest'
```

정상 결과:

```text
BUILD SUCCESSFUL
```

관련 구현과 상세 흐름:

- [동시성 테스트 코드](../backend/src/test/java/com/studygather/application/service/StudyApprovalConcurrencyTest.java)
- [승인 경합 테스트 코드](../backend/src/test/java/com/studygather/application/service/ApprovalRaceConditionTest.java)
- [rollback 테스트 코드](../backend/src/test/java/com/studygather/application/service/StudyApplicationRollbackIntegrationTest.java)
- [승인 트랜잭션 시퀀스](APPROVAL_TRANSACTION.md)
- [비관적 잠금 ADR](adr/0001-pessimistic-locking-for-study-approval.md)
