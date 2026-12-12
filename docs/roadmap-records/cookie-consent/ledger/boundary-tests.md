# Граничные тесты согласия на cookie

| Проверка | Инвариант | Где проверяется |
| --- | --- | --- |
| `decision_record_fail_closed` | Неизвестная версия, истёкшая или повреждённая запись не разрешает аналитику | Unit и Chromium |
| `decision_storage_failure_fail_closed` | Неподтверждённое согласие не разрешает аналитику в текущем или новом документе | Unit и Chromium с отказами хранилища |
| `analytics_payload_allowlist` | Запрос до согласия не несёт UTM в Referer. После согласия отправляются только разрешённые поля | Chromium, Firefox, WebKit и проверки сборки |
| `one_hit_no_preconsent_replay` | Один просмотр на документ без воспроизведения предыдущих действий | Chromium |
| `withdrawal_races_and_tabs` | Живой фрейм перепроверяет выбор перед отправкой. Отзыв переживает reload, а запуск команд сериализован с записью отказа | Unit и Chromium, отдельный тест reload в трёх движках |
| `restored_document_does_not_replay` | Возврат из BFCache повторно проверяет отказ без нового просмотра | Chromium с `pageshow.persisted=true` |
| `frame_ignores_unsigned_context_and_bad_messages` | Принимаются сообщения ожидаемого источника, origin, схемы и попытки | Unit и Chromium |
| `analytics_timeout_leaves_site_working` | Ошибка SDK или таймаут не блокируют форму и расписание. В том же документе нет автоматического повтора | Chromium, управляемые часы |
| `built_routes_have_no_eager_trackers`, `no_optional_requests_without_js` | На всех основных маршрутах ровно одна политика Referer. Трекинг не стартует при первом входе, отказе или отключённом JS | Две сборки и Chromium |
| `legacy_lead_with_utm_keeps_success_without_utm`, `legacy_queue_delivery_omits_utm` | Старый запрос принимается, новые строки и повторные уведомления обходятся без UTM | Тесты lead-intake |
| `legacy_traffic_is_discarded` | Старый маяк получает 204 без чтения тела и вывода в stdout/stderr | Unit и отдельный процесс над собранной функцией |
| `main_paths_at_320_with_keyboard` | Кнопки и ссылки доступны с клавиатуры и мышью при 320, 390 и 1440 px и увеличенном тексте | Chromium и отдельная проверка на 200% |
| `production_activation_defaults_off` | Обычная prod-сборка остаётся в `disabled`. Сохранённое решение не включает старый SDK после отката или смены профиля | Проверки сборок и Chromium с заглушкой SDK |

Сетевой прогон реального счётчика на защищённом стенде и подтверждение состава данных оператором проверяются отдельно перед активацией.
