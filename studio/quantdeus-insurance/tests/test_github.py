import io
import json
import zipfile
from datetime import UTC, datetime

import httpx
import pytest

from insurance.constants import REPORT_MARKER
from insurance.github import GitHubClient, GitHubError

REPO = "quantdeus/quantdeus.github.io"
NOW = datetime(2026, 1, 1, tzinfo=UTC).isoformat()


def issue_item(number=1, body="", labels=None, pull_request=False):
    item = {
        "number": number,
        "title": f"Issue {number}",
        "body": body,
        "labels": [{"name": label} for label in labels or ["coord:ready"]],
        "assignees": [],
        "created_at": NOW,
        "updated_at": NOW,
        "comments": 0,
        "html_url": f"https://github.com/{REPO}/issues/{number}",
    }
    if pull_request:
        item["pull_request"] = {"url": "https://api.github.com/test"}
    return item


def run_item(run_id=1, event="schedule", conclusion="failure"):
    return {
        "id": run_id,
        "name": "qa-self-heal.yml",
        "status": "completed" if conclusion else "in_progress",
        "conclusion": conclusion,
        "event": event,
        "created_at": NOW,
        "updated_at": NOW,
        "html_url": f"https://github.com/{REPO}/actions/runs/{run_id}",
    }


def make_client(handler):
    return GitHubClient(
        REPO,
        "test-token",
        transport=httpx.MockTransport(handler),
    )


@pytest.mark.asyncio
async def test_list_issues_paginates_and_filters_prs():
    pages = []

    def handler(request):
        page = int(request.url.params["page"])
        pages.append(page)
        if page == 1:
            return httpx.Response(200, json=[issue_item(number) for number in range(1, 101)])
        return httpx.Response(200, json=[issue_item(101), issue_item(102, pull_request=True)])

    client = make_client(handler)
    issues = await client.list_issues(["coord:ready"])
    assert len(issues) == 101
    assert pages == [1, 2]
    assert all(issue.number != 102 for issue in issues)


@pytest.mark.asyncio
async def test_list_issues_dedupes_labels():
    def handler(request):
        return httpx.Response(200, json=[issue_item(1)])

    client = make_client(handler)
    issues = await client.list_issues(["coord:active", "coord:ready"])
    assert [issue.number for issue in issues] == [1]


@pytest.mark.asyncio
async def test_list_pull_requests():
    item = {
        "number": 7,
        "title": "PR 7",
        "body": "Closes #1",
        "head": {"ref": "feature/1"},
        "base": {"ref": "main"},
        "labels": [],
        "assignees": [],
        "created_at": NOW,
        "updated_at": NOW,
        "html_url": f"https://github.com/{REPO}/pull/7",
    }

    def handler(request):
        return httpx.Response(200, json=[item])

    client = make_client(handler)
    prs = await client.list_pull_requests()
    assert prs[0].head_ref == "feature/1"


@pytest.mark.asyncio
async def test_list_action_runs_paginates():
    pages = []

    def handler(request):
        page = int(request.url.params["page"])
        pages.append(page)
        if page == 1:
            return httpx.Response(
                200, json={"workflow_runs": [run_item(number) for number in range(1, 101)]}
            )
        return httpx.Response(200, json={"workflow_runs": [run_item(101)]})

    client = make_client(handler)
    runs = await client.list_action_runs("qa-self-heal.yml")
    assert len(runs) == 101
    assert pages == [1, 2]
    assert runs[0].workflow == "qa-self-heal.yml"


@pytest.mark.asyncio
async def test_dispatch_workflow_posts_inputs():
    called = {}

    def handler(request):
        called["method"] = request.method
        called["path"] = request.url.path
        called["json"] = json.loads(request.content)
        return httpx.Response(204)

    client = make_client(handler)
    await client.dispatch_workflow("qa-self-heal.yml", {"lane": "actions"})
    assert called["method"] == "POST"
    assert called["path"].endswith("/actions/workflows/qa-self-heal.yml/dispatches")
    assert called["json"]["inputs"] == {"lane": "actions"}


@pytest.mark.asyncio
async def test_upsert_report_updates_existing():
    calls = []

    def handler(request):
        calls.append(request.method)
        if request.method == "GET":
            return httpx.Response(200, json=[issue_item(5, body=REPORT_MARKER)])
        return httpx.Response(
            200,
            json={"number": 5, "html_url": f"https://github.com/{REPO}/issues/5"},
        )

    client = make_client(handler)
    result = await client.upsert_report_issue("report")
    assert result["action"] == "updated"
    assert calls == ["GET", "PATCH"]


@pytest.mark.asyncio
async def test_upsert_report_creates_missing():
    calls = []

    def handler(request):
        calls.append(request.method)
        if request.method == "GET":
            return httpx.Response(200, json=[])
        return httpx.Response(
            201,
            json={"number": 6, "html_url": f"https://github.com/{REPO}/issues/6"},
        )

    client = make_client(handler)
    result = await client.upsert_report_issue("report")
    assert result["action"] == "created"
    assert calls == ["GET", "POST"]


@pytest.mark.asyncio
async def test_error_does_not_expose_token():
    def handler(request):
        return httpx.Response(401, json={"message": "test-token"})

    client = make_client(handler)
    with pytest.raises(GitHubError) as error:
        await client.list_pull_requests()
    assert error.value.status == 401
    assert "test-token" not in str(error.value)


@pytest.mark.asyncio
async def test_wait_for_new_run():
    def handler(request):
        return httpx.Response(
            200,
            json={
                "workflow_runs": [
                    run_item(1),
                    run_item(2, event="workflow_dispatch", conclusion=None),
                ]
            },
        )

    client = make_client(handler)
    run = await client.wait_for_new_run("qa-self-heal.yml", {1}, timeout_seconds=0)
    assert run.id == 2


@pytest.mark.asyncio
async def test_wait_for_new_run_returns_none():
    def handler(request):
        return httpx.Response(200, json={"workflow_runs": [run_item(1)]})

    client = make_client(handler)
    run = await client.wait_for_new_run("qa-self-heal.yml", {1}, timeout_seconds=0)
    assert run is None


@pytest.mark.asyncio
async def test_get_run_log_tail():
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        archive.writestr("app.log", "failed step")

    def handler(request):
        return httpx.Response(200, content=buffer.getvalue())

    client = make_client(handler)
    tail, available, error = await client.get_run_log_tail(1)
    assert available
    assert error == ""
    assert "failed step" in tail
