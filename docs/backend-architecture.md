# Backend architecture

## Цель

Production-интеграции и staging-данные разделены не runtime-флагом, а кодом,
composition root и сборочным артефактом. Неверное значение env не может
переключить production Function на synthetic provider или staging Function на
Telegram/Fitbase.

## Направление зависимостей

```text
Cloud entrypoint (composition root)
  ├─> application handler -> ports and public contracts
  └─> adapters (YDB, Telegram, Fitbase, discard, synthetic) -> ports
```

Application handler не создаёт adapters, не читает provider-mode из env и не
проверяет конкретный subtype. Все внешние зависимости передаются через
`HandlerDependencies` и узкие provider/sender interfaces.

## Lead intake

- `src/handler.ts` — HTTP/timer orchestration и lead use-case;
- `src/notification/delivery.ts` — provider-neutral outbox/retry workflow;
- `src/notification/worker.ts` — результат timer pass и health/heartbeat;
- `src/ydb/` — persistence adapters;
- `src/telegram/delivery.ts` — только Telegram transport;
- `src/adapters/notification/discard-sink.ts` — adapter без внешних side effects;
- `src/composition/production.ts` — production wiring;
- `src/composition/staging.ts` — staging wiring;
- `src/entrypoints/` — тонкие cloud entrypoints.

### Восстановление чтений YDB

Повторы временных ошибок — ответственность persistence adapter. Handler и
сценарий доставки работают через существующий storage port и не выбирают
число попыток, коды YDB или таймауты SDK.

- `ydb/read-retry-policy.ts` — чистая классификация ошибок и расчёт пауз:
  базовые 500 мс, 1 с, затем 2 с с jitter до 50%.
- `ydb/read-retry.ts` — выполнение этой политики с одним монотонным deadline
  и AbortSignal на всю операцию. Ограничение — общий бюджет, а не три быстрые
  попытки. Если следующая пауза не помещается, возвращается последняя ошибка.
  Постоянные ошибки завершаются сразу; поздний результат после deadline
  считается ошибкой.
- `ydb/read-operation.ts` — связывает подготовку клиента, повторы и наблюдение.
  Подготовка клиента сохраняет собственную политику и исключена из бюджета
  SQL-операции: `YDB_READY_TIMEOUT_MS` на попытку (по умолчанию равен
  `YDB_QUERY_TIMEOUT_MS`) и `YDB_INIT_ATTEMPTS` попыток с новым сокетом
  (по умолчанию 3, не больше 10); проверки перед деплоем в CI получают
  15 с и 4 попытки через `scripts/deploy-lead-intake.sh`, а сами проверки
  повторяются ограниченное число раз новым процессом. Схемные операции
  миграций и тестов живут по `YDB_SCHEMA_TIMEOUT_MS` (по умолчанию три
  таймаута запроса). Бюджет задаёт
  `ydb/context.ts`:
  `min(2 * YDB_QUERY_TIMEOUT_MS, 20000)` мс.
- `observability/ydb.ts` — измеряет результат и получает уведомления о повторах,
  но не запускает их и не импортирует исполнителя повторов.

Только чтения `listTelegramCandidates` и `getTelegramQueueHealth` используют
этот путь. Записи, захват заявки и отправка уведомления не переисполняются
этим механизмом. Отмена чтения не закрывает общий driver/pool. Регрессионные
тесты используют настоящий SDK с искусственным транспортом: серия ошибок
создания сессии или отмена чтения не мешает независимой транзакции завершиться.

