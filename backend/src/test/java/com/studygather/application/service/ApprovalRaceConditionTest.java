package com.studygather.application.service;

import com.studygather.application.dto.request.CreateApplicationRequest;
import com.studygather.application.entity.ApplicationStatus;
import com.studygather.application.exception.InvalidApplicationStatusException;
import com.studygather.application.repository.StudyApplicationRepository;
import com.studygather.study.dto.request.CreateStudyRequest;
import com.studygather.study.dto.request.UpdateStudyRequest;
import com.studygather.study.repository.StudyMemberRepository;
import com.studygather.study.repository.StudyRepository;
import com.studygather.study.service.StudyService;
import com.studygather.user.entity.User;
import com.studygather.user.repository.UserRepository;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.stubbing.Answer;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;

import java.time.LocalDateTime;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;

import static org.junit.jupiter.api.Assertions.assertAll;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertInstanceOf;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.mockingDetails;
import static org.mockito.Mockito.reset;

@SpringBootTest
class ApprovalRaceConditionTest {

    private static final long TIMEOUT_SECONDS = 10;

    @Autowired
    private StudyApplicationService applicationService;

    @Autowired
    private StudyService studyService;

    @MockitoSpyBean
    private StudyApplicationRepository applicationRepository;

    @MockitoSpyBean
    private StudyRepository studyRepository;

    @Autowired
    private StudyMemberRepository studyMemberRepository;

    @Autowired
    private UserRepository userRepository;

    @Autowired
    private JdbcTemplate jdbcTemplate;

    private final CountDownLatch readCompleted = new CountDownLatch(1);
    private final CountDownLatch resume = new CountDownLatch(1);
    private final ExecutorService executor = Executors.newFixedThreadPool(2);

    private Long ownerId;
    private Long applicantId;
    private Long studyId;
    private Long applicationId;

    @BeforeEach
    void setUp() {
        String suffix = UUID.randomUUID().toString().substring(0, 8);
        ownerId = saveUser("race-owner-" + suffix);
        applicantId = saveUser("race-applicant-" + suffix);
        studyId = studyService.createStudy(ownerId, new CreateStudyRequest(
                "승인 경합 테스트",
                "승인과 다른 요청이 겹치는 상황을 검증합니다.",
                5,
                LocalDateTime.now().plusDays(7).withNano(0)
        )).id();
        applicationId = applicationService.createApplication(
                applicantId, studyId, new CreateApplicationRequest("경합 신청")
        ).id();
    }

    @AfterEach
    void cleanUp() throws InterruptedException {
        resume.countDown();
        executor.shutdown();
        assertTrue(executor.awaitTermination(TIMEOUT_SECONDS, TimeUnit.SECONDS));
        reset(applicationRepository, studyRepository);

        jdbcTemplate.update("DELETE FROM study_applications WHERE study_id = ?", studyId);
        jdbcTemplate.update("DELETE FROM study_members WHERE study_id = ?", studyId);
        jdbcTemplate.update("DELETE FROM studies WHERE id = ?", studyId);
        userRepository.deleteAllById(List.of(ownerId, applicantId));
    }

    @Test
    void canceledApplicantDoesNotBecomeMemberWhenApprovalOverlaps() throws Exception {
        Answer<Object> pauseAfterFirstRead = pauseAfterFirstRead(applicationRepository);
        doAnswer(pauseAfterFirstRead).when(applicationRepository).findById(applicationId);
        doAnswer(pauseAfterFirstRead).when(applicationRepository).findByIdForUpdate(applicationId);

        Future<?> cancel = executor.submit(
                () -> applicationService.cancelApplication(applicantId, applicationId)
        );
        Future<?> approve = approveWhilePaused("study_applications", applicationId);

        cancel.get(TIMEOUT_SECONDS, TimeUnit.SECONDS);
        Throwable approvalFailure = failureOf(approve);

        assertAll(
                () -> assertEquals(ApplicationStatus.CANCELED, findApplicationStatus()),
                () -> assertFalse(
                        studyMemberRepository.existsByStudyIdAndUserId(studyId, applicantId),
                        "취소된 신청자가 멤버로 등록되면 안 된다."
                ),
                () -> assertInstanceOf(InvalidApplicationStatusException.class, approvalFailure)
        );
    }

