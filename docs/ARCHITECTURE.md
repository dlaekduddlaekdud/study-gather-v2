# Study Gather v2 아키텍처

이 문서는 현재 코드와 Flyway 마이그레이션을 기준으로 데이터 구조와 요청 처리 구조를 설명한다.
계획이 아니라 실제 구현된 구성만 포함한다.

## ERD

```mermaid
erDiagram
    USERS {
        BIGINT id PK
        VARCHAR email UK
        VARCHAR password_hash
        VARCHAR nickname
        VARCHAR role
        DATETIME created_at
        DATETIME updated_at
    }

    STUDIES {
        BIGINT id PK
        BIGINT owner_id FK
        VARCHAR title
        VARCHAR description
        INT capacity
        INT approved_count
        DATETIME recruitment_deadline
        VARCHAR status
        DATETIME created_at
        DATETIME updated_at
    }

    STUDY_MEMBERS {
        BIGINT id PK
        BIGINT study_id FK
        BIGINT user_id FK
        VARCHAR member_role
        DATETIME joined_at
    }

    STUDY_APPLICATIONS {
        BIGINT id PK
        BIGINT study_id FK
        BIGINT applicant_id FK
        VARCHAR message
        VARCHAR status
        DATETIME decided_at
        DATETIME created_at
        DATETIME updated_at
    }

    USERS ||--o{ STUDIES : owns
    USERS ||--o{ STUDY_MEMBERS : participates
    STUDIES ||--o{ STUDY_MEMBERS : has
    USERS ||--o{ STUDY_APPLICATIONS : submits
    STUDIES ||--o{ STUDY_APPLICATIONS : receives
```

### 테이블별 역할

| 테이블 | 역할 | 핵심 무결성 규칙 |
| --- | --- | --- |
| `users` | 인증 주체와 사용자 프로필 저장 | 이메일 유일성, `USER`·`ADMIN` 역할 제한 |
| `studies` | 스터디 정보와 모집 상태 저장 | 최소 정원 2명, 승인 인원은 1명 이상이며 정원 이하, `OPEN`·`CLOSED` 상태 제한 |
| `study_members` | 실제 참여가 확정된 사용자 저장 | 한 사용자는 같은 스터디에 한 번만 참여, `OWNER`·`MEMBER` 역할 제한 |
| `study_applications` | 참여 신청과 처리 상태 저장 | 한 사용자는 같은 스터디에 한 번만 신청, `PENDING`·`APPROVED`·`REJECTED`·`CANCELED` 상태 제한 |

스터디 생성 시 `studies`와 개설자의 `study_members` 행을 같은 트랜잭션에 저장한다. 따라서 개설자는
별도 신청 없이 `OWNER` 멤버가 되고, `approved_count`의 초기값은 1이다.

## 배포 아키텍처

```mermaid
flowchart LR
    User[사용자 브라우저]
    Workers[Cloudflare Workers<br/>React 정적 파일]
    Render[Render Web Service<br/>Spring Boot API]
    Security[Spring Security<br/>JWT 인증 필터]
    Api[Controller → Service → Repository]
    TiDB[(TiDB Cloud Starter<br/>MySQL 호환 DB)]
    Flyway[Flyway]

    User -->|화면 요청| Workers
    Workers -->|HTML · CSS · JavaScript| User
    User -->|HTTPS API 요청<br/>Bearer JWT| Render
    Render --> Security
    Security --> Api
    Api -->|JPA · JDBC/TLS| TiDB
    Flyway -->|애플리케이션 시작 시<br/>스키마 검증·마이그레이션| TiDB
    Render -. 실행 .-> Flyway
```

프론트엔드 빌드에는 `VITE_API_BASE_URL`로 Render API 주소를 주입한다. 배포 백엔드는 Cloudflare
Workers Origin과 로컬 개발 Origin을 CORS 허용 목록에 등록한다. Render와 TiDB는 Singapore 리전을
사용해 백엔드와 DB 사이의 리전 간 통신을 줄였다.

현재 배포는 무료 학습·포트폴리오 환경이다. Render 인스턴스가 유휴 상태에서 중지될 수 있으므로 첫
요청 지연이 발생할 수 있으며, 고가용성이나 무중단 배포를 보장하는 운영 구성은 아니다.

프론트엔드는 이 지연을 다음과 같이 처리한다.

- 사이트 진입 시 `GET /api/studies`로 서버를 깨우고, 5초 이상 걸리면 연결 안내를 표시한다.
- 실패하면 3초에서 최대 30초까지 간격을 늘려 재시도한다. 요청 제한에 걸릴 위험을 줄이기 위해서다.
- 스터디 목록은 서버가 준비되면 새로고침 없이 표시한다. 다른 화면은 2분 안에 준비되지 않으면
  새로고침이 필요하다.
