import re
from datetime import timedelta

from .constants import REPORT_MARKER
from .models import ActionResult, Decision, Issue, PullRequest, Snapshot

TARGET_WORKFLOWS = {
    "quantdeus-hourly-openclaw.yml",
    "qa-self-heal.yml",
    "seven-priority-cycle.yml",
    "agent-role-cron.yml",
}
READY_LABELS = {"coord:active", "coord:ready"}
BLOCKED_LABELS = {"coord:blocked", "squad-b:blocked", "squad-b:review"}
PROBLEM_CONCLUSIONS = {"failure", "timed_out", "startup_failure", "action_required", "cancelled"}
ACTIVE_STATUSES = {"queued", "in_progress", "pending", "waiting"}
STALE_AFTER = timedelta(hours=72)
RECENT_DISPATCH_AFTER = timedelta(minutes=30)
LONG_RUNNING_AFTER = timedelta(minutes=30)


def pr_represents_issue(pr: PullRequest, issue_number: int) -> bool:
    text = f"{pr.title}\n{pr.body}\n{pr.head_ref}"
    patterns = [
        rf"#{issue_number}\b",
        rf"issue[-_/ ]{issue_number}\b",
        rf"(?:^|[-_/]){issue_number}(?:[-_/]|$)",
    ]
    return any(re.search(pattern, text, re.IGNORECASE) for pattern in patterns)


def issue_target_agent(issue: Issue) -> str:
    for label in issue.labels:
        if label.startswith("agent:"):
            return label.removeprefix("agent:")
    match = re.search(r"quantdeus-target-agent:([a-z0-9-]+)", issue.body, re.IGNORECASE)
    return match.group(1) if match else ""


def is_stale(issue: Issue, snapshot: Snapshot) -> bool:
    labels = set(issue.labels)
    if not labels.intersection(READY_LABELS) or labels.intersection(BLOCKED_LABELS):
        return False
    if any(pr_represents_issue(pr, issue.number) for pr in snapshot.pull_requests):
        return False
    return snapshot.collected_at - issue.updated_at > STALE_AFTER


def snapshot_urls(snapshot: Snapshot) -> set[str]:
    return (
        {issue.url for issue in snapshot.issues}
        | {pr.url for pr in snapshot.pull_requests}
        | {run.url for run in snapshot.runs}
    )


def _recent_or_active_run_errors(snapshot: Snapshot, workflow: str) -> list[str]:
    errors = []
    for run in snapshot.runs:
        if run.workflow != workflow:
            continue
        if run.status in ACTIVE_STATUSES:
            errors.append(f"Активный run {workflow}: {run.url}")
        age = snapshot.collected_at - run.created_at
        if run.event == "workflow_dispatch" and timedelta(0) <= age <= RECENT_DISPATCH_AFTER:
            errors.append(f"Недавний dispatch {workflow}: {run.url}")
    return errors


