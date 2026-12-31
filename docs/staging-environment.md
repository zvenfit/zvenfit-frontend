# Staging environment

Staging разворачивает тот же commit, что production, но физически отделён от
него: отдельные Yandex Cloud folder, bucket, Functions, YDB, service accounts и
GitHub Environment. Каждый push в `main` запускает workflow **Release**: сначала
staging и E2E, и только после их успеха production. **Deploy to Staging**
оставлен для ручного прогона staging и E2E без релиза.

Единственная внешняя точка входа — API Gateway. Он защищает HTML, assets и оба
`/api/*` одним HTTP Basic authorizer и Smart Web Security. Bucket и Functions
остаются приватными и напрямую из интернета недоступны.

## Карта окружений

| Ресурс | Staging | Production |
| --- | --- | --- |
| Site | `https://staging.zvenfit.ru` | `https://zvenfit.ru` |
| Folder | `zvenfit-staging` | production folder |
| Bucket | `zvenfit-frontend-staging` | `zvenfit-frontend` |
| API Gateway | `zvenfit-staging` | не используется |
| SWS / ARL | API protection + 120 req/min/IP | отдельно от staging |
| Authorizer | `zvenfit-staging-authorizer` | не используется |
| Lead Function | `zvenfit-telegram-lead-staging` | `zvenfit-telegram-lead` |
| Lead artifact | staging sink без внешних вызовов | Telegram adapter |
| Schedule Function | `zvenfit-fitbase-schedule-staging` | `zvenfit-fitbase-schedule` |
| Schedule artifact | synthetic schedule | Fitbase adapter |
| Retry trigger | bootstrap-only | bootstrap-only |
| YDB | `zvenfit-leads-staging` | `zvenfit-leads` |
| Allowed origins | только `https://staging.zvenfit.ru` | production domains |

