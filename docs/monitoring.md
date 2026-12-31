# Monitoring and alerts

Минимальный мониторинг production-функций. Lead/schedule logs не содержат
персональные данные; traffic log намеренно access-like и описан отдельно ниже.
Машиночитаемый semantic desired state: `scripts/monitoring.config.json`.
Полный восстанавливаемый JSON production-борды: `scripts/monitoring.dashboard.json`.

Согласованные правила эксплуатации, единая taxonomy, прямые ссылки Monium,
готовые log-селекторы и порядок разбора инцидента вынесены в
[`monitoring-operations.md`](monitoring-operations.md).

> [!IMPORTANT]
> Dashboard поддерживает штатный JSON export/import через **Настройки → JSON**.
> Этот JSON охватывает только саму борду: виджеты, запросы, заголовки и layout.
> Log metrics, notification channels и alert rules остаются console-managed, потому что
> dashboard JSON их не содержит. `scripts/monitoring.config.json` фиксирует их точный
> desired state. `scripts/test-monitoring-alerts.sh` пишет синтетические события
> application log metrics, но доставку сейчас не подтверждает (см. «Проверка доставки алертов»).
> Метрики platform runtime проверяются только по реальным техническим логам: намеренно ронять
> production-функции для теста нельзя.

## Текущая инфраструктура

| Ресурс                    | Значение                          |
| ------------------------- | --------------------------------- |
| Monium project            | `folder__b1ge1e4iopttj79hfdfm`    |
| Cloud Logging group       | `default`                         |
| Log cluster / service     | `default` / `default`             |
| Application / environment | `zvenfit-frontend` / `production` |
| Lead function             | `zvenfit-telegram-lead`           |
| Schedule function         | `zvenfit-fitbase-schedule`        |
| CDN resource              | `bc8rubabuwzpqqp7rifz`            |
| Traffic function          | `zvenfit-site-traffic`            |
| Cloud Logging retention   | 14 days                           |

Project dashboard: <https://monium.yandex.cloud/projects/folder__b1ge1e4iopttj79hfdfm/dashboards/zvenfit-production-monitoring>

Cloud Logging автоматически показывает свои записи в Monium. Открыть логи:

<https://monium.yandex.cloud/projects/folder__b1ge1e4iopttj79hfdfm/logs>

Базовый селектор:

```text
{project="folder__b1ge1e4iopttj79hfdfm", cluster="default", service="default", meta.application="zvenfit-frontend", meta.environment="production"}
```

