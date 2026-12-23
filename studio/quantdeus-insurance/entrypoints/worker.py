import asyncio

import mistralai.workflows as workflows

from insurance.workflow import InsuranceWorkflow


async def main() -> None:
    await workflows.run_worker([InsuranceWorkflow])


if __name__ == "__main__":
    asyncio.run(main())
