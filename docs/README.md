# Документация MIRA-TV

Рабочие инструкции соответствуют исходному коду своей ветки. При эксплуатации установленного релиза используйте документацию его тега. **Актуальная стабильная версия — [последний опубликованный релиз](https://github.com/ghost-raider-afk/MIRA-TV/releases/latest).** Номер версии текущего исходного кода хранится в `package.json`.

## Установка и эксплуатация

- [INSTALLATION.md](INSTALLATION.md) — установка на Ubuntu, обновление, откат и сохранность данных.
- [SERVER-MIGRATION.md](SERVER-MIGRATION.md) — перенос MIRA-TV между серверами; механизм пока в разработке.
- [CONFIGURATION.md](CONFIGURATION.md) — параметры `.env`, секреты и безопасные настройки.
- [DEPLOYMENT-CHECKLIST.md](DEPLOYMENT-CHECKLIST.md) — готовность, HTTPS, база, Player и сохранение LKG.
- [TROUBLESHOOTING.md](TROUBLESHOOTING.md) — диагностика сайта, соединений и старых Android TV.

## Работа и разработка

- [USAGE.md](USAGE.md) — каталог, торговые точки, Scene Editor, темы, менеджеры и CRM-заявки.
- [PLAYER.md](PLAYER.md) — общий статический renderer, получение изменений, локальный кэш и восстановление связи.
- [PERFORMANCE.md](PERFORMANCE.md) — принципы работы слабых Android TV.
- [ARCHITECTURE.md](ARCHITECTURE.md) — компоненты системы и гарантии совместимости.
- [CONTRIBUTING.md](../CONTRIBUTING.md) — правила изменений, тестирования и релизов.
- [Инструменты разработки и Spec Kit](development/TOOLS.md) — настройка, команды и проверка стиля.
- [CI tree gate](development/ci-tree-gate.md) — проверка идентичности протестированного Git tree и post-merge smoke.
- [BRANDING.md](BRANDING.md) — название и оформление проекта.

## Развитие и история

- [ROADMAP.md](ROADMAP.md) — отдельный перечень планируемых или незавершённых задач.
- [CHANGELOG.md](../CHANGELOG.md) и [архив заметок релизов](releases/) — **исторические записи**, не инструкция к текущему коду.

В рабочем режиме MIRA-TV использует статическую сцену и общий `PlayerSceneRenderer`. Из открытых PR и архивов нельзя выводить, что неслитая или ранее удалённая функция доступна на сервере.
