# W1. Контрольный прогон и приёмка

> Feature: [cookie-consent](../../CURRENT_STATE.md)
> Wave: W1-analytics-opt-in
> Date: 2026-12-11
> Status: APPROVED (by ishbnv, 2026-12-11, sha256:20e13869bc8b)  

## Итог реализации

W1 добавляет компактную плашку ZvenFit и общий выбор для всех страниц. Согласие включает одну изолированную отправку, отказ и отзыв сохраняются для сайта. До подтверждения выбора плашка оставляет форму, расписание и навигацию доступными. В production по умолчанию используется безопасный профиль `disabled`.

В четвёртой итерации убрано переопределение Referrer на главной. Неподтверждённая запись в хранилище больше не разрешает аналитику. Команды фрейма и запись отзыва согласованы через Web Locks, а намерение отказа переживает перезагрузку вкладки. В конкурирующих выборах восстановление незавершённого отказа имеет приоритет и может заменить ранее опубликованное согласие в другой вкладке.

## Проверка кода и сборок

В командах использован Node 24. Для сборок подставлены тестовые значения из `.github/workflows/quality.yml` и текущий `git rev-parse HEAD` в качестве версии ассетов. Последовательно запущены все шесть предписанных команд.

```bash
npm run lint &&
npm run test:scripts &&
npm run test:lead-fn &&
npm run test:site-traffic &&
npm run test:build &&
npm run test:build:staging
```

- Исполнитель и независимый QA подтвердили код возврата 0. Отдельные ESLint, Astro check и TypeScript autotests прошли. Проверенные изменения продолжают обрабатываться локально в двух репозиториях.
- Контроль оркестратора подтвердил 534 теста без падений и пропусков. Обе сборки проверили 41 HTML-маршрут и 40 записей sitemap. На staging сборке проверено 42 защищённых HTML-файла, включая внутренний фрейм.

### Выдержки терминала

<details>
<summary>Команда исполнителя</summary>

```text
ℹ tests 401
ℹ pass 401
ℹ fail 0
ℹ skipped 0
ℹ tests 115
ℹ pass 115
ℹ fail 0
ℹ skipped 0
ℹ tests 10
ℹ pass 10
ℹ fail 0
ℹ skipped 0
ℹ tests 3
ℹ pass 3
ℹ fail 0
ℹ skipped 0
ℹ tests 2
ℹ pass 2
ℹ fail 0
ℹ skipped 0
ℹ tests 3
ℹ pass 3
ℹ fail 0
ℹ skipped 0
check-routes: 41 HTML route(s), 40 in sitemap, 136 local reference(s) verified in dist (source astro, profile a)
check-cleanup-build: production · 71 built files · only _astro/fixture-retired.png in both plans
check-routes: 41 HTML route(s), 40 in sitemap, 137 local reference(s) verified in dist (source astro, profile a)
check-staging-build: 42 protected HTML file(s) verified
check-staging-build: no eager analytics and same-origin APIs verified
check-cleanup-build: staging · 71 built files · only _astro/fixture-retired.png in both plans
```

</details>

<details>
<summary>Независимый QA</summary>

```text
ℹ tests 401
ℹ pass 401
ℹ fail 0
ℹ skipped 0
ℹ tests 115
ℹ pass 115
ℹ fail 0
ℹ skipped 0
ℹ tests 10
ℹ pass 10
ℹ fail 0
ℹ skipped 0
ℹ tests 3
ℹ pass 3
ℹ fail 0
ℹ skipped 0
ℹ tests 2
ℹ pass 2
ℹ fail 0
ℹ skipped 0
ℹ tests 3
ℹ pass 3
ℹ fail 0
ℹ skipped 0
check-routes: 41 HTML route(s), 40 in sitemap, 136 local reference(s) verified in dist (source astro, profile a)
check-cleanup-build: production · 71 built files · only _astro/fixture-retired.png in both plans
check-routes: 41 HTML route(s), 40 in sitemap, 137 local reference(s) verified in dist (source astro, profile a)
check-staging-build: 42 protected HTML file(s) verified
check-staging-build: no eager analytics and same-origin APIs verified
check-cleanup-build: staging · 71 built files · only _astro/fixture-retired.png in both plans
```

</details>

<details>
<summary>Контрольный прогон оркестратора</summary>

```text
ℹ tests 401
ℹ pass 401
ℹ fail 0
ℹ skipped 0
ℹ tests 115
ℹ pass 115
ℹ fail 0
ℹ skipped 0
ℹ tests 10
ℹ pass 10
ℹ fail 0
ℹ skipped 0
ℹ tests 3
ℹ pass 3
ℹ fail 0
ℹ skipped 0
ℹ tests 2
ℹ pass 2
ℹ fail 0
ℹ skipped 0
ℹ tests 3
ℹ pass 3
ℹ fail 0
ℹ skipped 0
check-routes: 41 HTML route(s), 40 in sitemap, 136 local reference(s) verified in dist (source astro, profile a)
check-cleanup-build: production · 71 built files · only _astro/fixture-retired.png in both plans
check-routes: 41 HTML route(s), 40 in sitemap, 137 local reference(s) verified in dist (source astro, profile a)
check-staging-build: 42 protected HTML file(s) verified
check-staging-build: no eager analytics and same-origin APIs verified
check-cleanup-build: staging · 71 built files · only _astro/fixture-retired.png in both plans
```

