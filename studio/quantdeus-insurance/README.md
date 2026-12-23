# QuantDeus Insurance Layer 2.0

Почасовой Mistral Workflow для диагностики `quantdeus/quantdeus.github.io` и безопасных ограниченных действий.

## Настройка

1. Создайте workspace secret `quantdeus_github_token` в Mistral Studio с GitHub token для репозитория.
2. Токен должен иметь права `Actions: read/write`, `Issues: read/write`, `Pull requests: read` и `Contents: read`.
3. Привяжите secret к managed deployment как environment variable `QUANTDEUS_GITHUB_TOKEN`.
4. Локально скопируйте `.env.example` в `.env` и передайте значение токена через среду, не коммитя его.

## Проверки

```bash
cd studio/quantdeus-insurance
uv sync --frozen
uv run pytest
uv run ruff check .
uv run ruff format --check .
uv run ty check .
```

## Deployment

Workflow называется `quantdeus-insurance-layer-2`. Managed deployment собирается из каталога `studio/quantdeus-insurance` с `Dockerfile` в его корне.

Schedule: `7 * * * *` UTC, overlap `skip`, catchup не более 15 минут. Вход schedule: `{"dry_run": false}`.

Режим `dry_run: true` выполняет только чтение и модельную диагностику, без GitHub writes.
