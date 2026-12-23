from datetime import UTC, datetime
from unittest.mock import patch

import mistralai.workflows as workflows
import pytest
import pytest_asyncio
from mistralai.workflows.core.temporal.payload_converter import MistralWorkflowsPayloadConverter
from mistralai.workflows.testing import create_test_worker
from temporalio.converter import DataConverter
from temporalio.testing import WorkflowEnvironment

from insurance.models import ActionResult, Decision, InsuranceInput, Snapshot
from insurance.workflow import InsuranceWorkflow

BASE = datetime(2026, 1, 1, tzinfo=UTC)
TASK_QUEUE = "test-task-queue"


@pytest_asyncio.fixture
async def temporal_env(monkeypatch):
    for key, value in {
        "MISTRAL_SECRETS_ENABLED": "false",
        "MISTRAL_SDK_TELEMETRY": "false",
        "TEMPORAL_PAYLOAD_ENCRYPTION": "null",
        "OTEL_ENABLED": "false",
        "DEPLOYMENT_NAME": TASK_QUEUE,
    }.items():
        monkeypatch.setenv(key, value)
    converter = DataConverter(payload_converter_class=MistralWorkflowsPayloadConverter)
    async with await WorkflowEnvironment.start_time_skipping(data_converter=converter) as env:
        yield env


def snapshot_with_error(error=None):
    return Snapshot(
        repository="quantdeus/quantdeus.github.io",
        collected_at=BASE,
        collection_error=error,
    )


def fake_activities(snapshot):
    @workflows.activity(name="quantdeus-collect-snapshot")
    async def collect() -> Snapshot:
        return snapshot

    @workflows.activity(name="quantdeus-decide")
    async def decide(current: Snapshot) -> Decision:
        return Decision(mode="HEALTHY", summary="Всё исправно", next_action="NONE")

    @workflows.activity(name="quantdeus-execute-decision")
    async def execute(decision: Decision, current: Snapshot, dry_run: bool) -> ActionResult:
        return ActionResult(action=decision.action, message="dry_run" if dry_run else "none")

    @workflows.activity(name="quantdeus-publish-report")
    async def publish(report: str, dry_run: bool) -> dict:
        if dry_run:
            return {"status": "skipped"}
        return {"status": "ok", "url": "https://github.com/quantdeus/quantdeus.github.io/issues/1"}

    return [collect, decide, execute, publish]


async def execute_test_workflow(env, activities, workflow_id, dry_run):
    async with create_test_worker(
        env,
        workflows=[InsuranceWorkflow],
        activities=activities,
        task_queue=TASK_QUEUE,
    ):
        with patch(
            "mistralai.workflows.core.tracing.utils.temporalio.workflow.upsert_search_attributes"
        ):
            response = await env.client.execute_workflow(
                InsuranceWorkflow.run,
                InsuranceInput(dry_run=dry_run),
                id=workflow_id,
                task_queue=TASK_QUEUE,
            )
            return response["result"] if isinstance(response, dict) else response


@pytest.mark.asyncio
async def test_workflow_dry_run(temporal_env):
    result = await execute_test_workflow(
        temporal_env,
        fake_activities(snapshot_with_error()),
        "insurance-dry-run-test",
        True,
    )
    assert "DRY RUN" in result


@pytest.mark.asyncio
async def test_workflow_collection_error_is_blocked(temporal_env):
    result = await execute_test_workflow(
        temporal_env,
        fake_activities(snapshot_with_error("github_http_401")),
        "insurance-error-test",
        False,
    )
    assert "Overall status: BLOCKED" in result
    assert "github_http_401" in result
