# 스터디 참여 승인 트랜잭션

이 문서는 `StudyApplicationService.approveApplication`의 실제 처리 순서와 동시성·rollback 보장 방식을
설명한다. 승인 API는 `POST /api/applications/{applicationId}/approve`이다.

## 정상 승인 흐름

```mermaid
sequenceDiagram
    autonumber
    actor Owner as 스터디 개설자
    participant JWT as JWT 인증 필터
    participant Controller as ApplicationController
    participant Service as StudyApplicationService
    participant ApplicationRepo as StudyApplicationRepository
    participant StudyRepo as StudyRepository
    participant MemberRepo as StudyMemberRepository
    participant DB as MySQL/TiDB

    Owner->>JWT: Bearer JWT와 승인 요청
    JWT->>JWT: 서명·만료 검증 후 userId 추출
    JWT->>Controller: 인증된 userId 전달
    Controller->>Service: approveApplication(userId, applicationId)
    Note over Service,DB: @Transactional 시작

    Service->>ApplicationRepo: findByIdForUpdate(applicationId)
    ApplicationRepo->>DB: 신청 행 SELECT ... FOR UPDATE
    DB-->>ApplicationRepo: PENDING 신청과 행 잠금
    ApplicationRepo-->>Service: StudyApplication
    Service->>Service: PENDING 상태 검증

    Service->>StudyRepo: findByIdForUpdate(studyId)
    StudyRepo->>DB: 스터디 행 SELECT ... FOR UPDATE
    DB-->>StudyRepo: 최신 정원 정보와 행 잠금
    StudyRepo-->>Service: Study
    Service->>Service: 개설자 권한·잔여 정원 검증

    Service->>Service: 신청 상태를 APPROVED로 변경
    Service->>Service: MEMBER 생성·approvedCount 증가
    Service->>MemberRepo: saveAndFlush(member)
    MemberRepo->>DB: 멤버 INSERT와 변경 Entity flush
    DB-->>MemberRepo: 저장 성공

    Note over Service,DB: 트랜잭션 commit 후 잠금 해제
    Service-->>Controller: ApplicationResponse
    Controller-->>Owner: 200 OK 공통 API 응답
```

신청과 스터디를 모두 잠근 뒤 상태를 변경한다. 특히 스터디는 잠금 쿼리로 새로 조회하므로 영속성
컨텍스트에 오래된 `approved_count`가 남아 있는 상태에서 정원을 판단하지 않는다.

## 동시 승인 시 정원 보호

정원이 한 자리 남은 스터디에 서로 다른 신청 두 건이 동시에 승인되는 상황이다. 신청 행은 서로 달라
각 요청이 자신의 신청 잠금은 얻을 수 있지만, 같은 스터디 행 잠금에서는 순서가 정해진다.

```mermaid
sequenceDiagram
    autonumber
    participant A as 승인 요청 A
    participant B as 승인 요청 B
    participant Service as StudyApplicationService
    participant DB as MySQL/TiDB

    par 서로 다른 신청 행 잠금
        A->>DB: 신청 A SELECT FOR UPDATE
        DB-->>A: 신청 A 잠금 획득
    and
        B->>DB: 신청 B SELECT FOR UPDATE
        DB-->>B: 신청 B 잠금 획득
    end

    A->>DB: 같은 스터디 SELECT FOR UPDATE
    DB-->>A: 스터디 잠금 획득<br/>approved_count = capacity - 1
    B->>DB: 같은 스터디 SELECT FOR UPDATE
    Note over B,DB: 요청 A가 끝날 때까지 대기

    A->>Service: 권한·정원 검증
    Service->>DB: 신청 승인·멤버 추가·승인 인원 증가
    A->>DB: commit
    DB-->>B: 스터디 잠금 획득<br/>approved_count = capacity
    B->>Service: 최신 값으로 정원 검증
    Service-->>B: StudyCapacityExceededException
    B->>DB: rollback
```

핵심은 애플리케이션 메모리의 동기화가 아니라 DB 행 잠금이다. 따라서 여러 서버 인스턴스에서 요청을
처리해도 같은 DB를 사용한다면 스터디별 승인 임계 구역이 유지된다.

현재 자동화 테스트는 정원 2명인 스터디에 개설자 1명이 있는 상태에서 신청 20건을 동시에 승인한다.
이 시나리오를 20회 반복하며 다음 결과를 검증한다.

- 승인 성공: 1건
- 정원 초과 실패: 19건
- 최종 `approved_count`: 2
- 최종 멤버 수: 개설자를 포함해 2명

## 승인과 취소·수정·마감이 겹칠 때

승인만 행을 잠그면 충분하지 않다. 일반 `SELECT`는 잠금을 기다리지 않으므로, 같은 행을 변경하는 다른
기능이 잠금 없이 조회하면 승인 commit 전의 값을 읽는다. Hibernate는 변경하지 않은 컬럼까지 함께
UPDATE하므로 이 옛값이 승인 결과를 덮어쓴다.

