# Production release checklist

Короткий повторяемый runbook для production-релизов ZvenFit. Первичная настройка Yandex Cloud, YDB, Telegram и GitHub Secrets вынесена в [`setup.md`](setup.md); мониторинг — в [`monitoring.md`](monitoring.md).

## Автоматическая публикация версии

Push в `main` запускает workflow **Release**:

```text
проверки → deploy staging → E2E (zvenfit-autotests) → deploy production → Publish production release
```

Production деплоится, только если staging и E2E прошли. После успешных проверок,
деплоя функций и сайта и встроенного smoke-test job **Publish production release**
публикует Git-тег и GitHub Release на точный SHA этого запуска. Описание включает
автоматические release notes, SHA и ссылку на deployment run. Отдельно создавать
или отправлять тег вручную не требуется. От merge до production проходит около
10 минут.

Версия рассчитывается от последнего стабильного тега `vMAJOR.MINOR.PATCH` по
сообщениям всех коммитов после него. При squash merge это итоговые сообщения PR:

| Изменения с предыдущей версии                                            | Повышение | Пример              |
| ------------------------------------------------------------------------ | --------- | ------------------- |
| `fix:`, `chore:`, `docs:` и остальные изменения без специальных маркеров | patch     | `v3.0.0` → `v3.0.1` |
| Есть `feat:` или `feat(scope):`                                          | minor     | `v3.0.1` → `v3.1.0` |
| Явно указан `feat!:`, `fix(scope)!:` или footer `BREAKING CHANGE:`       | major     | `v3.1.0` → `v4.0.0` |

Берётся наибольшее повышение среди изменений. Major требует осознанного breaking
маркера; выставлять его просто для крупной задачи не нужно. Даже deployment с
одними техническими изменениями получает patch-версию. Пропущенные через
`[skip ci]` коммиты войдут в следующий deployment. Поле `package.json.version`
не используется: этот приватный сайт не публикуется в npm.

Стабильные теги не перемещаются и не удаляются. Архивные теги `archive/*` и
prerelease-теги не участвуют в расчёте. Повторная выкладка уже опубликованного
коммита использует существующую версию. Старому невыпущенному коммиту после
более новой версии новая версия не присваивается; это не механизм rollback.

Если deployment и smoke прошли, а публикация версии упала:

1. Открой тот же workflow run и выбери **Re-run failed jobs**.
2. Успешные deployment jobs не нужно запускать заново. Если Git-тег уже создан,
   publication продолжится с ним; если Release уже существует, job завершится
   без изменений.
3. Если тег занят другим SHA, публикация остановится. Не передвигай тег для
   обхода ошибки: проверь конкурирующую ручную публикацию и историю версий.

Публикация использует встроенный `GITHUB_TOKEN` с `contents: write` только в
release job; отдельный PAT не нужен. Публикация может восстановить пропущенный Release
старого существующего тега, но не назначит его latest поверх более новой версии.

**Release**, **Deploy to Staging** и **Clean up stale site assets** используют
общую очередь `deploy` с `queue: max` и `cancel-in-progress: false`.
Текущий запуск завершается, до 100 ожидающих запусков сохраняют место.
Если очередь заполнена, GitHub отменяет вновь поступивший запуск. Проверь в
Actions статус **Release** для нужного SHA. Пока он в очереди, дождись его
завершения. Если GitHub отменил запуск из-за лимита, проверь, включает ли
более поздний успешный релиз этот коммит. Если включает, повтор пропусти.
Если выкладка всё ещё нужна, дождись освобождения очереди и создай новый
ручной запуск **Release** для текущего `main` через staging и E2E. Повтор
старого запуска выкладывает его исходный SHA и может откатить production.

Каждый job деплоя ограничен по времени. Бинарник YC CLI берётся из кэша
Actions, а при промахе докачивается с места обрыва ограниченным числом
попыток: медленная, но живая загрузка доходит до конца, а зависшая завершает
запуск ошибкой за минуты, не держа группу `deploy` часами. Упавший deploy job может оставить production
частично обновлённым. Перед повтором проверь в Actions последний deployment
и очередь `deploy`. Если более новый SHA уже выложен или ожидает выкладки,
дождись результата нового **Release**. Если после него требуется повторная
выкладка, запусти **Release** для текущего `main` через staging и E2E.
Если упавший SHA всё ещё актуален и очередь свободна, выбери **Re-run failed jobs**
в исходном запуске, чтобы завершить выкладку этого SHA.

Если упала только задача **Publish production release**, повтори её через
**Re-run failed jobs** в исходном запуске. Успешный deploy при этом сохраняется.
Скрипт публикации перечитывает только что созданный тег с
паузами до 15 секунд, потому что GitHub может отдавать 404 на свежую ссылку.

