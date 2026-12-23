import asyncio
import io
import re
import zipfile
from datetime import UTC, datetime, timedelta

from .constants import REPORT_MARKER, REPORT_TITLE
from .models import ActionRun, Issue, PullRequest


class GitHubError(Exception):
    def __init__(self, message: str, status: int | None = None):
        super().__init__(message)
        self.status = status


class GitHubClient:
    def __init__(self, repository: str, token: str, transport=None):
        if not re.fullmatch(r"[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+", repository):
            raise GitHubError("github_invalid_repository")
        if not token:
            raise GitHubError("missing_github_token")
        self.repository = repository
        self.token = token
        self.transport = transport
        self.base_url = "https://api.github.com"

    async def _request(self, method: str, path: str, *, params=None, json=None, expected=(200,)):
        import httpx

        headers = {
            "Accept": "application/vnd.github+json",
            "Authorization": f"Bearer {self.token}",
            "X-GitHub-Api-Version": "2022-11-28",
        }
        try:
            async with httpx.AsyncClient(
                base_url=self.base_url,
                transport=self.transport,
                timeout=20,
                follow_redirects=True,
            ) as client:
                response = await client.request(
                    method,
                    path,
                    params=params,
                    json=json,
                    headers=headers,
                )
        except httpx.RequestError:
            raise GitHubError("github_unavailable") from None
        if response.status_code not in expected:
            raise GitHubError(f"github_http_{response.status_code}", response.status_code)
        return response

    async def _paginate_items(self, path: str, params=None, key: str | None = None) -> list[dict]:
        items: list[dict] = []
        page = 1
        while True:
            query = dict(params or {})
            query.update({"per_page": 100, "page": page})
            response = await self._request("GET", path, params=query)
            payload = response.json()
            batch = payload.get(key, []) if key else payload
            if not isinstance(batch, list):
                raise GitHubError("github_invalid_response")
            items.extend(batch)
            if len(batch) < 100:
                return items
            page += 1

    @staticmethod
    def _labels(item: dict) -> list[str]:
        return [label["name"] for label in item.get("labels", []) if isinstance(label, dict)]

    @staticmethod
    def _assignees(item: dict) -> list[str]:
        return [assignee["login"] for assignee in item.get("assignees", [])]

    def _issue(self, item: dict) -> Issue:
        return Issue(
            number=item["number"],
            title=item.get("title", ""),
            body=item.get("body") or "",
            labels=self._labels(item),
            assignees=self._assignees(item),
            created_at=item["created_at"],
            updated_at=item["updated_at"],
            comments=item.get("comments", 0),
            url=item["html_url"],
        )

    def _pull_request(self, item: dict) -> PullRequest:
        return PullRequest(
            number=item["number"],
            title=item.get("title", ""),
            body=item.get("body") or "",
            head_ref=item["head"]["ref"],
            base_ref=item["base"]["ref"],
            labels=self._labels(item),
            assignees=self._assignees(item),
            created_at=item["created_at"],
            updated_at=item["updated_at"],
            url=item["html_url"],
        )

    def _run(self, item: dict, workflow: str) -> ActionRun:
        return ActionRun(
            id=item["id"],
            workflow=workflow,
            name=item.get("name", workflow),
            status=item.get("status", ""),
            conclusion=item.get("conclusion"),
            event=item.get("event", ""),
            created_at=item["created_at"],
            updated_at=item["updated_at"],
            url=item["html_url"],
        )

    async def list_issues(self, labels: list[str]) -> list[Issue]:
        by_number: dict[int, Issue] = {}
        for label in labels:
            items = await self._paginate_items(
                f"/repos/{self.repository}/issues",
                {"state": "open", "labels": label},
            )
            for item in items:
                if "pull_request" not in item:
                    by_number[item["number"]] = self._issue(item)
        return [by_number[number] for number in sorted(by_number)]

    async def list_pull_requests(self) -> list[PullRequest]:
        items = await self._paginate_items(
            f"/repos/{self.repository}/pulls",
            {"state": "open"},
        )
        return [self._pull_request(item) for item in items]

    async def list_action_runs(self, workflow: str) -> list[ActionRun]:
        items = await self._paginate_items(
            f"/repos/{self.repository}/actions/workflows/{workflow}/runs",
            {"branch": "main"},
            "workflow_runs",
        )
        return [self._run(item, workflow) for item in items]

    async def _recent_action_runs(self, workflow: str) -> list[ActionRun]:
        response = await self._request(
            "GET",
            f"/repos/{self.repository}/actions/workflows/{workflow}/runs",
            params={"branch": "main", "per_page": 20},
        )
        payload = response.json()
        return [self._run(item, workflow) for item in payload.get("workflow_runs", [])]

    async def get_run_log_tail(self, run_id: int) -> tuple[str, bool, str]:
        try:
            response = await self._request(
                "GET",
                f"/repos/{self.repository}/actions/runs/{run_id}/logs",
            )
        except GitHubError as exc:
            return "", False, str(exc)
        try:
            with zipfile.ZipFile(io.BytesIO(response.content)) as archive:
                parts = []
                for name in sorted(archive.namelist()):
                    if not name.endswith("/"):
                        parts.append(archive.read(name).decode("utf-8", "replace"))
            text = "\n".join(parts)
        except (zipfile.BadZipFile, OSError, ValueError):
            return "", False, "github_logs_invalid"
        return text[-12000:], True, ""

    async def dispatch_workflow(self, workflow: str, inputs: dict[str, str]) -> None:
        await self._request(
            "POST",
            f"/repos/{self.repository}/actions/workflows/{workflow}/dispatches",
            json={"ref": "main", "inputs": inputs},
            expected=(204,),
        )

    async def wait_for_new_run(
        self,
        workflow: str,
        previous_ids: set[int],
        timeout_seconds: int = 120,
    ) -> ActionRun | None:
        deadline = datetime.now(UTC) + timedelta(seconds=timeout_seconds)
        while True:
            for run in await self._recent_action_runs(workflow):
                if run.id not in previous_ids and run.event == "workflow_dispatch":
                    return run
            remaining = (deadline - datetime.now(UTC)).total_seconds()
            if remaining <= 0:
                return None
            await asyncio.sleep(min(5, remaining))

    async def list_issue_comments(self, issue_number: int) -> list[dict]:
        return await self._paginate_items(
            f"/repos/{self.repository}/issues/{issue_number}/comments",
        )

    async def add_issue_comment(self, issue_number: int, body: str) -> str:
        response = await self._request(
            "POST",
            f"/repos/{self.repository}/issues/{issue_number}/comments",
            json={"body": body},
            expected=(201,),
        )
        return response.json()["html_url"]

    async def find_report_issue(self) -> dict | None:
        items = await self._paginate_items(
            f"/repos/{self.repository}/issues",
            {"state": "all"},
        )
        for item in items:
            if "pull_request" not in item and REPORT_MARKER in (item.get("body") or ""):
                return item
        return None

    async def upsert_report_issue(self, report: str) -> dict:
        existing = await self.find_report_issue()
        if existing:
            response = await self._request(
                "PATCH",
                f"/repos/{self.repository}/issues/{existing['number']}",
                json={"body": report, "state": "open"},
            )
            payload = response.json()
            return {"number": payload["number"], "url": payload["html_url"], "action": "updated"}
        response = await self._request(
            "POST",
            f"/repos/{self.repository}/issues",
            json={"title": REPORT_TITLE, "body": report},
            expected=(201,),
        )
        payload = response.json()
        return {"number": payload["number"], "url": payload["html_url"], "action": "created"}
