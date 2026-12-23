from datetime import UTC, datetime, timedelta

from insurance.constants import REPORT_MARKER
from insurance.models import ActionResult, ActionRun, Decision, Issue, PullRequest, Snapshot
from insurance.rules import (
    is_stale,
    overall_status,
    render_report,
    report_body,
    validate_decision,
)

BASE = datetime(2026, 1, 1, tzinfo=UTC)
REPO = "quantdeus/quantdeus.github.io"


def make_issue(number=1, labels=None, updated_hours=1, body=""):
    return Issue(
        number=number,
        title=f"Issue {number}",
        body=body,
        labels=labels or ["coord:ready"],
        assignees=[],
        created_at=BASE - timedelta(hours=100),
        updated_at=BASE - timedelta(hours=updated_hours),
        comments=0,
        url=f"https://github.com/{REPO}/issues/{number}",
    )


def make_pr(number=10, body="", head_ref="feature/test"):
    return PullRequest(
        number=number,
        title=f"PR {number}",
        body=body,
        head_ref=head_ref,
        base_ref="main",
        labels=[],
        assignees=[],
        created_at=BASE - timedelta(hours=2),
        updated_at=BASE - timedelta(hours=1),
        url=f"https://github.com/{REPO}/pull/{number}",
    )


def make_run(
    run_id=100,
    workflow="qa-self-heal.yml",
    conclusion="failure",
    event="schedule",
    created_hours=2,
    status="completed",
):
    return ActionRun(
        id=run_id,
        workflow=workflow,
        name=workflow,
        status=status,
        conclusion=conclusion,
        event=event,
        created_at=BASE - timedelta(hours=created_hours),
        updated_at=BASE - timedelta(hours=created_hours),
        url=f"https://github.com/{REPO}/actions/runs/{run_id}",
    )


def make_snapshot(issues=None, pull_requests=None, runs=None):
    return Snapshot(
        repository=REPO,
        collected_at=BASE,
        issues=issues or [],
        pull_requests=pull_requests or [],
        runs=runs or [],
    )


def healthy_decision():
    return Decision(mode="HEALTHY", summary="Всё исправно", next_action="NONE")


def self_heal_decision(run):
    return Decision(
        mode="SELF_HEAL",
        action="dispatch_self_heal",
        summary="Подтверждён failed run",
        workflow="qa-self-heal.yml",
        inputs={
            "lane": "actions",
            "trigger_run_id": str(run.id),
            "trigger_workflow": run.workflow,
        },
        evidence=[run.url],
        next_action="Проверить dispatched run",
    )


def issue_recovery_decision(issue):
    return Decision(
        mode="ISSUE_RECOVERY",
        action="dispatch_agent_role",
        summary="Задача заблокирована",
        workflow="agent-role-cron.yml",
        inputs={"agent_id": "tasksmith", "issue_number": str(issue.number)},
        issue_number=issue.number,
        evidence=[issue.url],
        next_action="Проверить agent run",
    )


def test_healthy_compact_report():
    snapshot = make_snapshot()
    decision = healthy_decision()
    result = ActionResult(action="none")
    assert validate_decision(decision, snapshot) == []
    assert render_report(snapshot, decision, result, False) == (
        "QUANTDEUS // INSURANCE: HEALTHY | No action required."
    )


def test_healthy_rejected_when_problem_run_exists():
    run = make_run()
    snapshot = make_snapshot(runs=[run])
    errors = validate_decision(healthy_decision(), snapshot)
    assert any("проблемных Actions runs" in error for error in errors)


def test_self_heal_valid():
    run = make_run()
    snapshot = make_snapshot(runs=[run])
    decision = self_heal_decision(run)
    assert validate_decision(decision, snapshot) == []
    assert overall_status(snapshot, decision, ActionResult(action="none")) == "FAILED"


def test_self_heal_requires_problem_run():
    run = make_run(conclusion="success")
    snapshot = make_snapshot(runs=[run])
    errors = validate_decision(self_heal_decision(run), snapshot)
    assert any("Trigger run" in error for error in errors)