</details>

## Локальная браузерная приёмка

- 44 fixture-сценария Chromium desktop/mobile и два сценария BFCache прошли на финальной сборке. В основной итерации три отдельные проверки профилей с заглушкой SDK подтвердили активацию и откат. На финальной доработке дополнительно перепроверены runtime и режимы сборки.
- Независимые Chromium, Firefox и WebKit подтвердили, что при чужой блокировке отказ переживает reload и затем сохраняется без нового фрейма или POST. В отдельном полном Chromium возврат из BFCache сохранил прежний документ без повторного просмотра.
- На 41 маршруте применяется одна политика Referer. Локальный Chromium отправил к тому же origin Referer без UTM до выбора.
- Сценарии покрывают вход с UTM, новый и сохранённый выбор, отказ, оба направления смены решения, навигацию и reload, отключённый JS, форму и расписание. Реальные запросы к оператору счётчика и рабочая заявка заменены тестовыми.
- В сетевых прогонах видно отсутствие запросов до выбора, один локальный просмотр после согласия, отсутствие новой отправки при отзыве. Проверены ключи браузерного хранилища и очистка доступных прежних записей.
- Макеты 1440, 390 и 320 px и снимок фокуса на 320 px при 200% находятся в `reports/zvenfit-cookie-consent` рабочей папки. Ссылка в подвале доступна на всех 41 маршруте при 320 px, а клавиатурные действия и клики проверены на трёх ширинах.

## Соответствие проверкам What-If

| Пункт | Идентификаторы из What-If | Результат |
| --- | --- | --- |
| A1, A5 | `decision_record_fail_closed` | PASS |
| A3, A4, A6 | `analytics_payload_allowlist`, `real_counter_network_capture` | Локально PASS. Реальный счётчик ожидает приёмки |
| C1 | `analytics_timeout_leaves_site_working` | PASS |
| C2, C3 | `decision_storage_failure_fail_closed`, `withdrawal_races_and_tabs` | PASS |
| D3, F1 | `withdrawal_races_and_tabs`, `restored_document_does_not_replay` | PASS |
| E1, E3 | `frame_ignores_unsigned_context_and_bad_messages` | PASS |
| E2, I1 | `production_activation_defaults_off`, `operator_release_packet`, `real_counter_network_capture` | Локально PASS. Пакет оператора и реальный счётчик ожидают приёмки |
| E2, K1 | `built_routes_have_no_eager_trackers`, `legacy_lead_with_utm_keeps_success_without_utm`, `legacy_traffic_is_discarded`, `no_optional_requests_without_js` | PASS |
| K2 | `legacy_lead_with_utm_keeps_success_without_utm`, `legacy_queue_delivery_omits_utm` | PASS |
| G2 | `one_hit_no_preconsent_replay`, `withdrawal_races_and_tabs` | PASS |
| P1, P2 | `built_routes_have_no_eager_trackers`, `main_paths_at_320_with_keyboard`, `analytics_timeout_leaves_site_working` | PASS |
| E2, F1 | `withdrawal_races_and_tabs`, `real_counter_network_capture` | Локально PASS. Реальный счётчик ожидает приёмки |

[Контракты и границы тестов](../../ledger/boundary-tests.md) · [Изменения интерфейсов](../../ledger/public-surface-changes.md) · [Ограничения загрузки](../../ledger/performance-budgets.md)

## Условия публикации и включения

- Текст в плашке пока черновой. Оператор должен утвердить текст, версии, цели, получателей, состав данных, хранение и порядок отзыва. Перечень проверяемых сервисов и решений приведён в [плане](1-plan.md).
- Реальный счётчик проверяется на защищённом стенде с выделенным тестовым ID до включения. Нужны отдельные результаты по сети, cookie, storage, содержимому запросов, отзыву и режиму без JS.
- Публикация локальной версии и включение реального счётчика требуют отдельных действий. При необходимости обновления release-пины ссылаются на одну проверенную опубликованную ревизию autotests.

## Самопроверка перед G3

- План, what-if и handoff утверждены, Evidence перечислены в таблице выше.
- Три независимых ревью завершены с APPROVED. Дополнительная четвёртая итерация выполнена с разрешения пользователя. Замечание по конкурирующим выборам записано в [отчёте ревью](4-review.md#итоговое-ревью-доработки).
- Контрольный прогон выполнен оркестратором. Цифры сверены с отчётами исполнителя и QA, выдержки логов приведены выше.
- Леджеры обновлены. В рабочем дереве ожидаются изменения этой волны и файлы установки Wave. Коммиты и развёртывание остаются за пределами этого подтверждения.
- G3 утверждает результаты локальной технической приёмки. Условия включения реальной аналитики перечислены отдельно.