Сейчас логи функций приходят в `service="__serverless-functions__"`, этот селектор
пуст; рабочие — в [готовых селекторах](monitoring-operations.md#готовые-селекторы-raw-logs).

## Техническая посещаемость сайта

Это инфраструктурная аналитика внутри Yandex Cloud, не замена Яндекс Метрике или
Top.Mail.Ru. Она отвечает на эксплуатационные вопросы: сколько запросов и
просмотров пришло на CDN, сколько из них похоже на людей, роботов, автотесты или
сканеры, и как ведут себя cache/status/latency.

На каждой HTML-странице build добавляет небольшой beacon. Он отправляет один
POST в stateless-функцию `zvenfit-site-traffic`, а функция пишет structured
event `site_page_view` в логи Monium. Monium считает page views прямо из этих
логов и делит их на четыре взаимоисключающих класса:

- `browser_like` — обычный browser-like User-Agent без признаков автоматизации;
- `known_bot` — известные поисковые, preview и social bots;
- `synthetic` — наши production smoke checks с User-Agent
  `ZvenFit-Synthetic-Monitor/1.0`;
- `unknown` — curl, нестандартные клиенты и User-Agent без достаточных признаков
  обычного браузера.

Классификация эвристическая: технически невозможно гарантированно распознать
хорошо замаскированного робота по User-Agent. Кроме того, beacon видит только
клиентов, исполнивших JavaScript. Поэтому `known_bot` — не полный объём роботов,
а разница между `edge.requests` и page views не равна числу ботов: в CDN requests
также входят assets и клиенты с заблокированным JavaScript.

| Metric | Что считается |
| --- | --- |
| `edge.requests` | Все CDN-запросы, включая HTML, assets и роботов |
| `zvenfit_site_page_views_5m` | Записанные в лог события `site_page_view`, включая smoke |
| `zvenfit_site_page_views_<класс>_5m` | Те же записанные события одного класса: `browser_like`, `known_bot`, `synthetic`, `unknown` |
| `zvenfit_site_page_views_by_class_5m` | Прежняя метрика, пуста, графики её не читают; удаляется отдельно, [#121](https://github.com/zvenfit/zvenfit-frontend/issues/121) |
| `edge.requests_status` | Встроенная разбивка CDN по HTTP status |
| `edge.requests_cache_status` | Встроенная разбивка CDN по cache status |
| `edge.bytes_sent` | Встроенная скорость отдачи CDN |
| `edge.request_time_seconds` | Встроенные перцентили latency CDN |

Селекторы для графиков:

```text
edge.requests{service="yccdn", resource="bc8rubabuwzpqqp7rifz"}
edge.requests_status{service="yccdn", resource="bc8rubabuwzpqqp7rifz"}
edge.requests_cache_status{service="yccdn", resource="bc8rubabuwzpqqp7rifz"}
edge.bytes_sent{service="yccdn", resource="bc8rubabuwzpqqp7rifz"}
edge.request_time_seconds{service="yccdn", resource="bc8rubabuwzpqqp7rifz"}
```

Access-like event сохраняет IP, полный User-Agent, полный URL с query,
referrer, `page_view_id` и признак `webdriver`. Это осознанный диагностический
лог: в логах Monium он хранится 31 день (14 дней — retention Cloud Logging).
Сырые поля нельзя добавлять в labels метрики: у счётчиков просмотров нет
группировки, класс задаёт селектор. `host` и нормализованный `page` остаются
полями лога: произвольные хосты и 404 пути сделали бы их небезопасными
высококардинальными labels.

Отдельного client state нет: функция не использует HMAC, Lockbox, YDB, Object
Storage, cookies или session timeout. `page_view_id` нужен только для поиска
повторной доставки в логах; sessions и unique visitors не считаются.

Настройка функции, log-based metric и графиков page views описана в
[`site-traffic-analytics.md`](site-traffic-analytics.md). Карточка freshness
не используется: пользовательский dashboard Monium не встраивает raw-log строки,
а последнее значение bucket не является временем события. Точный timestamp
последнего `site_page_view` смотри в логах Monium.

## События приложения

Lead и schedule функции пишут только технические идентификаторы и коды ошибок.
Имя, телефон, Telegram username, UTM и тело ответа Fitbase в их лог не попадают.
Traffic-функция отдельно пишет перечисленные выше access-like поля.

Все три функции используют Pino с адаптером под structured logging Yandex Cloud:
уровни записываются как `ERROR/WARN/INFO`, каждый вызов получает `request_id`.
Lead/schedule автоматически скрывают известные поля с PII, телами запросов и
секретами. Traffic logger сохраняет согласованные access-like поля, но по-прежнему
редактирует authorization headers. Уровень задаёт `LOG_LEVEL`, по умолчанию `info`.

Ошибки lead/schedule содержат только безопасные диагностические поля:
`error_type`, `error_code`, `retriable`, `upstream_status` и короткий
`stack_fingerprint`. Исходные `message`, stack trace, request/response body и
персональные данные в structured event не добавляются.

| Event                                  | Meaning                                                      | Severity   |
| -------------------------------------- | ------------------------------------------------------------ | ---------- |
| `lead_storage_error`                   | Новую заявку не удалось сохранить в YDB                      | Critical   |
| `lead_submission_blocked`              | Honeypot, размер или rate limit отклонил отправку            | Diagnostic |
| `lead_rate_limit_error`                | Rate limiter недоступен; заявка пропущена fail-open          | Warning    |
| `lead_persisted`                       | Новая валидная заявка сохранена                              | Diagnostic |
| `telegram_delivery_retry_error`        | Retry-задача не смогла обработать заявку                     | Critical   |
| `telegram_delivery_retry_scheduled`    | Telegram временно недоступен, будет retry                    | Log only   |
| `telegram_delivery_failed_permanently` | Исчерпаны попытки Telegram                                   | Critical   |
| `retry_worker_deferred`                | Временный отказ чтения очереди; следующий timer продолжит   | Series alert |
| `retry_worker_completed`               | Минутный retry pass и чтение состояния очереди завершены     | Diagnostic |
| `monium_metrics_export_completed`      | OTLP export завершён; содержит `duration_ms` и `outcome`      | Diagnostic |
| `monium_metrics_export_error`          | OTLP exporter не доставил gauges в отведённый таймаут        | Warning    |
| `monium_metrics_init_error`            | Не удалось инициализировать OTLP exporter                    | Critical   |
| `monium_metrics_misconfigured`         | Direct metrics включены без обязательной конфигурации        | Critical   |
| `ydb_operation_completed`              | Полная длительность и разбивка query/session-фаз              | Diagnostic |
| `ydb_retry`                            | YDB-клиент повторил операцию после временной ошибки          | Warning    |
| `site_page_view`                       | Beacon страницы принят и классифицирован                     | Diagnostic |
| `ydb_slow_operation`                   | `ExecuteQuery` превысил `YDB_SLOW_OPERATION_MS`              | Warning    |
| `ydb_slow_session_phase`               | Получение или создание YDB-сессии превысило порог            | Diagnostic |
| `ydb_operation_failed`                 | Операция YDB завершилась ошибкой                             | Critical   |
| `fitbase_schedule_error`               | Fitbase вернул ошибку или недоступен                         | Warning    |
| `fitbase_schedule_misconfigured`       | Для production Fitbase provider отсутствует token            | Critical   |
| `fitbase_schedule_log_write_failed`    | Ошибку расписания (500/502) не удалось записать основным логгером | Log only |
| `lead_intake_log_write_failed`         | Ошибку сохранения заявки (503) не удалось записать основным логгером | Log only |

`fitbase_schedule_log_write_failed` и `lead_intake_log_write_failed` пишутся не Pino, а
одной строкой в `stderr`: только `level`, `message` и `event`, без `request_id`,
`application`, `environment` и `service`. Селекторы по `meta.*` их не находят; искать в
`__serverless-functions__` по `resource_id` функции и `message`.

## Метрики по логам

В Monium открой **Поставка и хранение → Метрики по логам → Создать**. Для всех
метрик функция агрегации — `count`, группировка не нужна.

### 1. YDB/storage errors

- ID: `zvenfit_lead_storage_errors_v2_1m`
- Window: 1 minute, `count`, без группировки
- Selector:

```text
{project="folder__b1ge1e4iopttj79hfdfm", cluster="default", service="__serverless-functions__", source="user", message="lead_storage_error|telegram_delivery_retry_error", resource_id="d4ea7c6tcac97hu62rab"}
```

Записи функции лежат в `__serverless-functions__` без меток `meta.application`,
`meta.environment` и `meta.service`, поэтому сайт и окружение задают `project` и
облачный ID production-функции в `resource_id`. Так же устроены `zvenfit_telegram_delivery_failed_v2_1m` и
`zvenfit_retry_worker_deferred_v2_1m`. Условия всех трёх проверены на стенде
([#124](https://github.com/zvenfit/zvenfit-frontend/issues/124#issuecomment-8193426361)),
событие `telegram_delivery_retry_error` —
[31.12.2026](https://github.com/zvenfit/zvenfit-frontend/issues/124#issuecomment-8248362204).
Прежние `zvenfit_lead_storage_errors_1m`, `zvenfit_telegram_delivery_failed_1m` и
`zvenfit_retry_worker_deferred_1m` читают `service="default"`, где записей функции нет.
Они сохранены для отката. Первые два пока читает график панели "Заявки и Telegram:
ошибки": он останется пустым, даже если alert сработает.

### 2. Permanent Telegram failures

- ID: `zvenfit_telegram_delivery_failed_v2_1m`
- Window: 1 minute, `count`, без группировки
- Selector:

```text
{project="folder__b1ge1e4iopttj79hfdfm", cluster="default", service="__serverless-functions__", source="user", message="telegram_delivery_failed_permanently", resource_id="d4ea7c6tcac97hu62rab"}
```

### 3. Fitbase errors

- ID: `zvenfit_fitbase_errors_5m`
- Window: 5 minutes, `count`, без группировки
- Selector:

```text
{project="folder__b1ge1e4iopttj79hfdfm", cluster="default", service="__serverless-functions__", resource_id="d4e80noc1hjn2g8u0beq", source="user", message="fitbase_schedule_error|fitbase_schedule_misconfigured"}
```

Записи функции лежат в `__serverless-functions__` без меток `meta.application`,
`meta.environment` и `meta.service` (поля приложения — внутри
`meta.json_payload`), поэтому функцию задают `project` и облачный ID
production-функции расписания в `resource_id`. Тот же селектор с каталогом и
функцией стенда проверен 08.12.2026, по вызову на исход (500 — повторным
вызовом)
([502 и 200](https://github.com/zvenfit/zvenfit-frontend/issues/122#issuecomment-7515351075),
[500](https://github.com/zvenfit/zvenfit-frontend/issues/122#issuecomment-7516413220)):
502 и 500 дали по одной записи и одной точке `1`, 200 — ни записи, ни точки.
Запись первого вызова 500 в Monium не нашли, причина не установлена. Ошибку
без основной записи агрегат не считает: запасная строка
`fitbase_schedule_log_write_failed` в селектор не входит.

Проверка в production перед правкой live-агрегата, результаты — в
[#122](https://github.com/zvenfit/zvenfit-frontend/issues/122):

1. Тот же селектор без `source` и `message` за весь срок хранения находит записи
   production-функции (строки сборки версии или вызов при открытии `/raspisanie`):
   каталог и ID верны. Записей нет — не править, разобрать ID.
2. Полный селектор в raw logs за весь срок хранения. Нет записей — записать окно
   поиска и что срабатывание на production-записи не проверено; на этом проверка
   закрыта. Есть записи (естественная ошибка) — записать их время и версию функции:
   они подтверждают селектор.
3. Для ошибки после правки: одна точка агрегата не позже 3 минут после конца её
   пятиминутного окна, как на стенде. Точки нет — записать в #122 время записи и
   сверить карточку агрегата с Git.

После сохранения карточки сверить её целиком, а не только селектор: 11.12.2026 при
смене источника в селекторе остались `meta.environment="*"` и `meta.service="*"` (у
записей в `__serverless-functions__` таких меток нет, агрегат не считал бы ничего), а
сервис итоговой метрики сменился на `__serverless-functions__`. Итоговая метрика —
`service="logging_aggregates"`, `name="zvenfit_fitbase_errors_5m"`: её читает alert.
Запрос alert `zvenfit_fitbase_errors` в консоли фильтровал по `meta.application`,
`meta.environment` и `meta.service` (в Git их нет); без группировки таких рядов нет,
поэтому запрос alert правится вместе с карточкой — строкой `metricSelector` из
`monitoring.config.json` ([#122](https://github.com/zvenfit/zvenfit-frontend/issues/122)).

В результате в #122 — версия функции (время создания и коммит релиза), окно (МСК), число
естественных вызовов и число целевых ошибок, у каждого числа — источник. Вызовы и
ошибки считаются за одно окно и по одной версии: окно лежит внутри срока жизни версии
и доступно обоим источникам. Был релиз — окно до или после него, не через него. Поиск
по полному селектору за весь срок хранения (шаг 2) записать отдельной строкой со своим
окном: с числом вызовов он не сравнивается.

Вызовы — по исходным точкам `functions_started` в Monium (по `version_id`,
«Без прореживания», окно до 7 суток; форму селектора сверить в превью,
[#124](https://github.com/zvenfit/zvenfit-frontend/issues/124)). Не сумма точек:
значение за минуту M пишется дважды — в `:00` и `:30` минуты M+1
([#123](https://github.com/zvenfit/zvenfit-frontend/issues/123#issuecomment-7778492261)),
поэтому прореживание «Сумма» и простая сумма считают один запуск дважды, а при
прореживании по умолчанию точки усредняются и одиночный вызов теряется. Не по
START/END/REPORT: у части вызовов этих строк нет
([#123](https://github.com/zvenfit/zvenfit-frontend/issues/123)).

Подсчёт по каждой версии:

- считаются только полные минуты внутри окна, и за те же минуты сверяются смоук и
  ошибки. Пример: окно с 12:56:45 до 12:59:15 — минуты 12:57 и 12:58; вызовы в
  12:56:05 и 12:56:55 попадают в одну минуту 12:56, а в окно входит только второй,
  поэтому эта минута не считается. Неполные минуты на краях записать отдельно. Не
  осталось ни одной полной минуты — записать это ограничением проверки;
- выписать время и значение каждой точки за эти минуты до `:30` первой минуты после
  них включительно (в примере — до 12:59:30): точки в `:00` и `:30` этой минуты
  относятся к последней из этих минут, а пара в первой из них — к минуте перед ними
  (её не считать; в примере — пара в 12:57, она за 12:56);
- пара `:00` и `:30` одной минуты с равными значениями — подтверждённое повторение,
  значение минуты учитывается один раз;
- пара с разными значениями или одна точка без пары — записать наблюдаемые точки;
  число вызовов за эту минуту неизвестно: по этим наблюдениям нельзя установить ни
  какая точка верна, ни достоверные границы числа запусков;
- исходных точек за окно нет (только прореженные) — число вызовов неизвестно,
  записать это границей проверки.

Сумма ниже — это сумма значений по минутам после такого подсчёта. Если хотя бы у
одной минуты число вызовов неизвестно, число естественных вызовов за окно тоже
неизвестно: записать точки и причину.

Из суммы вычитаются только подтверждённые служебные вызовы; интервал со смоуком
целиком не отбрасывается — в нём может быть и запрос посетителя. Шаг «Environment
smoke test» запускает смоук до 6 раз
([`_deploy-environment.yml`](../.github/workflows/_deploy-environment.yml)); внутри
запуска запрос без ответа (обрыв соединения или 15 секунд) выполняется до 8 раз
([`smoke-production.cjs`](../scripts/smoke-production.cjs)), и такой запрос мог
запустить функцию. API расписания смоук вызывает после страниц, конфигов и lead API и
до API трафика; страницу `/raspisanie/` он загружает без выполнения скриптов. По логу
шага в Actions для каждого запуска:

- каждая строка `attempt N/8 for <адрес API расписания> got no response` и итоговая
  `request failed for <адрес API расписания>` — неизвестный вызов;
- строка `schedule API returned JSON successfully`, ошибка `schedule API must return …`
  (ответ с телом от обработчика) или любая строка про API трафика (`traffic API …` или
  его адрес: до него смоук доходит только после ответа расписания) — один
  подтверждённый вызов в этом запуске;
- ошибка страницы, скрипта, конфига (`… config`, `ZVENFIT_…`) или lead API —
  запроса к API расписания не было;
- `schedule API returned HTTP <код>` с любым кодом и ошибка без названия шага и
  адреса — неизвестный вызов: код (например 403 или 429) мог вернуть сам обработчик
  или платформа до его запуска.

Окно со своими открытиями `/raspisanie` не используется: успешный ответ API кэшируется на
300 с, а браузер повторяет запрос при сетевой ошибке, поэтому число запусков от них
неизвестно и нижняя граница естественных вызовов — только 0. Берётся другое окно.

Если ряд `functions_started` недоступен или за окно нет ни одной числовой точки,
запиши «число естественных вызовов неизвестно» и причину, даже если служебных
вызовов не было. Так же поступи, если у какой-либо минуты число вызовов неизвестно,
сумма меньше числа подтверждённых служебных вызовов или у подтверждённого вызова нет
точки
([пример в #122](https://github.com/zvenfit/zvenfit-frontend/issues/122#issuecomment-7384906415)).
Так же поступи, если хотя бы за одну из полных минут окна метрика показала меньше
запусков, чем в эту минуту было подтверждённых служебных вызовов: метрика потеряла
запуск, и какой именно — неизвестно. Пример: в 12:57 смоук дважды вызвал API
расписания, в 12:58 расписание открыл посетитель, а метрика показала по 1 запуску в
обе минуты — сумма за окно `2 − 2 = 0` скрыла бы вызов посетителя.

В остальных случаях рассчитай число естественных вызовов за окно.

- Если неизвестных вызовов нет, вычти из суммы подтверждённые служебные вызовы.
- Если есть неизвестные вызовы, укажи диапазон от «сумма − подтверждённые − неизвестные»,
  но не ниже 0, до «сумма − подтверждённые» и причину неопределённости. Можно выбрать другое окно.

«Естественных вызовов 0» — только при сумме, равной подтверждённым служебным, без
неизвестных, когда у каждого подтверждённого вызова есть пара точек с равными
значениями и ни в одной минуте значение не меньше её подтверждённых служебных вызовов.
Это ноль по метрике платформы: она уже теряла известные вызовы, поэтому отсутствие
вызовов посетителей им не доказано.

Ошибки — полный селектор из шага 2 и точки агрегата из шага 3 за те же полные минуты.
Вызовы были, источник проверен, ошибок нет — так и записать. Вызовов не было, их число
неизвестно или источник недоступен — записать это и границу проверки (обработка
ошибок в production не наблюдалась, приёмка — по стенду): иначе «записей нет» не
отличает здоровый период от периода без трафика.

Если production-функцию `zvenfit-fitbase-schedule` пересоздадут
(`deploy-fitbase-schedule.sh` создаёт отсутствующую функцию под тем же именем, у
новой другой облачный ID), сверить ID в консоли (Cloud Functions → функция →
Обзор) и обновить `resource_id` в селекторах `zvenfit_fitbase_errors_5m`,
`zvenfit_schedule_runtime_errors_1m`, `zvenfit_schedule_error_fields_1m` и
`zvenfit_schedule_client_cancellations_5m`:
консоль Monium, `monitoring.config.json`, этот документ, ручные селекторы в
[`monitoring-operations.md`](monitoring-operations.md#готовые-селекторы-raw-logs) и
ожидания в `scripts/__tests__/monitoring-config.test.cjs` (константа `SCHEDULE_FUNCTION_ID`,
три системных селектора и селектор Fitbase).
Иначе агрегаты читают старую функцию, а при `noData: OK` алерты остаются в `OK`
и пропускают ошибки новой. После обновления — шаг 1 выше с новым ID.
Production-деплой сверяет фактический ID функции с этими четырьмя селекторами и для
существующей, и для созданной функции (`scripts/verify-schedule-function-id.cjs`):
при расхождении — предупреждение `::warning::` в сводке запуска Actions, деплой
продолжается. Деплой останавливается до создания версии, если у любого из четырёх
селекторов не ровно одно условие на `resource_id` вида `resource_id="<ID>"` или
`resource_id=="<ID>"` (значение в кавычках, без `*`, `?`, `|`, не `-`; второе условие
с любым оператором, например `resource_id>0`, тоже
останавливает: условия объединяются по AND), если значение — не облачный ID функции
(20 строчных латинских букв и цифр, первая — буква; `""`, `=="*"`, `=="-"` останавливают),
если селектор не разбирается или если ID в селекторах разные. Два разных допустимых ID
(функцию пересоздали) — предупреждение, а не остановка. Сверка читает
только `monitoring.config.json`. Предупреждение — в аннотациях запуска Release (job
`deploy-schedule-function`); оно повторяется в каждом production-релизе, пока ID в
конфиге в main не совпадёт с фактическим. Консоль Monium после правки сверить
drift-check по live-снимку. У созданной деплоем функции нет `allUsers`: после
предупреждения такой запуск остановит проверка IAM.

### 4. YDB retries

- ID: `zvenfit_ydb_retries_5m`
- Window: 5 minutes
- Selector:

```text
{project="folder__b1ge1e4iopttj79hfdfm", cluster="default", service="default", meta.application="zvenfit-frontend", meta.environment="production", message=*"ydb_retry"}
```

### 5. Slow YDB operations

- ID: `zvenfit_ydb_slow_operations_5m`
- Window: 5 minutes
- Selector:

```text
{project="folder__b1ge1e4iopttj79hfdfm", cluster="default", service="default", meta.application="zvenfit-frontend", meta.environment="production", message=*"ydb_slow_operation"}
```

Событие создаётся только по длительности фактического `ExecuteQuery`. Получение
сессии из пула, создание новой сессии, retry/backoff и инициализация driver в
этот сигнал не входят.

### 5a. Slow YDB session phases

- ID: `zvenfit_ydb_slow_session_phases_5m`
- Window: 5 minutes
- Group by: `meta.phase`
- Paging alert: none
- Selector:

```text
{project="folder__b1ge1e4iopttj79hfdfm", cluster="default", service="default", meta.application="zvenfit-frontend", meta.environment="production", message=*"ydb_slow_session_phase"}
```

Диагностический график различает `session_acquire` и `session_create`. Он не
отправляет уведомления. Пользовательское влияние покрывают storage errors,
повторные отложенные проходы, heartbeat retry-worker и очередь доставки.

### 6. Rate-limited submissions

- ID: `zvenfit_lead_rate_limited_5m`
- Window: 5 minutes
- Selector:

```text
{project="folder__b1ge1e4iopttj79hfdfm", cluster="default", service="default", meta.application="zvenfit-frontend", meta.environment="production", message=*"lead_submission_blocked", meta.reason="rate_limit"}
```

Поле `meta.reason` обязательно: honeypot и слишком большое тело запроса не должны
увеличивать именно эту метрику.

Функция пишет в запись о превышении частоты ещё и `stream_name="rate_limit"`, у остальных
причин этого поля нет. Monium хранит его в `meta.stream_name`, по нему счётчик отберёт
записи после перехода на источник `__serverless-functions__`
([#124](https://github.com/zvenfit/zvenfit-frontend/issues/124)): там `reason` лежит внутри
`meta.json_payload`, и отдельной метки `meta.reason` нет.

### 7. Persisted leads

- ID: `zvenfit_leads_persisted_5m`
- Window: 5 minutes
- Selector:

```text
{project="folder__b1ge1e4iopttj79hfdfm", cluster="default", service="default", meta.application="zvenfit-frontend", meta.environment="production", message=*"lead_persisted"}
```

### 8. Rate limiter health errors

- ID: `zvenfit_rate_limit_errors_5m`
- Window: 5 minutes
- Selector:

```text
{project="folder__b1ge1e4iopttj79hfdfm", cluster="default", service="default", meta.application="zvenfit-frontend", meta.environment="production", message=*"lead_rate_limit_error"}
```

### 9. Retry-worker log heartbeat

- ID: `zvenfit_retry_worker_log_heartbeat_v2_1m`
- Window: 1 minute, `count`, без группировки
- Selector:

```text
{project="folder__b1ge1e4iopttj79hfdfm", cluster="default", service="__serverless-functions__", source="user", message="retry_worker_completed", resource_id="d4ea7c6tcac97hu62rab"}
```

Записи функции лежат в `__serverless-functions__` без меток `meta.*`
(поля приложения только внутри `meta.json_payload`), поэтому функцию и
окружение задают `project` и облачный ID функции в `resource_id`. Маршрут
проверен в [#119](https://github.com/zvenfit/zvenfit-frontend/issues/119).
Прежний `zvenfit_retry_worker_log_heartbeat_1m` (`service="default"`, `meta.*`)
пуст; он сохраняется до конца приёмки [#120](https://github.com/zvenfit/zvenfit-frontend/issues/120)
и удаляется отдельным изменением, если на него не останется ссылок.

Как читать сигнал:
- одиночные пустые минуты (разброс таймера) и значение `2` (два прохода в
  минуте) безвредны: alert берёт `max`, а `No data` наступает только при пустом
  окне;
- Alarm при свежем прямом heartbeat — вероятна потеря строк логов, а не
  остановка: для Alarm хватает 5 пустых по логам минут подряд (так было 04.12
  08:39–08:43 МСК, см. [#120](https://github.com/zvenfit/zvenfit-frontend/issues/120));
  при остановке пропадают оба сигнала;
- резервный workflow вызывает ту же функцию с `TimerMessage`, поэтому его
  запуск даёт точку и может временно перевести alert в `OK` при вставшем
  таймере; события таймера проверяй отдельно (Read events триггера).

Это основной paging-сигнал активности retry-worker. Он строится по
`retry_worker_completed` в логах функции и не зависит от direct OTLP exporter.
Direct gauge с тем же смыслом остаётся на графике для диагностики расхождений
между доставкой логов и Monium metrics ingestion.

### 9a. Monium metrics exporter failures

- ID: `zvenfit_monium_metrics_failures_5m`
- Window: 5 minutes
- Selector:

```text
{project="folder__b1ge1e4iopttj79hfdfm", cluster="default", service="default", meta.application="zvenfit-frontend", meta.environment="production", meta.service="zvenfit-lead-intake", meta.event="monium_metrics_export_error|monium_metrics_init_error|monium_metrics_misconfigured", resource_id="*"}
```

Метрика строится по Cloud Logging и не зависит от того же OTLP export path,
который она контролирует. Три ошибки за 30 минут дают `Warning`, шесть —
`Alarm`; одиночные сетевые таймауты остаются диагностическими точками на графике
и не создают цикл `Warning → OK`. Это непейджинговый технический alert: он
доставляется только по email, без повторных уведомлений. Alert использует
стандартную задержку log aggregates `3m`.

### 10. Schedule runtime errors

- ID: `zvenfit_schedule_runtime_errors_1m`
- Window: 1 minute, `count`, без группировки
- Selector:

```text
{project="folder__b1ge1e4iopttj79hfdfm", cluster="default", service="__serverless-functions__", resource_id="d4e80noc1hjn2g8u0beq", source="system", level="ERROR", message!=*"Code: 499"}
```

Считает системные строки `ERROR` production-функции расписания
(`source="system"`, их пишет платформа), кроме отмен клиентом с `Code: 499`
(раздел 11). `ERROR` приложения приходит с `source="user"` и сюда не попадает:
`fitbase_schedule_error` считает `zvenfit_fitbase_errors_5m`. Меток `meta.*` у
записей в `__serverless-functions__` нет: функцию задают `project` и облачный ID
production-функции в `resource_id`, группировки нет, alert читает агрегат по
`name`. В селекторах Monium `=` сравнивает всё значение (glob), `=*` ищет
подстроку без учёта регистра (только в `message` и `meta.*`), `!=*` — её
отсутствие. Строки другого уровня агрегат не считает. На стенде 14.12.2026
тайм-аут, нехватка памяти и исключение при загрузке модуля дали системные строки
`INFO`, системных `ERROR` не было ([отчёт в #123](https://github.com/zvenfit/zvenfit-frontend/issues/123#issuecomment-7703281112)); в документации Cloud Functions уровни
системных строк не описаны.

**Вторая ветка** ([#124](https://github.com/zvenfit/zvenfit-frontend/issues/124#issuecomment-7839345826)):

- ID: `zvenfit_schedule_error_fields_1m`
- Window: 1 minute, `count`, без группировки
- Selector:

```text
{project="folder__b1ge1e4iopttj79hfdfm", cluster="default", service="__serverless-functions__", resource_id="d4e80noc1hjn2g8u0beq", source="system", level!="ERROR", message=*"errorType|errorMessage"}
```

Считает системные строки production-функции расписания не уровня `ERROR` с полями
ошибки платформы `errorType` или `errorMessage`. На стенде 18.12.2026 копия счётчика
с этим условием на `message` (и с `message!=*"Code: 499"`) посчитала строки
тайм-аута, нехватки памяти и исключения в обработчике. В этих строках были оба поля, а
текста `errorType|errorMessage` целиком — нет, поэтому `|` в `=*` — не буквальный
символ. Считается ли строка с одним из полей, не проверено. Известные строки отмены
`Code: 499` (25.11 и 13.12.2026) — системные `ERROR`, условие `level!="ERROR"` их
исключает. На стенде 18.12.2026 тайм-аут дал только такую строку `INFO`,
нехватка памяти и исключение в обработчике — её и системную `ERROR`, слишком большой
ответ — только `ERROR`.

Alert `zvenfit_schedule_runtime_errors` читает оба агрегата двумя рядами без суммы
(`max` за 5 мин, задержка 3 мин) с упрощённым применением политик (`relaxedPolicy: true`).
При строгом применении пустой ряд одной ветки давал `OK` всему вычислению, и ошибка
другой ветки проходила без `Alarm`; на стенде 18.12.2026 при упрощённом каждая ветка
отдельно и обе по одному вызову дали по одной паре `Alarm` → `OK` без дублей. В консоли
вторая карточка и правка alert делаются после слияния:
[порядок и откат](monitoring-operations.md#две-ветки-alert-серверных-ошибок-расписания).

**Пробел в наблюдении.** Пустой агрегат и `OK` не доказывают, что ошибок не было:

- в проверенном окне 24.11.2026 16:31 – 10.12.2026 МСК системных `ERROR`
  функции, кроме одной отмены (раздел 11), нет; на стенде 14.12.2026 тайм-аут,
  нехватка памяти и сбой до обработчика системных `ERROR` не дали, первый агрегат их
  не считает (таблица ниже), строки `INFO` с полями ошибки считает вторая ветка;
- системные строки приходят не от всех вызовов: с 06.12.2026 START/END/REPORT
  есть у одного из четырёх известных вызовов (06.12 03:12 МСК), у смоука релизов
  08.12 14:10 и 16:19 и у вызова 09.12 20:28 МСК их нет
  ([#123](https://github.com/zvenfit/zvenfit-frontend/issues/123#issuecomment-7587571948)).
  По ответу поддержки Yandex Cloud 10.12.2026 (обращение VA466482) END/REPORT
  «должны доставляться в большинстве случаев»; нормы и гарантии в ответе нет,
  срок окончания «периода адаптации» не назван. Строки может не быть и при настоящей
  ошибке.

Дополнительный сигнал с неполным покрытием — общий alert
`zvenfit_function_runtime_errors` по managed `functions_errors`. Его ограничения: у
расписания за неделю до 10.12.2026 в `functions_errors` только нулевые точки; ошибку
расписания alert уже пропускал: 25.11.2026 ошибка пришлась на интервал 19:05–19:10 МСК
(после прореживания — одна 5-минутная точка), `Alarm` не было, подалерт
расписания появился в 19:14. Подалерта расписания 14.12.2026 в 18:10 МСК не было (были
`zvenfit-site-traffic` и `zvenfit-telegram-lead`): подалерт появляется после точек
функции, у редко вызываемой функции он есть несколько часов после вызова, и первая ошибка
после паузы может пройти без `Alarm`
([#124](https://github.com/zvenfit/zvenfit-frontend/issues/124#issuecomment-7735585860)).
Учитывает ли `functions_errors` тайм-аут, нехватку памяти, сбой до обработчика и `499`,
справочник метрик Cloud Functions не говорит. На стенде 14.12.2026 точки дала только
нехватка памяти: около 15:45 МСК `functions_errors` = 1 и `functions_started` = 1;
срабатывание alert по этой точке не проверялось: его запрос ограничен production-каталогом
и тремя production-функциями, функцию стенда он не видит. У тайм-аута и сбоя загрузки,
запуск которых подтверждён строками, точек нет
([отчёт](https://github.com/zvenfit/zvenfit-frontend/issues/123#issuecomment-7703281112)).
Запрос этого alert в Git дословно совпадает с консолью
([#124](https://github.com/zvenfit/zvenfit-frontend/issues/124)).

Подтверждённые сценарии — те, где пройдена вся цепочка «системная строка → точка
агрегата → запрос alert»:

| Сценарий | Системная строка | Точка агрегата | Запрос alert |
| --- | --- | --- | --- |
| Отмена клиентом (`Code: 499`, раздел 11) | есть: 25.11.2026 19:07 МСК; две попытки отмены на стенде 14.12.2026 (обрыв через 3 и 8 с): строк нет, запуск не подтверждён | нет примера: тогда агрегат читал `service="default"` | нет примера |
| Тайм-аут | стенд 14.12.2026: `INFO` `execution timeout exceeded`, не `ERROR`; 18.12.2026 — так же | ветка 1 — нет; ветка 2 — стенд 18.12.2026: точка копии счётчика | стенд 18.12.2026: `Alarm` → `OK` при упрощённом применении, при строгом — нет ([#124](https://github.com/zvenfit/zvenfit-frontend/issues/124#issuecomment-7839345826)) |
| Нехватка памяти (процесс остановлен, `signal 9`) | стенд 14.12.2026: `INFO` `user code crashed`, не `ERROR`; 18.12.2026 — `INFO` и системная `ERROR` | стенд 18.12.2026: точки обеих веток | стенд 18.12.2026: `Alarm` → `OK` ([#124](https://github.com/zvenfit/zvenfit-frontend/issues/124#issuecomment-7839345826)) |
| Исключение при загрузке модуля (сбой до обработчика) | стенд 14.12.2026: `INFO` с ошибкой импорта, не `ERROR`; дополнительно `ERROR` с `source="user"` | ветка 1 — нет: строка `INFO` селектором не считается; ветка 2 — 18.12.2026 не проверялась | пусто |
| Другая системная `ERROR` | стенд 18.12.2026: слишком большой ответ — системная `ERROR` `Code: 502` без полей ошибки (в первой попытке строк не было) | ветка 1 — точка | стенд 18.12.2026: `Alarm` → `OK` при упрощённом применении, при строгом — нет ([#124](https://github.com/zvenfit/zvenfit-frontend/issues/124#issuecomment-7839345826)) |
| `ERROR` приложения (`source="user"`): ни в один из счётчиков | отрицательный контроль на стенде 14.12.2026 16:00 МСК: вызов `stand-schedule` (HTTP 502) дал `ERROR` с `source="user"` и `fitbase_schedule_error`; селекторы системных `ERROR` и отмен — 0 строк; ранее проверено тестом на синтетических строках | у этих двух счётчиков нет точек, ветку 2 тогда не проверяли; временная метрика Fitbase стенда (#122) — 1 в 16:00 | пусто (превью — «Нет данных») |

Тайм-аут, нехватку памяти, исключение при загрузке модуля и отмену проверяют
на стенде по [инструкции «Сбои среды выполнения»](monitoring-operations.md#сбои-среды-выполнения).
Для отмены подходит и естественный пример после правки консоли. На стенде
точки проверяют у временных метрик обеих веток и отмен с каталогом и ID функции
стенда. Для ошибок проверяют сигнал у временной копии alert с двумя рядами, для
отмен — превью запроса алерта отмен с подстановкой метрики стенда. Таблица
обновляется по каждому примеру: дата, источник строки, время точки и запрос alert. Пока строки
теряются, агрегат — нижняя оценка. Общий alert `zvenfit_function_runtime_errors` —
дополнительный сигнал с неполным покрытием (ограничения выше), а не полный
контроль ошибок выполнения расписания. Пометка о пробеле для дежурного — в карточке
«Как читать дашборд» рабочей панели, правка и проверка — в
[#124](https://github.com/zvenfit/zvenfit-frontend/issues/124)
([решение в #123](https://github.com/zvenfit/zvenfit-frontend/issues/123#issuecomment-7595278081)).

### 11. Schedule client cancellations

- ID: `zvenfit_schedule_client_cancellations_5m`
- Window: 5 minutes, `count`, без группировки
- Selector:

```text
{project="folder__b1ge1e4iopttj79hfdfm", cluster="default", service="__serverless-functions__", resource_id="d4e80noc1hjn2g8u0beq", source="system", level="ERROR", message=*"Code: 499"}
```

Считает системные строки отмены: Cloud Functions пишет
`ERROR RequestID: … Code: 499 Message: Request cancelled`, когда вызывающий
клиент закрыл соединение. Для read-only `GET` расписания это не исключение
handler и не может привести к потере заявки. Эта диагностическая метрика
сохраняет видимость отмен запросов расписания отдельно от ошибок выполнения
(раздел 10). Одиночная отмена даёт `Warning`; `Alarm`
требует не меньше десяти отмен за десять минут. У lead-функции `499` не
исключается: отменённый POST остаётся критическим runtime signal, пока нельзя
доказать, что заявка была сохранена до разрыва соединения.

Источник проверен на отмене 25.11.2026 19:07 МСК
([#123](https://github.com/zvenfit/zvenfit-frontend/issues/123#issuecomment-7218760494)).
В окне 25.11 19:00–19:15 МСК этот селектор нашёл её строку, селектор раздела 10 —
ни одной строки, а тот же селектор с `message="Code: 499"` — ни одной: `=`
сравнивает всё значение
([проверка 10.12](https://github.com/zvenfit/zvenfit-frontend/issues/123#issuecomment-7587571948)).
Счёт может быть занижен: системные строки приходят не от всех вызовов
(раздел 10). Для приёмки нужен свежий пример от системной строки до точки
агрегата и запроса alert. На стенде 14.12.2026 были две попытки отмены (обрыв
клиентом через 3 и 8 с): ни строк, ни точек `functions_started`, подтверждено
только истечение таймера клиента; запуск функции и `499` не подтверждены
([отчёт в #123](https://github.com/zvenfit/zvenfit-frontend/issues/123#issuecomment-7703281112)).
[Документация Cloud Functions](https://yandex.cloud/ru/docs/functions/concepts/function)
описывает завершение обработки вызова при разрыве соединения клиентом; что
платформа при этом обязательно пишет строку `499`, из этого не следует. Пример
даст естественная отмена после правки консоли или повтор на стенде с
подтверждённым запуском ([инструкция «Сбои среды выполнения»](monitoring-operations.md#сбои-среды-выполнения), п. 5–6).

**Правка live-карточек 10 и 11.** В консоли 10.12.2026 у обеих карточек
`service="default"` и `message="Code: 499"` (сравнение всего значения, у ошибок
выполнения — тот же фильтр, что у отмен) и группировка `resource_id`; за двое
суток до проверки обе пусты. Порядок правки (время — МСК, результаты — в
[#123](https://github.com/zvenfit/zvenfit-frontend/issues/123)):

1. До правки сохранить для отката обе карточки целиком (селектор строкой из
   режима кода, группировку, окно, функцию и селектор итоговой метрики) и запросы alerts
   `zvenfit_schedule_runtime_errors` и `zvenfit_schedule_cancellations` вместе с
   декомпозицией. Если запрос alert отличается от `metricSelector` в Git, фильтрует
   по меткам кроме `project`, `cluster`, `service` и `name` (например `resource_id`
   или `meta.*`) или alert разложен по метке — не править, написать в #123: ряд
   без группировки таких меток не несёт, и при `noData: OK` alert останется `OK`.
   Исключение — alert `zvenfit_schedule_runtime_errors` после слияния
   [#162](https://github.com/zvenfit/zvenfit-frontend/pull/162), пока вторая ветка не
   включена в консоли: запрос отличается от Git только тем, что в нём один
   `name="zvenfit_schedule_runtime_errors_1m"`, и «Строгое». Это столбец «До изменений»
   [инструкции «Две ветки»](monitoring-operations.md#две-ветки-alert-серверных-ошибок-расписания),
   а не расхождение. Фильтр по другим меткам или разложение — по-прежнему не править.
2. В превью сравнить старый и новый селектор каждой карточки в одном окне:
   25.11 19:00–19:15, пока оно в хранении (новый селектор отмен находит строку
   19:07, новый селектор ошибок и старые — ничего), и последние 7 суток (число
   строк по каждому). Строки нового селектора ошибок разобрать до правки. Новый
   селектор без `level` и `message` за весь срок хранения находит START/END/REPORT
   production-функции: каталог, ID и `source` верны. Результат не совпал с
   ожидаемым — не править, записать в #123. Окна 25.11 уже нет в хранении —
   записать это: проверки `message` в превью нет, её заменяет п. 5.
3. Заменить селектор строкой из Git и убрать группировку. Сохранить ID, окно и `count`.
   При смене источника проверить, что сервис итоговой метрики остался
   `logging_aggregates`: [при настройке Fitbase](#3-fitbase-errors) консоль
   подставила туда сервис источника. Если карточка не даёт сменить источник или группировку без
   пересоздания — не пересоздавать (на ID ссылаются alerts), написать в #123.
4. Перезагрузить карточку: селектор из режима кода посимвольно совпадает со
   строкой в `monitoring.config.json`, группировки нет, окно и функция — как в
   Git. Для каждой карточки сверить `project`, `cluster`, `service` и `name` итоговой
   метрики с `metricSelector` соответствующего алерта в Git. У карточки
   `zvenfit_schedule_runtime_errors_1m` — ровно `name="zvenfit_schedule_runtime_errors_1m"`,
   в том числе после #162, когда в `metricSelector` два `name`. При расхождении
   откатить эту карточку по инструкции ниже и записать отличие в #123.
   Проверить, что запросы алертов не изменились и выполняются. Записать время сохранения.
   Консоль сохранила те же условия в другом порядке или с другими пробелами — не
   откат: записать строку из консоли в #123 и перенести её в Git отдельным PR
   (drift-check сравнивает селектор посимвольно).
   В следующий полный снимок для drift-check селектор и группировка идут из этой
   карточки ([Read-only drift check](#read-only-drift-check)).
5. Системная строка после правки (отмена или ошибка): точка агрегата не позже
   3 мин после конца её окна (1 мин у ошибок, 5 мин у отмен); записать время
   строки и точки. Статуса плитки мало (она может оставаться в Warning от прошлого
   события): выполнить в превью запрос из `metricSelector` alert за то же окно и
   записать его значение и интервал — они совпадают с точкой агрегата. Точки нет — сверить карточку с Git (п. 4) и
   проверить ещё раз через 30 мин (агрегат пересчитывает поздние логи за 30 мин);
   точки нет и тогда — записать в #123 время строки: сигнал не подтверждён. Строк
   нет — записать окно от сохранения до
   проверки, полные минуты внутри него и число естественных вызовов за эти минуты:
   число запусков по
   `functions_started` по `version_id` (исходные точки, «Без прореживания»; пару
   точек в `:00` и `:30` одной минуты с одним значением считать один раз; не по
   START/END/REPORT) минус только подтверждённые служебные вызовы — порядок подсчёта
   как в приёмке #122 ([раздел 3](#3-fitbase-errors)); при неизвестных — диапазон или граница наблюдения,
   а не ноль (в ряду вызовов `started_per_second` бывали пропуски,
   [#120](https://github.com/zvenfit/zvenfit-frontend/issues/120#issuecomment-7517529549))
   и что срабатывание в production не наблюдалось: при
   `noData: OK` пустой агрегат и `OK` такие же и при неверном селекторе.

При расхождении карточки с Git или ошибке запроса алерта восстановить карточку
из п. 1. После перезагрузки повторить проверку п. 4, сверяя все поля, включая
селектор итоговой метрики, с сохранённой формой до правки. Пока карточка откачена, drift-check
показывает её `selector` и `grouping` — записать это в #123. `Alarm` после
правки — разбор строк по
новому селектору за окно alert, а не откат: системная ошибка — инцидент; строка,
которой в счётчике быть не должно, — откат этой карточки и запись в #123.

Каждая операция также пишет `ydb_operation_completed` с полями `operation`,
`duration_ms`, `retry_attempts` и агрегатами `query_execute_*`,
`session_acquire_*`, `session_create_*`. Значения заявки, параметры и текст SQL
в эти события не попадают.

### 12. Site page views

- Window: 5 minutes, `count`, без группировки
- Paging alert: none

`zvenfit_site_page_views_5m` — все записи `site_page_view`:

```text
{project="folder__b1ge1e4iopttj79hfdfm", cluster="default", service="__serverless-functions__", source="user", message="site_page_view", resource_id="d4e78qoqhjlgnpo9l5d8"}
```

`zvenfit_site_page_views_browser_like_5m`:

```text
{project="folder__b1ge1e4iopttj79hfdfm", cluster="default", service="__serverless-functions__", source="user", message="site_page_view", resource_id="d4e78qoqhjlgnpo9l5d8", meta.stream_name="browser_like"}
```

`zvenfit_site_page_views_known_bot_5m`:

```text
{project="folder__b1ge1e4iopttj79hfdfm", cluster="default", service="__serverless-functions__", source="user", message="site_page_view", resource_id="d4e78qoqhjlgnpo9l5d8", meta.stream_name="known_bot"}
```

`zvenfit_site_page_views_synthetic_5m`:

```text
{project="folder__b1ge1e4iopttj79hfdfm", cluster="default", service="__serverless-functions__", source="user", message="site_page_view", resource_id="d4e78qoqhjlgnpo9l5d8", meta.stream_name="synthetic"}
```

`zvenfit_site_page_views_unknown_5m`:

```text
{project="folder__b1ge1e4iopttj79hfdfm", cluster="default", service="__serverless-functions__", source="user", message="site_page_view", resource_id="d4e78qoqhjlgnpo9l5d8", meta.stream_name="unknown"}
```

Функция пишет класс в поле `stream_name`, Monium хранит его в `meta.stream_name`.
Сравнение точное. На staging-функции `site-traffic` 23.12.2026 оно проверено в поиске и
в счётчиках четырёх классов.
Настройка и сверка — в [`site-traffic-analytics.md`](site-traffic-analytics.md#счётчики-в-monium).

Если функцию `zvenfit-site-traffic` пересоздадут, её ID изменится и счётчики молча опустеют:
обнови `resource_id` в консоли, `scripts/monitoring.config.json`, тесте `monitoring-config.test.cjs`,
здесь и в [`monitoring-operations.md`](monitoring-operations.md).

Агрегаты `zvenfit_lead_storage_errors_v2_1m`, `zvenfit_telegram_delivery_failed_v2_1m`,
`zvenfit_retry_worker_deferred_v2_1m`,
`zvenfit_retry_worker_log_heartbeat_v2_1m`, `zvenfit_fitbase_errors_5m`,
`zvenfit_schedule_runtime_errors_1m`, `zvenfit_schedule_error_fields_1m`,
`zvenfit_schedule_client_cancellations_5m`
и пять счётчиков [просмотров](#12-site-page-views)
читают логи из `service="__serverless-functions__"`. Для остальных агрегатов
источник — `service="default"`. Все агрегаты записывают результат в
`service="logging_aggregates"`. Текущий шард использует метку `name` для ID,
поэтому итоговый селектор имеет формат:

```text
{project="folder__b1ge1e4iopttj79hfdfm", cluster="default", service="logging_aggregates", name="<ID метрики>"}
```

Это проверено по карточкам созданных метрик. Перед созданием алерта всё равно
сверяй итоговый селектор конкретной метрики: он является источником истины.

## Alerts

Один раз создай два канала, потому что один канал Monium поддерживает только
один метод доставки:

- **ZvenFit · production · Telegram** (`zvenfit_telegram_alerts`) — primary: Telegram
  через `@YandexCloudNotify_bot` в отдельную админскую группу, со скриншотом;
- **ZvenFit · production · Email** (`zvenfit_email_alerts`) — backup: email;
- для обоих каналов включи статусы `Alarm`, `Warning`, `OK` и повтор каждые
  30 минут, пока алерт остаётся активным.

Исключения — `zvenfit_monium_metrics_failures`, `zvenfit_ydb_retries` и
`zvenfit_slow_ydb_operations`: только email для статусов `Alarm`, `Warning`, `OK`,
повтор отключён значением `0s` и отображается как «Никогда». Уровень карточки
остаётся `Info`: отдельного уровня `Warning` в этом поле Monium нет. Эти сигналы
диагностические (поломка direct telemetry, повторы и медленные операции YDB): они
остаются видимыми, но не будят как отказ пользовательского или бизнес-процесса.

Отдельный бот Yandex Cloud важен: он сможет сообщить о проблеме, даже если бот
заявок потерял токен, доступ к чату или был заблокирован.

Создай восемнадцать алертов. Runtime errors и throttling сделаны multialert-ами,
разложенными по `resource_id`; остальные — обычные алерты. Все дискретные
application events, включая критические ошибки сохранения и окончательные сбои
Telegram, считаются через долговечные log aggregates. Direct OTLP оставлен
только для gauges текущего состояния retry worker и очереди. Fitbase использует агрегат
application logs, runtime и retry trigger — автоматические метрики Cloud
Functions, storage alert — две автоматические метрики YDB:

| Alert ID                              | Metric / signal                              | Function | Warning |   Alarm | Window | Delay | No data |
| ------------------------------------- | -------------------------------------------- | -------- | ------: | ------: | -----: | ----: | ------- |
| `zvenfit_lead_storage_errors`         | log aggregate `zvenfit_lead_storage_errors_v2_1m` | `max`  |   `> 0` | `> 0.5` |     5m |    3m | OK      |
| `zvenfit_permanent_telegram_failures` | log aggregate `zvenfit_telegram_delivery_failed_v2_1m` | `max` | `> 0` | `> 0.5` | 5m | 3m | OK |
| `zvenfit_fitbase_errors`              | log aggregate `zvenfit_fitbase_errors_5m`    | `max`    |   `> 0` | `> 0.5` |    10m |    3m | OK      |
| `zvenfit_function_runtime_errors`     | `functions_errors` for three production functions; relaxed policy | `max` | `> 0` | `> 0.5` | 5m | 30s | OK |
| `zvenfit_function_throttles`          | `functions_throttles` for three production functions | `sum` | `> 0` | `> 0.5` | 5m | 30s | OK |
| `zvenfit_schedule_runtime_errors`     | log aggregates `zvenfit_schedule_runtime_errors_1m` and `zvenfit_schedule_error_fields_1m`, two series; relaxed policy | `max` | `> 0` | `> 0.5` | 5m | 3m | OK |
| `zvenfit_schedule_cancellations`      | log aggregate `zvenfit_schedule_client_cancellations_5m` | `sum` | `> 0` | `> 9.5` |    10m |    3m | OK      |
| `zvenfit_ydb_retries`                 | log aggregate `zvenfit_ydb_retries_5m`; email only, no repeat | `sum`    | `> 4.5` | `> 5.5` |    10m |    3m | OK      |
| `zvenfit_slow_ydb_operations`         | log aggregate `zvenfit_ydb_slow_operations_5m`; email only, no repeat | `sum`  | `> 1.5` | `> 2.5` |    10m |    3m | OK      |
| `zvenfit_rate-limited_leads`          | log aggregate `zvenfit_lead_rate_limited_5m` | `sum`    |   `> 0` |   `> 5` |    10m |    3m | OK      |
| `zvenfit_persisted_leads_volume`      | log aggregate `zvenfit_leads_persisted_5m`   | `sum`    |  `> 10` |  `> 20` |    10m |    3m | OK      |
| `zvenfit_retry_worker_deferred`       | log aggregate `zvenfit_retry_worker_deferred_v2_1m` | `sum` | `> 2` | `> 2.5` | 10m | 3m | OK |
| `zvenfit_retry_worker_heartbeat`      | log aggregate `zvenfit_retry_worker_log_heartbeat_v2_1m` | `max` | `< 0.9` | `< 0.5` | 5m | 3m | Alarm |
| `zvenfit_telegram_delivery_backlog`   | direct oldest pending age, seconds           | `last`   | `> 600` | `> 1800` |    5m |   30s | OK      |
| `zvenfit_rate_limit_health_errors`    | log aggregate `zvenfit_rate_limit_errors_5m` | `sum`    |   `> 0` |   `> 2` |    10m |    3m | OK      |
| `zvenfit_monium_metrics_failures`     | log aggregate `zvenfit_monium_metrics_failures_5m`; email only, no repeat | `sum` | `> 2` | `> 5` | 30m | 3m | OK |
| `zvenfit_retry_trigger_errors`        | trigger access and invocation errors         | `max`    |   `> 0` | `> 0.5` |     5m |   30s | OK      |
| `zvenfit_ydb_storage_usage`           | query `C`, storage used percent              | `last`   | `>= 70` | `>= 85` |    15m |   30s | Warning |

Monium требует `Alarm > Warning`. Для целочисленных счётчиков промежуточное
значение `0.5` техническое. Для error counters первая точка со значением `1`
по порогу даёт `Alarm` при вычислении, если точка попала в окно (у `functions_errors`
10.12.2026 — нет, см. наблюдение ниже);
для slow YDB пороги намеренно разведены:
единичное превышение остаётся диагностикой;
`Warning` требует минимум два превышения за 10 минут, а
`Alarm` требует минимум три превышения за 10 минут. Для
клиентских отмен первая точка даёт только `Warning`, а `Alarm` требует десять
отмен за 10 минут. Heartbeat log aggregate в норме имеет точки со значением не
ниже `1`; его основная проверка — политика `No data = Alarm`. Direct gauges и
platform metrics используют задержку вычисления `30s`, а все log aggregates —
`3m`, чтобы дождаться поставки логов.

Прямые event counters удалены из приложения. Одноразовый MeterProvider в
serverless-инвокации мог нормализовать `DELTA` counter до rate за короткий
интервал жизни provider: единичная точка может стать значением больше `1`.
Теперь все event alerts читают log aggregates с настоящей агрегацией `count`,
а OTLP exporter публикует только cumulative gauges состояния.

Это подтверждено инцидентом 2026-08-14: одна `ydb_slow_operation`, экспортированная
за 155 мс, дала direct metric `6.4516129` (`1 / 0.155`) и ложный `Alarm` вместо
`Warning`. Log aggregate сохраняет для неё значение `1`. Latency операции
измеряется после готовности YDB-клиента, чтобы холодное создание driver не
выглядело как медленный SQL-запрос. После эпизодов 2026-08-16/17 измерение также
разделено на `session_acquire`, `session_create` и `query_execute`: paging-событие
`ydb_slow_operation` относится только к последней фазе, а медленные сессионные
фазы пишутся как непейджинговый `ydb_slow_session_phase`.

Точный селектор агрегата ошибок сохранения:

```text
{project="folder__b1ge1e4iopttj79hfdfm", cluster="default", service="logging_aggregates", name="zvenfit_lead_storage_errors_v2_1m"}
```

Lead-функция отправляет напрямую в Monium только gauges текущего состояния с
`service="zvenfit-frontend"`. Критические event alerts используют log aggregates;
максимальная штатная задержка поставки учтена evaluation delay `3m`.
Весь цикл OTLP — сбор, отправка, `forceFlush()` и `shutdown()` — использует
единый бюджет `MONIUM_METRICS_TIMEOUT_MS` (по умолчанию и максимум `5s`).
По истечении бюджета функция возвращает результат основной работы, транспорт
закрывает собственные HTTP/HTTPS-соединения и блокирует поздние подключения.
SDK получает только остаток бюджета после сбора. Воспроизведение и проверки
описаны в [диагностике таймаутов](monitoring-operations.md#зависание-после-завершения-retry-worker-диагностика-28-сентября-2026).
Успех пишет `monium_metrics_export_completed` с `outcome=success` и
`duration_ms`; сбой пишет warning `monium_metrics_export_error` с
`outcome=failure`, `duration_ms`, безопасными `error_type`, `error_code` и
фазой `phase` (`collect`, `export`, `force_flush`, `shutdown`).
Health-сигналы:

- `zvenfit_retry_worker_heartbeat` — успешное завершение минутного retry pass;
- `zvenfit_telegram_pending_leads` — текущий размер очереди для dashboard;
- `zvenfit_telegram_oldest_pending_age_seconds` — возраст старейшей ожидающей заявки;
- `zvenfit_rate_limit_errors_5m` — недоступность fail-open rate limiter.

Heartbeat записывается только после retry pass и read-only проверки очереди.
Если timer не вызвал функцию или YDB недоступна, событие
`retry_worker_completed` исчезнет и log-derived heartbeat alert перейдёт в
`Alarm`. Отказ OTLP export сам по себе этот критичный сигнал больше не ломает.
Для direct gauges используется GitHub Secret `MONIUM_API_KEY`: API key runtime
SA с ролью `monium.metrics.writer` и scope `yc.monium.metrics.write`.

После того же прохода direct gauge `zvenfit_retry_worker_heartbeat` остаётся
диагностическим вторым сигналом. Расхождение между ним и основным log-derived
heartbeat помогает отличить отказ direct OTLP от проблем Cloud Logging или
самого retry-worker.

Read-only операции `list_telegram_candidates` и `get_telegram_queue_health`
восстанавливаются в общем бюджете через persistence adapter; политика и
границы описаны в [backend architecture](backend-architecture.md#восстановление-чтений-ydb).
После исчерпания бюджета adapter переводит только явно известный временный
код или собственный deadline в `QueueReadUnavailableError`. Неизвестный
`ClientError`, ошибка конфигурации и постоянные коды остаются runtime failures.
Классификация для переноса прохода строже классификации для дополнительной
попытки чтения: одного имени или текста ошибки недостаточно.

Timer пишет `retry_worker_deferred`, возвращает `{deferred: true, stage}` и
полагается на следующий минутный запуск. Заявки уже в долговечной очереди;
состояние и счётчик попыток доставки от чтения не меняются. Успешного heartbeat
или нулевых gauges при этом нет. Если чтение health не удалось после отправки,
успешная доставка остаётся сохранённой и повторно не отправляется.
HTTP-приём не обрабатывает этот результат: ошибка сохранения всегда даёт 503
и `lead_storage_error`; ошибки записи при доставке дают
`telegram_delivery_retry_error`. Оба события включены в критическую storage metric.

### Повторные отложенные проходы

Log metric `zvenfit_retry_worker_deferred_v2_1m`: `count`, окно `1m`, без группировки:

```text
{project="folder__b1ge1e4iopttj79hfdfm", cluster="default", service="__serverless-functions__", source="user", message="retry_worker_deferred", resource_id="d4ea7c6tcac97hu62rab"}
```

Alert `zvenfit_retry_worker_deferred`: `sum > 2.5` за `10m`, задержка `3m`,
`No data = OK`. Три отложенных прохода вызывают Telegram/email; один или два
остаются диагностикой. Полная остановка дополнительно покрывается независимым
heartbeat (`5m`, задержка `3m`, `No data = Alarm`), даже если логи ошибок не пришли.
Общий runtime alert остаётся без ослабления для неизвестных ошибок.

Успешные `ydb_retry` и `ydb_slow_operation` остаются на dashboard и в email
без повторных уведомлений; их алерты имеют уровень `INFO` и не пишут в Telegram.
Это не меняет срочность несохранённой заявки, окончательного отказа доставки,
backlog, отсутствия heartbeat и повторных отложенных проходов.

`ydb_retry` содержит безопасные `error_type`/`error_code` последней ошибки,
приведшей к повтору, `retry_source=sdk|read_fallback`, общую `duration_ms` и
агрегаты длительности фаз. `phase` и `failed_phase_duration_ms` описывают
исходную неудачную фазу. `phase_source=error_trace` — фаза непосредственно
из trace ошибки. Если отмена SDK опередила завершение trace, сохраняется снимок
активной фазы на момент отмены с `phase_source=active_trace`; её длительность
измерена до снимка, а не до окончательного завершения RPC. Без подходящего trace
остаётся `phase=unknown`, без выдуманной длительности. Те же поля фаз доступны
в `ydb_operation_failed`. DOMException cancellation-коды нормализуются в
`TimeoutError`/`AbortError`, а не неинформативные числа 23/20.
Активные фазы привязаны к попытке SDK: вложенный повтор обновления credentials
не удаляет внешнюю фазу query/session, а завершённая попытка не влияет на следующую.
`ydb_read_budget_exhausted` имеет `retriable=true` для следующего запуска worker;
внутри текущего исчерпанного бюджета новые попытки не начинаются.
Для SDK причина берётся из error trace попытки,
поскольку событие завершения попытки содержит только результат и счётчик.

`ydb_operation_failed` дополнительно содержит объект `sdk_error`
([#140](https://github.com/zvenfit/zvenfit-frontend/issues/140)) — последнюю ошибку,
о которой SDK сообщил за операцию: `error_type`, `error_code`, числовой `status_code`
(gRPC, например `14`, или YDB, например `400050`), `phase`, `phase_source`,
`failed_phase_duration_ms` и `retry_source=sdk` (здесь — источник ошибки, даже если
повторяло её наше чтение). Итог операции остаётся в полях верхнего уровня. `sdk_error` не
обязательно причина отказа: если наверху `phase_source=active_trace`, время вышло во время
этой фазы (сколько она длилась, видно по верхнему `failed_phase_duration_ms`), а ошибка SDK
была раньше.

В `sdk_error` не попадают и более раннюю ошибку не заменяют таймаут запроса, бюджет чтения,
отмена (`AbortError`, gRPC `CANCELLED`) и `PRECONDITION_FAILED` — штатный ответ для занятого
слота rate limit. Поля нет, если других ошибок не было или если эта же ошибка завершила
операцию и уже описана верхним уровнем. Без `status_code` это не ответ YDB: например,
ошибка получения токена. gRPC `14` бывает и без ответа сервера, если соединение не
установлено. `phase=unknown` — нет подходящего trace.

Количество событий остаётся прежним: одно `ydb_retry` на успешно
восстановленную операцию, а `retry_attempts` — число её повторов. Коды YDB
и gRPC извлекаются из числового статуса, без SQL, параметров и текста issues.
Ошибка подготовки YDB client пишет `phase=client_preparation` и отдельный
`initialization_attempts`; поле `retry_attempts` остаётся счётчиком query/session
retry и не смешивается с попытками инициализации driver. Из message/details в
structured error допускается только фиксированный allowlist технических кодов.
Transient discovery-сбой при подготовке driver допускает до трёх попыток с
exponential backoff `250ms` / `500ms`; постоянные ошибки не повторяются.

Ошибки Telegram дополнительно содержат `telegram_phase=route_probe` при
неудачной проверке доступности маршрутов или `telegram_phase=send_message`
при сбое отправки/ответа API. Таймаут `send_message` не доказывает, что Telegram
не принял сообщение: немедленная повторная POST-отправка по другому маршруту
не выполняется. Дальнейшая доставка идёт через сохранённую очередь с прежними
интервалами повторов.

Fitbase не использует `functions_errors` как основной application alert: handler
перехватывает недоступность upstream и возвращает контролируемый HTTP `502`, то
есть invocation может считаться успешно завершённым. Поэтому
`zvenfit_fitbase_errors` проверяет созданный log aggregate:

```text
{project="folder__b1ge1e4iopttj79hfdfm", cluster="default", service="logging_aggregates", name="zvenfit_fitbase_errors_5m"}
```

Селектор автоматической метрики runtime errors охватывает все production-функции.
Метрики Cloud Functions лежат в `cluster="default"`, `service="__serverless-functions__"`
([справочник](https://yandex.cloud/ru/docs/functions/metrics)); в консоли alert уже на
этой форме, прежняя (`service="serverless-functions"` без `cluster`) обозревателем не
выполняется ([#124](https://github.com/zvenfit/zvenfit-frontend/issues/124), 11.12.2026):

```text
{project = "folder__b1ge1e4iopttj79hfdfm", service = "__serverless-functions__", cluster = "default", name = "functions_errors", resource_id = "zvenfit-telegram-lead|zvenfit-fitbase-schedule|zvenfit-site-traffic"}
```

Managed `functions_errors` имеет тип `DGAUGE`, поэтому runtime multialert использует
`max` за окно 5 минут, без прореживания. По порогу одна ошибка даёт `Alarm`
(10.12.2026 — нет, наблюдение ниже) при вычислении, если точка попала в окно и
подалерт функции уже есть; [Monium](https://yandex.cloud/ru/docs/monium/concepts/alerting/alert)
вычисляет статус раз в минуту. Повторные точки одной platform-серии не
складываются в псевдосчётчик invocation. Число упавших запусков по системным
`ERROR ... RequestID` в raw logs — нижняя оценка: системные строки приходят не от всех
вызовов (раздел 10 «Метрик по логам»). «Применение политик» — «Упрощенное»
(`relaxedPolicy: true`, drift-check сравнивает; [#124](https://github.com/zvenfit/zvenfit-frontend/issues/124)); в консоли
переключается после слияния, [порядок и откат](monitoring-operations.md#упрощённая-политика-alert-ошибок-выполнения). При строгом применении
ряд функции без точек в окне — например, ряд прежней версии — даёт `OK` всему
вычислению подалерта, и ошибка проходит без `Alarm`. На стенде 17.12.2026 строгая копия
alert так пропускала ошибки, упрощённая дала `Alarm` → `OK` во всех шести окнах с
положительной точкой ([#124](https://github.com/zvenfit/zvenfit-frontend/issues/124#issuecomment-7809708256),
[#124](https://github.com/zvenfit/zvenfit-frontend/issues/124#issuecomment-7813490867)). Упрощённая политика
не гарантирует `Alarm` на каждую точку: 18.12.2026 на стенде у вызова 11:55 МСК точка
`functions_errors` = 1 была, подалерт существовал, alert остался `OK`, сообщения не было;
пересчёт — `Alarm`; причина не установлена
([#124](https://github.com/zvenfit/zvenfit-frontend/issues/124#issuecomment-7839345826)).
Ещё два поля консоли в `monitoring.config.json` нет, drift-check их не сравнивает
(11.12.2026): «Отсутствие метрик по селектору» — `OK`, прореживание — без.
Обратный случай — `groupNotifications`: в Git `true`, а в ответе консоли такого поля нет,
группировка не подтверждена ([инструкция](monitoring-operations.md#панели-cloud-functions)).

Наблюдение 10.12.2026: у `zvenfit-site-traffic` точка `functions_errors` = 1 в 18:15 МСК,
alert весь час 17:55–18:55 МСК в `OK`; строки `ERROR` функции в этом окне нет, у
вызова 18:12:44 МСК есть START без END/REPORT. Пересчёт вычисления (15.12.2026)
даёт `OK` с «No points in metric» по ряду прежней версии: после выкладки около 17:16 МСК
ряд старой версии без точек остался в наборе, а при строгом применении политик (тогда
действовало оно) ряд без точек ставит `OK` всему вычислению
([#124](https://github.com/zvenfit/zvenfit-frontend/issues/124#issuecomment-7735585860)).
Пересчёт задним числом не всегда повторяет исход в реальном времени, поэтому это
объяснение по пересчёту. Тот же механизм на стенде 16.12.2026 воспроизведён на рядах
двух счётчиков по логам ([#123](https://github.com/zvenfit/zvenfit-frontend/issues/123#issuecomment-7778492261));
сценарий с рядом прежней версии функции проверяется в #124. Версия о запоздавшей точке
не подтвердилась: задержка поступления чуть больше 30 с сама по себе не объясняет
пропуск за всё пятиминутное окно. Поэтому зелёный alert не доказывает, что точек ошибок
не было: график
**Cloud Functions: ошибки** проверяется отдельно, и ошибкой на нём считается любое
ненулевое значение: прореживание по умолчанию усредняет точки (11.12.2026 на графике
одновременных вызовов — avg/3m), и точка `1` на длинном окне видна дробью.
На стенде 14.12.2026 точки `functions_errors` не было и у тайм-аута и сбоя загрузки
модуля, запуск которых подтверждён строками
([#123](https://github.com/zvenfit/zvenfit-frontend/issues/123)); 15.12.2026 сбой загрузки
дал точку 1, тайм-аут снова нет
([#123](https://github.com/zvenfit/zvenfit-frontend/issues/123#issuecomment-7744296450)):
эти сбои alert может не увидеть вовсе.

Несмотря на название метки, live Monitoring API возвращает в `resource_id`
имена функций, а не их облачные ID `d4e…`; вторая метка ряда — `version_id`.
Селектор проверен по фактическим сериям `functions_errors` production-функций
(11.12.2026: девять рядов — по три версии каждой функции; 14.12.2026 за сутки — три
ряда, по одной версии).

На прежней форме пока alerts `zvenfit_function_throttles` и `zvenfit_retry_trigger_errors`,
график ошибок retry trigger и график p95
([#126](https://github.com/zvenfit/zvenfit-frontend/issues/126)). Alert throttles ряды
находит (подалерты создаются по найденным рядам): 11.12.2026 у него три подалерта,
`zvenfit-fitbase-schedule` в том числе (09.12 его не было, причина не проверена; точки
Fitbase есть только в моменты вызовов). Рядов ошибок retry trigger за 11.11–11.12.2026
нет ни в одной форме; проверка — стендом в шаге 10.

Schedule runtime и client cancellations используют отдельные log aggregates:

```text
{project="folder__b1ge1e4iopttj79hfdfm", cluster="default", service="logging_aggregates", name="zvenfit_schedule_runtime_errors_1m|zvenfit_schedule_error_fields_1m"}
{project="folder__b1ge1e4iopttj79hfdfm", cluster="default", service="logging_aggregates", name="zvenfit_schedule_client_cancellations_5m"}
```

Для POST заявки `499` намеренно не исключается: разрыв клиента может произойти
до записи в YDB. Автоматическая `functions_errors` расписания остаётся на service
dashboard для общего анализа, но критический schedule alert использует
отфильтрованный агрегат, чтобы клиентские отмены не маскировали runtime failures.
Пробел в наблюдении этого агрегата и временный контроль — раздел 10 «Метрик по
логам».

Селектор ошибок минутного retry trigger:

```text
{project="folder__b1ge1e4iopttj79hfdfm", service="serverless-functions", name="serverless.triggers.access_error_per_second|serverless.triggers.error_per_second", trigger="a1smkp9ng1f4g9vqgm7u", type="request"}
```

Он отдельно ловит потерю `functionInvoker`, ошибки вызова функции и другие
проблемы trigger до того, как истечёт пятиминутное окно heartbeat.

Для `zvenfit_ydb_storage_usage` создай три запроса в текстовом режиме:

```text
A: {project="folder__b1ge1e4iopttj79hfdfm", service="ydb", name="resources.storage.used_bytes", database.serverless="zvenfit-leads"}
B: {project="folder__b1ge1e4iopttj79hfdfm", service="ydb", name="resources.storage.limit_bytes", database.serverless="zvenfit-leads"}
C: (A / B) * 100
```

Проверять нужно запрос `C`. Фактические labels `service` и `database.serverless`
проверены через Monitoring API для production-базы, а селекторы —
в редакторе алертов Monium. Метрика `used_bytes` включает
пользовательские данные, служебные данные и вторичные индексы, поэтому процент
отражает реальный расход лимита.

Для direct, runtime и diagnostic алертов отсутствие точек обычно считается `OK`.
Исключение — heartbeat: отсутствие точек считается `Alarm`. Для storage отсутствие
любой из двух platform metrics считается `Warning`: потеря данных о заполнении базы
не должна выглядеть как исправное состояние. Во все алерты, кроме email-only
`zvenfit_ydb_retries`, `zvenfit_slow_ydb_operations` и `zvenfit_monium_metrics_failures`,
добавь оба канала: **ZvenFit · production · Telegram** и
**ZvenFit · production · Email**. В обоих Cloud Functions multialert включи
декомпозицию по `resource_id` и группировку уведомлений (16.12.2026 в ответе консоли
поля группировки нет, включена ли она, не подтверждено).

## Проверка доставки алертов

Доставку каналов проверяй по истории алертов на реальном переходе `Alarm`,
`Warning` или `OK`: у Telegram и email статус `Success`, сообщение есть в чате
алертов и в почтовом ящике. Исключения — `zvenfit_monium_metrics_failures`,
`zvenfit_ydb_retries` и `zvenfit_slow_ydb_operations`: для них проверяется только
email, а отсутствие Telegram и повторной отправки является ожидаемой конфигурацией.
Намеренно ронять production-функции, обрывать клиентские запросы или заполнять
production-базу нельзя.

`bash scripts/test-monitoring-alerts.sh --confirm` пишет через `yc logging write`
39 синтетических записей без персональных данных — события семи метрик, у которых
`synthetic` не `false`. Код выхода `0` значит только, что `yc` принял записи:
скрипт не читает raw logs, точки метрик и историю доставки. Для проверки доставки
его сейчас не запускают. По Git (`filters` в `monitoring.config.json`) эти семь
метрик требуют `meta.service="zvenfit-lead-intake"`, а в payload записей поля
`service` нет. В селекторах с `service="default"` в разделах «Метрики по логам» выше `meta.service`
нет; какой вариант в консоли, покажет drift-check по live-снимку. Даже совпадение ничего не скажет о
production: скрипт пишет в группу `default`, а записей приложения в
`service="default"` за 27.10–26.11.2026 не было, они идут в
`__serverless-functions__`. Новый маршрут smoke —
[#124](https://github.com/zvenfit/zvenfit-frontend/issues/124).
Записи не несут `resource_id` production-функций и не попадают в `zvenfit_fitbase_errors_5m`
(селектор проверен на стенде,
[#122](https://github.com/zvenfit/zvenfit-frontend/issues/122)), а также в
`zvenfit_lead_storage_errors_v2_1m` и `zvenfit_telegram_delivery_failed_v2_1m`, которые
читают алерты по заявкам. Прежние `zvenfit_lead_storage_errors_1m` и
`zvenfit_telegram_delivery_failed_1m` входят в эти семь метрик, но алерты их не читают.
`zvenfit_schedule_runtime_errors_1m`, `zvenfit_schedule_error_fields_1m` и
`zvenfit_schedule_client_cancellations_5m` проверяются по сохранённым platform logs.

## Время доставки заявок

`scripts/telegram-delivery-report.cjs` считает недельный отчёт о доставке заявок
в Telegram по одному read-only снимку таблицы `leads`: от `created_at` (время
создания заявки обработчиком, до записи в YDB) до `telegram_notified_at`.
Запрос для консоли YDB записан в начале скрипта. Отсечение `T` по умолчанию —
часы запроса (`basis=observed_snapshot`); `--cutoff` задаёт более раннее `T`.

1. Сверьте имя таблицы. Production-функция получает `YDB_LEADS_TABLE` из
   переменной GitHub `YDB_LEADS_TABLE` окружения развёртывания, по умолчанию
   `leads` (`.github/workflows/_deploy-environment.yml`); фактическое значение
   видно в переменных окружения версии функции. Если оно не `leads`, замените
   имя в запросе внутри обратных кавычек, не убирая их: имя с `-` YQL разбирает
   только в кавычках.
2. В первой строке запроса укажите понедельник недели по МСК. `--week` у скрипта
   необязателен и сверяется с неделей из запроса.
3. Выполните запрос в веб-консоли YDB одной командой: все чтения идут из одного
   снимка. Первая строка результата служебная (`row_type=meta`): время запроса,
   неделя, число строк недели и наибольшие `created_at` и `telegram_notified_at`
   в таблице. Время запроса повторяется в каждой строке, поэтому смесь строк
   разных запусков останавливает отчёт (`expected_one_snapshot`). Скопируйте
   результат целиком (копия из консоли с колонками, выровненными пробелами, TSV
   или CSV с заголовком). `ydb sql` в CLI с форматами `tsv`/`csv` заголовок не
   печатает, такой вывод отчёт не примет (`missing_column_row_type`). Консоль по
   умолчанию отдаёт не больше 10 000 строк. Запрос проверен на локальных
   YDB 24.4 и 26.3.

Копия снимка и списки ID содержат ID заявок. Держите их в отдельном каталоге вне
репозитория, команды ниже запускаются из корня репозитория:

```bash
P=~/zvenfit-private   # каталог вне репозитория
mkdir -p "$P"
```

### Происхождение записей

Импорт истории Telegram (`scripts/import-leads.cjs`) записывает дату сообщения и в
`created_at`, и в `telegram_notified_at` со статусом `sent`, поэтому
доставленную запись импорта по таблице от обычной заявки не отличить. Равные
даты и версия UUID по отдельности или вместе происхождение не доказывают. Отчёт
делит записи недели на три группы по явным спискам, подготовленным в закрытом
контуре:

- `--import-ids <файл>` — `lead_id` применённого импорта, по одному в строке.
  Импорт вычисляет `lead_id` из ключа источника и номера сообщения, поэтому
  список строится из того же экспорта с тем же `--source-key`:

  ```bash
  node -e "const {parseTelegramExport}=require('./scripts/import-leads.cjs');const p=parseTelegramExport(require('fs').readFileSync(process.argv[1],'utf8'),process.argv[2]);if(p.errors.length)throw new Error('export_has_errors');for(const l of p.leads)console.log(l.leadId)" "$P/export.html" zvenfit-leads-import > "$P/import-ids.txt"
  ```

  Если в экспорте есть ошибки разбора, команда завершается с ошибкой и оставляет
  пустой файл; отчёт с пустым списком останавливается
  (`empty_id_list_import_ids`).
- `--regular-ids <файл>` — `lead_id`, обычный приём которых подтверждён
  независимым свидетельством. В лог `lead_persisted` `lead_id` не пишется,
  поэтому сопоставление с ним по времени — вывод, а не доказательство. С запуска
  конвейера YDB (коммит от 09.08.2026) уведомление бота содержит строку
  `ID: <lead_id>`, но в чате есть только отправленные уведомления: список из этих
  строк содержит одни доставленные заявки и завышает доли доставки.
- `--week-origin regular-except-import` — владелец подтвердил, что
  `--import-ids` перечисляет весь применённый импорт; тогда остальные записи
  недели — обычный приём. Без `--import-ids` отчёт останавливается
  (`import_ids_required`).
- `--week-origin regular` — владелец подтвердил, что в выбранной неделе только
  обычный приём. Без `--import-ids` это утверждение не проверяется: запись
  импорта посчиталась бы обычной заявкой с нулевой задержкой. Если запись
  найдена в списке импорта, отчёт останавливается
  (`week_origin_conflicts_with_import`).

Остальные записи — неизвестного происхождения. ID, указанный в обоих списках,
останавливает отчёт (`origin_conflict`). Пустой список — ошибка, а не «импорта
не было»; строка, которая не является UUID (заголовок, кавычки, строка таблицы), —
тоже (`invalid_id_list_<имя>`).

```bash
node scripts/telegram-delivery-report.cjs --threshold-minutes 10 \
  --import-ids "$P/import-ids.txt" --week-origin regular-except-import < "$P/snapshot.tsv"
```

`records` содержит число уникальных записей недели (`total`) и размеры трёх
групп, сумма групп равна `total`; `regular_coverage` — доля подтверждённого
обычного приёма. `records.unknown_current_status` — статусы записей
неизвестного происхождения в снимке: импорт пишет только `sent`, поэтому
ожидающие и `failed` среди них видны здесь. Доли доставки, квантили, `buckets`,
`open` и остальные поля ниже `delivery` считаются только по подтверждённому
обычному приёму. Если его нет, а записи неизвестного происхождения есть,
`delivery=insufficient_data`, и эти поля — `null`.

### Расчёт

- Доставлено к `T` (`delivered_by_cutoff`) — `telegram_notified_at ≤ T`, от всех
  заявок обычного приёма. В наблюдаемом снимке видимая доставка считается
  доставленной, даже если её метка позже часов запроса
  (`clock_skew_suspected=true`).
- Доставлено за порог (`delivered_within_threshold`) — среди заявок, которым к `T`
  исполнился порог (граница включительно), включая открытые и `failed`.
  Молодые — отдельно (`young`). Пустой знаменатель даёт `null`.
- `buckets` — статус на `T` (`delivered`, `open`, `failed`, `unknown_at_cutoff`),
  в сумме равен `records.regular`. `current_status` — статус в снимке, который
  может быть позже `T`.
- Для доставленных — `delivery_seconds` (N, медиана, p95 ближайшего ранга,
  максимум), для открытых — число, максимальный возраст и просроченные (`open`).
- Внутри расчёта записи различаются по полному `lead_id`: точный повтор строки
  игнорируется, конфликтующий останавливает отчёт. ID в вывод не попадают.
- Если число уникальных скопированных строк не совпадает с числом в служебной
  строке, отчёт останавливается с `row_count_mismatch`.

Время в аргументах задаётся с зоной: `--cutoff 2026-11-23T00:00:00+03:00` или
`...Z`. Порог задаётся в минутах, дробный считается точно (`4.1` — 4 мин 6 с) и
одинаково применяется к зрелости, доставке в срок и просрочке.

Консоль не показывает версию чтения снимка. Если часы функции и YDB согласованы,
она лежит между последней видимой записью (`snapshot.latest_write_seen`) и часами
запроса (`snapshot.query_clock`), ширина окна — `read_version_window_seconds`.
Записи импорта несут старые даты сообщений и сдвигают `latest_write_seen` только
если они новее остальных. Запись с меткой позже часов запроса или доставка с
меткой раньше создания (в любой группе) дают `clock_skew_suspected=true`, окно
тогда `null`. Заявка с меткой позже часов запроса остаётся в отчёте с
неизвестным возрастом (`open.age_unknown`). Доставка с меткой раньше создания
считается доставленной, но её длительность неизвестна
(`delivery_duration_unknown`): она не входит в квантили и в знаменатель доли за
порог. Такие заявки сверьте по логам доставки.

С `--cutoff` раньше снимка (`basis=historical_cutoff`) когорту на `T` по позднему
снимку не восстановить: `records.total`, `regular_coverage`, `leads`, доли,
`young` и `open` — `null`. Группы `records`, `buckets`, `current_status` и
`delivery_seconds` тогда считаются по видимым строкам, созданным к `T`. В
`historical_lower_bounds` выводятся нижние оценки долей: заявка сохраняется до
первой отправки, поэтому доставленная к `T` была сохранена к `T`. Оценки
выводятся, только если `latest_write_seen` не раньше `T` и расхождения часов не
замечено; иначе `historical_lower_bounds_unknown=snapshot_may_precede_cutoff`.
При редких заявках клуба это обычный результат: охват `T` доказывает только
запись не раньше `T`. Доставка позже `T` не засчитывается. Для завершённой недели
запускайте отчёт без `--cutoff`.

`retried_leads` считается на момент снимка: история попыток не хранится. Число
сообщений у получателя по одному `sent` и числу попыток не определяется
(`recipient_messages=unknown`); дубли у получателя проверяются по чату, где у
уведомлений есть строка `ID:`. Длительные ожидания сверяйте с метриками очереди
(`zvenfit_telegram_oldest_pending_age_seconds`) и запусками резерва. Граничные
случаи проверяет `npm run test:monitoring`.

## Read-only drift check

`scripts/monitoring.config.json` хранит semantic desired state для log metrics,
alerts, notification channels, policy и dashboard. Снимок полного набора live-
ресурсов в каноническом формате drift-check сравнивается командой:

```bash
npm run check:monitoring-drift -- --snapshot /path/to/monium-live.json
```

Снимок также можно передать через stdin: `--snapshot -`. Проверка нормализует
порядок коллекций и сравнивает операционные поля: имена, selectors, thresholds,
labels, notification channels и структуру dashboard. Для агрегатов по записям
функций в `__serverless-functions__` (`zvenfit_lead_storage_errors_v2_1m`,
`zvenfit_telegram_delivery_failed_v2_1m`, `zvenfit_retry_worker_deferred_v2_1m`,
`zvenfit_retry_worker_log_heartbeat_v2_1m`,
`zvenfit_fitbase_errors_5m`, `zvenfit_schedule_runtime_errors_1m`,
`zvenfit_schedule_error_fields_1m`,
`zvenfit_schedule_client_cancellations_5m` и пять счётчиков
[просмотров](#12-site-page-views)) в снимке указывай
`sourceType: "serverless-functions-log"`. Переноси `selector` и `grouping` дословно
из текущей карточки в консоли. Порядок меток в селекторе важен. Если в карточке
нет группировки, укажи `[]`. Если поменяли только селектор, drift-check должен
показать расхождение в `grouping`. Запрос alert `zvenfit_function_runtime_errors` в Git
записан дословно из консоли, строки `metricSelector` у него нет. Поля для
`groupNotifications` в ответе консоли нет, поэтому drift-check покажет строку
`groupNotifications` ([Панели Cloud Functions](monitoring-operations.md#панели-cloud-functions)).
Поле `relaxedPolicy` в снимке перенеси из поля `relaxedPolicyMode` ответа консоли
(«Применение политик»: «Упрощенное» — `true`, «Строгое» — `false`); drift-check читает и
`relaxedPolicyMode`, если его оставить как есть. Если в снимке есть оба поля с разными
значениями (например, старое `relaxedPolicy` рядом со свежим `relaxedPolicyMode`), drift-check
завершается с кодом `2`: оставь одно поле из свежего ответа консоли. Если поля нет, считается
строгое применение (`false`). В Git `true` у `zvenfit_function_runtime_errors` и
`zvenfit_schedule_runtime_errors`. У `zvenfit_schedule_runtime_errors` формат
снимка зависит от запроса alert в консоли: до включения второй ветки и после отката —
`metricId: "zvenfit_schedule_runtime_errors_1m"` без `metricIds`, после включения —
`metricIds` с ID обоих агрегатов без `metricId`.

Поля `filters`, `sourceType` и `synthetic` берутся из Git. В старом снимке обнови их
для тех агрегатов, которые уже переведены на новый источник в Git.

- Для `zvenfit_fitbase_errors_5m` в снимке до #146 также удали `filters` и задай
  `synthetic: false`.
- Для агрегатов `zvenfit_schedule_runtime_errors_1m` и
  `zvenfit_schedule_client_cancellations_5m` в снимке до #123 замени
  `sourceType: "platform-runtime"` на `sourceType: "serverless-functions-log"`.

- exit code `0` — snapshot совпадает с desired state;
- exit code `1` — найден drift, отличия перечислены по resource ID и полю;
- exit code `2` — snapshot или аргументы некорректны.

Команда read-only: она не обращается к Monium самостоятельно, не меняет live
ресурсы и не требует нового service account, IAM binding или Lockbox. Нативный
`scripts/monitoring.dashboard.json` нельзя передавать этой команде: он описывает
только dashboard и имеет другую схему. Получение и нормализация полного live
snapshot остаются ручным read-only шагом: deploy service account не имеет
folder-level viewer role, а неподдерживаемый private UI API в CI не используется.
Автоматизация возможна только после отдельного согласования нового read-only
доступа и поддерживаемого полного export API для всех monitoring-ресурсов.

## Dashboard

Канонический full-fidelity snapshot борды хранится в
`scripts/monitoring.dashboard.json`. Он получен штатной командой Monium
**Настройки → JSON → Без diff** и может быть вставлен в тот же диалог для
восстановления или переноса борды. Перед **Применить** обязательно проверить
встроенный diff: import изменяет live-борду целиком; после **Применить** нажать
**Сохранить** (дискета). После согласованного ручного
изменения live-борды JSON экспортируется повторно, сравнивается с экспортом до правки
([порядок](monitoring-operations.md#статусная-зона), п. 1 и 5), проверяется на секреты и
персональные данные и коммитится вместе с соответствующим изменением
`scripts/monitoring.config.json`. Экспорт не включает alerts, log metrics и
notification channels.

Для вызовов, runtime errors и latency используй готовые service dashboards
Cloud Functions. В отдельный компактный dashboard добавь ключевые error counters,
heartbeat, размер и возраст Telegram-очереди, а также статусную зону со всеми production-алертами
клуба. Диагностический график **Cloud Functions: длительность p95** использует managed
histogram `duration_ms_histogram`, функцию `histogram_percentile(95, ...)` и
разбивку по `resource_id`. Он заменяет прежний max duration: p95 лучше отражает
типичную деградацию и не поднимается от единственного выброса. Для YDB отдельно
выведи количество `ydb_retry`, `ydb_slow_operation`, диагностический
`ydb_slow_session_phase` с разбивкой по `meta.phase` и `C` — процент
использованного хранилища.

Графики **Cloud Functions: ошибки / ограничения запуска / максимум ожидания в очереди /
одновременные вызовы / максимум памяти** читают `cluster="default"`,
`service="__serverless-functions__"` по трём именам функций в `resource_id`
([#124](https://github.com/zvenfit/zvenfit-frontend/issues/124)); p95 пока на прежней
форме ([#126](https://github.com/zvenfit/zvenfit-frontend/issues/126)). Ось очереди
подписана в секундах: справочник указывает для `functions_max_queue_duration`
миллисекунды, но сырая точка совпадает с `Queuing Duration` в REPORT изолированного
вызова только как секунды. Значение за минуту m платформа пишет дважды, точками в
(m+1):00 и (m+1):30 ([#123](https://github.com/zvenfit/zvenfit-frontend/issues/123#issuecomment-7778492261)).
16.12.2026 вызов `zvenfit-estetika-telegram-lead` в 15:07:07 МСК —
единственный запуск версии за минуту (`functions_started` = 1, версия в строке START та же,
что у точки), REPORT — `Queuing Duration: 0.045 ms`, точки `functions_max_queue_duration`
этой версии в 15:08:00 и 15:08:30 МСК — 0.00004458 (0,04458 мс); точка 15:07:30 МСК
(0.000035823) относится к минуте 15:06, не к этому вызову. Вторая пара —
`zvenfit-telegram-lead`, вызов 14:21:16 МСК: REPORT 0.052 мс (версия — в метке
`version_id` строки REPORT, START не пришёл), точки 14:22:00 и 14:22:30 МСК — 0.000051949.
Повторить, пока данные не прорежены: в Обозревателе
`name="functions_max_queue_duration|functions_started"` с `resource_id` функции за
15:06–15:10 МСК (таблица «Исходные данные») и системные строки функции в raw logs за ту же
минуту. Одновременные вызовы при прореживании по умолчанию усредняются: одиночный вызов
выглядит как дробь. Максимум памяти не равен памяти одного вызова, и его величина зависит
от прореживания. За сутки до 14.12.2026 18:00 МСК при сумме за шаг (`sum/3m`) у
`zvenfit-site-traffic` значения доходили до 470 млн байт, при максимуме за шаг — до 231
млн байт; у `zvenfit-telegram-lead` — 1 282 и 322 млн байт. Даже максимум за шаг выше
памяти функции (128 и 256 МБ); `Max Memory Used` в REPORT у `zvenfit-site-traffic`
11.12.2026 — 109–112 МБ. Как платформа получает значение графика, не проверено. Значение
526 149 632 байт 11.12.2026 снято без записи прореживания. Пик памяти за вызов не виден и
в REPORT: для Node.js `Max Memory Used` по
[документации](https://yandex.cloud/ru/docs/functions/lang/nodejs/logging) — показание на
начало выполнения запроса.

График **Поставка событий: heartbeat retry-worker** читает
`zvenfit_retry_worker_log_heartbeat_v2_1m`; на отсутствие этих точек настроен
основной paging-alert retry-worker. Маркер последнего
деплоя пока не добавляется: текущий deploy service account не имеет прав записи
метрик, а использование runtime `MONIUM_API_KEY` в дополнительном CI job
расширило бы доступ к секрету. Историю production-деплоев смотри в GitHub Actions;
отдельный marker можно добавить только после согласования write-path и IAM.

График **Monium: сбои экспорта метрик** читает независимый log aggregate
`zvenfit_monium_metrics_failures_5m`. Он остаётся видимым и переводит отдельный
непейджинговый alert в Warning/Alarm, даже когда direct OTLP path не доставляет
gauges heartbeat и состояния очереди. Уведомление отправляется один раз по email;
Telegram и периодические повторы отключены.

Общий график **Ошибки Cloud Functions** считает встроенную
`functions_errors` для `zvenfit-telegram-lead`, `zvenfit-fitbase-schedule` и
`zvenfit-site-traffic`. Все три входят в `zvenfit_function_runtime_errors`;
multialert создаёт отдельный subalert по `resource_id`, поэтому уведомление сразу
показывает конкретную функцию.
Контролируемые HTTP `400/403/405/413` не являются runtime failures и в этот
график не попадают.

Для сайта используй компактный dashboard Monium: `edge.requests`, page views за
пять минут и разбивку `browser_like` / `known_bot` / `synthetic` / `unknown`.
Sessions пока не считаются. Cache/status/bytes/latency
оставь на встроенных `edge.*` графиках Monitoring. Маркетинговые конверсии и
источники кампаний остаются в маркетинговых счётчиках.

График **Просмотры страниц за 5 минут** читает общий счётчик
`zvenfit_site_page_views_5m` с шагом 5 минут и показывает последнюю непустую пятиминутку:
число просмотров, дату и время её начала в МСК. Нет точек за период — «Нет данных».
График **Просмотры страниц по классам трафика** читает
четыре счётчика классов: ряд на класс, класс виден в имени счётчика. Нет ряда — обычно
за выбранный период не было записей этого класса. Ни один из графиков не является
paging-alert.

## Cost estimate

- Automatic Yandex Cloud metrics and service dashboards: free.
- Twenty-five log-derived metrics: the Monium pricing page (updated 02.12.2026) lists
  no separate price for them; log ingest is billed by written volume.
- Eighteen alerts: sixteen regular ones and two multi-alerts decomposed by
  `resource_id` over three functions. With all six sub-alerts evaluated all
  month, `22 × 24 × 30 / 1000 × 1.5 ≈ 23.76 RUB/month` at
  `1.5 RUB / 1000 alert-hours` (price since 18.06.2026). The page bills alerts
  "или подалертов" in alert-hours and has no separate rule for multi-alerts.
- Telegram and email notification channels: no separate charge; SMS and calls
  are not enabled.
- Cloud Logging retains 14 days. Storage cost must be checked against actual
  usage and shared billing-account free tiers after increasing retention;
  the previous three-day estimate does not establish the new storage cost.
- Paid CDN log export, Query and DataLens are not used.
- No new service account, IAM binding, Object Storage trigger, Lockbox secret,
  HMAC, session state or custom deploy-marker write is introduced.

## Verification

Run the monitoring contract tests before deployment:

```bash
npm run test:lead-fn
npm run test:schedule-fn
npm run test:site-traffic
npm run test:monitoring
```

The tests verify exact event IDs, the split of schedule system lines between the
two selectors (`Code: 499` only in cancellations, any other system `ERROR` only in
runtime errors, application `ERROR` in neither), and that the Fitbase response
body is not written to logs.