def test_self_heal_rejects_recent_dispatch():
    failed = make_run(run_id=100, created_hours=5)
    recent = make_run(
        run_id=101,
        conclusion=None,
        event="workflow_dispatch",
        created_hours=0.1,
        status="in_progress",
    )
    snapshot = make_snapshot(runs=[failed, recent])
    errors = validate_decision(self_heal_decision(failed), snapshot)
    assert any("Недавний dispatch" in error or "Активный run" in error for error in errors)


def test_issue_recovery_dispatch_valid():
    issue = make_issue(labels=["coord:ready", "agent:tasksmith"])
    snapshot = make_snapshot(issues=[issue])
    assert validate_decision(issue_recovery_decision(issue), snapshot) == []


def test_issue_recovery_rejects_open_pr():
    issue = make_issue(labels=["coord:ready", "agent:tasksmith"])
    pr = make_pr(body="Closes #1")
    snapshot = make_snapshot(issues=[issue], pull_requests=[pr])
    errors = validate_decision(issue_recovery_decision(issue), snapshot)
    assert any("open PR" in error for error in errors)


def test_issue_recovery_rejects_blocked_label():
    issue = make_issue(labels=["coord:ready", "coord:blocked", "agent:tasksmith"])
    snapshot = make_snapshot(issues=[issue])
    errors = validate_decision(issue_recovery_decision(issue), snapshot)
    assert any("заблокирована" in error for error in errors)


def test_stale_detection():
    issue = make_issue(updated_hours=100)
    snapshot = make_snapshot(issues=[issue])
    assert is_stale(issue, snapshot)
    decision = Decision(
        mode="STALE",
        summary="Задача устарела",
        evidence=[issue.url],
        next_action="Передать человеку",
        human_attention=["Проверить владельца"],
    )
    assert validate_decision(decision, snapshot) == []
    assert overall_status(snapshot, decision, ActionResult(action="none")) == "DEGRADED"


def test_stale_excludes_recent_issue():
    issue = make_issue(updated_hours=1)
    snapshot = make_snapshot(issues=[issue])
    assert not is_stale(issue, snapshot)


def test_forbidden_workflow_rejected():
    run = make_run(workflow="agent-role-cron.yml")
    snapshot = make_snapshot(runs=[run])
    decision = self_heal_decision(run)
    decision.workflow = "agent-role-cron.yml"
    errors = validate_decision(decision, snapshot)
    assert any("qa-self-heal.yml" in error for error in errors)


def test_unknown_evidence_rejected():
    issue = make_issue(updated_hours=100)
    snapshot = make_snapshot(issues=[issue])
    decision = Decision(
        mode="STALE",
        summary="Задача устарела",
        evidence=[f"https://github.com/{REPO}/issues/999"],
        next_action="Проверить",
        human_attention=["Проверить"],
    )
    errors = validate_decision(decision, snapshot)
    assert any("Evidence вне snapshot" in error for error in errors)


def test_comment_issue_valid():
    issue = make_issue()
    snapshot = make_snapshot(issues=[issue])
    decision = Decision(
        mode="ISSUE_RECOVERY",
        action="comment_issue",
        summary="Нужна диагностика",
        issue_number=issue.number,
        comment="Короткая диагностика",
        evidence=[issue.url],
        next_action="Проверить ответ",
    )
    assert validate_decision(decision, snapshot) == []


def test_comment_too_long_rejected():
    issue = make_issue()
    snapshot = make_snapshot(issues=[issue])
    decision = Decision(
        mode="ISSUE_RECOVERY",
        action="comment_issue",
        summary="Нужна диагностика",
        issue_number=issue.number,
        comment="x" * 2001,
        evidence=[issue.url],
        next_action="Проверить",
    )
    errors = validate_decision(decision, snapshot)
    assert any("Неверный comment" in error for error in errors)


def test_blocked_status():
    snapshot = make_snapshot()
    decision = Decision(
        mode="BLOCKED",
        summary="Нет доступа",
        next_action="Проверить token",
        human_attention=["Проверить token"],
    )
    assert overall_status(snapshot, decision, ActionResult(action="none")) == "BLOCKED"


def test_dry_run_report():
    run = make_run()
    snapshot = make_snapshot(runs=[run])
    decision = self_heal_decision(run)
    report = render_report(snapshot, decision, ActionResult(action="none"), True)
    assert "DRY RUN" in report


def test_report_body_contains_marker():
    assert REPORT_MARKER in report_body("Отчёт")