    @Test
    void updateKeepsApprovedCountWhenApprovalOverlaps() throws Exception {
        Answer<Object> pauseAfterFirstRead = pauseAfterFirstRead(studyRepository);
        doAnswer(pauseAfterFirstRead).when(studyRepository).findById(studyId);
        doAnswer(pauseAfterFirstRead).when(studyRepository).findByIdForUpdate(studyId);

        Future<?> update = executor.submit(() -> studyService.updateStudy(
                ownerId, studyId, new UpdateStudyRequest("수정한 제목", null, null, null)
        ));
        Future<?> approve = approveWhilePaused("studies", studyId);

        update.get(TIMEOUT_SECONDS, TimeUnit.SECONDS);
        approve.get(TIMEOUT_SECONDS, TimeUnit.SECONDS);

        assertAll(
                () -> assertEquals("수정한 제목", findStudyColumn("title", String.class)),
                this::assertApprovedCountMatchesMembers
        );
    }

    @Test
    void closeKeepsApprovedCountWhenApprovalOverlaps() throws Exception {
        Answer<Object> pauseAfterFirstRead = pauseAfterFirstRead(studyRepository);
        doAnswer(pauseAfterFirstRead).when(studyRepository).findById(studyId);
        doAnswer(pauseAfterFirstRead).when(studyRepository).findByIdForUpdate(studyId);

        Future<?> close = executor.submit(() -> studyService.closeStudy(ownerId, studyId));
        Future<?> approve = approveWhilePaused("studies", studyId);

        close.get(TIMEOUT_SECONDS, TimeUnit.SECONDS);
        approve.get(TIMEOUT_SECONDS, TimeUnit.SECONDS);

        assertAll(
                () -> assertEquals("CLOSED", findStudyColumn("status", String.class)),
                this::assertApprovedCountMatchesMembers
        );
    }

    private void assertApprovedCountMatchesMembers() {
        int memberCount = studyMemberRepository.findAllByStudyId(studyId).size();
        assertAll(
                () -> assertEquals(2, memberCount, "개설자와 승인된 신청자가 멤버여야 한다."),
                () -> assertEquals(
                        memberCount,
                        findStudyColumn("approved_count", Integer.class),
                        "승인 인원과 멤버 수가 같아야 한다."
                )
        );
    }

    // 먼저 실행한 요청만 조회 직후에 멈추고, 이어서 실행되는 승인은 통과시킨다.
    private Answer<Object> pauseAfterFirstRead(Object repository) {
        AtomicBoolean paused = new AtomicBoolean();
        // Repository는 인터페이스 프록시라 callRealMethod 대신 스파이의 기본 위임을 사용한다.
        Answer<?> realRepository = mockingDetails(repository)
                .getMockCreationSettings()
                .getDefaultAnswer();
        return invocation -> {
            Object result = realRepository.answer(invocation);
            if (paused.compareAndSet(false, true)) {
                readCompleted.countDown();
                assertTrue(resume.await(TIMEOUT_SECONDS, TimeUnit.SECONDS));
            }
            return result;
        };
    }

    private Future<?> approveWhilePaused(String table, Long rowId) throws Exception {
        assertTrue(readCompleted.await(TIMEOUT_SECONDS, TimeUnit.SECONDS));
        boolean locked = isRowLocked(table, rowId);

        Future<?> approve = executor.submit(
                () -> applicationService.approveApplication(ownerId, applicationId)
        );
        // 잠금이 없으면 승인이 먼저 커밋되고, 있으면 승인이 앞선 요청의 커밋을 기다린다.
        if (!locked) {
            approve.get(TIMEOUT_SECONDS, TimeUnit.SECONDS);
        }
        resume.countDown();
        return approve;
    }

    private boolean isRowLocked(String table, Long rowId) {
        return jdbcTemplate.queryForList(
                "SELECT id FROM " + table + " WHERE id = ? FOR UPDATE SKIP LOCKED", Long.class, rowId
        ).isEmpty();
    }

    private Throwable failureOf(Future<?> future) throws Exception {
        try {
            future.get(TIMEOUT_SECONDS, TimeUnit.SECONDS);
            return null;
        } catch (ExecutionException exception) {
            return exception.getCause();
        }
    }

    private ApplicationStatus findApplicationStatus() {
        return ApplicationStatus.valueOf(jdbcTemplate.queryForObject(
                "SELECT status FROM study_applications WHERE id = ?", String.class, applicationId
        ));
    }

    private <T> T findStudyColumn(String column, Class<T> type) {
        return jdbcTemplate.queryForObject(
                "SELECT " + column + " FROM studies WHERE id = ?", type, studyId
        );
    }

    private Long saveUser(String prefix) {
        return userRepository.saveAndFlush(
                User.create(prefix + "@example.com", "encoded-password", prefix)
        ).getId();
    }
}
