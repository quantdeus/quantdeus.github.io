from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field

Mode = Literal["HEALTHY", "SELF_HEAL", "ISSUE_RECOVERY", "STALE", "HUMAN_REQUIRED", "BLOCKED"]
Action = Literal["none", "dispatch_self_heal", "dispatch_agent_role", "comment_issue"]
WorkflowName = Literal["qa-self-heal.yml", "agent-role-cron.yml"]


class InsuranceInput(BaseModel):
    dry_run: bool = True


class Issue(BaseModel):
    number: int
    title: str
    body: str = ""
    labels: list[str] = Field(default_factory=list)
    assignees: list[str] = Field(default_factory=list)
    created_at: datetime
    updated_at: datetime
    comments: int = 0
    url: str


class PullRequest(BaseModel):
    number: int
    title: str
    body: str = ""
    head_ref: str
    base_ref: str
    labels: list[str] = Field(default_factory=list)
    assignees: list[str] = Field(default_factory=list)
    created_at: datetime
    updated_at: datetime
    url: str


class ActionRun(BaseModel):
    id: int
    workflow: str
    name: str
    status: str
    conclusion: str | None = None
    event: str
    created_at: datetime
    updated_at: datetime
    url: str
    log_tail: str = ""
    logs_available: bool = False
    log_error: str = ""


class Snapshot(BaseModel):
    repository: str
    collected_at: datetime
    issues: list[Issue] = Field(default_factory=list)
    pull_requests: list[PullRequest] = Field(default_factory=list)
    runs: list[ActionRun] = Field(default_factory=list)
    collection_error: str | None = None


class Decision(BaseModel):
    mode: Mode
    action: Action = "none"
    summary: str
    workflow: WorkflowName | None = None
    inputs: dict[str, str] = Field(default_factory=dict)
    issue_number: int | None = None
    comment: str | None = None
    findings: list[str] = Field(default_factory=list)
    evidence: list[str] = Field(default_factory=list)
    next_action: str = "NONE"
    human_attention: list[str] = Field(default_factory=list)


class ActionResult(BaseModel):
    action: Action
    status: Literal["skipped", "dispatched", "commented", "pending", "failed"] = "skipped"
    workflow: WorkflowName | None = None
    run_id: int | None = None
    run_url: str | None = None
    issue_number: int | None = None
    message: str = ""
