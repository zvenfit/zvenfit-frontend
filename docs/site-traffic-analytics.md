# Technical site traffic

Эта схема даёт дешёвую техническую оценку посещаемости внутри Yandex Cloud. Она
не заменяет маркетинговые счётчики и не обещает точное распознавание человека:
User-Agent и `webdriver` можно подделать.

## Поток данных

```text
HTML page
  → traffic-beacon.js
  → POST site-traffic Cloud Function
  → structured site_page_view in Monium Logs
  → zvenfit_site_page_views_*_5m log metrics
  → Monium dashboard
```

Один запуск beacon соответствует одному page view. CDN-запросы, status, cache,
bytes и latency берутся из встроенных `edge.*` метрик и не дублируются функцией.

## Как трактовать traffic_class

| Класс          | Интерпретация                                                                 |
| -------------- | ----------------------------------------------------------------------------- |
| `browser_like` | User-Agent похож на обычный браузер, явных признаков автоматизации нет        |
| `known_bot`    | User-Agent содержит известный bot/crawler/spider signature                    |
| `synthetic`    | Наш smoke monitor, headless/autotest signature или `navigator.webdriver=true` |
| `unknown`      | curl, нестандартный клиент или недостаточно данных                            |

Beacon видит только клиентов, которые исполнили JavaScript. Поэтому большинство
простых crawler-ов останется только в `edge.requests`, а `known_bot` отражает
лишь JS-capable bots с узнаваемым User-Agent. Разницу между `edge.requests` и
beacon events нельзя трактовать как bots: edge также считает CSS, JS, изображения
и клиентов с блокировщиком.

Для примерной посещаемости смотри `browser_like`. Не называй его числом
уникальных людей: один пользователь создаёт несколько page views, блокировщик
или ошибка сети может скрыть beacon, а бот может маскироваться браузером.

## Что хранится

Каждый `site_page_view` содержит:

- `traffic_class` и то же значение в `stream_name`, `host`, нормализованный `page`;
- полный `url` вместе с query и полный `referrer`;
- IP и полный User-Agent;
- случайный `page_view_id`, `webdriver` и function `request_id`.