`notification/queue-read-unavailable.ts` задаёт публичную ошибку storage port.
YDB adapter (`queue-read.ts`) переводит в неё только явно временные read failures;
application workflow не импортирует SDK и не разбирает provider-коды. Timer
возвращает отдельный deferred-result, а следующий минутный запуск продолжает
долговечную очередь. Deferred pass не пишет успешный heartbeat и не обнуляет
состояние очереди. Неизвестные/постоянные ошибки продолжают отклонять invocation.
HTTP write-path и транзакции не используют этот контракт восстановления.
Сигналы отказа и пороги описаны в [monitoring](monitoring.md#повторные-отложенные-проходы).

Схема YDB сохраняет исторические `telegram_*` имена до отдельной обратимо
совместимой миграции. Это persistence detail; staging/production provider
больше не выбирается внутри workflow.

## Schedule

- `src/handler.ts` — provider-neutral schedule use-case;
- `src/types.ts` — публичный schedule contract и ports;
- `src/adapters/fitbase/` — production adapter и transport types;
- `src/adapters/synthetic/` — synthetic schedule adapter;
- `src/composition/production.ts` — production wiring;
- `src/composition/production-failure-policy.ts` — production-имена событий ошибок, общие со стендом;
- `src/adapters/fault/` — fault-injection adapters стенда (#122);
- `src/composition/stand.ts` — wiring стенда с production-политикой;
- `src/stand/runtime-faults.ts` — сбои среды выполнения для стенда (#123): тайм-аут,
  нехватка памяти, исключение при загрузке модуля;
- `src/composition/staging.ts` — staging wiring и error policy;
- `src/entrypoints/` — тонкие cloud entrypoints, у стенда по одному на исход
  (`stand-provider`, `stand-schedule`, `stand-none`, `stand-timeout`, `stand-oom`,
  `stand-init`).

Fitbase transport types находятся внутри `src/adapters/fitbase/` и не входят в общий
application contract.

## Артефакты

| Function | Production | Staging |
| --- | --- | --- |
| lead-intake | `build/index.js`, Telegram включён | `build-staging/entrypoints/staging.js`, Telegram отсутствует |
| fitbase-schedule | `build/index.js`, Fitbase включён | `build-staging/entrypoints/staging.js`, synthetic adapter включён |

Для проверки событий ошибок расписания ([#122](https://github.com/zvenfit/zvenfit-frontend/issues/122))
у `fitbase-schedule` есть третий артефакт — **стенд**: `build-stand/`
(`npm run build:stand`, `tsconfig.stand.json`), шесть entrypoint. Три из них используют
production-имена событий (`fitbase_schedule_misconfigured`,
`fitbase_schedule_error`) вместо Fitbase. Исход фиксирован entrypoint, а не
runtime-флагом: `entrypoints/stand-provider.js` → HTTP 500 (fault adapter),
`stand-schedule.js` → HTTP 502 (fault adapter), `stand-none.js` → HTTP 200
(synthetic adapter). Artifact-тест запускает каждый entrypoint отдельным
процессом и проверяет статус и записи: для 500 и 502 ровно одна запись своей
ветки, для 200 ни одной; в стенде нет
Fitbase adapter и токена, в production и staging нет fault adapter. Production-сборка
(ветка 500) и три entrypoint стенда запускаются ещё и с `LOG_LEVEL=informational`,
при котором Pino не создаётся: модуль загружается, ответ равен ответу с рабочим
логгером, в stderr только запасная строка для 500 и 502.

Ещё три entrypoint стенда проверяют сбои среды выполнения
([#123](https://github.com/zvenfit/zvenfit-frontend/issues/123)): о них должна
сообщать платформа системными строками, а не приложение, поэтому они не используют
handler и логгер. `stand-timeout.js` ждёт 45 с — втрое дольше тайм-аута версии
(15 с) и меньше 60 с, которые ответа ждёт вызов на стенде; `stand-oom.js` заполняет
буферы до 512 МБ — больше памяти функции (128 МБ); `stand-init.js` бросает
исключение при загрузке модуля. Если платформа не остановила вызов, `stand-timeout`
и `stand-oom` отвечают 500 с `stand_timeout_not_reached` / `stand_oom_not_reached`:
значит, сбой не проверен. Artifact-тест запускает их отдельными процессами:
`stand-init` падает при загрузке, `stand-timeout` запрашивает у таймера ровно эту
задержку и после неё отвечает `stand_timeout_not_reached` (таймер в тесте
укорочен), `stand-oom` удерживает не меньше 512 МБ буферов (в Linux — и
резидентной памяти); в production и staging их нет.

У `lead-intake` тоже есть **стенд** ([#124](https://github.com/zvenfit/zvenfit-frontend/issues/124)):
`build-stand/` (`npm run build:stand`), четыре entrypoint. Обработчик, воркер и имена
событий те же, что в production; вместо YDB и Telegram — `src/adapters/fault/lead-faults.ts`,
прямые метрики не отправляются:

- `stand-storage` — заявка не сохранилась: HTTP 503, `lead_storage_error`;
- `stand-telegram` — последняя попытка доставки не удалась:
  `telegram_delivery_failed_permanently`, затем `retry_worker_completed`;
- `stand-deferred` — очередь не прочиталась: `retry_worker_deferred`;
- `stand-none` — обычный проход с пустой очередью: только `retry_worker_completed`.

Содержимое запроса стенд не читает, данные заявки в нём постоянные и вымышленные.
Выкладка — `STAND_FAULT=<исход> YC_FOLDER_ID=<каталог staging> scripts/deploy-lead-intake-stand.sh`.
Скрипт отказывается работать с каталогом production, не создаёт функцию сам и не
передаёт в неё секреты. Вызов — по тегу версии, как у
[стенда расписания](monitoring-operations.md#стенд-ошибок-расписания).

`tsconfig.build.json`, `tsconfig.staging.json` и `tsconfig.stand.json` начинают компиляцию с разных
entrypoints. TypeScript добавляет только транзитивно достижимые модули.
Artifact-тесты рекурсивно проверяют отсутствие запрещённых adapters, secrets и
runtime mode flags в противоположной сборке.

Deploy scripts принимают только `DEPLOYMENT_ENVIRONMENT=production|staging`
(у `fitbase-schedule` ещё `stand`; стенд `lead-intake` выкладывает отдельный скрипт)
и дополнительно проверяют access boundary:

- production → public Function + production artifact;
- staging → private Function behind Gateway + staging artifact;
- stand → `FUNCTION_INVOKER_MODE=private`, заранее созданная функция без
  `functionInvoker`-привязок, имя оканчивается на `-stand` (по умолчанию
  `zvenfit-fitbase-schedule-stand`); `STAND_FAULT` при деплое выбирает
  entrypoint и тег версии `stand-<STAND_FAULT>`, в функцию не передаётся; среда,
  память и тайм-аут — как у production (`YC_SCHEDULE_RUNTIME`,
  `YC_SCHEDULE_MEMORY`, `YC_SCHEDULE_TIMEOUT` для стенда отклоняются).
  Вызывается авторизованным HTTPS GET по тегу версии, см.
  [порядок проверки](monitoring-operations.md#стенд-ошибок-расписания).

Telegram/Fitbase credentials добавляются только в environment production
версии. Staging workflow их не наследует и staging scripts их не передают.

## Правила расширения

1. Новый внешний сервис оформляется adapter, реализующим port application
   слоя.
2. Новый environment получает отдельный composition root и build config, если
   меняется поведение или набор внешних интеграций.
3. Нельзя добавлять `*_MODE`, `isFixture` или проверку environment в handler и
   adapters для выбора реализации.
4. Adapter называется по назначению, а не по environment. Synthetic data живут
   в outer layer и подключаются staging/local composition root.
5. Любое изменение границы сопровождается unit-тестом composition и
   artifact-isolation test.
6. Телеметрия не меняет ответ клиента. Базовый логгер создаётся при первом
   вызове внутри защищённой фабрики, а не при импорте модуля. Если прикладная
   ошибка произошла, а основная запись потеряна (логгер не создан или запись
   выбросила исключение), обработчик делает одну синхронную попытку вывести в
   `stderr` фиксированное имя диагностического события без данных запроса —
   общим путём для ответов с прикладной ошибкой (500 и 502 у расписания, 503 у
   заявок). Успешный ответ и штатно записанная ошибка запасную строку не пишут.
   Сбой `stderr` тоже не меняет статус, тело и CORS. Отдельного алерта на это
   событие нет. Правило реализовано во всех трёх функциях. `fitbase-schedule`:
   `fitbase_schedule_log_write_failed` (на staging
   `staging_schedule_log_write_failed`). `lead-intake`: `lead_intake_log_write_failed`
   на 503 (заявку не удалось сохранить); каждая запись логгера, в том числе в
   rate limiter, хранилище, доставке, retry-worker и метриках, проходит через
   защиту, поэтому сбой записи не превращает сохранённую заявку в 503 и не
   прерывает проход retry-worker. `site-traffic`: ответов с прикладной ошибкой нет,
   поэтому запасной строки нет — потерянная запись `site_page_view` не
   восполняется, ответ остаётся 204. Потерю, о которой логгер не сообщает
   исключением, оно не обнаруживает. Запись Pino синхронная: при EAGAIN/EBUSY
   он повторяет её каждые 100 мс без исключения, и вызов ждёт освобождения
   stdout или `execution_timeout`; после EPIPE записи молча отбрасываются.
   Запасная строка эти случаи и `LOG_LEVEL=fatal|silent` не покрывает.
   Artifact-тесты `lead-intake` и `site-traffic` запускают сборку с
   `LOG_LEVEL=informational`: модуль загружается, ответ равен ответу с рабочим
   логгером. У `lead-intake` ответ 415 оставляет stderr пустым, а 503 (без
   `YDB_CONNECTION_STRING` клиент YDB падает до сети) — ровно одну запасную
   строку в production- и staging-сборке; у `site-traffic` (204) stderr пуст.