| 겹친 요청 | 잠금 없이 조회할 때 발생한 문제 | 잠그는 행 | 먼저 잠근 뒤 승인의 결과 |
| --- | --- | --- | --- |
| 신청 취소 | 신청은 `CANCELED`인데 멤버로 등록됨 | 신청 | `PENDING`이 아니므로 거부 |
| 스터디 수정 | `approved_count`가 승인 전 값으로 되돌아감 | 스터디 | 최신 값에서 인원 증가 |
| 모집 마감 | `approved_count`가 승인 전 값으로 되돌아감 | 스터디 | 최신 값에서 인원 증가 |

세 기능도 승인과 같은 `findByIdForUpdate`로 조회한다. 스터디 수정과 겹치는 흐름은 다음과 같다.

```mermaid
sequenceDiagram
    autonumber
    participant Update as 스터디 수정
    participant DB as MySQL/TiDB
    participant Approve as 신청 승인

    Update->>DB: 스터디 SELECT FOR UPDATE
    DB-->>Update: 스터디 잠금 획득<br/>approved_count = 1
    Approve->>DB: 신청 SELECT FOR UPDATE
    DB-->>Approve: 신청 잠금 획득
    Approve->>DB: 같은 스터디 SELECT FOR UPDATE
    Note over Approve,DB: 수정이 끝날 때까지 대기
    Update->>DB: 제목 변경 후 commit
    DB-->>Approve: 스터디 잠금 획득<br/>수정된 제목, approved_count = 1
    Approve->>DB: 멤버 추가·approved_count = 2 후 commit
```

승인은 신청 → 스터디 순서로 잠근다. 취소는 신청 행만, 수정과 마감은 스터디 행만 잠그므로 이 순서와
반대로 잠그는 경로가 없다.

마감된 스터디의 남은 신청은 승인할 수 있다. 따라서 마감이 먼저 끝나도 뒤이은 승인은 성공한다.

`ApprovalRaceConditionTest`가 세 경합을 검증한다.

## 저장 실패 시 전체 rollback

승인 상태와 승인 인원은 JPA 영속성 컨텍스트에서 먼저 변경된다. 이후 멤버 저장이 실패하더라도 세
변경은 하나의 트랜잭션 안에 있으므로 함께 rollback된다.

```mermaid
sequenceDiagram
    autonumber
    participant Service as StudyApplicationService
    participant Application as StudyApplication
    participant Study as Study
    participant MemberRepo as StudyMemberRepository
    participant DB as MySQL/TiDB

    Service->>DB: 신청·스터디 행 잠금
    Service->>Application: approve()
    Note right of Application: status = APPROVED<br/>decidedAt 설정
    Service->>Study: increaseApprovedCount()
    Service->>MemberRepo: saveAndFlush(member)
    MemberRepo->>DB: 멤버 INSERT
    DB--xMemberRepo: 저장 실패
    MemberRepo--xService: RuntimeException
    Service->>DB: 전체 트랜잭션 rollback
    Note over Application,DB: 신청은 PENDING 유지<br/>approved_count는 기존 값 유지<br/>멤버 행 없음
```

`StudyApplicationRollbackIntegrationTest`는 멤버 저장에 강제로 예외를 발생시키고 다음 세 결과를 다시
조회해 검증한다.

- 신청 상태가 `PENDING`으로 유지된다.
- `approved_count`가 증가하지 않는다.
- 신청자가 `study_members`에 저장되지 않는다.

## 계층별 책임

| 계층 | 승인 처리 책임 |
| --- | --- |
| JWT 필터 | 토큰 검증 후 개설자 후보의 `userId`를 인증 정보로 설정 |
| Controller | 경로 변수와 인증 사용자 ID를 Service에 전달하고 공통 응답 생성 |
| Service | 트랜잭션 경계, 상태·권한·정원 검증, 승인 상태 변경과 멤버 생성 |
| Repository | 신청·스터디 비관적 쓰기 잠금과 멤버 저장 |
| DB | 행 잠금 직렬화, UNIQUE·CHECK·FK 제약, commit·rollback의 원자성 보장 |

## 이 설계가 막는 문제

- 같은 신청을 중복 승인하거나 이미 처리된 신청의 상태를 다시 바꾸는 문제
- 마지막 한 자리에 여러 신청이 동시에 승인되어 정원을 초과하는 문제
- 승인과 취소·수정·마감이 겹쳐 신청 상태, 승인 인원, 멤버 수가 서로 달라지는 문제
- 멤버 저장만 실패했는데 신청 상태나 승인 인원만 변경되는 부분 반영 문제
- 스터디 개설자가 아닌 사용자가 신청을 승인하는 권한 우회 문제