Записи `site_page_view` вместе с IP, User-Agent и полным URL хранятся в логах
Monium 31 день
([согласовано в #121](https://github.com/zvenfit/zvenfit-frontend/issues/121#issuecomment-7833385004)).
14 дней — retention общей Cloud Logging group (было 3 дня; увеличено 18 сентября
2026, см. [monitoring-operations](monitoring-operations.md#увеличение-срока-хранения-для-двухнедельных-разборов)).
У счётчиков нет группировки: `host`, `page`, IP, URL, referrer, User-Agent и IDs
остаются только в логах и не становятся labels метрик.

Beacon не подключается к `404.html`, поэтому сканирование произвольных URL и
опечатки не становятся page views. Referrer сохраняется полностью для HTTP(S);
невалидные и app-specific схемы очищаются до пустой строки и не приводят к
потере самого page view.

Persistent state отсутствует. Нет cookies, sessionization, HMAC, Lockbox, YDB,
Object Storage и отдельного lifecycle. Повторный `page_view_id` можно увидеть
при ручном расследовании, но функция намеренно не делает дедупликацию.

## Счётчики в Monium

Пять счётчиков по логам функции, `count`, окно 5 минут, без группировки
([решение в #121](https://github.com/zvenfit/zvenfit-frontend/issues/121#issuecomment-7799896875)):

| ID                                        | Что считает                 |
| ----------------------------------------- | --------------------------- |
| `zvenfit_site_page_views_5m`              | Все записи `site_page_view` |
| `zvenfit_site_page_views_browser_like_5m` | Класс `browser_like`        |
| `zvenfit_site_page_views_known_bot_5m`    | Класс `known_bot`           |
| `zvenfit_site_page_views_synthetic_5m`    | Класс `synthetic`           |
| `zvenfit_site_page_views_unknown_5m`      | Класс `unknown`             |

Селекторы — в [`monitoring.md`](monitoring.md#12-site-page-views) и
`scripts/monitoring.config.json`. Класс выбирается точным сравнением
`meta.stream_name="<класс>"`. Функция пишет его в поле `stream_name`, и Monium
хранит это поле отдельно от `meta.json_payload`
([проверка 22.12.2026](https://github.com/zvenfit/zvenfit-frontend/issues/121#issuecomment-7949315969)). Поэтому текст с именем класса в
User-Agent, URL, referrer или `page_view_id` в чужой счётчик не попадает
(проверено 23.12.2026 на staging-функции `site-traffic`).
`traffic_class` остаётся в записи для разбора вручную.

### Порядок настройки

1. Выпустить функцию с полем `stream_name`. У записей прежних версий его нет: общий
   счётчик их считает, счётчики классов — нет.
2. В поиске логов Monium выполнить общий селектор и четыре селектора классов за одно
   окно после выпуска. В окне должна быть запись `synthetic` от smoke релиза. Число
   записей по общему селектору равно сумме по классам. Если нет, счётчики не создавать,
   записать в #121.
3. Создать пять счётчиков: селектор из [`monitoring.md`](monitoring.md#12-site-page-views)
   (в JSON кавычки экранированы, такая строка в консоли не подойдёт), `count`,
   окно 5 минут, группировка пустая, сервис итоговой метрики — `logging_aggregates`.
4. Перезагрузить каждую карточку и сверить её с Git целиком: ID, селектор, `count`, окно,
   группировку и сервис итоговой метрики `logging_aggregates`.
5. Приёмка в production — по первым полным 24 часам: от ближайшей границы пятиминутки после
   сохранения всех пяти карточек. После конца окна подождать ещё 30 минут на пересчёт.
   Записать в #121 границы окна по МСК и три числа за этот период:
   - количество записей в логах по общему селектору;
   - сумму точек общего счётчика;
   - сумму точек четырёх классов.

   Все три числа совпадают, и в окне есть реальный трафик. Пустое окно или только smoke
   для приёмки не подходят. Числа не совпали — приёмка не пройдена, расхождение записать
   в #121. Записи считать по частям, где их меньше 100: длиннее список
   обрезается ([пример](https://github.com/zvenfit/zvenfit-frontend/issues/121#issuecomment-7833524114)).

Как читать: нет точки — обычно за окно не было записей этого класса. Счётчик может и
потерять точки
([пример в #121](https://github.com/zvenfit/zvenfit-frontend/issues/121#issuecomment-7949315969)),
при сомнении сверь с поиском логов. Агрегат может
пересчитать [последние 30 минут](https://yandex.cloud/ru/docs/monium/logs/aggregates),
свежие окна сверяй позже.

Прежняя метрика `zvenfit_site_page_views_by_class_5m` читает `service="default"`,
`meta.service` и `meta.traffic_class`, которых у записей нет, и остаётся пустой.
Графики её не читают, новые по ней не добавляй. Удаляется отдельным шагом
[#121](https://github.com/zvenfit/zvenfit-frontend/issues/121).

## Графики

На dashboard добавь:

1. встроенные `edge.requests`, `edge.requests_status`,
   `edge.requests_cache_status`, `edge.bytes_sent` и
   `edge.request_time_seconds` для CDN resource `bc8rubabuwzpqqp7rifz`;
2. в общий диагностический график `functions_errors` добавь
   `resource_id="zvenfit-site-traffic"`, но не создавай для аналитики paging-alert.

График **Просмотры страниц за 5 минут** читает общий счётчик, **Просмотры страниц по
классам трафика** — четыре счётчика классов. Счётчики приняты в production 25.12.2026
([сверка за сутки](https://github.com/zvenfit/zvenfit-frontend/issues/121#issuecomment-8063741081)).
При ручном разборе страницы смотри в поле `page` внутри `meta.json_payload`, не как metric
label.

Старые виджеты **Трафик: запросы по классам** и
**Трафик: технические сессии людей** относятся к удалённой stateful-схеме
и должны быть удалены с dashboard.

Эти графики не являются paging-alert: задержка или потеря технической аналитики
не должна попадать в критичный lead alert. Пользовательский dashboard Monium не
поддерживает raw-log widget. Для точного времени последнего `site_page_view` используй
логи Monium с общим селектором. Добавлять ради этого отдельную timestamp-
метрику или application state не нужно.

## Стоимость и ограничения

По оценке для трёхдневного хранения вызовы функции и объём логов при масштабе
ZvenFit помещаются в общие free tiers billing account. Для 31 дня в Monium
отдельной оценки нет — стоимость нужно сверить с фактическим потреблением.
Отдельной цены у метрик по логам на странице тарифов нет ([Cost estimate](monitoring.md#cost-estimate)).
Проверяй фактическое потребление в billing:
free tiers разделяются с другими ресурсами аккаунта.

Платный CDN log export, Query и DataLens этой схеме не нужны.
