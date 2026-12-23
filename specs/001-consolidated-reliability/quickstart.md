# Quickstart: проверка изменения

На машине разработчика с Node.js 24, npm, Bash, Docker/Compose:

~~~bash
npm ci
npm run style:check
SPECIFY_FEATURE_DIRECTORY=specs/001-consolidated-reliability SPECIFY_FEATURE_NO_PERSIST=1 bash .specify/scripts/bash/check-prerequisites.sh --json --require-spec --require-tasks --include-tasks
node --test tests/source-style.test.js tests/spec-kit-integration.test.js
npm run build
~~~

Для текущего дефекта дополнительно выполнить релевантные регрессионные тесты. Полный набор unit, DB, Docker, browser/visual, Android-TV/performance и CodeQL запускается существующими workflow одного PR после завершения разработки.

После merge проверить Git tree, successful production smoke и readiness. Не публиковать релиз без разрешения владельца.
