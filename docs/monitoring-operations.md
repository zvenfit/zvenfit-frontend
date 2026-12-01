# Monitoring operations and decisions

Этот документ фиксирует согласованные правила эксплуатации production-monitoring
ZvenFit. Техническое устройство метрик и ручная настройка ресурсов описаны в
[`monitoring.md`](monitoring.md), машиночитаемый semantic desired state — в
[`scripts/monitoring.config.json`](../scripts/monitoring.config.json), а полный
восстанавливаемый snapshot самой борды — в
[`scripts/monitoring.dashboard.json`](../scripts/monitoring.dashboard.json).

## Зафиксированные решения

| Область | Решение |
| --- | --- |
| Product scope | `application=zvenfit-frontend`, `environment=production`; ZvenFit Estetika использует другой application namespace |
| Именование | Глобальные alerts, log metrics и channels получают `ZvenFit · <смысл>`; заголовки графиков внутри dashboard не повторяют `ZvenFit` |
| Компоненты и функции | `service`/`meta.service` определяет компонент, `resource_id` — конкретную функцию. В сырых логах `__serverless-functions__` компонент лежит в `meta.json_payload`, см. [готовые селекторы](#готовые-селекторы-raw-logs) |
| Event counts | Дискретные события считаются log-derived metrics |
| Direct metrics | OTLP используется для диагностического heartbeat и состояния Telegram-очереди; direct series ограничивается полным набором `application`, `environment`, `component`, `resource_id`; весь цикл экспорта ограничен единым бюджетом до `5s` с отменой HTTP/HTTPS — см. диагностику ниже |
| Platform signals | Runtime errors, throttling, queue, inflight, memory и duration берутся из managed Cloud Functions metrics |
| SLO | Не внедряется по текущему решению владельца; paging остаётся на фактических потерях и сбоях пользовательских/бизнес-процессов; отказ только direct telemetry — email без повторов |
| No data | `Alarm` только для retry heartbeat, `Warning` для YDB storage, `OK` для событийных и runtime-error сигналов |
| Traffic | Текущая схема stateless; маркетинговые конверсии остаются в маркетинговых счётчиках |
| Новая инфраструктура | Bucket, service account, IAM binding, trigger, function, raw-log export, state storage и Lockbox создаются только после отдельного согласования |
| Lockbox | Не используется и сейчас не нужен |
| CDN query masking | Оставлено вне scope как принятый минимальный риск; отдельный raw CDN pipeline для этого не создаётся |
| Production smoke | Только синтетические записи без персональных данных и только после явного подтверждения; намеренно ронять функции или заполнять production YDB нельзя |

## Taxonomy

| Уровень | Метка | Значения |
| --- | --- | --- |
| Приложение | `application` / `meta.application` | `zvenfit-frontend` |
| Окружение | `environment` / `meta.environment` | `production` |
| Компонент | `service` / `meta.service` | `zvenfit-lead-intake`, `zvenfit-fitbase-schedule`, `zvenfit-site-traffic` |
| Функция | `resource_id` | `zvenfit-telegram-lead`, `zvenfit-fitbase-schedule`, `zvenfit-site-traffic` |

Alerts обязаны иметь `application` и `environment`. Однофункциональные alerts
дополнительно имеют точный component `service` и человекочитаемый `resource_id`;
в Cloud Functions multialert точная функция приходит через label subalert-а
`resource_id`. Статусная зона dashboard использует компактный `alertList` с явным
allowlist полных alert ID из `scripts/monitoring.config.json`. В старом JSON виджета
`widgetScope: "projectId"` заставлял Monium игнорировать прикладной selector и смешивать
alerts разных приложений shared project; это поле и внешний `widget: "alertList"`
возвращать нельзя. Function-графики показывают `resource_id` в legend;
runtime errors и throttling реализованы multialert-ами, разложены по
`resource_id` и группируют уведомления.

Direct gauges выбираются полным набором `application`, `environment`,
`component`, `resource_id`. Селектор только по имени может продолжить выбирать
старую series без taxonomy-меток и дать ложный `No data` после изменения схемы.
Emitter добавляет эти четыре метки ко всем direct-метрикам централизованно;
reusable deploy workflow передаёт их явно. Изменение selector и emitter должно
публиковаться одним коммитом и проверяется unit/config-тестами.

## Где смотреть

| Вопрос | Раздел Monium |
| --- | --- |
| Что сломано сейчас | [Dashboard `ZvenFit · production`](https://monium.yandex.cloud/projects/folder__b1ge1e4iopttj79hfdfm/dashboards/zvenfit-production-monitoring) |
| Быстро открыть production-логи | [Готовые селекторы raw logs](#готовые-селекторы-raw-logs). Ссылки `INFO за час` и `ERROR за час` в первой строке dashboard и в [project runbook](../knowledge-base/monitoring-runbook.md#quick-access) ведут в `service="default"` и `meta.*` и сейчас открывают пустую выборку |
| Какой alert сработал и для какой функции | [Alerts](https://monium.yandex.cloud/projects/folder__b1ge1e4iopttj79hfdfm/alerts) |
| Какие уведомления реально отправились | [Notification feed](https://monium.yandex.cloud/projects/folder__b1ge1e4iopttj79hfdfm/notification-feed) |
| Почему сработал application alert | [Raw logs](https://monium.yandex.cloud/projects/folder__b1ge1e4iopttj79hfdfm/logs) |
| Как событие преобразуется в metric | [Log metrics](https://monium.yandex.cloud/projects/folder__b1ge1e4iopttj79hfdfm/logs-metrics) |
| Значения конкретной series | [Metrics explorer](https://monium.yandex.cloud/projects/folder__b1ge1e4iopttj79hfdfm/explorer) |
| Куда настроена доставка | [Notification methods](https://monium.yandex.cloud/projects/folder__b1ge1e4iopttj79hfdfm/notification-methods) |

Production channels: `ZvenFit · production · Telegram` и
`ZvenFit · production · Email`. Raw logs хранятся 14 дней (30.11.2026 в
`__serverless-functions__` были видны данные с 27.10, срок нужно перепроверить).
Для более старого инцидента сначала используются alert history, notification feed
и metric series.

Если раздел Logs открыт только с `project=folder__b1ge1e4iopttj79hfdfm`,
Monium не выполняет запрос и показывает пустой экран: для raw logs обязательна
метка `service`. Сначала добавь `service="__serverless-functions__"` и выполни
запрос, затем сузь результат по `resource_id`, `message`, `level`, `source` или
подстроке в `meta.json_payload` (см. [готовые селекторы](#готовые-селекторы-raw-logs)).
Пустая таблица после выполненного полного селектора уже означает отсутствие
подходящих записей в выбранном окне.

## Desired-state drift

Все семнадцать alerts хранят человекочитаемые названия и taxonomy labels в
`scripts/monitoring.config.json`. Полный native JSON dashboard хранится отдельно
в `scripts/monitoring.dashboard.json`; он не содержит alerts, log metrics или
notification channels и не является входом для drift-check. Канонический
read-only snapshot полного набора live Monium ресурсов сравнивается с Git командой:

```bash
npm run check:monitoring-drift -- --snapshot /path/to/monium-live.json
```

Команда не выполняет сетевых запросов и ничего не изменяет. Exit code `0`
означает совпадение с Git, `1` перечисляет drift по resource ID и полю, `2`
означает некорректный ввод. Экспорт live snapshot остаётся отдельной ручной
read-only операцией: deploy service account не имеет folder-level viewer role,
а private UI API не используется. Автоматизация требует отдельного согласования
read-only IAM и поддерживаемого полного export API для всех monitoring-ресурсов.

Для самой борды поддерживается штатный путь **Настройки → JSON**:

1. Для резервной копии выбрать **Без diff**, скопировать JSON и сохранить его в
   `scripts/monitoring.dashboard.json`.
2. Для восстановления вставить Git-версию в этот же редактор и сначала проверить
   **Встроенный diff**.
3. Нажимать **Применить** только для согласованного изменения live-борды.
4. После применения повторно экспортировать сервер-нормализованный JSON, проверить
   отсутствие секретов/персональных данных и обновить Git-файл.

Monium может перегенерировать внутренние UUID элементов при import; поэтому
источником полного layout служит последний повторный export, а смысловые ожидания
и taxonomy по-прежнему фиксируются в `monitoring.config.json` и тестах.

## Готовые селекторы raw logs

Логи функций приходят в Monium в `service="__serverless-functions__"`: записи
приложения (Pino) — с меткой `source="user"`, платформенные START/END/REPORT и
ошибки среды выполнения — с `source="system"`. В `service="default"` за
27.10–26.11.2026 записей нет, более ранних данных Monium не показывает. Рабочие
логи приложения в новом сервисе есть с 24.11.2026 16:31 МСК
([#118](https://github.com/zvenfit/zvenfit-frontend/issues/118)). Поля приложения
(`application`, `environment`, `service`, `event`, `error_code` и другие) лежат
одной JSON-строкой в `meta.json_payload`: отдельных `meta.application`,
`meta.service` и `meta.event` нет, поэтому компонент выбирается меткой
`resource_id` (облачный ID функции, а не имя из таблицы Taxonomy). Имя события
приходит в `message`. Селекторы ниже — production-функций.

Метрики по логам и селекторы в [`monitoring.md`](monitoring.md) и
[`scripts/monitoring.config.json`](../scripts/monitoring.config.json) пока читают
`service="default"` и `meta.*`, поэтому их агрегаты пусты. Селекторы ниже
предназначены для ручного поиска и не меняют desired state агрегатов.

Компонент выбирается меткой `resource_id` production-функции, а не подстрокой
имени в `meta.json_payload`. Подстрока ловит чужие записи: `zvenfit-site-traffic`
пишет полный URL просмотра, и переход с `utm_source=zvenfit-lead-intake` попадает
в выборку приёма заявок (локальная проверка владельца, ревью #134 01.12.2026).
Подстрока остаётся для поиска значений внутри записи (`request_id`,
`error_code`).

Приём заявок и Telegram (production):

```text
{project="folder__b1ge1e4iopttj79hfdfm", cluster="default", service="__serverless-functions__", resource_id="d4ea7c6tcac97hu62rab", source="user"}
```

Расписание/Fitbase (production):

```text
{project="folder__b1ge1e4iopttj79hfdfm", cluster="default", service="__serverless-functions__", resource_id="d4e80noc1hjn2g8u0beq", source="user"}
```

Технический трафик сайта: тот же селектор с `resource_id` production-функции
`zvenfit-site-traffic` (консоль: Cloud Functions → `zvenfit-site-traffic` →
Обзор); в документации ID этой функции нет.

К селектору добавляется `message="<событие>"` или `level`; значения полей
приложения ищутся подстрокой в `meta.json_payload`. Безопасные диагностические поля ошибки внутри payload:
`error_type`, `error_code`, `retriable`, `upstream_status`, `stack_fingerprint`.
Имена, телефоны, request/response body, authorization headers и секреты в
application logs не записываются. 30.11.2026 запрос с подстрокой
`zvenfit-lead-intake` и `message="retry_worker_completed"` вернул только записи
`resource_id="d4ea7c6tcac97hu62rab"`, без ZvenFit Estetika; тот же компонент
пишет staging-функция. Селектор с `resource_id` и `source="user"` проверен
01.12.2026 (п. 2 [проверки свежести](#проверка-свежести-retry-worker)). Селектор
расписания с `resource_id="d4e80noc1hjn2g8u0beq"` проверялся только с
`source="system"` ([#123](https://github.com/zvenfit/zvenfit-frontend/issues/123)), на записях
приложения — нет.

Необработанные runtime-ошибки расписания:

```text
{project="folder__b1ge1e4iopttj79hfdfm", cluster="default", service="__serverless-functions__", resource_id="d4e80noc1hjn2g8u0beq", source="system", level="ERROR", message!=*"Code: 499"}
```

Клиентские отмены расписания отделены фильтром `message=*"Code: 499"`, найденная
отмена 25.11.2026 19:07 МСК пришла с `source="system"`. Без `source="system"`
в выборку попадут ERROR приложения (`fitbase_schedule_error`), которые считает
отдельная метрика ([#123](https://github.com/zvenfit/zvenfit-frontend/issues/123)).
Synthetic smoke records помечаются `"synthetic":true` и
`"source":"monitoring-smoke-test"` внутри payload.

## Runtime-ошибки и лимиты по функциям

| Функция | Runtime-сигнал | Где видна функция | Paging |
| --- | --- | --- | --- |
| `zvenfit-telegram-lead` | managed `functions_errors` | subalert `resource_id=zvenfit-telegram-lead` | `zvenfit_function_runtime_errors` |
| `zvenfit-fitbase-schedule` | managed `functions_errors`; дополнительно `zvenfit_fitbase_errors_5m` для обработанных ошибок и `zvenfit_schedule_runtime_errors_1m` для необработанных | subalert `resource_id=zvenfit-fitbase-schedule` | общий runtime multialert плюс два schedule application/runtime alerts |
| `zvenfit-site-traffic` | managed `functions_errors` | subalert `resource_id=zvenfit-site-traffic` | `zvenfit_function_runtime_errors` |

Runtime errors и throttling всех трёх функций покрывают два multialert-а,
разложенных по `resource_id`; уведомление показывает конкретную функцию, а
события одного вычисления отправляются группой. Queue, inflight, memory и duration
также разделены по `resource_id` и используются как диагностические графики.
Runtime-error multialert агрегирует managed `functions_errors` через `max` за 5 минут:
одна ошибка остаётся критической, но повторные `DGAUGE`-точки не выглядят как несколько
независимых invocation. Их число можно оценить по системным Request ID в raw logs, но
01.12.2026 системные `REPORT` пришли не для всех вызовов (см.
[«Пропуск штатного вызова»](#пропуск-штатного-вызова)), поэтому оценка неполная.
Основной latency-график строит p95 из managed `duration_ms_histogram`; max duration
на production-борде заменён, чтобы единичный выброс не искажал основной сигнал. Log-derived
`zvenfit_retry_worker_log_heartbeat_1m` — основной независимый от OTLP paging-
сигнал активности retry-worker; direct gauge остаётся диагностическим. Сейчас этот
и другие агрегаты по логам пусты, см. [проверку свежести](#проверка-свежести-retry-worker).
`zvenfit_monium_metrics_failures_5m` считает ошибки инициализации/экспорта OTLP
по логам, поэтому alert на него не зависит от контролируемого export path (его
агрегат тоже читает `service="default"` и сейчас пуст).
Alert использует окно `30m` и пороги `>2`/`>5`: одиночный сетевой таймаут
остаётся диагностикой. Alert доставляется только по email, без повторов и без
Telegram paging. В live-форме отсутствие повторов задаётся `0s` и отображается
как «Никогда»; уровень карточки — `Info`, потому что отдельного уровня `Warning`
у Monium нет. Сбор, отправка, `forceFlush()` и `shutdown()` используют единый
бюджет до `5s` (см. диагностику ниже). События содержат `outcome`,
`duration_ms`, `error_type`, `error_code` и фазу `phase` (`collect`, `export`,
`force_flush`, `shutdown`) без исходного текста ошибки.
YDB SQL latency считается только по фазе `query_execute`; медленные
`session_acquire` и `session_create` выводятся отдельным диагностическим
графиком без paging-alert. Read-only проверки retry-worker повторяют
transient session/query failure с backoff в пределах общего бюджета
(по умолчанию 10 секунд; [политика повторов](monitoring.md#alerts)).
Write-path заявки не повторяется этим механизмом. Единичный `ydb_slow_operation` остаётся только на
графике, два события за `10m` дают `Warning`, три — `Alarm`.

### Зависание после завершения retry-worker: диагностика 28 сентября 2026

В прочитанных production-логах функции `zvenfit-telegram-lead` два разных
Request ID завершились системным `504 Execution timeout exceeded` после 120 секунд:
28 сентября в **15:50:32** и **16:03:01 МСК**. Оба запуска использовали версию
`d4eg3tbffui7c7bbl693`. Для тех же Request ID ранее записаны
`retry_worker_completed` в **15:48:34** и **16:01:01** соответственно,
с `queue_pending=0`, `processed=0`, `failed=0`. После них в этих запусках не было
`monium_metrics_export_completed` или `monium_metrics_export_error`.
Семь ошибок чтения YDB за день относятся к другим Request ID; их нельзя считать
прямой причиной этих двух таймаутов.

До исправления локальное воспроизведение от 1 октября использовало реальный
handler, `createInvocationMetrics`, сбор метрик SDK и `createOtelTransport`,
с пустой синтетической очередью и подменённым экспортёром. Виртуальные часы показали:

| Подмена | Через 5 секунд | Через 120 секунд | Событие результата экспорта |
| --- | --- | --- | --- |
| Не завершается `forceFlush()` после успешной отправки | handler ожидает | handler ожидает | отсутствует |
| Не завершается `shutdown()` после успешной отправки | handler ожидает | handler ожидает | отсутствует |
| Не приходит callback отправки, затем не завершается `shutdown()` | handler ожидает | handler ожидает | отсутствует, хотя таймаут отправки уже сработал |

Настоящий `OTLPMetricExporter` **0.221.0** также воспроизвёл зависание: локальный
сервер присылал фрагмент ответа каждые 25 мс, и при бюджете 500 мс flush всё ещё
ожидал через 1500 мс. В исходниках SDK `req.setTimeout()` ограничивает бездействие сокета,
а `shutdown()` сначала ждёт незавершённые отправки через `forceFlush()`.
Поступление фрагментов ответа поддерживает активность сокета, поэтому таймаут
callback сам по себе не освобождает весь цикл. Это соответствует
[семантике таймаута HTTP в Node.js](https://nodejs.org/api/http.html#requestsettimeouttimeout-callback).
[`agent.destroy()`](https://nodejs.org/api/http.html#agentdestroy) закрывает
существующие сокеты; эксперимент подтвердил, что это не постоянный запрет новых отправок.

Отдельный эксперимент обнаружил отличие версий Node.js: сокет с уже отменённым
`AbortSignal` в опциях уничтожает себя ещё в конструкторе, а `ClientRequest` в
Node.js **22** подписывается на ошибки сокета только на следующем тике (в **24** —
синхронно), поэтому на 22.23.3 поздняя инициализация и повтор давали
необработанный `AbortError`. Поэтому сигнал в сокеты не передаётся: открытые
соединения закрывает `agent.destroy()`, а новые подключения после отмены
отклоняются в публичном `agent.createConnection()` до создания сокета, отказ
возвращается через callback. Нельзя переносить в production вариант,
проверенный только на Node.js 24.

Реализация в [`otel-transport.ts`](../functions/lead-intake/src/observability/otel-transport.ts)
использует один deadline на весь flush. SDK создаётся после сбора и получает
только остаток бюджета. На таймауте сначала фиксируется `metrics_export_timeout`,
затем отменяются принадлежащие invocation агенты из
[`metrics-agent.ts`](../functions/lead-intake/src/observability/metrics-agent.ts).
Новые подключения после отмены запрещены для HTTP и HTTPS, включая отложенную
инициализацию и повтор с уже закешированным agent. `shutdown()` запускается один
раз даже при зависшем `collect`/`forceFlush`; ожидание cleanup не продлевает deadline.
Поздние Promise rejection обработаны, успешный callback после таймаута не меняет
исход, а `createInvocationMetrics` пишет единственный итоговый лог. Бюджет
проверяется перед запуском сетевой фазы; если все фазы успели завершиться до
срабатывания deadline, итог не подменяется таймаутом.

Внутренний retry-таймер SDK нельзя снять через публичный API. Если он всё же
просыпается после отмены, agent отклоняет запрос до создания сокета; функция его
не ждёт. Таймеры JavaScript не дают гарантии реального времени при блокировке
event loop, но новые фазы также проверяют истечение бюджета перед запуском.

Регрессионные проверки:

- [`otel-transport.test.ts`](../functions/lead-intake/src/observability/__tests__/otel-transport.test.ts):
  три сценария зависания из таблицы выше (`forceFlush()`, `shutdown()`, отсутствие
  callback отправки вместе с `shutdown()`) проверяются обычными тестами: handler
  возвращает исходный результат очереди через 5 секунд, а лог таймаута называет
  фазу. Проверяются общий бюджет после
  медленного сбора, запрет позднего экспорта, единственный shutdown и поздние ошибки.
- [`integration/otel-transport.test.ts`](../functions/lead-intake/src/observability/__tests__/integration/otel-transport.test.ts):
  настоящий SDK на loopback по HTTP и HTTPS. Проверяются молчание, незавершённый
  ответ, отложенная инициализация, поздний повтор, зависший TLS handshake,
  отклонение недоверенного сертификата и успешная следующая отправка после отмены.
  HTTPS использует временный сертификат, доверенный только соответствующему
  тестовому agent; ключ создаётся через OpenSSL и удаляется после прогона.
  Синтетические метрики не отправляются в Monium.

Loopback-набор входит в `npm run test:lead-fn` (проверка `lead-function` в
`project-checks.json`), поэтому выполняется и в PR quality workflow, и в релизном
workflow перед деплоем. Ему нужны только OpenSSL CLI и loopback-сокеты; внешняя
сеть не используется. Отдельный повторный запуск:
`npm --prefix functions/lead-intake run test:metrics-http`.

Production runtime — `nodejs22`; CI выполняет эти проверки на Node.js 22, локальная
разработка может идти на более новой версии. Поведение agent с уже отменённым
`AbortSignal` отличается между Node.js 22 и 24 (см. выше), поэтому зелёный
`quality` на Node.js 22 — обязательная часть проверки этого исправления.

Подтверждён пробел в ограничении времени всего цикла экспорта, воспроизведённый
также с настоящим SDK. Последовательность локальных событий согласуется с
production-логами, но не доказывает, какой именно сетевой сценарий произошёл
28 сентября. Детализации фаз экспорта в тех логах не было; после исправления
`monium_metrics_export_error` содержит поле `phase`. Исправление кода требует
обычного релиза со staging/E2E gate; локальные проверки не подтверждают rollout
в Cloud Functions. Настройки алертов, execution timeout и YDB не меняются.

Проверка после релиза (production, `resource_id=zvenfit-telegram-lead`): в первые
часы за каждым `retry_worker_completed` новой версии должен следовать ровно один
из `monium_metrics_export_completed` / `monium_metrics_export_error`; `duration_ms`
таймаутов не превышает ~5100; системных `Execution timeout exceeded` у функции
нет. Окончательное подтверждение даст следующая деградация Monium (как
30 сентября): всплеск `monium_metrics_export_error` без invocation длиннее
нескольких секунд.

### Таймауты открытия сессии YDB 28 сентября 2026

Read-only расследование 1 октября сопоставило все семь `ydb_operation_failed`
за полные сутки 28 сентября (МСК) с `retry_worker_deferred`, `START`, `END`
и системным `REPORT` по тем же Request ID. Все использовали версию
`d4eg3tbffui7c7bbl693`, созданную 27 сентября в 01:20 МСК.

| Время ошибки, МСК | Request ID | Длительность invocation по REPORT, мс |
| --- | --- | ---: |
| 15:43:50.352 | `82667e12-50bf-4e38-a980-2a7590975159` | 21989.202 |
| 15:46:09.948 | `fa6dfa77-b99f-4061-8e60-89d7ea2fe13c` | 22310.692 |
| 15:54:58.347 | `bb904cf9-7e2f-4854-af31-5138df5e6436` | 22099.883 |
| 15:59:55.376 | `6f09c2f9-5b47-434b-98e5-2cb96cae1b26` | 22199.890 |
| 16:02:06.427 | `050f61a2-5f5a-4f67-92d2-ef97a63efc1f` | 22484.551 |
| 16:05:56.232 | `1f63cf33-c027-4189-8183-ff33e087c301` | 22365.999 |
| 16:11:40.506 | `04fab4d1-4435-442f-91e3-b662c4e9dcd6` | 22340.106 |

У всех семи одинаковый сценарий: `operation=list_telegram_candidates`,
`error_code=ydb_read_budget_exhausted`, `phase=session_create`,
`phase_source=active_trace`, `query_execute_attempts=0`, `retry_attempts=1`.
Само чтение ограничилось 20001–20003 мс. Завершённая первая session-фаза заняла
10002–10007 мс; активная вторая — 9305–9471 мс до отмены общего бюджета.
Счётчик `session_create_attempts=1` учитывает завершённые trace: незавершённая
вторая попытка отражена в `failed_phase_duration_ms`, а не в этом счётчике.
Каждый worker записал `stage=delivery`, `reason=queue_read_unavailable` и
завершился за 22–22.5 секунды, без системного 120-секундного таймаута.
В `REPORT` есть Function Init Duration 221–309 мс; память 140–149 из 256 МБ.

Для каждого сбоя найден следующий `retry_worker_completed`: соответственно
15:44:35.168, 15:46:27.504, 15:55:49.962, 16:01:01.745, 16:02:47.721,
16:06:42.864 и 16:12:23.934 МСК. Интервал от ошибки до успешной проверки —
18–67 секунд; во всех семи `queue_pending=0`, `oldest_pending_age_seconds=0`,
`processed=0`, `failed=0`. Такие же нулевые значения проверены перед серией
в 15:42:27.788 и после неё в 16:14:38.669. Накопление очереди в этих снимках
не наблюдается. Успешный worker в 16:01:01 относится к отдельному invocation,
который позже завис при финализации (см. предыдущий раздел): успешная проверка
очереди сама по себе не доказывает успешный возврат handler.

Повторный запрос `meta.event="ydb_operation_failed"` с тем же production
`resource_id` за период с 29 сентября 00:00 до текущей проверки 1 октября
21:17 МСК вернул «Нет записей по вашему запросу». Это проверка указанного
события в логах, не проверка доставки каждой заявки и не постоянный мониторинг.

В актуальной на 1 октября версии `d4e3h5q89p3t157sbdqb` через консоль прочитаны
только несекретные параметры: `YDB_QUERY_TIMEOUT_MS=10000`,
`YDB_SESSION_POOL_SIZE=5`, `YDB_SLOW_OPERATION_MS=1000`. Формула в
[`context.ts`](../functions/lead-intake/src/ydb/context.ts) —
`min(2 * queryTimeoutMs(), 20000)`. Поэтому текущая конфигурация даёт 20 секунд,
а значение по умолчанию 5000 — 10 секунд. Историческое окружение версии
27 сентября напрямую не прочитано; её длительности согласуются с таймаутом
10000, но текущие настройки сами по себе не доказывают исторические значения.

`session_create` не локализует отдельный RPC. В установленном
`@ydbjs/query 6.3.0` `Session.open()` включает `CreateSession` и ожидание первого
сообщения `AttachSession`; это описано и в
[документации SDK](https://github.com/ydb-platform/ydb-js-sdk/blob/main/packages/query/README.md#observability-via-nodediagnostics_channel).
Локальный эксперимент на Node.js 22.23.3 с настоящим SDK и синтетическим
RPC-клиентом отдельно задерживал каждую из этих двух фаз. При query timeout
1000 мс и read budget 2000 мс оба варианта дали `ydb_read_budget_exhausted`,
`session_create/active_trace`, один повтор и ноль SQL-выполнений. После отмены
следующий `SELECT 1` успешно прошёл с тем же пулом; для сценария AttachSession
SDK вызвал cleanup обеих созданных сессий. Эксперимент не подключался к YDB и
не отправлял метрики наружу. Он доказывает неоднозначность диагностики,
а не конкретную сетевую причину production-инцидента.

Вывод по коду и логам: защитный read budget и отложенный проход сработали;
эти семь запусков не дошли до SQL и изменения очереди. Это не доказательство
отсутствия задержек для всех заявок за день. `upstream_status=null` не позволяет
назначить причиной перегрузку YDB, IAM, сеть или SDK. Лимит пула также не
подтверждён как причина: активная фаза была открытием новой сессии, а не только
ожиданием свободного места.

Следующий отдельный шаг по YDB — диагностировать границу `CreateSession` /
первый ответ `AttachSession` и сохранять безопасные поля предыдущей ошибки
повтора при итоговом исчерпании бюджета. Сейчас `operation.retryFailure`
собирается, но выводится только в успешном `ydb_retry`; итоговый failure её
не включает. Для диагностики достаточно RPC-фазы, длительности, статуса,
параметров бюджета и состояния пула; SQL, параметры заявки, токены и полные
тексты ошибок логировать не нужно. Увеличение таймаута/пула или сброс общего
driver по каждому таймауту не обоснованы собранными данными. Этот разбор не
меняет YDB-код, настройки облака или порядок релиза исправления OTLP. Шаг
зафиксирован в [`TODO.md`](../TODO.md), раздел «Infra / DX».

## Разбор срабатывания

При `ydb_retry` сначала сравни `retry_source`, `error_code`, `phase` и
`failed_phase_duration_ms`. `duration_ms` включает всю операцию и повторы;
`query_execute_max_duration_ms` показывает самую медленную query-фазу.
Событие означает успешное восстановление. Если повторов несколько, поля
ошибки относятся к последнему из них. `phase_source=error_trace` означает trace
ошибки, `active_trace` — снимок активной фазы при отмене до завершения trace.
`phase=unknown` означает отсутствие соответствующего SDK trace, а не
установленную проблему с query или session. При `ydb_read_budget_exhausted`
общий бюджет чтения истёк: это ошибка invocation, а не успешное восстановление.
В `telegram_delivery_retry_scheduled` поле `telegram_phase` отличает проверку
маршрута от самой отправки. Для старых записей этих полей может не быть.

1. В alert записать время перехода, `service`, `resource_id`, окно и evaluation
   delay. Для multialert открыть конкретный subalert.
2. На dashboard проверить соседние signals той же функции: errors, throttles,
   queue, inflight, memory и duration.
3. Открыть raw logs на alert window с запасом на delay. Сначала выбрать
   component, затем сузить по `message`, `level`, `resource_id` или подстроке
   `meta.json_payload` (`event`, `request_id` и `error_code` лежат внутри неё).
4. Для log-derived alert сверить source selector/grouping и выходную series.
   Поставка log aggregates может занимать до трёх минут.
5. Для direct gauges сопоставить heartbeat/backlog с `retry_worker_completed` и
   основным log-derived heartbeat. При `monium_metrics_export_error` проверить
   `error_type`, `error_code`, `duration_ms`, график exporter failures и
   длительность функции; для managed metrics искать подтверждение на соседних
   platform-графиках.
6. После восстановления проверить переход `OK` и доставку в Telegram и email.
   Для `zvenfit_monium_metrics_failures` ожидается только одно email-уведомление:
   Telegram и повторная отправка для него намеренно отключены.

Empty event graph при зелёном alert — нормальное состояние. Порог не ослабляется
по одному шумному срабатыванию: сначала проверяются raw logs, series, окно и
delay, затем desired state, тесты и live drift.

## Проверка свежести retry-worker

Retry-worker вызывается таймер-триггером `zvenfit-lead-telegram-retry` примерно
раз в минуту, досылает заявки в Telegram и пишет `retry_worker_completed`.
По замыслу остановку ловит alert `ZvenFit · Retry-worker: нет активности`
(`No data = Alarm`). Его агрегат `zvenfit_retry_worker_log_heartbeat_1m` читает
`service="default"` и `meta.*`, поэтому alert в `Alarm` с
`No metrics found by selectors` как минимум с 08.11.2026 и настоящую остановку
от этого состояния не отличает. Уведомления о нём идут с окончания мьюта 19.11,
кроме мьюта 27.11–30.11. До восстановления alert (см. «Окончание») свежесть
предлагается проверять вручную.

- **Ответственный (предложение):** владелец monitoring, получатель
  alert-уведомлений. Исполнителя подтверждает владелец в
  [#118](https://github.com/zvenfit/zvenfit-frontend/issues/118).
- **Частота (предложение, утверждает владелец):** раз в сутки до
  восстановления alert. Срабатывание heartbeat-alert сейчас поводом не служит: он
  повторяется каждые 30 минут независимо от состояния worker.
- **Ограничение:** суточная проверка находит только длительную остановку.
  Короткие пропуски таймера, как 25.11 (около 8 минут), она не заметит; их видно
  только задним числом по логам. Предлагается принять это ограниченное покрытие
  до восстановления alert. Пока владелец не подтвердил ответственного и частоту
  в [#118](https://github.com/zvenfit/zvenfit-frontend/issues/118), проверка
  остаётся предложением, а не действующим дежурством.
- **Окончание (предложение):** ручная проверка снимается, только когда сам alert
  `zvenfit_retry_worker_heartbeat` по своему `metricSelector`
  (`service="logging_aggregates"`, `name="zvenfit_retry_worker_log_heartbeat_1m"`,
  `meta.application="zvenfit-frontend"`, `meta.environment="production"`,
  `meta.service="zvenfit-lead-intake"`; при исправлении метки могут измениться)
  видит свежие production-точки, переходит в `OK` и держится в `OK` не меньше
  часа подряд, причём в этот час не было запусков резерва (п. 6): alert берёт
  `max` за 5 минут, и один проход резерва даёт около 5 минут `OK` при
  остановленном таймере. Первая точка
  на графике агрегата этого не доказывает: после исправления источника и
  группировки у новой серии может не быть меток `meta.*`, которые ждёт alert, и
  он останется в `No data`.

### Что смотреть

1. **Мьюты.** Monium → Mutes: нет ли активного мьюта на alerts клуба. Мьют
   скрывает уведомления, но не меняет состояние alert.
2. **Логи worker.** Raw logs за последний час:

   ```text
   {project="folder__b1ge1e4iopttj79hfdfm", cluster="default", service="__serverless-functions__", resource_id="d4ea7c6tcac97hu62rab", source="user", message="retry_worker_completed"}
   ```

   `resource_id` — облачный ID production-функции `zvenfit-telegram-lead`.
   Подстрока `meta.json_payload=*"zvenfit-lead-intake"` для проверки свежести не
   подходит: тот же компонент пишет staging-функция, и её свежая запись прошла бы
   проверку при остановленном production. Если функцию пересоздадут, ID
   сменится; актуальный ID — в консоли: Cloud Functions →
   `zvenfit-telegram-lead` → Обзор. Проверено 01.12.2026 за сутки до 15:15 МСК:
   первые записи этого запроса и запроса с подстрокой совпали до миллисекунд, на
   гистограммах обоих 13–16 записей на столбец. Значит, staging в эти сутки не
   писала `retry_worker_completed` раз в минуту. Единичные записи так не
   исключить: выдачи целиком не сравнивались, запрос с подстрокой и
   `resource_id!="d4ea7c6tcac97hu62rab"` не выполнялся.

   30.11.2026 по 11 записям 16:49–16:59 МСК интервал между ними 35–77 с, в среднем
   около минуты, поэтому в отдельной минуте записи может не быть. Предлагаемый порог: последняя
   запись не старше 5 минут, окно для вывода об остановке — не меньше 10 минут
   (см. [#118](https://github.com/zvenfit/zvenfit-frontend/issues/118)). Порог
   относится к последней записи, источник которой по п. 6 — таймер. Запись от
   запуска резерва, в том числе своего ручного, или с неизвестным источником
   работу таймера не подтверждает.
3. **Прямой heartbeat.** Metrics explorer:

   ```text
   {project="folder__b1ge1e4iopttj79hfdfm", cluster="default", service="zvenfit-frontend", name="zvenfit_retry_worker_heartbeat", application="zvenfit-frontend", environment="production", component="zvenfit-lead-intake", resource_id="zvenfit-telegram-lead"}
   ```

   Норма — значение `1` около раза в минуту. Пропуск отдельной минуты не означает
   остановку, его причина не установлена. Не отличает вызов таймера от вызова
   резерва.
4. **Таймер.** Консоль: Cloud Functions → Триггеры → `zvenfit-lead-telegram-retry`
   (ID `a1smkp9ng1f4g9vqgm7u`) → Мониторинг. Норма: статус Active, график
   Read events около `1/60 ≈ 0.017/с` без провалов до нуля (30.11 наблюдалось
   0,016–0,023/с), на графиках ошибок вызова и DLQ — «Нет данных».
5. **Очередь.** Поля `queue_pending` и `oldest_pending_age_seconds` в payload
   записей из п. 2 и direct gauge `zvenfit_telegram_oldest_pending_age_seconds`
   с метками из п. 3 обновляются только успешным проходом worker. Норма — `0`.
   Растущий возраст при живом worker сам по себе сбоем не является: за проход
   уходит не больше `TELEGRAM_RETRY_BATCH_SIZE` заявок (по умолчанию и сейчас 5,
   максимум 25), и при 15 заявках с одним временем создания возраст растёт
   60 → 120 с, а очередь сокращается 10 → 5 → 0 (локальный стенд, 01.12.2026).
   Сбой доставки — если за те же проходы `queue_pending` не уменьшается, `sent`
   равен 0 при `skipped` = 0 или попытки заканчиваются `pending` или `failed`.
   Если worker остановился, эти значения остаются от последнего прохода, и ноль
   может быть устаревшим: очередь была пуста тогда, а новая заявка, которую не
   удалось отправить сразу, ждёт. Поэтому, если в п. 2 нет свежих записей или в
   п. 4 нет событий за последние 10 минут, очередь проверяется напрямую в YDB.
   Консоль: Managed Service for YDB → `zvenfit-leads` → редактор запросов (нужен
   доступ на чтение к базе). Имя таблицы — значение `YDB_LEADS_TABLE`
   production-функции, по умолчанию `leads`; другое имя подставить внутри
   обратных кавычек, не убирая их: имя может содержать `-`. Запрос только
   читает:

   ```sql
   SELECT
     CurrentUtcTimestamp() AS checked_at,
     COUNT_IF(telegram_status = 'pending'u) AS pending,
     COUNT_IF(telegram_status = 'sending'u) AS sending,
     MIN(created_at) AS oldest_created_at,
     DateTime::ToSeconds(CurrentUtcTimestamp() - MIN(created_at)) AS oldest_age_seconds,
     MIN(IF(telegram_status = 'pending'u, telegram_due_at)) AS next_pending_due_at,
     MIN(IF(telegram_status = 'sending'u, telegram_due_at)) AS earliest_lease_until
   FROM `leads` VIEW idx_telegram_status_created
   WHERE telegram_status = 'pending'u OR telegram_status = 'sending'u;
   ```

   Запрос всегда возвращает одну строку; при пустой очереди — нули и `null`.
   - `pending + sending = 0` — ждущих заявок нет.
   - Время с суффиксом `Z` — UTC (МСК = UTC+3); «в прошлом» значит раньше
     `checked_at`.
   - `oldest_age_seconds` — возраст старейшей ждущей заявки по часам YDB, в целых
     секундах с отбрасыванием дробной части. Отрицательное значение — часы
     функции впереди часов YDB не меньше чем на 1 с; меньшее расхождение
     отрицательного значения не даёт.
   - `next_pending_due_at` — ближайший момент, с которого worker может забрать
     `pending`: у заявки без попыток отправки — время создания; после неудачной
     попытки, в том числе немедленной при приёме, — время повтора: через 1, 5,
     15, 60, затем каждые 360 минут после ошибки. После `MAX_TELEGRAM_ATTEMPTS`
     попыток (по умолчанию 12, около 43 ч) заявка становится `failed` и в запрос
     не попадает. Момент в прошлом при остановленном таймере значит, что заявку
     никто не забирает. `pending > 0` при `next_pending_due_at = null` значит,
     что у заявки нет срока и worker её не заберёт: записать в
     [#118](https://github.com/zvenfit/zvenfit-frontend/issues/118) и передать
     владельцу.
   - `earliest_lease_until` — ближайшее окончание lease `sending` (lease
     2 минуты). Lease в прошлом значит, что прерванная отправка ждёт
     повторного захвата.

   Запрос не показывает `failed`: после последней попытки заявка выпадает из
   очереди и из `queue_pending`, а alert окончательных сбоев читает пустой
   агрегат. Окончательные сбои за 7 дней по дате создания:

   ```sql
   SELECT COUNT(*) AS failed_7d, MAX(created_at) AS last_failed_created_at
   FROM `leads` VIEW idx_telegram_status_created
   WHERE telegram_status = 'failed'u AND created_at > CurrentUtcTimestamp() - Interval('P7D');
   ```

   `failed_7d > 0` — заявка в Telegram не пришла и сама повторяться не будет:
   записать `last_failed_created_at` в
   [#118](https://github.com/zvenfit/zvenfit-frontend/issues/118) и передать
   владельцу (предложение). В сырых логах такие заявки видны как
   `telegram_delivery_failed_permanently`.

   Если запрос не выполняется, состояние очереди неизвестно, и заявки могут
   ждать. Предложение, согласует владелец: записать время и один раз запустить
   резерв вручную. Он читает очередь через функцию и заодно досылает заявки со
   сроком или lease в прошлом, поэтому возможен дубль (см.
   [«Нет ожидаемого запуска резерва»](#нет-ожидаемого-запуска-резерва)). В строке
   `backup_delivery_completed` лога запуска:
   - `queue_pending` — заявки `pending` и `sending` после прохода,
     `oldest_pending_age_seconds` — возраст старейшей;
   - `processed` меньше размера пакета при `queue_pending` больше 0 — остальные
     ждут срока повтора или lease, повторный запуск до срока их не заберёт;
     `processed` равен размеру пакета — запустить ещё раз;
   - `pending` — заявки этого прохода после неудачной попытки, а не размер
     очереди; `skipped` — заявки, которые забрал параллельный вызов.

   Если запуск упал с `worker_deferred`, worker тоже не прочитал YDB; при
   `worker_http_5xx` функция упала или превысила таймаут, причина — в логах
   функции. В обоих случаях проверить статус базы в консоли и на
   [status.yandex.cloud](https://status.yandex.cloud), повторять запрос каждые
   10 минут, пока он не выполнится, затем шаг 1 «Пропуска штатного вызова», и
   записать результат в [#118](https://github.com/zvenfit/zvenfit-frontend/issues/118).
6. **Резерв.** GitHub Actions → workflow `Telegram delivery backup`: время и
   результат запусков за окно проверки, по расписанию и ручных. Резерв вызывает тот же обработчик тем же
   `TimerMessage`, поэтому свежая запись из п. 2 может прийти и от него. Время
   старта запуска не подходит для определения источника: функцию вызывает шаг
   `Retry delivery and check queue health`, который начинается позже. По 109
   запускам по расписанию 01.11–01.12.2026 шаг начинался через 6–29 с после старта и длился
   1–31 с, в 22 запусках он закончился уже в следующей минуте. Например,
   30.11.2026 запуск стартовал в 06:47:53 МСК, а шаг шёл 06:48:09–06:48:15.
   Интервал шага:

   ```bash
   gh run view <run_id> --repo zvenfit/zvenfit-frontend --json jobs \
     --jq '.jobs[].steps[] | select(.name=="Retry delivery and check queue health") | [.startedAt, .completedAt]'
   ```

   Время в UTC, секунды усечены. Можно взять и лог запуска с отметками времени:
   начало — строка `Run node scripts/retry-delivery-backup.cjs`, ответ функции
   получен до строки `backup_delivery_completed`. `gh` и лог запуска дают UTC
   (суффикс `Z`), веб-интерфейс GitHub — пояс браузера, Monium —
   пояс из своих настроек, консоль Yandex Cloud — пояс браузера; всё привести к
   одному поясу. События триггера смотреть на графике п. 4 с окном не больше
   часа. Источник записи определяется так:
   - если шаг не получил ответ функции (`worker_unavailable`, таймаут job,
     отмена запуска, сбой runner; в логе шага нет строки
     `backup_delivery_completed`), функция могла записать результат после конца
     шага: источник записей ещё 2 минуты после интервала шага неизвестен.
     2 минуты — таймаут функции: по умолчанию 120 с (`YC_LEAD_TIMEOUT`),
     фактическое значение — в версии функции в консоли;
   - интервал шага расширяется на 2 с с каждой стороны: секунды усечены, а часы
     GitHub и Yandex Cloud разные. Запас 2 с — допущение, расхождение часов не
     измерялось;
   - запись внутри расширенного интервала — от резерва, если в минуту записи и в
     предыдущую в п. 4 нет событий триггера (вызов таймера мог начаться минутой
     раньше); если события есть, источник неизвестен;
   - запись вне расширенных интервалов всех запусков резерва и вне окон из
     первого пункта — от таймера, если функцию не вызывали вручную (консоль,
     `yc serverless function invoke`, прямой HTTP-вызов с телом `TimerMessage`:
     функция публичная): такие вызовы правило не различает.

### Пропуск штатного вызова

Признак: в п. 4 нет событий, а записи из п. 2 и точки из п. 3 пропали
одновременно. Одновременное молчание логов и прямой метрики показывает, что не
было успешных проходов и логи не терялись. Что не было и вызовов, следует из
отсутствия событий триггера (п. 4), запусков резерва в окне (п. 6) и записей
`retry_worker_deferred` и `ERROR` функции.
- 25.11.2026 около 17:59–18:07 МСК: события триггера пришли позже пачкой,
  резерв не запускался (ближайшие запуски 13:49 и 23:14 МСК), логи и прямая
  метрика молчали; `retry_worker_deferred` за это окно не проверялся.
- 24.11.2026 13:07–13:45 МСК: событий триггера не было, резерв не запускался
  (запуски 09:20 и 20:57 МСК); логи приложения тогда в Monium ещё не приходили
  (с 16:31), прямой heartbeat за это окно отдельно не сверялся.

Записи п. 2 и точки п. 3 имеют общий источник — успешное чтение очереди, и их
даёт любой вызов, в том числе резерва. Поэтому:
- длительность остановки таймера считается от последнего события самого
  триггера в п. 4; свежий запуск резерва её не сбрасывает и порог в 30 минут
  (шаг 3) не отменяет;
- системные записи для подсчёта вызовов не подтверждены: 01.12.2026 за час
  16:40–17:40 МСК селектор
  `{project="folder__b1ge1e4iopttj79hfdfm", cluster="default", service="__serverless-functions__", resource_id="d4ea7c6tcac97hu62rab", source="system", message=*"REPORT"}`
  нашёл 3 записи (две с `Function Init Duration`) при проходах worker примерно
  раз в минуту. Приходят ли остальные `REPORT` в другом виде или не приходят
  вовсе, не установлено; `START` и `END` не проверялись. Независимого от чтения
  очереди счётчика вызовов в runbook пока нет;
- если в п. 4 события есть, а записей п. 2 нет, таймер работает, но проход
  worker не завершается: искать `retry_worker_deferred` (поле `stage` в
  `meta.json_payload`: `delivery` или `queue_health`) и записи `level="ERROR"` с
  `source="user"` и `source="system"` (селектор п. 2 без `message` и `source`),
  смотреть графики ошибок вызова в п. 4, очередь проверить запросом п. 5.

Предлагаемые действия, согласует владелец:

1. Выполнить оба запроса из п. 5 (очередь и `failed_7d`): значения из логов и
   direct gauge при остановке устаревают.
   - `pending + sending = 0` — записать окно пропуска и повторять запрос п. 5
     каждые 10 минут до восстановления таймера: в п. 4 снова идут события, в
     п. 2 есть запись, источник которой по п. 6 — таймер.
   - `oldest_age_seconds` больше 600, а `next_pending_due_at` или
     `earliest_lease_until` раньше `checked_at` — шаг 2.
   - Иначе (старейшей не больше 600 с или все сроки и lease в будущем) —
     повторить запрос в более поздний из двух моментов: когда возраст старейшей
     превысит 600 с (через `600 − oldest_age_seconds` секунд) и когда наступит
     ближайший из `next_pending_due_at` и `earliest_lease_until`; затем снова
     шаг 1.

   К суточному режиму вернуться, когда очередь пуста и таймер восстановился.
2. Запустить `Telegram delivery backup` вручную: **Run workflow** на ветке `main` (job выполняется только с
   `main`, нужны права на запуск workflow). Письмо о сбое этого запуска GitHub
   отправит тому, кто его запустил, если у него включены уведомления Actions.
   Один запуск берёт не больше `TELEGRAM_RETRY_BATCH_SIZE` заявок (сейчас 5) и
   только со сроком или lease в прошлом. Заявка с `earliest_lease_until` в прошлом
   могла уже прийти в чат: повторная отправка даст второе сообщение (см.
   «Упавший запуск»). Затем повторить запрос из п. 5. Если остались заявки со
   сроком или lease в прошлом, запустить ещё раз. Заявки со сроком в будущем
   (повтор после ошибки Telegram, до 6 ч) резерв до этого срока не заберёт, а
   запуск упадёт с `delivery_needs_attention`, если старейшей больше 900 с.
   Пустая очередь после ручных запусков не значит, что заявки доставлены:
   последняя попытка могла перевести заявку в `failed`, и следующий запуск
   резерва вернёт успех с `sent=0` и `queue_pending=0`. Перед закрытием
   выполнить запрос `failed_7d` из п. 5 и сравнить с результатом до досылки; при
   росте — действие для `failed_7d > 0`.
3. Если с последнего события триггера прошло больше 30 минут, проверить статус
   платформы и обратиться в поддержку Yandex Cloud с окном пропуска и ID
   триггера, даже если резерв за это время прошёл успешно.

### Нет ожидаемого запуска резерва

Cron резерва — каждые 5 минут, но GitHub запускает его с задержками. По истории
запусков 14.10–30.11.2026 (212 запусков по расписанию, 211 промежутков) промежуток составлял
1,8–11,6 ч, в среднем 5,3 ч. Отсутствие запуска в течение нескольких часов
нормально и само по себе не сбой. Резерв — дополнительное покрытие отдельных
запусков, а не непрерывный мониторинг.

- **Упавший запуск.** Получатель письма о сбое
  ([правила GitHub](https://docs.github.com/en/actions/concepts/workflows-and-actions/notifications-for-workflow-runs));
  письмо приходит, только если у получателя включены уведомления Actions:
  - о запуске по расписанию — создателю workflow, а если cron в
    `.github/workflows/telegram-delivery-backup.yml` потом менял другой человек,
    то ему;
  - если расписание отключали и снова включили — тому, кто включил;
  - о ручном запуске (**Run workflow**) — тому, кто его запустил.

  По `git log` получателя не определить: изменения cron вливались через
  интерфейс GitHub, и в истории виден автор PR, а повторное включение в истории
  не отражается. Получателя писем о запусках по расписанию, по-видимому,
  показывает actor последнего такого запуска:

  ```bash
  gh api 'repos/zvenfit/zvenfit-frontend/actions/workflows/telegram-delivery-backup.yml/runs?event=schedule&per_page=1' \
    --jq '.workflow_runs[0].actor.login'
  ```

  01.12.2026 это владелец monitoring; совпадение actor и получателя выведено из
  писем о сбоях резерва Эстетики 19.11 и 20.11, документацией GitHub не
  подтверждено.

  Успешный запуск не подтверждает, что все заявки доставлены: он падает только
  по исходам своего прохода и при возрасте старейшей больше 900 с. Заявка на
  повторе после ошибки (`processed=0`, `queue_pending=1`, возраст меньше 900 с)
  и прежние `failed` дают успешный запуск (локальный стенд, 01.12.2026); их
  видно запросами п. 5, а окончательные сбои — ещё и по
  `telegram_delivery_failed_permanently` в логах.

  Причина — в `::error::` лога запуска:
  в этом проходе попытки закончились `pending` или `failed`, `oldest_pending_age_seconds`
  больше 900 с (`delivery_needs_attention`), либо ошибка OIDC/IAM, вызова функции
  или формата ответа (`oidc_*`, `iam_*`, `worker_unavailable`, `worker_http_*`,
  `worker_deferred`, `worker_invalid_*`, `worker_response_too_large`,
  `missing_configuration`, `invalid_resource_id`, `invalid_oidc_endpoint`,
  `backup_failed`). Сбой по `timeout-minutes` или runner кода `::error::` не даёт.
  При ошибке OIDC/IAM запустить workflow повторно и, если ошибка повторится,
  проверить федерацию и права сервисного аккаунта. При `delivery_needs_attention`
  проверить очередь запросом из п. 5 и логи доставки.
  При `worker_unavailable` исход вызова неизвестен. Резерв ждёт ответа функции до
  130 с, а lease заявки действует 120 с. Если Telegram уже принял сообщение, а
  функция прервалась до записи подтверждения, к моменту ручного повтора lease,
  скорее всего, истёк и заявку можно забрать снова: очередь останется
  согласованной, но при повторной отправке в чат придёт второе сообщение. Тот же
  риск у штатного повтора таймером
  ([контракт доставки](../knowledge-base/decisions/001-immediate-and-independent-delivery.md)).
  Исход так же неизвестен при `worker_http_5xx`, если функция упала или
  превысила таймаут после отправки в Telegram. Предложение, согласует владелец:
  выполнить запрос из п. 5. Если `earliest_lease_until` позже `checked_at`,
  заявку пока не заберёт ни таймер, ни резерв: дождаться окончания lease и
  повторить запрос. Если раньше, следующий проход заберёт её и может отправить
  второе сообщение: при работающем таймере (п. 4) и свежих записях п. 2 ручной
  запуск не нужен, при остановленном резерв запускается с этим риском. Если
  `sending = 0` (`earliest_lease_until` — `null`), прерванной отправки нет:
  ждущие заявки — по п. 5 и «Пропуск штатного вызова».
  Упавших запусков было четыре: 15.10, 02.11, 03.11 и 16.11.2026 (UTC).
- **Нет запусков по расписанию дольше суток (предлагаемый порог).** Считать по
  последнему запуску с `event=schedule`: ручной запуск появится в списке Actions
  как свежий успешный run и скроет пропуск cron.

  ```bash
  gh run list --repo zvenfit/zvenfit-frontend --workflow telegram-delivery-backup.yml \
    --branch main --event schedule --limit 1 --json createdAt,conclusion
  ```

  Доставку проверяет отдельно последний выполненный шаг резерва, включая ручные
  запуски (п. 6). При суточной проверке непрерывное отсутствие запусков по
  расписанию замечают через 24–48 часов после последнего: запуск в 17:01 при
  проверке в 17:00 на следующий день ещё укладывается в порог, и пропуск виден
  только через сутки после этого.

  Проверить, что workflow не отключён (`active` — включён); в публичном
  репозитории GitHub отключает расписание после 60 дней без активности:

  ```bash
  gh api repos/zvenfit/zvenfit-frontend/actions/workflows/telegram-delivery-backup.yml --jq .state
  ```

  Если отключён, включить и запустить вручную. После повторного включения письма о
  сбоях по расписанию будут приходить тому, кто включил: попросить его
  подтвердить, что уведомления Actions включены, или попросить владельца
  monitoring включить расписание самому. После следующего запуска по расписанию
  проверить его actor командой выше.

### Выполненные проверки

- **01.12.2026, запрос очереди (п. 5).** Проверен на локальной YDB 24.4 на
  таблице, созданной миграциями функции; заявки создавал код хранилища
  (`saveLead`), дальше их меняли worker и `scripts/retry-delivery-backup.cjs`
  (подменены Telegram, часы и HTTP-транспорт OIDC/IAM/функции): пустая очередь,
  пакет 5 из 7 и 15 заявок (очередь 10 → 5 → 0, возраст 60 → 120 → 0), повтор
  после ошибки, заявка на повторе и прежние `failed` при успешном запуске
  резерва, lease и повторная отправка после него, `failed` после 12 попыток и
  запрос `failed_7d`, параллельные проходы. На production-базе и в консоли Yandex Cloud запрос не
  выполнялся; таймер, Monium, письма GitHub и прерывание функции по таймауту так
  не проверить.
- **25.11.2026.** Вызов 17:49:41 МСК, версия v3.2.1, от штатного таймера:
  событие триггера в эту минуту есть, резерв не запускался (ближайшие запуски
  13:49 и 23:14 МСК). В ту же минуту чтение очереди в YDB, очередь пустая, вызов
  296 мс. Прямой heartbeat за 16:00–16:59 МСК с одним пропуском минуты. Мьюты
  heartbeat закончились 19.11; статус отправки уведомлений в Monium — Success.
- **30.11.2026.**
  - Логи (п. 2), окно ≈29.11 17:00 – 30.11 17:00 МСК: на гистограмме пустых
    столбцов нет (13–16 записей на столбец), по 11 последним записям интервал
    35–77 с. Последняя запись в момент проверки (16:59:22 МСК) — функция
    `resource_id="d4ea7c6tcac97hu62rab"`, версия `d4egdmvamt61nffm7jgi`,
    `queue_pending=0`, `oldest_pending_age_seconds=0`, `failed=0`.
  - Прямой heartbeat (п. 3) за сутки: одна серия с полным набором меток,
    `min = max = 1`; на графике с усреднением по 3 минуты `sum = 480`, то есть
    480 трёхминутных точек за сутки. Если в графике не включено заполнение
    пропусков (не проверялось), промежутков без точек длиннее 6 минут не было.
    Прямой heartbeat не отличает вызов таймера от вызова резерва.
  - Таймер (п. 4) за сутки: триггер Active, Read events 0,016–0,023/с без
    провалов до нуля; на графиках ошибок вызова функции и DLQ, а также Errors
    самой функции — «Нет данных».
  - Резерв (п. 6): последний запуск 30.11 06:47 МСК, success.
  - Мьют production-alerts клуба 27.11 15:06 – 30.11 00:00 МСК закончился,
    после него heartbeat-alert снова приходит в Telegram (групповой чат,
    Yandex Cloud Notify) с `No metrics found by selectors`. Email-канал не
    проверялся.

## Увеличение срока хранения для двухнедельных разборов

18 сентября 2026 владелец согласовал увеличение retention существующей группы
`default` (`e23fnr42117phjg4r2oe`) с 72 до 336 часов (14 суток).
Desired state в `monitoring.config.json` — 14 дней. Изменение действует на всю
log group, включая access-like поля traffic-функции и записи других её
источников. Уже истёкшие логи не восстановятся; полная двухнедельная история
накопится со временем.

Применение и проверка:

```bash
yc logging group get --id e23fnr42117phjg4r2oe --format json
yc logging group update --id e23fnr42117phjg4r2oe --retention-period=336h
yc logging group get --id e23fnr42117phjg4r2oe --format json
```

Ожидаемое значение после изменения — `retention_period=1209600s`.
При последующих изменениях синхронно обновлять `source.retentionDays`,
соответствующий config-тест и описания retention в `monitoring.md` и project
runbook; затем выполнять `npm run test:monitoring`. Не создавать новую log group и не переносить функции
в рамках этого изменения. Возврат к 72 часам сокращает доступную историю и
тоже требует осознанного решения.

Параметр CLI принимает часы, минуты или секунды, а не дни:
[документация Yandex Cloud](https://yandex.cloud/ru/docs/logging/operations/retention-period).
Стоимость зависит от объёма записи и хранения:
[тарификация Cloud Logging](https://yandex.cloud/ru/docs/logging/pricing).

## Правила изменения

- Любое изменение сначала вносится в `scripts/monitoring.config.json` и
  документацию, затем проверяется тестами и live-конфигурацией. Изменение самой
  борды дополнительно завершается повторным export в
  `scripts/monitoring.dashboard.json`.
- Любой новый infrastructure element отдельно согласовывается с владельцем.
- Deploy marker не добавляется без отдельного write-path: у deploy SA нет metric
  writer, а расширять использование runtime `MONIUM_API_KEY` на CI нельзя молча.
- Любое изменение KB проверяется на секреты и персональные данные до коммита.
- Project KB в `knowledge-base/` — version-controlled документация: она
  коммитится и публикуется только в настроенный Git remote этого проекта.
  Отдельная синхронизация в Wiki, DataCatalog или другие KB-системы запрещена.
