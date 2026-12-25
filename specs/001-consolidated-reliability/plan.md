# Implementation Plan: Консолидированное обновление надёжности

**Branch**: `chore/consolidated-audit-20261221` | **Spec**: [spec.md](spec.md)

## Summary

Исправления согласованности, Local-first, связи, погоды и редактора в существующих компонентах; затем унификация исходников, официальная интеграция Spec Kit, документация и единая финальная проверка.

## Technical Context

- Node.js 24+, Express 5, PostgreSQL 17, Docker Compose, Traefik.
- Нативные JavaScript/HTML/CSS/SVG; общий PlayerSceneRenderer.
- Node test runner, Playwright, CodeQL; Acorn 8.15.0 только для проверок оформления.
- Spec Kit 1.5.1, Bash и Codex skills — только инструменты разработки.
- Ограничения: текущий сервер однопроцессный; физические TV не заменяются эмуляцией.

## Constitution Check

- Совместимость: API, БД, migrations, volumes, installer, сцены и TV registration сохраняются.
- Renderer: одна модель, без параллельной визуальной логики.
- Local-first: две рабочие генерации, ограниченные операции и редкий fallback.
- Проверяемость: целевые regression tests, AST/token equivalence для форматирования.
- Scope: один PR, новый полный CI только после изменения дерева; публикация отдельно разрешается.

## Project Structure

- `src/api/`, `src/db/`, `src/services/`, `src/contracts/`, `src/realtime/` — сервер.
- `src/web/admin-ui/public/` — редактор, Player, CSS/SVG и Service Worker.
- `tests/`, `.github/`, `tools/style/` — тесты, CI и оформление.
- `.specify/`, `.agents/skills/`, `specs/` — рабочий процесс разработки.
- `docs/` — эксплуатация; `docs/development/` — инструменты разработчика.

## Delivery

1. Сохранить минимальные функциональные исправления и регрессии из согласованного аудита.
2. Отдельно унифицировать оформление; сохранить литералы, исторические миграции и поведение.
3. Проверить скрипты и манифест Spec Kit, актуализировать документацию. Включить согласованное мобильное представление таблицы в существующий редактор и расширить его browser regression без замены renderer.
4. Запустить обязательные проверки на окончательном HEAD. Исправлять только блокирующие замечания.
5. После зелёного CI — merge, tree parity и production smoke. Релиз отдельно по разрешению.

Новые сущности БД и API не проектируются: используются существующие контракты и транзакционные границы.