- 로그인·생성 같은 쓰기 요청은 중복 처리를 막기 위해 자동 재전송하지 않는다.

## 로컬 실행 아키텍처

```mermaid
flowchart LR
    Browser[브라우저]
    Vite[Vite 개발 서버<br/>localhost:5173]
    Backend[Spring Boot 컨테이너<br/>localhost:8080]
    MySQL[(MySQL 8.4 컨테이너<br/>localhost:3307)]
    Volume[(mysql-data 볼륨)]

    Browser -->|화면·API 요청| Vite
    Vite -->|"/api 프록시"| Backend
    Backend -->|Docker 내부 mysql:3306| MySQL
    MySQL --> Volume
```

프론트엔드는 Docker Compose에 포함하지 않고 Vite 개발 서버로 따로 실행한다. `VITE_API_BASE_URL`을 비워
두면 Vite가 `/api` 요청을 백엔드로 전달한다.

Docker Compose는 MySQL의 healthcheck가 통과한 뒤 백엔드를 시작한다. 백엔드 readiness는 DB 연결을
포함하므로 애플리케이션 프로세스뿐 아니라 요청 처리 가능 상태까지 확인한다.

## 백엔드 요청 처리 흐름

```mermaid
flowchart TD
    Request[HTTP 요청]
    Filter[Correlation ID · JWT 필터]
    Controller[Controller<br/>입력 검증 · DTO 변환]
    Service[Service<br/>권한 · 상태 규칙 · 트랜잭션]
    Repository[Repository<br/>JPA 조회 · 저장 · 잠금]
    Database[(MySQL/TiDB)]
    EntryPoint[JwtAuthenticationEntryPoint]
    Advice[GlobalExceptionHandler]
    Response[ApiResponse 또는 ErrorResponse]

    Request --> Filter --> Controller --> Service --> Repository --> Database
    Database --> Repository --> Service --> Controller --> Response
    Filter -. 인증 실패 .-> EntryPoint
    Controller -. 검증·처리 실패 .-> Advice
    Service -. 비즈니스 예외 .-> Advice
    EntryPoint --> Response
    Advice --> Response
```

- Controller는 Entity를 직접 반환하지 않고 요청·응답 DTO와 공통 API 응답 형식을 사용한다.
- Service는 비즈니스 규칙과 트랜잭션 경계를 담당한다.
- Repository는 영속성 접근을 담당하며, 신청 처리와 스터디 변경에서는 비관적 쓰기 잠금을 사용한다.
- 인증 실패는 Controller에 도달하기 전에 `JwtAuthenticationEntryPoint`가 401 응답으로 처리한다.
- 전역 예외 처리기는 Controller 이후의 예외를 일관된 오류 응답으로 변환하고 correlation ID를 통해 로그 추적을 돕는다.

## 설계상 핵심 선택

### DB 제약과 애플리케이션 검증을 함께 사용

신청 전에 중복 여부를 확인해 명확한 오류를 반환하고, 동시에 들어온 요청은
`uk_study_applications_study_applicant` UNIQUE 제약으로 최종 차단한다. 사용자에게 이해할 수 있는
응답을 주는 책임과 데이터 무결성을 보장하는 책임을 분리한 구성이다.

### 신청 처리와 스터디 변경에 비관적 잠금 사용

승인 트랜잭션은 신청 행과 스터디 행을 비관적 쓰기 잠금으로 조회한다. 같은 스터디의 신청이 동시에
승인되더라도 정원 확인과 `approved_count` 증가를 직렬화해 정원 초과를 막는다.

신청 취소·거절은 신청 행을, 스터디 수정·모집 마감은 스터디 행을 같은 방식으로 잠근다. 승인과 겹쳤을 때
승인 전에 읽은 값으로 신청 상태나 승인 인원을 덮어쓰지 않게 하기 위해서다.

상세 순서는 별도의
[승인 트랜잭션 시퀀스](APPROVAL_TRANSACTION.md)에서 다루며, 선택 근거와 대안은
[ADR-0001](adr/0001-pessimistic-locking-for-study-approval.md)에 기록한다.

### Flyway가 스키마 이력을 소유

JPA의 `ddl-auto`는 `validate`이므로 Entity를 기준으로 운영 스키마를 자동 변경하지 않는다. Flyway가
버전별 스키마 변경을 수행하고, JPA는 애플리케이션 시작 시 매핑 일치 여부를 검증한다.
