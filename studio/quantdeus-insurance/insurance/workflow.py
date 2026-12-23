import mistralai.workflows as workflows

from .activities import collect_snapshot, decide, execute_decision, publish_report
from .models import Decision, InsuranceInput
from .rules import render_blocked_report, render_report, validate_decision


@workflows.workflow.define(name="quantdeus-insurance-layer-2")
class InsuranceWorkflow:
    @workflows.workflow.entrypoint
    async def run(self, input: InsuranceInput) -> str:
        snapshot = await collect_snapshot()
        if snapshot.collection_error:
            report = render_blocked_report(
                snapshot.collection_error,
                snapshot.repository,
                snapshot.collected_at,
            )
            publication = await publish_report(report, input.dry_run)
            if publication.get("status") == "failed":
                report += f"\n\nREPORT PUBLISH ERROR:\n- {publication['error']}"
            return report

        decision = await decide(snapshot)
        errors = validate_decision(decision, snapshot)
        if errors:
            decision = Decision(
                mode="BLOCKED",
                summary="Решение модели не прошло guardrails",
                findings=errors,
                next_action="Проверить решение модели и повторить manual run",
                human_attention=errors,
            )

        action_result = await execute_decision(decision, snapshot, input.dry_run)
        report = render_report(snapshot, decision, action_result, input.dry_run)
        publication = await publish_report(report, input.dry_run)
        if publication.get("status") == "failed":
            report = render_report(
                snapshot,
                decision,
                action_result,
                input.dry_run,
                publication_error=publication["error"],
            )
        return report