def validate_decision(decision: Decision, snapshot: Snapshot) -> list[str]:
    errors = []
    if not decision.summary.strip():
        errors.append("Пустое summary")
    if not decision.next_action.strip():
        errors.append("Пустой next_action")
    unknown_evidence = set(decision.evidence) - snapshot_urls(snapshot)
    if unknown_evidence:
        errors.append(f"Evidence вне snapshot: {sorted(unknown_evidence)}")

    if decision.mode == "HEALTHY":
        if decision.action != "none":
            errors.append("HEALTHY не позволяет действие")
        if any(run.conclusion in PROBLEM_CONCLUSIONS for run in snapshot.runs):
            errors.append("HEALTHY запрещён при проблемных Actions runs")
        if any(is_stale(issue, snapshot) for issue in snapshot.issues):
            errors.append("HEALTHY запрещён при stale задачах")
    elif decision.mode in {"STALE", "HUMAN_REQUIRED", "BLOCKED"}:
        if decision.action != "none":
            errors.append(f"{decision.mode} не позволяет действие")
    elif decision.mode == "SELF_HEAL":
        if decision.action != "dispatch_self_heal" or decision.workflow != "qa-self-heal.yml":
            errors.append("SELF_HEAL требует qa-self-heal.yml")
        if set(decision.inputs) != {"lane", "trigger_run_id", "trigger_workflow"}:
            errors.append("Неверные inputs self-heal")
        else:
            if decision.inputs["lane"] != "actions":
                errors.append("self-heal lane must be actions")
            run_id = decision.inputs["trigger_run_id"]
            workflow = decision.inputs["trigger_workflow"]
            if not run_id.isdigit() or workflow not in TARGET_WORKFLOWS:
                errors.append("Неверный trigger run")
            else:
                run = next((item for item in snapshot.runs if item.id == int(run_id)), None)
                if (
                    run is None
                    or run.workflow != workflow
                    or run.conclusion not in PROBLEM_CONCLUSIONS
                ):
                    errors.append("Trigger run не подтверждён как проблемный")
                elif run.url not in decision.evidence:
                    errors.append("Evidence не содержит trigger run URL")
                errors.extend(_recent_or_active_run_errors(snapshot, workflow))
    elif decision.mode == "ISSUE_RECOVERY":
        issue = next(
            (item for item in snapshot.issues if item.number == decision.issue_number), None
        )
        if issue is None:
            errors.append("Issue не найден в snapshot")
        else:
            labels = set(issue.labels)
            if not labels.intersection(READY_LABELS):
                errors.append("Issue не имеет coord:active/coord:ready")
            if labels.intersection(BLOCKED_LABELS):
                errors.append("Issue заблокирована")
            if any(pr_represents_issue(pr, issue.number) for pr in snapshot.pull_requests):
                errors.append("Для Issue уже есть open PR")
        if decision.action == "dispatch_agent_role":
            if decision.workflow != "agent-role-cron.yml":
                errors.append("ISSUE_RECOVERY требует agent-role-cron.yml")
            if set(decision.inputs) != {"agent_id", "issue_number"}:
                errors.append("Неверные inputs agent-role")
            else:
                agent_id = decision.inputs["agent_id"]
                if not re.fullmatch(r"[a-z0-9-]+", agent_id):
                    errors.append("Неверный agent_id")
                if decision.inputs["issue_number"] != str(decision.issue_number):
                    errors.append("issue_number не совпадает")
                if issue and issue_target_agent(issue) != agent_id:
                    errors.append("agent_id не совпадает с владельцем Issue")
                errors.extend(_recent_or_active_run_errors(snapshot, "agent-role-cron.yml"))
        elif decision.action == "comment_issue":
            if decision.workflow is not None or decision.inputs:
                errors.append("comment_issue не позволяет workflow/inputs")
            if not decision.comment or not decision.comment.strip() or len(decision.comment) > 2000:
                errors.append("Неверный comment")
        else:
            errors.append("ISSUE_RECOVERY требует dispatch или comment")
        if decision.action in {"dispatch_self_heal", "dispatch_agent_role"} and decision.comment:
            errors.append("Dispatch не позволяет comment")

    if (
        decision.mode in {"SELF_HEAL", "ISSUE_RECOVERY", "STALE", "HUMAN_REQUIRED"}
        and not decision.evidence
    ):
        errors.append("Требуется evidence")
    if decision.mode in {"HUMAN_REQUIRED", "BLOCKED"} and not decision.human_attention:
        errors.append("Требуется human_attention")
    return errors


def overall_status(
    snapshot: Snapshot,
    decision: Decision,
    action_result: ActionResult,
    publication_error: str | None = None,
) -> str:
    if publication_error or decision.mode == "BLOCKED":
        return "BLOCKED"
    if any(run.conclusion in PROBLEM_CONCLUSIONS for run in snapshot.runs):
        return "FAILED"
    if decision.mode in {"STALE", "HUMAN_REQUIRED"} or any(
        is_stale(issue, snapshot) for issue in snapshot.issues
    ):
        return "DEGRADED"
    if action_result.status == "failed":
        return "DEGRADED"
    return "HEALTHY"


def _problem_lines(snapshot: Snapshot, decision: Decision) -> list[str]:
    lines = []
    for run in snapshot.runs:
        if run.conclusion in PROBLEM_CONCLUSIONS:
            lines.append(f"{run.url} — {run.conclusion}")
        age = snapshot.collected_at - run.updated_at
        if run.status in ACTIVE_STATUSES and age > LONG_RUNNING_AFTER:
            lines.append(f"{run.url} — длительный run")
    for issue in snapshot.issues:
        if is_stale(issue, snapshot):
            lines.append(f"{issue.url} — задача без обновлений более 72 часов")
    lines.extend(decision.findings)
    return list(dict.fromkeys(lines))


