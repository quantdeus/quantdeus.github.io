# OpenClaw Gateway → GitHub Actions: QuantDeus Fleet

## Архитектура

\`OpenClaw Gateway Cron\` → \`openclaw-github-dispatch.js\` → GitHub API \`workflow_dispatch\` → короткий GitHub Actions worker → QuantDeus OpenClaw Office / локальный OpenClaw → проверяемый артефакт и логи.

**OpenClaw Gateway владеет временем и расписанием. GitHub Actions выполняет ограниченную работу.** Workflow не должен самостоятельно запускать себя по расписанию. Ручной \`workflow_dispatch\`, событийные триггеры и разрешённые \`push\`-проверки сохраняются.

В эту миграцию входят 12 расписаний из \`coordination/openclaw-dispatch-schedule.json\`: hourly OpenClaw, health, role specialist, evolution, две QA-линии, swarm learning, living manifest, Q, Kryon, Seven priority и growth/site. Сервисные расписания вне этого списка намеренно не тронуты.

## Установка на OpenClaw Gateway

1. Смерджить PR и обновить checkout репозитория на машине, где работает OpenClaw Gateway.
2. Создать fine-grained GitHub token для репозитория \`quantdeus/quantdeus.github.io\` с разрешением **Actions: Read and write**. Не выдавать лишние права.
3. Сохранить token в окружении процесса Gateway под именем \`QUANTDEUS_GITHUB_TOKEN\`. Не помещать его в Git, конфигурацию workflow, аргументы командной строки или логи.
4. Выполнить на Gateway host из корня свежего checkout:

\`\`\`bash
node scripts/openclaw-github-dispatch-cron-bootstrap.js
\`\`\`

Bootstrap обновляет только 12 jobs с точными именами из manifest, устанавливает их в UTC, затем перечитывает scheduler и проверяет наличие всех 12 заданий. Для изменения расписания редактируй manifest и повторно запускай bootstrap.

Команды изменения OpenClaw automations требуют \`operator.admin\`. Сам репозиторий не может удалённо добавить расписания на Gateway host: до выполнения bootstrap статус установки остаётся **bootstrap-required**, а не active.

## Проверка без запуска workflow

Из корня checkout:

\`\`\`bash
node scripts/openclaw-github-dispatch.js --job agent-role-cron --dry-run
node scripts/openclaw-github-dispatch.js --job q-scout --dry-run
openclaw automations list --all --json
\`\`\`

Dry-run не обращается к GitHub и не требует token. После установки просматривай историю команд в OpenClaw automations и соответствующие run/jobs/logs в GitHub Actions.

## Защита от повторов и найденные сбои

- Диспетчер разрешает только workflow из manifest и только фиксированный repository/ref.
- POST не повторяется автоматически: timeout или HTTP 5xx помечается как неоднозначный исход; повторная отправка того же job блокируется на 15 минут. Слот UTC хранится в локальном ledger под \`~/.openclaw/quantdeus-dispatch/\`.
- HTTP 429 и заголовок \`Retry-After\` отражаются в журнале; не создаётся поток повторных запросов.
- Role workflow остаётся сериализованным из-за общего OpenClaw Office lock.
- 429 провайдера не классифицируется как ошибка поведения агента. При timeout сначала сверяются run, Issue/PR, комментарии и receipts.
- Срабатывание context-isolation / Prompt Shield не обходится. Невозможность безопасно обработать контекст фиксируется как blocked/degraded.
- Прежняя ошибочная medbay-классификация Unity была отозвана CEO override от 2026-09-30; инфраструктурный сбой сам по себе не доказывает деградацию агента.

## Sherlock-метапромпты

\`coordination/agent-meta-prompts.json\` содержит общий доказательный протокол и 29 индивидуальных метапромптов, собранных из реестра \`agents.json\`, cron-миссий и специализаций. Trusted OpenClaw Office получает метапромпт по \`profile\`; локальные Q/Kryon workspace получают свои инструкции при prepare.

Аудит сохраняет наблюдаемые решения, доказательства, источники, вызванные инструменты, артефакты, результат, ошибки и handoff. Скрытые chain-of-thought данные не собираются и не раскрываются.

## Ограничения

GitHub API \`workflow_dispatch\` подтверждает приём команды, но не завершение workflow. Успех считается подтверждённым только после проверки конкретного Actions run и его jobs. Если OpenClaw Gateway недоступен или token не установлен, расписания не запустятся; это не компенсируется скрытым GitHub Actions schedule.