Read-only просмотр предполагаемой версии для текущего checkout:

```bash
RELEASE_SHA=$(git rev-parse HEAD) node scripts/publish-production-release.cjs --dry-run
```

Перед просмотром нужны актуальные теги и полная история (`git fetch origin --tags`).
Устройство staging: [`staging-environment.md`](staging-environment.md).

## Аварийный релиз без staging

Только когда production нужно исправить срочно, а staging или E2E сломаны сами:
**Actions → Release → Run workflow** из `main`, включить `skip_staging` и
заполнить `reason`. Без причины job **Select release path** остановит запуск.
Проверки качества и production smoke-test выполняются как обычно; причина
попадает в summary запуска. После исправления staging прогони обычный релиз.

## Перед merge

```bash
npm run lint
npm run test:lead-fn
npm run test:schedule-fn
npm run test:site-traffic
npm run test:staging-authorizer
npm run test:scripts
npm run test:build
npm run test:build:staging
```

- [ ] Все проверки завершились успешно.
- [ ] В diff нет секретов, персональных данных и реальных `.env*`; техническая документация проверена перед публикацией.
- [ ] Сообщение squash-коммита корректно задаёт тип изменения; breaking marker используется только по явному решению.
- [ ] Свои CSS и JS выходят под хэшированными именами в `/_astro/`, отдельная версия им не нужна. `ASSET_VERSION` остался только в адресе бакетного `webflow.js?v=…` — workflow всегда берёт номер текущего запуска.

GitHub не даст смержить PR в `main`, пока не пройдут обязательная проверка
`quality` (те же команды) и CodeQL без новых находок уровня high, critical или
error. Одобрение ревьюера не требуется; обход правил администратором — только
для аварий.

## После deploy

1. Дождись успешного завершения workflow **Release**, включая
   **Publish production release**. Ссылка на версию появится в summary этого job.
2. Smoke-test уже выполняется в workflow. При необходимости повтори его локально:

   ```bash
   npm run smoke:production
   ```

   Он проверяет обе страницы, подставленные API URL, CORS lead API через
   `OPTIONS` и схему `{ ok: true, items: [...] }` schedule API. Запрос `POST` в
   production не выполняется, запись в YDB не создаётся, Telegram не вызывается.

3. Открой production dashboard из [`monitoring.md`](monitoring.md) и проверь:
   - retry worker heartbeat поступает;
   - очередь Telegram не растёт и не содержит старых `pending`/`sending`;
   - runtime, YDB, Fitbase и rate-limit health alerts находятся в `OK`;
   - после deploy нет нового всплеска ошибок.

- [ ] Workflow завершился успешно.
- [ ] Release опубликован, его тег указывает на SHA проверенного deployment.
- [ ] `npm run smoke:production` завершился успешно.
- [ ] Dashboard остаётся зелёным минимум десять минут после deploy.

## Откат релиза

Откат идёт только через обычный релиз: PR с `git revert` коммита релиза в
`main`, затем staging → E2E → production → smoke. `skip_staging`, ручная
загрузка в бакет и перенос тегов для отката не используются. Рецепт, сценарии
падения и разбор конфликтов:
[«Frontend rollback»](../knowledge-base/staging-runbook.md#frontend-rollback).
Перед релизом, который заменяет содержимое бакета, владелец снимает его копию:
[«Bucket snapshot before a release»](../knowledge-base/staging-runbook.md#bucket-snapshot-before-a-release).

## Когда нужен реальный тестовый лид

Отправляй явно помеченную тестовую заявку только если менялись payload формы, lead handler, YDB persistence, Telegram delivery или retry timer. После проверки удали её из рабочих процессов менеджеров.

Проверка считается успешной, когда заявка:

- появилась в YDB;
- получила `telegram_status = sent` (временный `pending` допустим до срабатывания timer);
- пришла в рабочий Telegram-чат ровно один раз.

## Операции не для каждого релиза

- Импорт исторических заявок: [`setup.md`](setup.md#импорт-старых-заявок-из-telegram).
- Ротация токенов и ключей: [`setup.md`](setup.md#ротация-секретов).
- Проверка Telegram/email notification channels синтетическими событиями: [`monitoring.md`](monitoring.md#проверка-доставки-алертов).
- SmartCaptcha: подключать только если honeypot и rate limit перестанут сдерживать реальный спам.

## Настройки cookie

При выпуске настроек cookie оставьте production в `disabled`, выпустите совместимые функции, очистите CDN-кэш и проверьте smoke, форму и расписание. Отдельно пройдите условия активации реального счётчика. [Профили и условия включения аналитики](analytics-events.md)
