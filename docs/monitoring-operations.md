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
`resource_id`. Статусная зона dashboard («Состояние production») — компактный
`alertList`, который показывает все production-алерты клуба и только их. Границу задаёт
фильтр `id` в `selectors`: полные ID всех alerts из `scripts/monitoring.config.json`
(`<project>_<alert id>`). Тест разбирает selector и сверяет этот набор с конфигом: чужой ID,
пропущенный алерт клуба, дубль или лишний фильтр его ломают. Порядок правки и проверки — в
[«Статусная зона»](#статусная-зона). Function-графики показывают `resource_id` в legend;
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

Все alerts хранят человекочитаемые названия и taxonomy labels в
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
3. До **Применить** сохранить экспорт **Без diff** (как п. 1
   [«Статусной зоны»](#статусная-зона)). Нажимать **Применить** только для согласованного
   изменения live-борды, затем **Сохранить** (дискета на панели): без неё правка не
   сохраняется.
4. После **Сохранить** перезагрузить панель, повторно экспортировать
   сервер-нормализованный JSON, сравнить его с экспортом из п. 3 (как п. 5 «Статусной
   зоны»), проверить отсутствие секретов/персональных данных и обновить Git-файл.

Monium может перегенерировать внутренние UUID элементов при import; поэтому
источником полного layout служит последний повторный export, а смысловые ожидания
и taxonomy по-прежнему фиксируются в `monitoring.config.json` и тестах.

### Статусная зона

Критерий: на рабочей панели в «Состоянии production» показаны все production-алерты
клуба и только они, на одной странице (`pageSize` 100) и мультиалерт одной плиткой
(`groupMultiAlert: true`). Набор задаёт фильтр `id` виджета. Статус плитки (`OK`,
`Alarm`, заглушена) для критерия не важен; легенда вида «18 (22)» в приёмку не входит.

Когда в `scripts/monitoring.config.json` меняется состав ID (alert добавлен, удалён или
заменён другим `id`), в той же ветке меняются фильтр `id` в
`scripts/monitoring.dashboard.json`, число alerts (сейчас 18) в
`scripts/__tests__/monitoring-config.test.cjs` и `scripts/__tests__/monitoring-drift.test.cjs`,
а для alert на log aggregate — ещё список log-alerts в `monitoring-config.test.cjs` и
число `logMetrics` (сейчас 25) в `monitoring-drift.test.cjs`. В [`monitoring.md`](monitoring.md)
там же — строка таблицы [Alerts](monitoring.md#alerts), «Создай … алертов» и Cost estimate.
Панель правят, когда alert
уже создан в Monium с ID `<project>_<alert id>`, иначе плитки не будет. Ветку сливают после
п. 5. Если alert убирают или меняют ему ID, старое правило (и его log aggregate, если ветка
убирает и его) удалить в Monium только после приёмки — п. 4 и п. 5 пройдены, ветка слита:
экспорт панели хранит только фильтр, и откат панели не вернёт плитку удалённого правила.
До удаления старое правило шлёт уведомления, хотя плитки у него уже нет; при замене ID
одно событие может прийти от обоих правил. Если меняется только `displayName`, фильтр
прежний: правка панели не нужна, по п. 4 проверяется название плитки.

Live-экспорт из редактора JSON содержит `alertList.widgetScope: "projectId"` и внешний
`widget: "alertList"`: они были уже в первом экспорте 16.08 и в экспортах 07.12; 08.12
они же в экспорте панели Эстетики. По записи 22.08
([16031f3](https://github.com/zvenfit/zvenfit-frontend/commit/16031f3844d425a357d985e3dc1461f43544f3a8))
с `widgetScope` Monium игнорировал прикладной selector и смешивал alerts приложений
одного project; фильтра `id` в selector тогда не было. 08.12 с обоими полями и фильтром
`id` статусная зона показывала только алерты клуба. Поэтому проверяется результат на
панели, а не наличие этих полей. Добавляет ли их консоль сама, не установлено. В снапшоте
`scripts/monitoring.dashboard.json` из `47e82d0` этих двух полей нет: восстановление по
п. 2 выше покажет во встроенном diff их удаление; после восстановления — проверка п. 4
ниже.

Рабочую панель одновременно правит один редактор. Перед первым экспортом проверьте
[общую очередь в #120](https://github.com/zvenfit/zvenfit-frontend/issues/120). Если панель
свободна, отметьте там «клуб — беру панель». Иначе дождитесь её освобождения. Перечитайте #120 до первого
экспорта: при одновременных отметках панель берёт тот, чья незакрытая отметка о ней стоит первой.
Сразу перед записью сверьте свежий экспорт с ожидаемым состоянием. При неожиданном
отличии остановитесь до сохранения. Отметьте «клуб — панель свободна» после проверки п. 5
или после проверки результата отката.

Правка — в редакторе **Настройки → JSON** рабочей панели:

1. Сделать экспорт **Без diff** и сохранить его для отката (`p1.json`). После
   `git fetch origin` сравнить по JSON с файлом из `main` без этой ветки:

   ```bash
   git show origin/main:scripts/monitoring.dashboard.json > main.json
   jq -eS . p1.json > a.json && jq -eS . main.json > b.json && diff a.json b.json; echo "exit=$?"
   ```

   `exit=0` — совпадают, `exit=1` — отличия выше; любой другой код — снимок не прочитан (пустой файл, не JSON): остановиться, пустой вывод `diff` тогда ничего не значит.
   Допустимы `widgetScope` и внешний `widget` у `alertList`, если их нет в Git,
   `thresholds.items[].id` и `seriesOverrides[].id` (Monium создаёт их заново при экспорте), а также
   `titleVisibility` у графиков и `textAlignment: null`, если их нет в Git: их добавляет
   Monium (в экспорте 11.12 — у всех графиков и у **Просмотры страниц за 5 минут**). Любое другое
   отличие (запрос или поле виджета, верхний уровень JSON) — не править, diff в #120:
   иначе оно молча попадёт в Git с экспортом п. 5.
2. В редакторе изменить только строку `selectors` виджета `alertList`: добавить или убрать
   полный ID `<project>_<alert id>` в фильтре `id`. Git-версию целиком для этой правки не
   вставлять — это путь восстановления (п. 2 выше): 08.12 на панели Эстетики вставка
   подготовленного экспорта дала во встроенном diff ещё ID порогов и `titleVisibility`,
   которого не было в экспорте **Без diff**.
3. **Встроенный diff** — ровно одна изменённая строка, затем **Применить** и
   **Сохранить** (дискета на панели): 07.12 правка сохранилась только после неё. Больше
   одной строки — не применять, закрыть редактор.
4. Перезагрузить рабочую панель: проверяется сохранённая версия, а не черновик после
   **Применить**. В «Состоянии production» выписать ожидаемые ID из конфига и
   открывать плитки по одной. ID в адресе страницы алерта
   (`…/alerts/<project>_<alert id>/view`) вычеркнуть из списка, название сверить с его
   `displayName` («ZvenFit · …»; у Эстетики «ZvenFit Estetika · …»). ID, которого нет в
   списке или который уже вычеркнут, и остаток в списке после последней плитки — правка
   не принята, откат. Префикса `zvenfit_` мало: ID Эстетики начинаются и с `zfe_`,
   и с `zvenfit_estetika_`. 08.12 на панели: 18 плиток «ZvenFit · …», легенда «18 (22)»;
   плитка heartbeat открывает `…/alerts/<project>_zvenfit_retry_worker_heartbeat/view`.
5. Повторный экспорт **Без diff** из перезагруженной панели (`p2.json`) сравнить с `p1.json`
   без ID порогов и `seriesOverrides` — Monium создаёт их заново при экспорте:

   ```bash
   f='del(.widgets[].multiSourceChart? | .thresholds?.items[]?.id, .seriesOverrides[]?.id)'
   jq -eS "$f" p1.json > a.json && jq -eS "$f" p2.json > b.json && diff a.json b.json; echo "exit=$?"
   ```

   Код завершения — как в п. 1.

   Ожидаема только строка `selectors`. Любое другое отличие (запрос или поле другого
   виджета, поле `alertList` кроме `selectors`, верхний уровень JSON) п. 4 не видит —
   разобрать до коммита, панель целиком не откатывать: согласованная параллельная правка
   (есть в PR или issue) — оставить и указать в PR; ошибочная — вернуть изменённое поле к
   значению из `p1.json` (во встроенном diff только эти строки), **Применить**,
   **Сохранить**, перезагрузить, убедиться, что график виджета строится без ошибки
   запроса, и повторить экспорт и сравнение: виджет совпадает с `p1.json` (пустой график
   ошибок — норма и запрос не подтверждает); непонятно чья — не коммитить, diff в #120.
   Затем экспорт как есть → `scripts/monitoring.dashboard.json`, проверка на секреты и
   персональные данные, `npm run test:monitoring`.

Для отката после освобождения панели снова возьмите её в #120. До любых изменений сравните
текущий фильтр `selectors` с фильтром в `p2.json` именно той правки, которую откатываете.
Если они различаются, остановитесь до записи и разберите отличие в #120.

Откат — тем же способом. Если старый alert уже удалён в Monium, сначала создать его заново
по записи в `alerts` из конфига до слияния ветки
(`git show origin/main:scripts/monitoring.config.json`; после слияния — `<коммит слияния>^`
вместо `origin/main`): все поля записи, в том числе запрос, функцию, окно, задержку, No
data, уровень и декомпозицию; каналы, статусы и повтор — из `notificationChannelIds`,
`notificationStatuses` и `repeatMinutes` записи, если они там есть (у email-only — есть),
иначе из `notificationPolicy`; если удалён и его log aggregate — сначала его, по
`logMetrics` того же файла. П. 4 видит только ID и название, поэтому поля правила сверить с
записью; создание правила с ID удалённого не проверялось. Затем вернуть строку `selectors`
из экспорта п. 1 (во встроенном diff одна строка), **Применить**, **Сохранить**, проверка
п. 4 по списку ID из этой строки и `displayName` из того же конфига, а не из текущего:
должны вернуться прежние ID и названия плиток; если в конфиге уже новый alert, после отката
его плитки не будет — новое правило удалить в Monium или оставить с пометкой в PR. Ветку с
новым ID не сливать; если слита — вернуть всё по списку в начале раздела. Если и после
отката п. 4 не пройден, `p1.json` целиком сразу не загружать: после него соседний график
могли согласованно изменить, и полный импорт вернёт его старый запрос. Сначала свежий
экспорт **Без diff** из перезагруженной панели (`p3.json`) сравнить с `p1.json` (обе
строки выполнить и в новой сессии терминала; код завершения — как в п. 1):

```bash
f='del(.widgets[].multiSourceChart? | .thresholds?.items[]?.id, .seriesOverrides[]?.id)'
jq -eS "$f" p1.json > a.json && jq -eS "$f" p3.json > b.json && diff a.json b.json; echo "exit=$?"
```

Каждое отличие разобрать как в п. 5: согласованная параллельная правка (есть в PR или
issue) — оставить; ошибочная — вернуть только это поле к значению из `p1.json` поверх
текущей версии (во встроенном diff только эти строки), **Применить**, **Сохранить**,
перезагрузить, повторить экспорт и сравнение (остались только согласованные отличия) и
снова п. 4; владельца по diff не установить — откат остановить, diff в #120. `p1.json`
целиком по п. 2 «Для самой борды» ([Desired-state drift](#desired-state-drift)) — только
если в diff нет согласованных правок, а во встроенном diff перед **Применить** нет
других отличий, кроме разобранных ошибочных, ID порогов и `seriesOverrides`, `titleVisibility` (п. 2 этого
раздела). Если отличий, кроме согласованных, не осталось, а плитки нет, причина не в
панели: правило в Monium сверить с записью конфига и написать в #120.

### Панели Cloud Functions

Live-борда правится точечно, в **Настройки → JSON** рабочей панели, после одобрения ветки
с новыми запросами панелей ([#124](https://github.com/zvenfit/zvenfit-frontend/issues/124))
и до её слияния: как в разделе [Статусная зона](#статусная-зона), экспорт п. 5 идёт в эту
ветку, ветку сливают после п. 5. Панель берут и освобождают по общей очереди в
[#120](https://github.com/zvenfit/zvenfit-frontend/issues/120). Alert `zvenfit_function_runtime_errors`
в консоли уже на новой форме, его не трогать. Его запрос в консоли 14.12.2026:

```text
{project = "folder__b1ge1e4iopttj79hfdfm", service = "__serverless-functions__", cluster = "default", name = "functions_errors", resource_id = "zvenfit-telegram-lead|zvenfit-fitbase-schedule|zvenfit-site-traffic"}
```

В `metricSelector` конфига этот текст перенесён дословно, live не менялся; условия
совпадают с эталонной формой панелей (это проверяет тест). Drift-check сравнивает
`metricSelector` строкой, поэтому строки `metricSelector` у этого alert не будет. Другие поля
правила (`max`, `> 0.5`, `warning` 0, окно 5 мин, задержка 30 с, «Нет данных» — `OK`,
`CRITICAL`, метки, декомпозиция по `resource_id`, каналы Telegram и Email, статусы, повтор
30 мин) 14.12.2026 совпадают с конфигом. Группировка уведомлений **не проверена**: в ответе
консоли нет поля, соответствующего `groupNotifications` (16.12.2026 есть только
`alertBatchingPolicy: ALERT_BATCHING_UNSPECIFIED`, его связь с группировкой не
установлена), а отсутствие поля в снимке не доказывает, что настройка выключена. На таком
снимке drift-check покажет у этого alert одну строку
`alerts.zvenfit_function_runtime_errors.groupNotifications` — `expected true, received null`.
Другие строки этого alert — drift.

1. Экспорт **Без diff** → `p1.json` (для отката). После `git fetch origin` сравнить с
   `main` без этой ветки:

   ```bash
   f='del(.widgets[].multiSourceChart? | .thresholds?.items[]?.id, .seriesOverrides[]?.id)'
   git show origin/main:scripts/monitoring.dashboard.json > main.json
   jq -eS "$f" p1.json > a.json && jq -eS "$f" main.json > b.json && diff a.json b.json; echo "exit=$?"
   ```

   `exit=0` — совпадают, `exit=1` — отличия выше; любой другой код — снимок не прочитан
   (пустой файл, не JSON, не выполнена строка `f=`): остановиться, пустой вывод `diff`
   тогда ничего не значит. Ожидаемые отличия на 11.12.2026: `widgetScope` и внешний
   `widget` у `alertList`, `titleVisibility` у графиков и `textAlignment: null` у
   **Просмотры страниц за 5 минут**. Любое другое — не править, diff в #120.
2. После `git fetch origin` записать в #120 SHA одобренного head PR
   (`git rev-parse origin/<ветка>`; должен совпасть с коммитом одобрения в PR) — эталон
   для п. 5 и отката. В редакторе изменить только эти поля, значения — из
   `git show <SHA>:scripts/monitoring.dashboard.json`:
   `query` пяти графиков (**ошибки**,
   **ограничения запуска**, **максимум ожидания в очереди**, **одновременные вызовы**,
   **максимум памяти**), подпись оси очереди (`мс` → `с`; у p95 ось тоже `мс`, её не
   менять) и `description` графиков очереди, одновременных вызовов и памяти. График p95
   и **Retry-trigger и rate limiter: ошибки** не трогать.
3. **Встроенный diff** — ровно девять изменённых строк (пять `query`, одна `title`
   оси, три `description`), затем **Применить**. Больше — не применять, закрыть редактор.
   До **Сохранить** повторить сверку по правилу одного редактора: во второй вкладке
   свежий экспорт **Без diff** рабочей панели (`p1b.json`) сравнить с `p1.json`
   (`git show` здесь не выполнять):

   ```bash
   f='del(.widgets[].multiSourceChart? | .thresholds?.items[]?.id, .seriesOverrides[]?.id)'
   jq -eS "$f" p1.json > a.json && jq -eS "$f" p1b.json > b.json && diff a.json b.json; echo "exit=$?"
   ```

   `exit=0` — **Сохранить** (дискета). Отличие — панель правили после п. 1: не
   сохранять, закрыть редактор, diff в #120.
4. Перезагрузить панель и сразу, до проверки графиков, экспорт **Без diff** → `p2.json` —
   снимок применённого состояния для п. 5 и отката. Каждый из пяти графиков за последние
   сутки показывает ряды по `resource_id` (имя функции) и `version_id`, а не «Нет
   данных». Для каждого графика
   набор пар `(resource_id, version_id)` совпадает с набором у нового запроса графика в
   Обозревателе за то же окно (сравнивать пары, не значения: прореживание может
   отличаться). Сравнение одних имён функций пропустит график, потерявший одну из двух
   версий функции. 14.12.2026 за сутки — три ряда, по
   одной версии на функцию; после деплоя в окне — ряд на каждую версию. Ряда функции нет,
   если её не вызывали: у `zvenfit-fitbase-schedule` 14.12.2026 за сутки одна точка. Нули на
   графиках ошибок и ограничений — норма: они подтверждают чтение ряда, а не срабатывание.
5. Снимок `p2.json` из п. 4 сравнить с `p1.json` (код завершения — как в п. 1):

   ```bash
   f='del(.widgets[].multiSourceChart? | .thresholds?.items[]?.id, .seriesOverrides[]?.id)'
   jq -eS "$f" p1.json > a.json && jq -eS "$f" p2.json > b.json && diff a.json b.json; echo "exit=$?"
   ```

   Отличаются только девять полей п. 3. Любое другое отличие — разобрать до коммита,
   панель целиком не откатывать: согласованная параллельная правка — оставить и
   указать в PR; ошибочная — исправить только это поле: правильное значение целевого поля
   п. 3 — из `scripts/monitoring.dashboard.json` коммита из п. 2, случайно изменённого
   соседнего поля — из `p1.json`; согласованные соседние правки сохранить.
   **Применить**; до **Сохранить** — свежий экспорт `p2b.json` сравнить с `p2.json`
   командой п. 3, подставив `p2.json` вместо `p1.json` и `p2b.json` вместо `p1b.json`;
   затем **Сохранить** и повторить п. 4 (новый снимок `p2.json`, проверка графиков) и
   этот пункт; непонятно чья —
   diff в #120. Затем экспорт как есть → `scripts/monitoring.dashboard.json` этой ветки:
   `git diff` файла — только поля, которые добавляет Monium (п. 1), ID порогов и `seriesOverrides`, кроме
   согласованных соседних правок (ниже). Отличие в одном из девяти целевых полей п. 3
   от ветки — ошибка правки, исправить её на панели по этому пункту. Отличие в `query`,
   `title` или `description` других графиков — согласованная соседняя правка: сохранить
   её, сверить с её веткой или PR и указать в описании этого PR; непонятно чья — diff в
   #120. Проверка на секреты и персональные данные, `npm run test:monitoring`; ветку
   сливают после этого.

Откат — тем же путём. Если панель уже освобождена, снова взять её в #120. Эталон
применённого состояния — `p2.json` из п. 4; если его нет — файл панели коммита из п. 2
(`git show <SHA>:scripts/monitoring.dashboard.json > p2.json`). Нет ни снимка, ни SHA —
не откатывать, разобрать в #120. До правки — экспорт **Без diff** (`p2r.json`) и сверка
девяти полей п. 3 с эталоном (код завершения — как в п. 1; если в файле нет всех пяти
графиков с этими названиями, `jq` завершится ошибкой):

```bash
g='[.widgets[].multiSourceChart? // empty | select(.title as $t | ["Cloud Functions: ошибки", "Cloud Functions: ограничения запуска", "Cloud Functions: максимум ожидания в очереди", "Cloud Functions: одновременные вызовы", "Cloud Functions: максимум памяти"] | index($t)) | {title, query: [.targets[].query]} + (if .title == "Cloud Functions: максимум ожидания в очереди" then {axis: .visualizationSettings.yaxisSettings.left.title} else {} end) + (if .title == "Cloud Functions: ошибки" or .title == "Cloud Functions: ограничения запуска" then {} else {description} end)] | sort_by(.title) | if length == 5 then . else error("ожидалось 5 графиков") end'
jq -eS "$g" p2.json > a.json && jq -eS "$g" p2r.json > b.json && diff a.json b.json; echo "exit=$?"
```

`exit=0` — продолжать. Отличие — одно из девяти полей изменили после применения:
не откатывать, diff в #120 (откат затёр бы более свежую правку). Другие поля и графики
эта команда не сравнивает: их отличия — согласованные правки, их не трогать. Вернуть девять
полей п. 3 к значениям из `p1.json` (во встроенном diff только они), **Применить**; до
**Сохранить** — свежий
экспорт `p2s.json` сравнить с `p2r.json` командой п. 3, подставив `p2r.json` вместо
`p1.json` и `p2s.json` вместо `p1b.json`; отличие — не сохранять, diff в #120. Затем
**Сохранить**, перезагрузить; повторный экспорт (`p3.json`)
сравнить с `p1.json` (обе строки выполнить и в новой сессии терминала; код завершения —
как в п. 1):

```bash
f='del(.widgets[].multiSourceChart? | .thresholds?.items[]?.id, .seriesOverrides[]?.id)'
jq -eS "$f" p1.json > a.json && jq -eS "$f" p3.json > b.json && diff a.json b.json; echo "exit=$?"
```

Отличий, кроме согласованных параллельных правок, нет. `p1.json` целиком не загружать:
согласованная правка соседнего графика после экспорта пропала бы. Действующий алерт
`zvenfit_function_runtime_errors` в консоли не менять. Его селектор
`alerts.zvenfit_function_runtime_errors.metricSelector` в Git не откатывать.

- **До слияния** ветку с панелью после отката не сливать. Если её больше не планируют
  выпускать, вынести в отдельный PR к `main` только результат сверки алерта с консолью
  (дословный селектор, связанную документацию и тесты). Изменения панели и
  `dashboard.runtimeErrors` в этот PR не включать.
- **После слияния** полный revert вернул бы в Git старый селектор алерта. Сверить
  `scripts/monitoring.dashboard.json` в `main` с `p3.json`. В отдельном PR вернуть в JSON
  панели только девять полей п. 3 к значениям из `p3.json`. В том же PR восстановить
  в `scripts/monitoring.config.json` селектор `dashboard.runtimeErrors.metricSelector`
  по `query` графика **Cloud Functions: ошибки** из `p3.json` (в формате конфига,
  без пробелов вокруг `=`). Иначе drift-check покажет расхождение в `dashboard`.
  Обновить описания графиков в `docs/monitoring.md` и `knowledge-base/dashboards.md`,
  а также тесты графиков и `dashboard.runtimeErrors.metricSelector`. Проверки алерта сохранить.

### Графики просмотров страниц: откат

Для двух правок из [#121](https://github.com/zvenfit/zvenfit-frontend/issues/121):

- `query` графиков **Просмотры страниц за 5 минут** и **Просмотры страниц по классам трафика**;
- вид плитки **Просмотры страниц за 5 минут**: шаг 5 минут, подписи, дата и время начала
  последней непустой пятиминутки в МСК. Состояние до этой правки — коммит `b8522e5`.

Вторая сделана поверх первой: откат первой возвращает и прежний вид плитки. Команда отката
из [Панели Cloud Functions](#панели-cloud-functions) эти графики не сравнивает.
`p1.json` — экспорт **Без diff** до откатываемой правки, `p2.json` — после сохранения и
перезагрузки панели в последней из них. Нет `p2.json` — взять файл панели из коммита последней
отметки «панель свободна» по #169 в #120
(`git show <SHA>:scripts/monitoring.dashboard.json > p2.json`). Нет `p1.json` для отката вида
плитки — так же взять файл из `b8522e5`. Нет `p1.json` для отката `query` или нет ни
`p2.json`, ни SHA — не откатывать, разобрать в #120.

1. Если панель уже освобождена, снова взять её в
   [#120](https://github.com/zvenfit/zvenfit-frontend/issues/120). Свежий экспорт
   **Без diff** (`p2r.json`) сравнить с применённым состоянием:

   ```bash
   v='["Просмотры страниц за 5 минут", "Просмотры страниц по классам трафика"] as $n | [.widgets[].multiSourceChart? // empty | select(.title as $t | $n | index($t)) | {title, targets, downsampling: [.dataSources[].downsampling], seriesOverrides: [.seriesOverrides[]? | del(.id)], showTitle: .visualizationSettings.tilesSettings?.showTitle?}] | sort_by(.title) | if map(.title) == $n then . else error("нужен ровно один график с каждым названием") end'
   jq -eS "$v" p2.json > a.json && jq -eS "$v" p2r.json > b.json && diff a.json b.json; echo "exit=$?"
   ```

   `exit=0` — продолжать. `exit=1` — графики изменили после применения, `exit=5` — графика
   нет, он повторяется или файл не читается как JSON. При любом коде,
   кроме `0`, не откатывать, diff разобрать в #120.
2. Значения для возврата — `jq "$v" p1.json` (строки уже экранированы для JSON). В
   **Настройки → JSON** вернуть у этих двух графиков только отличающиеся поля: `targets`
   (`query`, подпись и второй запрос со временем), `downsampling` (шаг; в панели
   это объект внутри `dataSources[0]`, без внешних `[ ]` из вывода), `seriesOverrides`
   (формат времени) и `tilesSettings.showTitle` (показ подписей). Во встроенном diff — только
   эти поля, затем **Применить**. `p1.json` целиком не загружать: пропали бы более поздние правки соседних
   графиков.
3. До **Сохранить** — во второй вкладке свежий экспорт **Без diff** рабочей панели
   (`p2s.json`) сравнить с `p2r.json`:

   ```bash
   f='del(.widgets[].multiSourceChart? | .thresholds?.items[]?.id, .seriesOverrides[]?.id)'
   jq -eS "$f" p2r.json > a.json && jq -eS "$f" p2s.json > b.json && diff a.json b.json; echo "exit=$?"
   ```

   `exit=0` — **Сохранить**. Иначе не сохранять, diff в #120.
4. Перезагрузить панель, экспорт — `p3.json`. Команда п. 1 с `p1.json` вместо `p2.json` и
   `p3.json` вместо `p2r.json` даёт `exit=0`; команда п. 3 для `p2r.json` и `p3.json`
   показывает только поля из п. 2. Освободить панель в #120.

После отката вида плитки время пятиминутки не показывается, а на длинном периоде шаг может
быть больше 5 минут, и число — средним. Если ветка с панелью уже слита, отдельным PR
вернуть в Git поля плитки, её описание и тесты, иначе — в этой же ветке до слияния;
`trafficAnalytics` не менять.

После отката `query` оба графика снова читают прежнюю метрику `zvenfit_site_page_views_by_class_5m`
и пусты. Если её уже удалили, откат не нужен: исправлять запросы новых счётчиков.
Ветку с панелью после этого отката не сливать. Если она уже слита — отдельным PR вернуть в Git эти
поля панели, `trafficAnalytics` в `scripts/monitoring.config.json`, описания графиков и тесты.

### Упрощённая политика alert ошибок выполнения

Решение [#124](https://github.com/zvenfit/zvenfit-frontend/issues/124): у `zvenfit_function_runtime_errors` «Применение политик» —
«Упрощенное». Остальные поля правила не меняются. Делается в консоли после слияния PR
с `relaxedPolicy: true`. Очередь [#120](https://github.com/zvenfit/zvenfit-frontend/issues/120)
не нужна: панель не меняется.

Проверка сохранённого режима (пп. 1, 3, 4): перезагрузить страницу alert, прочитать
«Применение политик» и записать значение в #124; затем снять свежий снимок для drift-check
([правила снимка](monitoring.md#read-only-drift-check)) и в актуальном `main` (`git pull`)
запустить `npm run check:monitoring-drift -- --snapshot <снимок>`. Строки drift-check других
ресурсов к этой правке не относятся. Сообщение
`… has relaxedPolicy=… and relaxedPolicyMode=…` (код `2`) — в снимке конфликт полей режима:
оставить в снимке одно поле из свежего ответа консоли и запустить снова.

1. До правки открыть alert и записать в #124 текущие значения всех полей из п. 3 и
   «Применение политик» (ожидается «Строгое»). Если там уже «Упрощенное» — ничего не
   менять: выполнить проверку сохранённого режима (ожидается «Упрощенное», drift-check —
   как в п. 3) и написать результат в #124.
2. **Редактировать** → «Применение политик» → «Упрощенное» → **Сохранить**. Другие поля не
   трогать.
3. Проверка сохранённого режима: ожидается «Упрощенное». Сверить с конфигом: запрос как в
   [Панели Cloud Functions](#панели-cloud-functions), `max`, Warning `> 0`, Alarm `> 0.5`, окно
   5 мин, задержка 30 с, «Отсутствие метрик по селектору» — `OK`, «Отсутствие точек в окне
   вычисления» — `OK`, без прореживания, `CRITICAL`, метки, разложение по `resource_id`,
   каналы Telegram и Email, статусы, повтор 30 мин — и с записью п. 1. Любое отличие, кроме
   «Применение политик», — вернуть это поле по записи п. 1, затем откат по п. 4 и запись в
   #124. Drift-check по свежему снимку покажет у этого alert только строку
   `alerts.zvenfit_function_runtime_errors.groupNotifications` (см.
   [Панели Cloud Functions](#панели-cloud-functions)). Если после перезагрузки «Строгое» —
   изменение не сохранилось: повторить п. 2 один раз; не сохранилось и после повтора —
   запись в #124. Если на странице «Упрощенное», а drift-check показывает
   `alerts.zvenfit_function_runtime_errors.relaxedPolicy: expected true, received false` —
   проверить, что поле режима перенесено в снимок; консоль не трогать.
4. **Откат:** то же поле → «Строгое» → **Сохранить**, затем проверка сохранённого режима:
   ожидается «Строгое»; до слияния PR отката drift-check покажет у этого alert строки
   `alerts.zvenfit_function_runtime_errors.relaxedPolicy: expected true, received false` и
   `groupNotifications`. Иначе повторить откат один раз, затем запись в #124. Затем
   отдельный PR, который убирает `relaxedPolicy` у этого alert в
   `scripts/monitoring.config.json`, тесты и документацию (этот раздел,
   [`monitoring.md`](monitoring.md#alerts) и снимок drift-check); после его слияния
   drift-check по свежему снимку — только строка `groupNotifications`.

Упрощённая политика не гарантирует `Alarm` на каждую ошибку (18.12.2026 на стенде одна
точка прошла без `Alarm`, [`monitoring.md`](monitoring.md#alerts)), поэтому график
**Cloud Functions: ошибки** по-прежнему проверяется отдельно.

### Две ветки alert серверных ошибок расписания

Решение [#124](https://github.com/zvenfit/zvenfit-frontend/issues/124#issuecomment-7839657446):
alert `zvenfit_schedule_runtime_errors` читает два агрегата —
`zvenfit_schedule_runtime_errors_1m` (системные `ERROR`) и `zvenfit_schedule_error_fields_1m`
(системные строки с `errorType`/`errorMessage`, не `ERROR`) — двумя рядами без суммы, с
упрощённым применением политик. Делается в консоли после слияния PR.

Порядок переключения в production:

При сверке до слияния или заменяющей её проверке после слияния открыть первую
карточку и отдельно сверить итоговую метрику. Drift-check не проверяет её выходные
метки. Ожидаются `project` и `cluster` из запроса alert в Git, `service="logging_aggregates"`
и ровно `name="zvenfit_schedule_runtime_errors_1m"` без группировки
([раздел 11, п. 4](monitoring.md#11-schedule-client-cancellations)).
При расхождении ничего не менять, записать его в #123 и согласовать переход отдельно.

- **До слияния PR** сверить в консоли карточку `zvenfit_schedule_runtime_errors_1m` и
  alert с конфигурацией `main` после слияния
  [#161](https://github.com/zvenfit/zvenfit-frontend/pull/161): снять свежий снимок
  (у этого alert — `metricId`, [правила снимка](monitoring.md#read-only-drift-check)) и
  запустить drift-check в актуальном `main`. Ожидается: у карточки и alert строк
  drift-check нет — карточка без группировки, запрос с одним `name`, без фильтра по
  `resource_id` или `meta.*` и без разложения
  ([16.12.2026 в production-запросе ещё был `resource_id`](https://github.com/zvenfit/zvenfit-frontend/issues/123#issuecomment-7778492261)).
  Совпало — записать в #124. Осталась группировка, фильтр по `resource_id` или
  другое неожиданное расхождение — ничего не менять, записать состояние в #123 и
  согласовать переход отдельно. Если сверку до слияния не сделали, её заменяет
  drift-check после слияния: у карточки строк нет, у alert — только строки из
  описания ниже. Запрос alert при этом проверить по условиям п. 1 "Правка live-карточек
  10 и 11" ([раздел 11](monitoring.md#11-schedule-client-cancellations)). Есть другой
  фильтр, разложение или отличие, кроме исключения для #162, — ничего не менять,
  написать в #123.
- **После слияния PR**, если сверка до слияния или заменившая её проверка подтвердила
  готовность первой ветки, — шаги 1–3 ниже: создать и проверить второй агрегат, затем
  запрос alert и "Упрощенное" одним сохранением.
- **После переключения** — шаг 4 ниже: сохранённые настройки и drift-check. При первом
  подходящем событии — строке одной из веток (системная `ERROR`, кроме `Code: 499`, или
  системная строка с `errorType`/`errorMessage`) у production-функции расписания —
  проверить прохождение сигнала: строка в логах → точка агрегата → `Alarm` →
  уведомление; результат — в #124.

Ожидаемое состояние консоли. После слияния PR Git описывает столбец «После включения»,
поэтому до правки консоль от Git отличается — это ожидаемо.

| Что | До изменений | После включения | После отката |
| --- | --- | --- | --- |
| Карточка `zvenfit_schedule_error_fields_1m` | нет | есть, поля как в Git | нет |
| Запрос alert | `name="zvenfit_schedule_runtime_errors_1m"` | оба `name` (п. 3) | `name="zvenfit_schedule_runtime_errors_1m"` |
| «Применение политик» | «Строгое» | «Упрощенное» | «Строгое» |
| Остальные поля alert | как в записи п. 1 | как в записи п. 1 | как в записи п. 1 |
| Drift-check в актуальном `main` | строки этого alert и агрегата (ниже) | строк этого alert и агрегата нет | те же строки до слияния PR отката, после него — нет |

Строки drift-check в состоянии без второй ветки: `logMetrics.zvenfit_schedule_error_fields_1m:
missing in live snapshot` и у `alerts.zvenfit_schedule_runtime_errors` — `metricId`,
`metricIds`, `metricSelector`, `relaxedPolicy`. Снимок до включения и после отката
записывается с `metricId` первого агрегата, после включения — с `metricIds` обоих
([правила снимка](monitoring.md#read-only-drift-check)). Строки других ресурсов (например, `groupNotifications` у
`zvenfit_function_runtime_errors`) к этой правке не относятся. Остальные поля alert: `max`, Warning `> 0`,
Alarm `> 0.5`, окно 5 мин, задержка 3 мин, «Отсутствие метрик по селектору» — `OK`, метки,
каналы, статусы и повтор.

Проверка сохранённого состояния (пп. 1, 4, 5): перезагрузить страницу alert и открыть
заново карточку `zvenfit_schedule_error_fields_1m` (или убедиться, что её нет в списке),
записать в #124 запрос, «Применение политик» и остальные поля; снять свежий снимок
([правила снимка](monitoring.md#read-only-drift-check)) и в актуальном `main` (`git pull`)
запустить `npm run check:monitoring-drift -- --snapshot <снимок>`. Сравнить со столбцом
таблицы.

1. До правки записать в #124 карточку `zvenfit_schedule_runtime_errors_1m` и все поля alert.
   Ожидается столбец «До изменений». Если уже «После включения» — ничего не менять:
   выполнить проверку сохранённого состояния и написать результат в #124. Любое другое
   отличие (в том числе карточка есть, а запрос прежний) — ничего не менять, написать в #124.
2. **Метрики по логам** → **Создать**: название и ID `zvenfit_schedule_error_fields_1m`,
   селектор логов — строкой из [готовых селекторов](#готовые-селекторы-raw-logs)
   («Системные строки расписания с полями ошибки»), `count`, окно 1 минута, без
   группировки, итоговая метрика —
   `{project="folder__b1ge1e4iopttj79hfdfm", cluster="default", service="logging_aggregates", name="zvenfit_schedule_error_fields_1m"}`.
   В превью селектора за последние дни должно быть 0 или несколько строк расписания с
   полями ошибки; ошибка запроса — остановиться и написать в #124. После сохранения
   открыть карточку заново и сверить селектор, окно, функцию, группировку и итоговую
   метрику с Git; при расхождении исправить до правки alert.
3. Alert `zvenfit_schedule_runtime_errors` → **Редактировать**: запрос —
   `{project="folder__b1ge1e4iopttj79hfdfm", cluster="default", service="logging_aggregates", name="zvenfit_schedule_runtime_errors_1m|zvenfit_schedule_error_fields_1m"}`; «Применение политик» — «Упрощенное». Другие поля не трогать. **Сохранить**.
4. Проверка сохранённого состояния: ожидается столбец «После включения». Запрос или
   режим не сохранились — повторить п. 3 один раз; не сохранились и после повтора —
   откат по п. 5 и запись в #124. Отличается другое поле — вернуть его по записи п. 1,
   затем откат по п. 5 и запись в #124.
5. **Откат:** вернуть запрос alert на `name="zvenfit_schedule_runtime_errors_1m"` и
   "Строгое", **Сохранить**. Перезагрузить страницу alert и убедиться, что сохранились
   запрос с одним `name` и "Строгое". Запрос или режим не сохранились — повторить один
   раз; не сохранились и после повтора — карточку `zvenfit_schedule_error_fields_1m` не
   удалять, написать в #124. Сохранились — удалить карточку `zvenfit_schedule_error_fields_1m`, затем проверка
   сохранённого состояния: ожидается столбец "После отката", результат — в #124.
   Не совпало — PR не открывать. Совпало — отдельный PR:
   в `scripts/monitoring.config.json` убрать агрегат и `relaxedPolicy`, вернуть
   `metricId` и запрос с одним `name`; убрать агрегат из
   `scripts/verify-schedule-function-id.cjs` (иначе деплой расписания остановится);
   тесты и документацию.

Строк с полями ошибки может не быть и при настоящей ошибке: системные строки
приходят не от всех вызовов ([раздел 10](monitoring.md#10-schedule-runtime-errors)).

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

В [конфигурации мониторинга](../scripts/monitoring.config.json) тринадцать агрегатов читают
`__serverless-functions__`: `zvenfit_lead_storage_errors_v2_1m`,
`zvenfit_telegram_delivery_failed_v2_1m`, `zvenfit_retry_worker_deferred_v2_1m`,
`zvenfit_retry_worker_log_heartbeat_v2_1m`,
`zvenfit_fitbase_errors_5m`, `zvenfit_schedule_runtime_errors_1m`,
`zvenfit_schedule_error_fields_1m`,
`zvenfit_schedule_client_cancellations_5m` и пять счётчиков
[просмотров](monitoring.md#12-site-page-views). Остальные метрики по логам пока читают
`service="default"` и фильтруют по `meta.*`. За проверенный период в этом источнике
нет записей. Селекторы ниже предназначены для ручного поиска. Порядок обновления
агрегатов описан в [monitoring.md](monitoring.md).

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

Технический трафик сайта (production):

```text
{project="folder__b1ge1e4iopttj79hfdfm", cluster="default", service="__serverless-functions__", source="user", message="site_page_view", resource_id="d4e78qoqhjlgnpo9l5d8"}
```

Селектор уже содержит `message="site_page_view"`. Для одного класса добавляется только
`meta.stream_name="<класс>"`, второй `message` не нужен.

К селекторам заявок и расписания с `source="user"` добавляется `message="<событие>"` или
`level`; значения полей приложения ищутся подстрокой в `meta.json_payload`. Безопасные диагностические поля ошибки внутри payload:
`error_type`, `error_code`, `retriable`, `upstream_status`, `stack_fingerprint`.
Имена, телефоны, request/response body, authorization headers и секреты в
application logs не записываются. 30.11.2026 запрос с подстрокой
`zvenfit-lead-intake` и `message="retry_worker_completed"` вернул только записи
`resource_id="d4ea7c6tcac97hu62rab"`, без ZvenFit Estetika; тот же компонент
пишет staging-функция. Селектор с `resource_id` и `source="user"` проверен
01.12.2026 (п. 2 [проверки свежести](#проверка-свежести-retry-worker)). Селектор
расписания с `resource_id="d4e80noc1hjn2g8u0beq"` проверялся только с
`source="system"` ([#123](https://github.com/zvenfit/zvenfit-frontend/issues/123)): записи
приложения функция пишет только при ошибке. С `source="user"` и `message`
селектор `zvenfit_fitbase_errors_5m` проверен на функции стенда
([#122](https://github.com/zvenfit/zvenfit-frontend/issues/122#issuecomment-7516413220)).

Необработанные runtime-ошибки расписания:

```text
{project="folder__b1ge1e4iopttj79hfdfm", cluster="default", service="__serverless-functions__", resource_id="d4e80noc1hjn2g8u0beq", source="system", level="ERROR", message!=*"Code: 499"}
```

Системные строки расписания с полями ошибки (не `ERROR`):

```text
{project="folder__b1ge1e4iopttj79hfdfm", cluster="default", service="__serverless-functions__", resource_id="d4e80noc1hjn2g8u0beq", source="system", level!="ERROR", message=*"errorType|errorMessage"}
```

Клиентские отмены расписания:

```text
{project="folder__b1ge1e4iopttj79hfdfm", cluster="default", service="__serverless-functions__", resource_id="d4e80noc1hjn2g8u0beq", source="system", level="ERROR", message=*"Code: 499"}
```

Это селекторы агрегатов `zvenfit_schedule_runtime_errors_1m`,
`zvenfit_schedule_error_fields_1m` и `zvenfit_schedule_client_cancellations_5m`
([`monitoring.md`](monitoring.md#10-schedule-runtime-errors), разделы 10–11).
Найденная отмена 25.11.2026 19:07 МСК пришла с `source="system"`. Без
`source="system"` в выборку попадут ERROR приложения (`fitbase_schedule_error`),
которые считает отдельная метрика ([#123](https://github.com/zvenfit/zvenfit-frontend/issues/123)).
С `message="Code: 499"` строки отмены не найти: `=` сравнивает всё значение,
`=*` ищет подстроку. Пустая выборка не доказывает, что ошибок не было: системные
строки приходят не от всех вызовов.
Synthetic smoke records помечаются `"synthetic":true` и
`"source":"monitoring-smoke-test"` внутри payload.

## Runtime-ошибки и лимиты по функциям

| Функция | Runtime-сигнал | Где видна функция | Paging |
| --- | --- | --- | --- |
| `zvenfit-telegram-lead` | managed `functions_errors` | subalert `resource_id=zvenfit-telegram-lead` | `zvenfit_function_runtime_errors` |
| `zvenfit-fitbase-schedule` | managed `functions_errors`; дополнительно `zvenfit_fitbase_errors_5m` для обработанных ошибок и `zvenfit_schedule_runtime_errors_1m` с `zvenfit_schedule_error_fields_1m` для необработанных (пробел в наблюдении, [`monitoring.md`](monitoring.md#10-schedule-runtime-errors)) | subalert `resource_id=zvenfit-fitbase-schedule` | общий runtime multialert плюс два schedule application/runtime alerts |
| `zvenfit-site-traffic` | managed `functions_errors` | subalert `resource_id=zvenfit-site-traffic` | `zvenfit_function_runtime_errors` |

Runtime errors и throttling всех трёх функций покрывают два multialert-а,
разложенных по `resource_id`; уведомление показывает конкретную функцию. Группировка
уведомлений в Git включена, в консоли не подтверждена (см. «Панели Cloud Functions»).
Queue, inflight, memory и duration также разделены по `resource_id` и используются как
диагностические графики.
Runtime-error multialert агрегирует managed `functions_errors` через `max` за 5 минут:
повторные `DGAUGE`-точки не выглядят как несколько независимых invocation. По порогу одна
ошибка даёт `Alarm` при вычислении, если точка попала в окно, но 10.12.2026 точка `1`
оставила alert в `OK`. По пересчёту 15.12.2026 — из-за ряда прежней версии без точек: при
строгом применении политик он даёт `OK` всему вычислению
([`monitoring.md`](monitoring.md#alerts)). Поэтому alert переводится на упрощённое
применение политик
([Упрощённая политика alert ошибок выполнения](#упрощённая-политика-alert-ошибок-выполнения)).
Число упавших invocation можно оценить по системным Request ID в raw logs, но 01.12.2026 поиск системных `REPORT` нашёл их не для
всех вызовов, поэтому оценка неполная.
Основной latency-график строит p95 из managed `duration_ms_histogram`; max duration
на production-борде заменён, чтобы единичный выброс не искажал основной сигнал. Log-derived
`zvenfit_retry_worker_log_heartbeat_v2_1m` — основной независимый от OTLP paging-
сигнал активности retry-worker; direct gauge остаётся диагностическим. Другие
агрегаты по логам с `service="default"` пока пусты, см. [проверку свежести](#проверка-свежести-retry-worker).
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
первый ответ `AttachSession`. Последнюю ошибку SDK при итоговом исчерпании бюджета
`ydb_operation_failed` пишет в `sdk_error` с версии, в которую вошёл
[#140](https://github.com/zvenfit/zvenfit-frontend/issues/140); в записях семи
запусков этого разбора такого поля нет. Для диагностики достаточно RPC-фазы, длительности, статуса,
параметров бюджета и состояния пула; SQL, параметры заявки, токены и полные
тексты ошибок логировать не нужно. Увеличение таймаута/пула или сброс общего
driver по каждому таймауту не обоснованы собранными данными. Этот разбор не
меняет YDB-код, настройки облака или порядок релиза исправления OTLP. Шаг
зафиксирован в [`TODO.md`](../TODO.md), раздел «Infra / DX».

### Стенд ошибок расписания

Для проверки `fitbase_schedule_misconfigured` и `fitbase_schedule_error` от
записи до агрегата ([#122](https://github.com/zvenfit/zvenfit-frontend/issues/122))
используется приватная функция стенда в каталоге staging, см.
[артефакты](backend-architecture.md#артефакты). Порядок:

1. Администратор создаёт функцию `zvenfit-fitbase-schedule-stand` без
   `functionInvoker`-привязок.
2. Три деплоя `DEPLOYMENT_ENVIRONMENT=stand FUNCTION_INVOKER_MODE=private` с
   `STAND_FAULT=provider`, `schedule`, `none` дают версии с тегами
   `stand-provider` (HTTP 500), `stand-schedule` (HTTP 502), `stand-none` (HTTP 200).
3. Временная метрика по логам в проекте staging — селектор рабочего
   `zvenfit_fitbase_errors_5m` с каталогом staging и облачным ID функции стенда
   (не имя) в `resource_id`: `service="__serverless-functions__"`, `source="user"`,
   `message="fitbase_schedule_error|fitbase_schedule_misconfigured"`; count,
   окно 5 мин, без группировки (меток `meta.application`, `meta.environment`,
   `meta.service` у записей в `__serverless-functions__` нет). Записи стенда
   несут `environment: "stand"` внутри `meta.json_payload`; селектор по нему не
   фильтрует.
4. Вызовы из терминала авторизованным HTTPS GET по тегу версии, по одному на
   отдельное 5-минутное окно: сначала `stand-provider` и `stand-schedule`, затем
   `stand-none`. Статус, `X-Request-Id` и длительность берутся из того же
   запроса:

   ```bash
   FUNCTION_ID=<облачный ID функции стенда>
   TAG=stand-provider   # затем stand-schedule, stand-none
   curl -sS -o "body-${TAG}.json" -D "headers-${TAG}.txt" \
     -w "status=%{http_code} duration_s=%{time_total}\n" \
     -H "Authorization: Bearer $(yc iam create-token)" \
     "https://functions.yandexcloud.net/${FUNCTION_ID}?tag=${TAG}"; echo "curl_exit=$?"
   grep -i '^x-request-id' "headers-${TAG}.txt"
   ```

   Вызов без параметров запрашивает расписание по умолчанию. 405 (не GET) и
   400 (обратный диапазон, например `?tag=${TAG}&from=2026-12-10&to=2026-12-01`)
   не пишут событий и не засчитываются. Неразобранная дата (`from=bad`) не даёт
   400: обработчик подставляет дату по умолчанию, и `stand-provider` запишет
   лишнее `fitbase_schedule_misconfigured`, а `stand-schedule` — лишнее
   `fitbase_schedule_error`.

5. Для 500 и 502: запись по `request_id` с нужным `message` и `error_code`
   (`stand_provider_fault` / `stand_schedule_fault`) и одна точка `1` не позже
   3 мин после окна. Для 200: статус 200, `count > 0`, ни записи, ни точки.
6. В #122 записать по каждому вызову: тег и `version_id`, фактический
   `execution_timeout` этой версии
   (`yc serverless function version get-by-tag --folder-id <каталог staging> --function-name zvenfit-fitbase-schedule-stand --tag <тег>`),
   `request_id` (`X-Request-Id`), время, статус, длительность ответа, запись,
   точку. Длительность 500 и 502 — обе ветки пишут в stdout — сравнить с
   `execution_timeout`.
7. После приёмки #122 и проверки сбоев среды выполнения (ниже) администратор
   удаляет временные метрики, временный alert и функцию стенда; код стенда остаётся для повторной
   проверки.

#### Сбои среды выполнения

Для таблицы сценариев ошибок выполнения расписания
([#123](https://github.com/zvenfit/zvenfit-frontend/issues/123)) — та же функция
стенда, порядок такой же, как выше. Если функцию уже удалили (п. 7), её создают
заново по п. 1, и в селекторах ниже — облачный ID новой функции.

1. Деплои с `STAND_FAULT=timeout`, `oom`, `init` дают версии с тегами
   `stand-timeout` (ждёт 45 с), `stand-oom` (заполняет 512 МБ буферов) и
   `stand-init` (исключение при загрузке модуля). Среда, память и тайм-аут версии —
   как у production (`nodejs22`, 128 МБ, 15 с): с `YC_SCHEDULE_RUNTIME`,
   `YC_SCHEDULE_MEMORY` или `YC_SCHEDULE_TIMEOUT` деплой стенда не запускается.
   При ошибке `version create` для `stand-init` записать диагностику `yc`.
   Только сообщение `stand: module initialisation failure` подтверждает, что
   исключение из модуля произошло при деплое. При другой ошибке записать
   «версия не создана, сценарий не проверен». В обоих случаях пропустить вызов
   этого тега, чтобы случайно не вызвать прежнюю версию.
2. Три временные метрики по логам в проекте staging — селекторы
   `zvenfit_schedule_runtime_errors_1m`, `zvenfit_schedule_error_fields_1m` и
   `zvenfit_schedule_client_cancellations_5m` из `scripts/monitoring.config.json`
   дословно, заменены только `project` и `resource_id` (каталог staging и облачный ID
   функции стенда); `count`, без группировки:

   ```text
   {project="folder__<ID каталога staging>", cluster="default", service="__serverless-functions__", resource_id="<облачный ID функции стенда>", source="system", level="ERROR", message!=*"Code: 499"}
   {project="folder__<ID каталога staging>", cluster="default", service="__serverless-functions__", resource_id="<облачный ID функции стенда>", source="system", level!="ERROR", message=*"errorType|errorMessage"}
   {project="folder__<ID каталога staging>", cluster="default", service="__serverless-functions__", resource_id="<облачный ID функции стенда>", source="system", level="ERROR", message=*"Code: 499"}
   ```

   Первая — ветка 1 alert (системные `ERROR`, окно 1 мин), вторая — ветка 2 (строки с
   полями ошибки не уровня `ERROR`, окно 1 мин), третья — отмены (окно 5 мин).
   Так на стенде проверяется ровно тот фильтр, что в production.
   Временный alert в проекте staging — копия `zvenfit_schedule_runtime_errors` по
   `scripts/monitoring.config.json`: запрос с `name` первой и второй временных метрик
   через `|` и каталогом staging, `max`, Warning `> 0`, Alarm `> 0.5`, окно 5 мин,
   задержка 3 мин, «Отсутствие метрик по селектору» — `OK`, «Применение политик» —
   «Упрощенное», канал — только Telegram-канал уведомлений staging. После сохранения
   перезагрузить страницу alert и сверить запрос и «Применение политик».
   После сохранения открыть все три карточки заново и сверить селекторы и параметры
   агрегации. У каждой итоговой метрики проверить `project="folder__<ID каталога staging>"`,
   `cluster="default"`, `service="logging_aggregates"` и `name` своей временной
   метрики. При расхождении исправить карточку и повторить проверку до вызовов.
   Селектор п. 4 без `source` должен находить строки функции стенда (сборка версий,
   прошлые вызовы): каталог и ID верны. Ни одной строки — сверить `project` и
   `resource_id`: с неверным селектором пустой результат пп. 4–8 ничего не доказывает.
3. Вызовы — командой из п. 4 выше с добавленным `--max-time`, по одному на
   отдельное 5-минутное окно по сетке МСК (`[12:00, 12:05)`, `[12:05, 12:10)` и так
   далее), не позже чем за минуту до его конца:
   `stand-timeout`, `stand-oom`, `stand-init` с `--max-time 60`; затем отмена —
   `stand-timeout` с `--max-time 3` и `cancel` вместо `${TAG}` в именах файлов:
   клиент закрывает соединение, пока функция работает (`stand-none` отвечает
   раньше, чем клиент успевает оборвать запрос). Ответ `stand_timeout_not_reached`
   или `stand_oom_not_reached` означает, что платформа не остановила вызов и нужный
   сбой не воспроизведён. При `status=000` клиент не получил HTTP-статус. Запуск
   функции, вид сбоя и прохождение сигнала проверить отдельно по пп. 4–7.
   По каждому вызову записать `curl_exit` (печатается сразу после `curl`,
   до `grep`) и текст ошибки `curl`. `status=000` бывает и при обрыве клиентом (код 28 —
   истёк `--max-time`), и при ошибке DNS или соединения, когда функция не
   запускалась. Код 28 подтверждает только истечение таймера клиента: запуск
   функции и системную строку `Code: 499` записывать отдельно, по п. 6. У отмены
   ожидаемы `status=000`, длительность около 3 с, ответа и `X-Request-Id` нет.
   Проверки alert не пересекаются: следующий вызов, включая `stand-schedule` из
   п. 8, — в окне сетки, которое начинается не раньше чем через 8 мин после конца
   окна предыдущего вызова (окно alert 5 мин и задержка 3 мин; после `[12:00, 12:05)`
   — не раньше `[12:15, 12:20)`), и только после `OK` временного alert в истории
   вычислений. Иначе сбои в соседних окнах (например, в 12:04 и 12:05) могут дать
   один общий `Alarm` вместо двух пар `Alarm` → `OK`, а тревога предыдущей пробы
   может попасть в проверку отмены п. 7. У отмены те же 8 мин после её окна — часть
   проверки п. 7.
4. По каждому вызову raw logs без `level` и `message`:
   `{project="folder__<ID каталога staging>", cluster="default", service="__serverless-functions__", resource_id="<облачный ID функции стенда>", source="system"}`
   за окно вызова. `request_id` — из `X-Request-Id`, без него — из строк окна:
   других вызовов функции в окне нет. Записать все системные строки с этим
   `request_id`: уровень и текст сообщения (без IP и User-Agent), есть ли
   START/END/REPORT. Уровень `FATAL` или `WARN` первая и третья временные метрики не
   считают, вторая считает, если в строке есть `errorType` или `errorMessage` — так
   и записать. Строка `stand-oom` с `RangeError: Array buffer allocation failed` —
   исключение в обработчике (память не выделена, процесс не остановлен), а не
   остановка по лимиту памяти; записать, какой исход.
5. Точки трёх временных метрик — не позже 3 мин после окна; точки нет — ещё раз
   через 30 мин (агрегат пересчитывает поздние логи за 30 мин). Сумма точек
   метрики за окно вызова равна числу строк п. 4 под её селектором: сколько строк
   `ERROR` платформа пишет на один сбой, неизвестно. По селекторам строка `ERROR` с
   `Code: 499` попадает только в третью метрику, другая `ERROR` — только в первую,
   системная строка не уровня `ERROR` с `errorType` или `errorMessage` — только во
   вторую.
   [Документация Cloud Functions](https://yandex.cloud/ru/docs/functions/concepts/function)
   описывает завершение обработки вызова при разрыве соединения клиентом, но не
   говорит, пишет ли платформа строку `Code: 499` и не бывает ли у отмены строки
   тайм-аута: у отмены записать все три метрики. Две попытки отмены 14.12.2026
   запуск не подтвердили ([отчёт в #123](https://github.com/zvenfit/zvenfit-frontend/issues/123#issuecomment-7703281112)); повтор — по п. 6.
   Временный alert п. 2: записать фактические переходы `Alarm` и `OK` (история
   вычислений) и сообщения в Telegram-канале staging. На сбой с точкой первой или второй
   метрики ожидается одна пара `Alarm` → `OK` без дублей. В превью запроса alert за
   то же окно записать время и значение каждой точки и сверить их с агрегатами.
   Для отмен взять `metricSelector` алерта `zvenfit_schedule_cancellations` из
   `scripts/monitoring.config.json`, заменить только `project` и `name` на каталог
   staging и имя третьей временной метрики. Сверить четыре метки с её итоговой
   метрикой и выполнить запрос в превью за то же окно. Сверить время и значение
   каждой точки с третьим агрегатом. Сохранять отдельный alert для этого не нужно.
   Отдельно записать `functions_errors`
   функции стенда по `version_id` за то же окно: исходные точки («Без прореживания»)
   с начала окна до `:30` минуты после его конца включительно — для окна
   `[12:00, 12:05)` с 12:00:00 по 12:05:30. Пару в 12:00 (она за 11:59) отбросить.
   Запуск в 12:04 даёт пару в 12:05:00 и 12:05:30, нужны обе. Пару в `:00` и `:30`
   одной минуты с одним значением считать один раз; разные значения или точка без
   пары — как в п. 6. Окно для логов и агрегатов не
   расширять.
6. Строк вызова нет — сначала подтвердить, что функция вообще запускалась:
   `functions_started` функции стенда по `version_id` этой версии за окно вызова,
   исходные точки («Без прореживания») с теми же границами чтения, что в п. 5
   (для `[12:00, 12:05)` — с 12:00:00 по 12:05:30, пару в 12:00 отбросить). Значение
   за минуту пишется дважды, в `:00` и `:30` следующей минуты: одиночный запуск —
   пара по `1`: один запуск, а не два
   ([#123](https://github.com/zvenfit/zvenfit-frontend/issues/123#issuecomment-7778492261)).
   Разные значения в паре или точка без пары — записать точки как есть; число
   запусков неизвестно, результат неоднозначный. Если счётчик не подтверждает
   запуск, записать
   «запуск не подтверждён» и ошибку `curl`, если она была. Если в этом окне
   был ровно один запуск и других запросов к версии не было, считать запуск
   подтверждённым независимо от исхода `curl`. При неоднозначном результате
   выбрать новое изолированное окно. Если запуск подтверждён, а строк нет,
   повторить вызов в новом окне. Всего до трёх попыток, каждую записать.
   Если есть хотя бы один подтверждённый запуск и у всех подтверждённых запусков
   отсутствуют строки, зафиксировать пропуск строк (обращение VA466482).
   START/END/REPORT есть, а
   строки сбоя нет — записать именно так. У отмены отдельно записать, была ли
   системная строка с `Code: 499`.
7. Отмены без ложной тревоги. У отмены со строкой `Code: 499` ожидается точка только
   третьей метрики: в превью селекторы первой и второй метрик за окно отмены — 0 строк,
   временный alert за окно и следующие 8 мин — без `Alarm`. Если строки `Code: 499` на
   стенде нет (как 14.12.2026), проверить селекторы на известной строке production
   25.11.2026 19:07 МСК поиском raw logs, только чтение, пока окно в хранении
   (иначе записать «не проверено»): селекторы
   `zvenfit_schedule_runtime_errors_1m` и `zvenfit_schedule_error_fields_1m` из
   `scripts/monitoring.config.json` за 19:05–19:10 МСК — 0 строк,
   `zvenfit_schedule_client_cancellations_5m` — 1. Записать, каким способом проверено.
   Проверка старой строки подтверждает только селекторы. Для приёмки отмены нужна
   свежая строка, точка третьей метрики и совпадение с запросом алерта отмен из п. 5.
8. Отрицательный контроль, в отдельном окне. Сначала проверить, что у функции есть
   версия с тегом `stand-schedule` (на заново созданной функции её нет — подготовить
   по п. 2 выше). Затем вызов `stand-schedule` (прикладная
   ошибка, HTTP 502). Подтвердить его строку `fitbase_schedule_error` с
   `source="user"`, `level="ERROR"` по `request_id`, затем в превью все три полных
   селектора п. 2 за это окно: ни один не находит эту строку (число строк 0, а не
   только отсутствие точки); временный alert за окно и следующие 8 мин — без `Alarm`.
9. В #123 записать по каждому вызову: тег, `version_id`, среду, память и
   `execution_timeout` версии (команда п. 6 выше), `request_id` и откуда он взят,
   время (МСК), статус, длительность (у тайм-аута — сравнить с
   `execution_timeout`), тело ответа, системные строки, точки трёх метрик, переходы
   и сообщения временного alert, результат превью алерта отмен и `functions_errors`.
   Для повторной проверки двух рядов отдельно отметить три случая по фактическим
   точкам: только первая ветка, только вторая и обе вместе. Для каждого сверить одну
   пару `Alarm` → `OK` и уведомления по п. 5. Если случай не воспроизвели, записать
   «не проверено» для этого прогона. Например, 18.12 только первую ветку дал
   [слишком большой ответ](https://github.com/zvenfit/zvenfit-frontend/issues/124#issuecomment-7839345826).
   В списке вызовов п. 3 отдельного тега для него нет.
   Обновить [таблицу сценариев](monitoring.md#10-schedule-runtime-errors).
   После завершения обеих проверок выполнить п. 7 раздела «Стенд ошибок расписания».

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
В `sdk_error` той же записи — `error_code`, `status_code` и `phase` последней ошибки SDK.
Если наверху `phase_source=active_trace`, время вышло во время этой фазы; сколько она
длилась, видно по верхнему `failed_phase_duration_ms`. Нет `sdk_error` — попытка зависла
или SDK сообщил только об отмене; в записях до
[#140](https://github.com/zvenfit/zvenfit-frontend/issues/140) и при
`phase=client_preparation` этого поля нет.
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
   Для `zvenfit_monium_metrics_failures`, `zvenfit_ydb_retries` и
   `zvenfit_slow_ydb_operations` ожидается только одно email-уведомление: Telegram и
   повторная отправка для них намеренно отключены.

Empty event graph при зелёном alert — нормальное состояние. Зелёный
`zvenfit_schedule_runtime_errors` не доказывает, что ошибок выполнения расписания
не было: [пробел в наблюдении](monitoring.md#10-schedule-runtime-errors). Порог не ослабляется
по одному шумному срабатыванию: сначала проверяются raw logs, series, окно и
delay, затем desired state, тесты и live drift.

## Проверка свежести retry-worker

Retry-worker вызывается таймер-триггером `zvenfit-lead-telegram-retry` примерно
раз в минуту, досылает заявки в Telegram и пишет `retry_worker_completed`.
По замыслу остановку ловит alert `ZvenFit · Retry-worker: нет активности`
(`No data = Alarm`). До [#120](https://github.com/zvenfit/zvenfit-frontend/issues/120)
его агрегат `zvenfit_retry_worker_log_heartbeat_1m` читал `service="default"` и
`meta.*`, поэтому alert стоял в `Alarm` с `No metrics found by selectors` и
настоящую остановку не отличал. В [#120](https://github.com/zvenfit/zvenfit-frontend/issues/120)
alert переключён на агрегат `zvenfit_retry_worker_log_heartbeat_v2_1m`, который
считает записи функции в `__serverless-functions__`. До
подтверждения восстановления alert (см. [«Окончание ручного контроля»](#окончание-ручного-контроля))
свежесть предлагается проверять вручную. Ответственный и частота согласуются в
[#118](https://github.com/zvenfit/zvenfit-frontend/issues/118); предложение —
владелец monitoring, раз в сутки. Суточная проверка находит только длительную
остановку, короткие пропуски таймера видны лишь задним числом по логам.

### Что смотреть

1. **Таймер.** Консоль: Cloud Functions → Триггеры → `zvenfit-lead-telegram-retry`
   (ID `a1smkp9ng1f4g9vqgm7u`) → Мониторинг, окно не больше часа. Норма: статус
   Active, Read events около `1/60 ≈ 0.017/с` без провалов до нуля, на графиках
   ошибок вызова и DLQ — «Нет данных». События триггера — единственный сигнал,
   который не даёт резерв.
2. **Логи worker.** Raw logs за последний час:

   ```text
   {project="folder__b1ge1e4iopttj79hfdfm", cluster="default", service="__serverless-functions__", resource_id="d4ea7c6tcac97hu62rab", source="user", message="retry_worker_completed"}
   ```

   `resource_id` — облачный ID production-функции `zvenfit-telegram-lead`: тот же
   компонент пишет staging-функция, поэтому поиск по подстроке не годится. Записи
   идут примерно раз в минуту, в отдельной минуте записи может не быть. Если
   функцию пересоздадут, обновить `resource_id` здесь, `LEAD_FUNCTION_ID` в
   `.github/workflows/telegram-delivery-backup.yml` и селекторы агрегатов
   `zvenfit_retry_worker_log_heartbeat_v2_1m`, `zvenfit_lead_storage_errors_v2_1m`,
   `zvenfit_telegram_delivery_failed_v2_1m` и `zvenfit_retry_worker_deferred_v2_1m`
   (консоль, `monitoring.config.json`, тест `monitoring-config.test.cjs`, `monitoring.md`).
   Со старым ID alert heartbeat уйдёт в Alarm, а остальные три останутся зелёными и ошибок
   не увидят.
3. **Прямой heartbeat.** Metrics explorer:

   ```text
   {project="folder__b1ge1e4iopttj79hfdfm", cluster="default", service="zvenfit-frontend", name="zvenfit_retry_worker_heartbeat", application="zvenfit-frontend", environment="production", component="zvenfit-lead-intake", resource_id="zvenfit-telegram-lead"}
   ```

   Норма — значение `1` около раза в минуту, отдельные пустые минуты бывают.
4. **Очередь в YDB.** Поля очереди в логах и direct gauge обновляются только
   успешным проходом worker, при остановке они устаревают. Консоль: Managed
   Service for YDB → `zvenfit-leads` → редактор запросов (нужен доступ на
   чтение). Имя таблицы — значение `YDB_LEADS_TABLE` production-функции, по
   умолчанию `leads`; другое имя подставить внутри обратных кавычек. Запрос
   только читает:

   ```sql
   SELECT lead_id, telegram_status, telegram_attempts, telegram_last_error, created_at, telegram_due_at
   FROM `leads` VIEW idx_telegram_status_created
   WHERE telegram_status = 'pending'u OR telegram_status = 'sending'u
   ORDER BY created_at
   LIMIT 100;
   ```

   Пустой результат — ждущих заявок нет. Если запрос завершился ошибкой, состояние очереди неизвестно.
   Проверьте доступность YDB и повторите запрос через 10 минут. Время с суффиксом `Z` — UTC
   (МСК = UTC+3). Для `pending` поле `telegram_due_at` — момент, с которого worker
   может забрать заявку: время создания или время повтора после ошибки (через 1,
   5, 15, 60, затем каждые 360 минут). Для `sending` — окончание lease (2 минуты
   после захвата).
5. **Резерв.** Последний запуск по расписанию — по `event=schedule`, ручной
   запуск в общем списке его скрывает:

   ```bash
   gh run list --repo zvenfit/zvenfit-frontend --workflow telegram-delivery-backup.yml \
     --branch main --event schedule --limit 1 --json createdAt,conclusion
   ```

   Отдельно — время последнего выполненного шага
   `Retry delivery and check queue health`, включая ручные запуски (страница
   запуска в Actions).
6. **Мьюты и уведомления.** Monium → Mutes: нет ли активного мьюта на alerts
   клуба.

### Как понять, что произошло

- **Логи пропали, прямой heartbeat свежий** — worker прочитал очередь. Проверить
  путь логов и селектор п. 2.
- **Пропали оба сигнала** — сверить события триггера (п. 1) и очередь (п. 4).
  Нет событий триггера — остановка таймера, см.
  [«Ожидающие заявки»](#ожидающие-заявки-при-остановке). Если события есть, триггер срабатывает.
  Завершение прохода пока не подтверждено. Искать в логах функции
  `retry_worker_deferred` и записи `level="ERROR"` (селектор п. 2 без `message`
  и `source`).
- Таймер и резерв вызывают один обработчик, логи и heartbeat от них не
  различаются. Если источник вызова определить нельзя, записать «источник
  неизвестен». Длительность остановки считается от последнего события триггера:
  успешный запуск резерва её не сбрасывает.

### Ожидающие заявки при остановке

Предложение, согласует владелец.

- При подтверждённой остановке проверять очередь (п. 4) не реже раза в
  10 минут. Через 30 минут от последнего события триггера — проверить статус
  платформы и обратиться в поддержку Yandex Cloud с окном пропуска и ID
  триггера.
- Если у заявок наступил срок повтора (`pending` с `telegram_due_at` в прошлом)
  или истёк lease (`sending` с `telegram_due_at` в прошлом), запустить
  `Telegram delivery backup` вручную: **Run workflow** на ветке `main`. Один
  запуск берёт не больше `TELEGRAM_RETRY_BATCH_SIZE` заявок (сейчас 5). Заявки со
  сроком повтора в будущем резерв не заберёт; новые заявки за это время могут
  появиться, поэтому проверка повторяется по 10-минутному ритму.
- Продолжать, пока очередь продвигается. Если те же заявки остаются с тем же
  `telegram_last_error`, перезапуски не помогут: разобрать причину по логам
  функции и передать владельцу.
- После досылки сверить исход именно тех заявок, что ждали:

  ```sql
  SELECT lead_id, telegram_status, telegram_attempts, telegram_last_error, telegram_notified_at
  FROM `leads`
  WHERE lead_id IN ('<id>'u, '<id>'u);
  ```

  `sent` — доставлено. `failed` — автоматические повторы закончились, но это не
  значит, что сообщение не пришло: Telegram мог принять его, а подтверждение не
  сохранилось. Перед ручной отправкой сверить чат и передать владельцу.
- Если ответ функции потерян (`worker_unavailable`), а Telegram уже принял
  сообщение, повторная отправка может дать второе сообщение
  ([контракт доставки](../knowledge-base/decisions/001-immediate-and-independent-delivery.md)).
  Учитывать это перед ручным запуском.
- Тот же порядок — если workflow резерва активен, а его шаг доставки давно не
  выполнялся.

### Нет ожидаемого запуска резерва

Cron резерва — каждые 5 минут, но GitHub запускает его с задержками в часы
(замеры — в [#118](https://github.com/zvenfit/zvenfit-frontend/issues/118)).
Резерв — дополнительное покрытие отдельных запусков, а не непрерывный
мониторинг.

- **Нет запусков по расписанию дольше суток (предлагаемый порог, п. 5).** При
  суточной проверке это замечают через 24–48 часов после последнего запуска.
  Проверить, что workflow включён (`active`):

  ```bash
  gh api repos/zvenfit/zvenfit-frontend/actions/workflows/telegram-delivery-backup.yml --jq .state
  ```

  В публичном репозитории GitHub отключает расписание после 60 дней без
  активности. Если отключён — включить и запустить вручную; письма о сбоях по
  расписанию после этого приходят тому, кто включил. Если `active`, а запусков
  нет — проверить очередь (п. 4) и при необходимости досылать по
  [«Ожидающим заявкам»](#ожидающие-заявки-при-остановке).
- **Упавший запуск.** Письмо GitHub получает
  ([правила GitHub](https://docs.github.com/en/actions/concepts/workflows-and-actions/notifications-for-workflow-runs)),
  если у него включены уведомления Actions: о запуске по расписанию — создатель
  workflow или тот, кто позже менял cron; после повторного включения — тот, кто
  включил; о ручном запуске — тот, кто его запустил. Причина — в `::error::`
  лога запуска. При ошибке OIDC/IAM (`oidc_*`, `iam_*`) запустить повторно; при
  повторе ошибки — проверить федерацию и права сервисного аккаунта. При
  `delivery_needs_attention`, `worker_unavailable` или `worker_http_*` —
  проверить очередь (п. 4) и действовать по
  [«Ожидающим заявкам»](#ожидающие-заявки-при-остановке). Успешный запуск не
  подтверждает, что все заявки доставлены: при заявках на повторе, которые он не
  брал (созданных не больше 900 с назад), и при прежних `failed` он не падает.

### Окончание ручного контроля

Ручной контроль снимается после переключения alert на `_v2_1m`, когда:

- по селектору самого alert `zvenfit_retry_worker_heartbeat` (агрегат
  `zvenfit_retry_worker_log_heartbeat_v2_1m`) идут свежие
  production-точки;
- alert перешёл в `OK`;
- мьюта на нём нет, уведомление по согласованному каналу приходит;
- штатный таймер отдельно подтверждён событиями триггера (п. 1).

### Выполненные проверки

- **25.11.2026.** Вызов 17:49:41 МСК, версия v3.2.1, от штатного таймера: событие
  триггера в эту минуту есть, резерв не запускался. В ту же минуту чтение очереди
  в YDB, очередь пустая (`queue_pending=0` в записи worker).
- **30.11.2026.** Таймер Active, Read events 0,016–0,023/с без провалов; логи
  worker без пустых столбцов за сутки; прямой heartbeat `min = max = 1`; очередь
  пустая (`queue_pending=0` в последней записи worker); последний резерв 30.11 06:47 МСК, success. Мьют production-alerts
  27.11–30.11 закончился, после него heartbeat-alert снова приходит в Telegram;
  email-канал не проверялся.
- **07.12.2026.** Запрос alert `zvenfit_retry_worker_heartbeat` переключён на
  `zvenfit_retry_worker_log_heartbeat_v2_1m`, окно 5 мин и задержка 3 мин без
  изменений; сохранено в 16:41:00 МСК. В 16:41–16:42 МСК alert перешёл из
  `Alarm` в `OK` под мьютом. По сверке владельца, 16:40–16:50 МСК в каждой
  минуте одна точка агрегата и одна запись `retry_worker_completed`, штатный
  таймер, резерв не запускался. Панель heartbeat дашборда переведена на
  `_v2_1m`. `scripts/monitoring.dashboard.json` — экспорт после сохранения
  без двух полей статусной зоны: в live у `alertList` есть
  `widgetScope: "projectId"` и внешний `widget: "alertList"` (были и до
  правки 07.12). 08.12 статусная зона показывала только алерты клуба. Мьют
  до 11.12.2026 00:00 МСК; доставка уведомления о восстановлении не проверена
  ([#120](https://github.com/zvenfit/zvenfit-frontend/issues/120)).

Подробные замеры и разбор — в
[#118](https://github.com/zvenfit/zvenfit-frontend/issues/118).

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
  `scripts/monitoring.dashboard.json` после сверки с экспортом до правки
  ([«Статусная зона»](#статусная-зона), п. 1 и 5).
- Любой новый infrastructure element отдельно согласовывается с владельцем.
- Deploy marker не добавляется без отдельного write-path: у deploy SA нет metric
  writer, а расширять использование runtime `MONIUM_API_KEY` на CI нельзя молча.
- Любое изменение KB проверяется на секреты и персональные данные до коммита.
- Project KB в `knowledge-base/` — version-controlled документация: она
  коммитится и публикуется только в настроенный Git remote этого проекта.
  Отдельная синхронизация в Wiki, DataCatalog или другие KB-системы запрещена.
