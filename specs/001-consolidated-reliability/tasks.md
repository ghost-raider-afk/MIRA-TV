# Tasks: Консолидированное обновление надёжности

## Phase 1 — Setup

- [x] T001 Консолидировать согласованные исправления и тесты в одном PR.
- [x] T002 Зафиксировать требования и ограничения в `.specify/memory/constitution.md`, `spec.md`, `plan.md`.

## Phase 2 — Foundational

- [x] T003 Укрепить транзакции и ревизии в `src/db/`, `src/services/`, `src/api/`; сохранить миграции.

## Phase 3 — User Story 1 (P1)

- [x] T004 [US1] Исправить жизненный цикл связи, авторизации и синхронизации в `src/realtime/`, `src/web/admin-ui/public/js/player/`.
- [x] T005 [US1] Исправить атомарное сохранение ACTIVE/PREVIOUS и staging ресурсов в Player store и Service Worker.
- [x] T006 [US1] Добавить регрессии восстановления, отмены операции и повторного сохранения в `tests/`.

## Phase 4 — User Story 2 (P1)

- [x] T007 [US2] Исправить согласованность Player State, связанных ревизий, каталога и ссылок в `src/services/`.
- [x] T008 [US2] Проверить владельцев scene/weather, общий renderer и соответствующие тесты Editor/Preview/TV.

## Phase 5 — User Story 3 (P2)

- [x] T009 [US3] Унифицировать пробельное оформление 185 production JS-файлов, 202 тестовых и CI-файлов, 29 CSS-файлов. Проверка: `tools/style/normalize.mjs`, `tests/source-style.test.js`.
- [x] T010 [US3] Включить официальные Bash-скрипты, шаблоны и Codex skills Spec Kit 1.5.1 с манифестом и `tests/spec-kit-integration.test.js`.
- [x] T011 [US3] Актуализировать `README.md`, `CONTRIBUTING.md`, `docs/` и заметки кандидата, сохранить исторические релизы.
- [x] T012 [US3] Включить CI tree gate; подготовить опциональную настройку Reverse API Engineer.
- [ ] T013 [US3] Проверить официальный CLI и внешний инструмент на рабочей машине разработчика. Это отдельная локальная настройка, не блокирующая сборку сервера.

## Phase 6 — User Story 4 (P1)

- [x] T017 [US4] Добавить мобильное представление общей таблицы, прямой вход, поиск, управление колонками и строками, историю. Файлы: `src/web/admin-ui/public/js/editor/rows.js`, `src/web/admin-ui/public/js/pages/scene.js`, `src/web/admin-ui/public/scene.html`, CSS редактора.
- [x] T018 [US4] Расширить существующий мобильный browser regression в `tests/browser/scene-editor.spec.js` и обновить руководство, заметки релиза.
- [ ] T019 [US4] Подтвердить прохождение расширенного теста, Preview/TV parity и отсутствие регрессий на окончательном HEAD.

## Final Phase — Acceptance

- [ ] T014 Выполнить один Final CI на окончательном Git tree и устранить блокирующие ошибки.
- [ ] T015 После успешных обязательных проверок — merge, tree parity, production smoke.
- [ ] T016 Опубликовать релиз только после разрешения владельца и успешного release workflow.

Статусы реализации не равнозначны прохождению CI. T014–T016 закрываются только по фактическим результатам GitHub.
