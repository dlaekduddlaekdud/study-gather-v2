# Study Gather v2 검증 증거

이 문서는 Section 7 포트폴리오 증거 화면과 각 화면이 증명하는 범위를 정리한다. 화면에 보이지 않는
사실까지 증명한 것처럼 표현하지 않는다.

## GitHub Actions

![GitHub Actions 성공 화면](evidence/github-actions-success.jpg)

| 항목 | 내용 |
| --- | --- |
| 확인일 | 2026-08-29 KST |
| 실행 | CI #35, main push |
| 커밋 | `04f168d` |
| 전체 상태 | Success |
| Backend | 성공, 3분 11초 |
| Frontend | 성공, 16초 |
| API Contract | 성공, 1분 29초 |
| 전체 시간 | 3분 15초 |
| 원본 | [GitHub Actions 실행 #33195686940](https://github.com/dlaekduddlaekdud/study-gather-v2/actions/runs/33195686940) |

이 화면은 `main`에 병합된 코드에서 백엔드 빌드·테스트, 프론트 lint·테스트·빌드, OpenAPI 계약
검사가 모두 통과했음을 보여준다.

승인 경합 수정까지 병합한 뒤의 실행 결과는 다음과 같다.

| 항목 | 내용 |
| --- | --- |
| 확인일 | 2026-12-23 KST |
| 실행 | CI #44, main push |
| 커밋 | `b6b7fab` |
| Backend | 성공, 1분 36초 |
| Frontend | 성공, 16초 |
| API Contract | 성공, 1분 28초 |
| 원본 | [GitHub Actions 실행 #51278971547](https://github.com/dlaekduddlaekdud/study-gather-v2/actions/runs/51278971547) |

## Docker Compose

![Docker Compose 실행 화면](evidence/docker-compose-running.png)

| 항목 | 내용 |
| --- | --- |
| 확인일 | 2026-08-29 KST |
| 실행 도구 | Docker Desktop 4.88.1 |
| Compose 프로젝트 | `study-gather-v2` |
| Database | `mysql:8.4.11`, 호스트 포트 `3307` |
| Backend | `study-gather-v2-backend`, 호스트 포트 `8080` |
| Docker Engine | 실행 중 |

이 화면은 Docker Engine과 Compose 프로젝트 안의 MySQL·백엔드 컨테이너가 함께 실행 중이며 각 호스트
포트가 연결됐음을 보여준다. Docker Desktop 화면에는 health 상태 문자열이 직접 표시되지 않으므로,
컨테이너 health와 애플리케이션 readiness는 별도 실행 결과로 확인했다.

측정 직전 `docker compose`에서 MySQL healthcheck가 통과한 뒤 백엔드가 시작됐고, k6 `setup`의
readiness 요청과 `/api/studies` 워밍업이 모두 성공한 경우에만 성능 측정이 진행됐다. 해당 결과는
[성능 측정 문서](PERFORMANCE_TEST.md)에 기록되어 있다.

터미널에서 상태를 다시 검증할 때는 다음 두 명령을 사용한다.

```bash
docker compose ps
curl --fail --silent --show-error http://127.0.0.1:8080/actuator/health/readiness
```

정상 readiness 응답은 `{"status":"UP"}`이다.

## 배포 화면

### 현재 배포

![Cloudflare Workers 배포 스터디 목록](evidence/deployment-studies.jpg)

| 항목 | 내용 |
| --- | --- |
| 확인일 | 2026-12-23 KST |
| Frontend | Cloudflare Workers |
| URL | [https://study-gather-v2.ekdud0112.workers.dev](https://study-gather-v2.ekdud0112.workers.dev) |
| Backend | Render, 커밋 `b6b7fab` |
| 확인 내용 | HTTPS 접속, 스터디 목록 API 응답과 화면 표시 |

이 화면은 Cloudflare Workers의 프론트엔드가 Render API에서 받은 스터디 목록을 표시함을 보여준다. 목록은
체험용 데모 데이터다. 서버가 켜진 상태에서 캡처했으므로 cold start 시의 동작은 이 화면으로 증명하지
않는다.

### 최초 배포

![Cloudflare Pages 배포 홈](evidence/deployment-home.jpg)

| 항목 | 내용 |
| --- | --- |
| 확인일 | 2026-08-29 KST |
| Frontend | Cloudflare Pages |
| URL | `study-gather-v2.pages.dev` (현재는 Workers 주소를 사용) |
| 확인 내용 | HTTPS 접속, React 홈 렌더링, SPA 내비게이션 표시 |

이 화면은 최초 배포 당시 Cloudflare Pages에서 정적 애플리케이션이 렌더링됐음을 보여준다. 지금은 첫
화면이 스터디 목록으로 바뀌었다. Render와 TiDB까지 포함한 회원가입·로그인·스터디 생성 관통 검증 결과는
[개발 진행 현황](DEVELOPMENT_PROGRESS.md)의 Section 6에 별도로 기록되어 있다.

캡처 시점에 무료 Render 인스턴스는 cold start 중이어서 스터디 목록 화면의 API 데이터가 즉시
표시되지 않았다. 따라서 이 화면은 Pages 프론트엔드 배포 범위만 증명하며, API 응답 성능이나
백엔드 가용성을 이 화면만으로 주장하지 않는다.

## 캡처 원칙

- 저장소, 실행 번호, 검증 상태가 식별되는 화면을 사용한다.
- 계정 토큰, 환경변수, 개인 이메일 등 민감한 정보는 화면에 포함하지 않는다.
- 실패 화면을 성공 화면처럼 잘라내거나 합성하지 않는다.
- 실행 URL과 확인일을 함께 기록해 원본 상태를 다시 확인할 수 있게 한다.
