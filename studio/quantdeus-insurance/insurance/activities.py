import asyncio
import os
from datetime import UTC, datetime, timedelta
from pathlib import Path

import mistralai.workflows as workflows
from mistralai.workflows.plugins.mistralai import (
    ChatCompletionRequest,
    UserMessage,
    chat_parse_to_model,
)

from .github import GitHubClient, GitHubError
from .models import ActionResult, Decision, Snapshot
from .rules import (
    PROBLEM_CONCLUSIONS,
    TARGET_WORKFLOWS,
    report_body,
    validate_decision,
)


def github_client() -> GitHubClient:
    return GitHubClient(
        repository=os.environ.get("QUANTDEUS_REPOSITORY", "quantdeus/quantdeus.github.io"),
        token=os.environ.get("QUANTDEUS_GITHUB_TOKEN", ""),
    )


@workflows.activity(
    name="quantdeus-collect-snapshot",
    start_to_close_timeout=timedelta(minutes=5),
    retry_policy_max_attempts=2,
)
async def collect_snapshot() -> Snapshot:
    repository = os.environ.get("QUANTDEUS_REPOSITORY", "quantdeus/quantdeus.github.io")
    try:
        client = github_client()
        issues, pull_requests, run_groups = await asyncio.gather(
            client.list_issues(["coord:active", "coord:ready", "coord:stale", "coord:human"]),
            client.list_pull_requests(),
            asyncio.gather(
                *(client.list_action_runs(workflow) for workflow in sorted(TARGET_WORKFLOWS))
            ),
        )
        runs = [run for group in run_groups for run in group]
        selected = []
        for workflow in sorted(TARGET_WORKFLOWS):
            selected.extend(
                [
                    run
                    for run in runs
                    if run.workflow == workflow and run.conclusion in PROBLEM_CONCLUSIONS
                ][:3]
            )

        async def attach_log(run) -> None:
            tail, available, error = await client.get_run_log_tail(run.id)
            run.log_tail = tail
            run.logs_available = available
            run.log_error = error

        await asyncio.gather(*(attach_log(run) for run in selected))
        snapshot = Snapshot(
            repository=repository,
            collected_at=datetime.now(UTC),
            issues=issues,
            pull_requests=pull_requests,
            runs=runs,
        )
        if len(snapshot.model_dump_json()) > 1_500_000:
            raise GitHubError("snapshot_too_large")
        return snapshot
    except Exception as exc:
        message = str(exc) if isinstance(exc, GitHubError) else "snapshot_collection_failed"
        return Snapshot(
            repository=repository,
            collected_at=datetime.now(UTC),
            collection_error=message,
        )


@workflows.activity(
    name="quantdeus-decide",
    start_to_close_timeout=timedelta(minutes=2),
    retry_policy_max_attempts=1,
)
async def decide(snapshot: Snapshot) -> Decision:
    if snapshot.collection_error:
        return Decision(
            mode="BLOCKED",
            summary="Не удалось собрать данные GitHub",
            next_action="Проверить credential и повторить manual run",
            human_attention=[snapshot.collection_error],
        )
    instructions = Path(__file__).with_name("instructions.md").read_text(encoding="utf-8")
    prompt = f"{instructions}\n\nSNAPSHOT_JSON:\n{snapshot.model_dump_json()}"
    request = ChatCompletionRequest(
        model="mistral-medium-latest",
        messages=[UserMessage(content=prompt)],
    )
    try:
        return await chat_parse_to_model(Decision, request)
    except Exception:
        return Decision(
            mode="BLOCKED",
            summary="Модель не вернула валидное решение",
            findings=["Structured output или вызов модели failed"],
            next_action="Проверить модель и повторить manual run",
            human_attention=["Проверить модель и credentials"],
        )


@workflows.activity(
    name="quantdeus-execute-decision",
    start_to_close_timeout=timedelta(minutes=5),
    retry_policy_max_attempts=1,
)
async def execute_decision(
    decision: Decision,
    snapshot: Snapshot,
    dry_run: bool,
) -> ActionResult:
    if dry_run or decision.action == "none":
        return ActionResult(
            action=decision.action,
            message="dry_run" if dry_run else "none",
        )
    errors = validate_decision(decision, snapshot)
    if errors:
        return ActionResult(
            action=decision.action,
            status="failed",
            message="; ".join(errors),
        )
    try:
        client = github_client()
        if decision.action in {"dispatch_self_heal", "dispatch_agent_role"}:
            workflow = decision.workflow
            if workflow is None:
                return ActionResult(
                    action=decision.action, status="failed", message="missing_workflow"
                )
            previous_ids = {run.id for run in snapshot.runs if run.workflow == workflow}
            await client.dispatch_workflow(workflow, decision.inputs)
            run = await client.wait_for_new_run(workflow, previous_ids)
            if run:
                return ActionResult(
                    action=decision.action,
                    status="dispatched",
                    workflow=workflow,
                    run_id=run.id,
                    run_url=run.url,
                    message="run verified",
                )
            return ActionResult(
                action=decision.action,
                status="pending",
                workflow=workflow,
                message="dispatch sent; run not found yet",
            )
        if decision.action == "comment_issue":
            issue_number = decision.issue_number
            comment = decision.comment
            if issue_number is None or not comment:
                return ActionResult(
                    action=decision.action, status="failed", message="missing_issue_or_comment"
                )
            marker = f"<!-- quantdeus-insurance-comment:{issue_number} -->"
            comments = await client.list_issue_comments(issue_number)
            if any(item.get("body") and marker in item["body"] for item in comments):
                return ActionResult(
                    action=decision.action,
                    issue_number=issue_number,
                    message="comment already exists",
                )
            url = await client.add_issue_comment(issue_number, f"{marker}\n\n{comment}")
            return ActionResult(
                action=decision.action,
                status="commented",
                issue_number=issue_number,
                message=url,
            )
    except GitHubError as exc:
        return ActionResult(
            action=decision.action,
            status="failed",
            workflow=decision.workflow,
            issue_number=decision.issue_number,
            message=str(exc),
        )
    except Exception:
        return ActionResult(
            action=decision.action,
            status="failed",
            workflow=decision.workflow,
            issue_number=decision.issue_number,
            message="action_failed",
        )
    return ActionResult(action=decision.action, message="unsupported_action")


@workflows.activity(
    name="quantdeus-publish-report",
    start_to_close_timeout=timedelta(minutes=2),
    retry_policy_max_attempts=1,
)
async def publish_report(report: str, dry_run: bool) -> dict:
    if dry_run:
        return {"status": "skipped"}
    try:
        client = github_client()
        result = await client.upsert_report_issue(report_body(report))
        return {"status": "ok", **result}
    except GitHubError as exc:
        return {"status": "failed", "error": str(exc)}
    except Exception:
        return {"status": "failed", "error": "report_publish_failed"}