def render_blocked_report(error: str, repository: str, timestamp) -> str:
    return f"""QUANTDEUS // DISPATCHER INSURANCE

Timestamp: {timestamp.isoformat()}
Repository: {repository}
Overall status: BLOCKED

REPOSITORY DIAGNOSTICS:
- Actions: недоступны из-за ошибки сбора данных
- Issues: недоступны из-за ошибки сбора данных
- Pull Requests: недоступны из-за ошибки сбора данных
- Stale tasks: не определены

DETECTED PROBLEMS:
- {error}

ACTIONS EXECUTED:
- none

PENDING HUMAN ATTENTION:
- Проверить GitHub token, permissions и доступ к репозиторию

EVIDENCE:
- {error}

NEXT ACTION:
- Проверить credential и повторить manual run"""


def render_report(
    snapshot: Snapshot,
    decision: Decision,
    action_result: ActionResult,
    dry_run: bool,
    publication_error: str | None = None,
) -> str:
    status = overall_status(snapshot, decision, action_result, publication_error)
    if status == "HEALTHY" and decision.action == "none" and not dry_run and not publication_error:
        return "QUANTDEUS // INSURANCE: HEALTHY | No action required."

    stale = [issue for issue in snapshot.issues if is_stale(issue, snapshot)]
    problem_runs = [run for run in snapshot.runs if run.conclusion in PROBLEM_CONCLUSIONS]
    active_runs = [run for run in snapshot.runs if run.status in ACTIVE_STATUSES]
    actions_diagnostic = (
        f"- Actions: {len(snapshot.runs)} runs; "
        f"проблемных {len(problem_runs)}; активных {len(active_runs)}"
    )
    diagnostics = [
        actions_diagnostic,
        f"- Issues: {len(snapshot.issues)} labeled issues; stale {len(stale)}",
        f"- Pull Requests: {len(snapshot.pull_requests)} open",
        f"- Stale tasks: {len(stale)}",
    ]
    problems = _problem_lines(snapshot, decision) or ["none"]
    if dry_run:
        actions = ["DRY RUN: действия не выполнялись."]
    elif decision.action == "none":
        actions = ["none"]
    elif action_result.status == "dispatched":
        dispatch_message = (
            f"- {action_result.workflow} dispatched; run {action_result.run_id}: "
            f"{action_result.run_url}; verification: {action_result.status}"
        )
        actions = [dispatch_message]
    elif action_result.status == "pending":
        actions = [f"- {action_result.workflow} dispatch sent; run verification pending"]
    elif action_result.status == "commented":
        actions = [f"- Issue #{action_result.issue_number} comment added"]
    elif action_result.status == "failed":
        actions = [f"- {decision.action}: {action_result.message}"]
    else:
        actions = [action_result.message or "skipped"]

    evidence = list(
        dict.fromkeys(
            decision.evidence + ([action_result.run_url] if action_result.run_url else [])
        )
    )
    human = decision.human_attention or ["NONE"]
    report = f"""QUANTDEUS // DISPATCHER INSURANCE

Timestamp: {snapshot.collected_at.isoformat()}
Repository: {snapshot.repository}
Overall status: {status}

REPOSITORY DIAGNOSTICS:
{chr(10).join(diagnostics)}

DETECTED PROBLEMS:
{chr(10).join("- " + line for line in problems)}

ACTIONS EXECUTED:
{chr(10).join(actions)}

PENDING HUMAN ATTENTION:
{chr(10).join("- " + line for line in human)}

EVIDENCE:
{chr(10).join("- " + line for line in evidence) if evidence else "- NONE"}

NEXT ACTION:
- {decision.next_action}"""
    if publication_error:
        report += f"\n\nREPORT PUBLISH ERROR:\n- {publication_error}"
    return report


def report_body(report: str) -> str:
    return report if REPORT_MARKER in report else f"{REPORT_MARKER}\n\n{report}"