Для проверки событий ошибок расписания ([#122](https://github.com/zvenfit/zvenfit-frontend/issues/122))
и сбоев среды выполнения ([#123](https://github.com/zvenfit/zvenfit-frontend/issues/123))
в staging-каталоге временно создаётся приватная функция стенда
`zvenfit-fitbase-schedule-stand`, см. [`monitoring-operations.md`](monitoring-operations.md#стенд-ошибок-расписания);
после обеих проверок она удаляется.

Для проверки алертов приёма заявок ([#124](https://github.com/zvenfit/zvenfit-frontend/issues/124))
так же временно создаётся приватная функция `zvenfit-lead-intake-stand` без
`functionInvoker`-привязок, см. [артефакты](backend-architecture.md#артефакты).
После проверки она удаляется вместе с временными метриками и алертами.

`scripts/validate-deployment-config.cjs` проверяет эту карту до cloud-команд.
Staging не может получить production resource name или production backend artifact.

## Аутентификация CI

Постоянных JSON-ключей и S3 access keys в новом контуре нет.

1. GitHub выдаёт job OIDC JWT с audience `https://github.com/zvenfit`.
2. Отдельная Workload Identity Federation принимает только subject
   `repo:zvenfit/zvenfit-frontend:environment:staging`.
3. JWT обменивается на короткоживущий IAM token staging deploy SA.
4. Для загрузки bucket CI выпускает ephemeral access key сроком на один час и
   ограничивает session policy конкретным staging bucket.
5. Ephemeral key наследует только доступ deploy SA к staging bucket.

Production использует отдельные federation, subject и deploy SA. Staging
wrapper не содержит `secrets: inherit`; production secrets передаются в
reusable workflow явным allowlist только из production wrapper.

Исполняемый файл YC CLI закреплён версией и SHA-256. GitHub Actions закреплены
commit SHA; `curl | bash` и плавающие Docker tags не используются.

## GitHub Environment `staging`

Secrets:

| Secret | Назначение |
| --- | --- |
| `STAGING_BASIC_AUTH_USERNAME` | логин без пробелов и `:` |
| `STAGING_BASIC_AUTH_PASSWORD` | случайный пароль длиной не менее 32 символов |
| `LEAD_RATE_LIMIT_SECRET` | отдельный HMAC secret для staging rate limiter |

В staging отсутствуют `FITBASE_API_TOKEN`, production Telegram credentials,
Monium key и любые постоянные Yandex Cloud keys.

Variables:

| Variable | Назначение |
| --- | --- |
| `YC_FOLDER_ID` | staging folder |
| `YC_DEPLOY_SERVICE_ACCOUNT_ID` | SA, связанный только со staging WIF |
| `YC_LEAD_SERVICE_ACCOUNT_ID` | runtime SA lead function |
| `YC_GATEWAY_SERVICE_ACCOUNT_ID` | runtime SA API Gateway |
| `YC_STAGING_GATEWAY_ID` | pre-provisioned staging API Gateway; CI обращается по ID без folder-wide list access |
| `YC_SWS_SECURITY_PROFILE_ID` | SWS profile с подключённым ARL |
| `Y_MAPS_API_KEY` | browser key для staging build |

Environment разрешает deployment только из `main`. Ручного approval нет: по
решению владельца от 2026-09-27 staging разворачивается автоматически как первая
ступень релиза. Код PR staging secrets не получает, потому что deploy идёт
только из `main`.

## Минимальная IAM-матрица

Bootstrap выполняется административной identity один раз. Обычный CI не создаёт
ресурсы, не меняет IAM и не управляет retry trigger.

| Subject | Resource | Role / действие |
| --- | --- | --- |
| Deploy SA | сам Deploy SA | `iam.serviceAccounts.ephemeralAccessKeyAdmin` |
| Deploy SA | три staging Functions | `functions.editor` |
| Deploy SA | Lead runtime SA, Gateway SA | `iam.serviceAccounts.user` |
| Deploy SA | staging YDB | `ydb.editor` |
| Deploy SA | staging bucket | `storage.editor` + `storage.configViewer` только на bucket |
| Deploy SA | staging API Gateway | `api-gateway.editor` |
| Gateway SA | staging bucket | `storage.viewer` только на bucket |
| Gateway SA | три staging Functions | `functions.functionInvoker` |
| Lead runtime SA | staging YDB | read/write leads и rate limits |
| Lead runtime SA | lead Function | timer invocation |

Folder/cloud bindings дополнительно проверяются административным
`scripts/audit-staging-public-access.sh`. Он отклоняет публичные sensitive roles
для `allUsers` и `allAuthenticatedUsers`. CI независимо выполняет эффективные
anonymous probes прямых URL bucket/Functions.

## Безопасный deployment

Порядок staging deploy fail-closed:

1. Проверить статическую карту окружения и прогнать все тесты.
2. Получить IAM token через WIF и ephemeral S3 session.
3. До загрузки проверить bucket flags, website hosting, ACL, policy и anonymous
   GET. При любой публичности deployment останавливается.
4. Собрать staging с выбранным профилем аналитики, с `noindex, nofollow` и
   `robots.txt: Disallow /`. Обычный staging CI использует `fixture`.
5. Загрузить объекты с default private ACL без права CI менять ACL, затем
   повторно проверить object ACL и anonymous GET.
6. Создать candidate-версию authorizer, напрямую проверить правильный и
   неправильный Basic Auth, после чего переключить стабильный tag
   `staging-live`.
7. Обновить Gateway spec. Он ссылается только на `staging-live`, а не на
   изменяемый `$latest`, и подключает SWS profile.
8. Выполнить smoke. При ошибке вернуть tag authorizer на предыдущую версию.

Lead и schedule integrations также используют tag `staging-live`.

Для сквозной проверки [#121](https://github.com/zvenfit/zvenfit-frontend/issues/121) откройте страницу стенда в браузере вне автотестов, отметьте время и проверьте один POST на `/api/traffic`. В журнале стендовой функции найдите соответствующую запись `site_page_view`. В закрытом пятиминутном окне после агрегации сверьте число записей с общим счётчиком и суммой четырёх классов. Публикуйте только время и агрегаты. Ответ 204 сам по себе не подтверждает запись. Сценарии cookie перехватывают запрос, чтобы тестовые параметры URL не попадали в журнал.

## Проверка профиля `metrika` на защищённом стенде

Заполнить в GitHub Environment `staging` переменные `COOKIE_CONSENT_VERSION`,
`COOKIE_CONSENT_TTL_DAYS`, `COOKIE_METRIKA_STAGING_ID`, `COOKIE_METRIKA_PRODUCTION_ID`
и, если согласован набор меток, `COOKIE_ANALYTICS_UTM_ALLOWLIST`. ID production
используется сборкой только для проверки отличия от тестового счётчика. Запустить
**Deploy to Staging** с `staging_cookie_analytics_profile=metrika`. Сборка и её
проверки получат один набор переменных.

Для ручного выпуска `metrika` используется отдельная проверка с подменённым SDK.
Запустить её в `zvenfit-autotests` с Basic Auth стенда в окружении:

```bash
ZVENFIT_COOKIE_EXPECTED_STAGING_ID=<тестовый-ID> \
  ZVENFIT_COOKIE_E2E_PROFILE=staging-metrika npm run test:staging
```

Эта проверка подтверждает выбор профиля, тестовый ID и запуск после согласия.
Для приёмки провайдера отдельно провести согласованный сетевой прогон реального
тестового счётчика. После проверки снова запустить **Deploy to Staging** с `fixture`.
Production workflow собирает `disabled`.

Перед ручным запуском **Cleanup assets** для `staging` верните профиль `fixture`
через **Deploy to Staging** и дождитесь успешной выкладки. Очистка воспроизводит
именно эту сборку и сверяет её HTML с бакетом перед удалением ассетов. Пока на
стенде опубликован `metrika`, проверка различий останавливает очистку.

## Заявки и внешние side effects

Staging lead flow пишет только в staging YDB. Отдельный staging composition root
считает уведомление доставленным через локальный sink без внешнего HTTP-запроса;
Telegram adapter отсутствует в staging build, а production bot и chat ID — в
окружении.

Lead endpoint принимает только `POST application/json` с Origin из allowlist.
Отсутствующий/чужой Origin возвращает `403`, другой media type — `415`. Это
защищает endpoint от CSRF даже если Basic credentials оказались в browser cache.

Smoke выполняет `POST {}` в same-origin `/api/lead` и требует контролируемый
`400`. Payload не проходит валидацию, поэтому запись в YDB и уведомление не
создаются. Schedule smoke требует ровно совместимую форму ответа:
`{ "ok": true, "items": [...] }`.

Playwright E2E принадлежит репозиторию
[`zvenfit-autotests`](https://github.com/zvenfit/zvenfit-autotests) и запускается
после успешного staging deploy через reusable workflow, закреплённый полным
commit SHA. Его отдельный config жёстко разрешает единственный origin
`https://staging.zvenfit.ru`, использует синтетический User-Agent и проверяет
Basic Auth, `noindex`, управление согласием в `fixture`, synthetic schedule и
browser validation формы. Успешная отправка заявки в E2E проверяется с перехватом POST.

Production smoke проверяет доступность статических файлов и API, включая отправку синтетического просмотра в `site-traffic`. Он не создаёт лид. E2E не
может быть направлен на production: любой другой origin отклоняется при загрузке
Playwright config в `zvenfit-autotests` до запуска браузера.

## DNS и TLS

`staging.zvenfit.ru` должен указывать только на default domain staging Gateway.
Managed certificate выпускается для этого hostname; DNS validation и CNAME
создаются у текущего DNS provider. До активации сертификата и custom domain
Gateway остаётся в deny-all bootstrap spec и не публикует staging content.

## Release gate

Staging считается готовым, когда одновременно выполнены условия:

- environment разрешает deploy только из `main`;
- production деплоится только после зелёных staging и E2E, кроме аварийного
  запуска **Release** с `skip_staging` и указанной причиной;
- WIF subject и deploy SA отличаются от production;
- административный parent-IAM audit зелёный;
- прямые bucket/function URLs отвергают anonymous access;
- неверный и отсутствующий Basic Auth дают `401`;
- SWS и ARL подключены к Gateway;
- smoke проверяет страницы, runtime configs, безопасный lead validation probe и
  рабочую схему schedule;
- Playwright после deploy проверяет authenticated UI и synthetic schedule без
  создания лида;
- artifact-тесты подтверждают, что staging build не содержит Fitbase/Telegram,
  а production build — staging fixtures;
- никакой staging путь не вызывает Fitbase или Telegram.
