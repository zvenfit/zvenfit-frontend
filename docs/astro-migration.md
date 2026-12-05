# План миграции фронтенда на Astro

Редакция 5.1 от 2026-10-22. История: черновик 2026-10-04, редакция 2 после
собственного ревью 2026-10-05, раздел TypeScript 2026-10-12, независимое ревью
двух рецензентов 2026-10-12, решения владельца R1–R8 и редакция 3 2026-10-19,
второе независимое ревью трёх рецензентов (техническое, процессное и сухой
прогон релиза A) 2026-10-20, решения R9–R12 и редакция 4 2026-10-21, ревью
Codex с владельцем и редакция 5 с исполнимыми контрактами 2026-10-22, панель
независимых оценщиков по деплою и откату (шесть линз, двенадцать голосов
скептиков, судья), решения R13–R15 и редакция 5.1 2026-10-22; находки Codex об
откате влиты в разделы 6 и 9. Редакция 5.1 сохраняет решения R1–R15;
реализация миграции ещё не начата.
С открытием ветки A (PR A1, 2026-10-27) файл живёт в `docs/astro-migration.md`;
статус этапов ведётся в карточке проекта Workspace, здесь только техническая
часть.

Состояние на 2026-11-17: релиз A выпущен 2026-11-16 как `v3.2.0` (коммит
`ba8dd91`) и принят 2026-11-17. После приёмки конвертер удалён, а сравнение с
legacy-базой на каждый PR выключено (раздел 7, «После релиза A: конвертер и
сравнение с legacy сняты»). Всё, что ниже сказано о ветке миграции,
конвертере, закреплённой базе и job `compare-dist`, описывает, как делался
релиз A, и к `main` после этой даты не относится; релиз B не начат.

Связанные записи: [`TODO.md`](../TODO.md) («Footer duplication» и «Navigation
hierarchy» остаются задачами после миграции, «Auto-generate sitemap» закрыт
релизом A),
правило о стеке в [`AGENTS.md`](../AGENTS.md), пункты 1, 2, 4, 5, 6, 7, 8,
10 и 11 ревью фронтенда 2026-09-30 (карточка PRJ-007).

## Перенос исправлений из legacy

Раздел описывает время ветки миграции (2026-10-27 … 2026-11-16) и оставлен как
запись. С релиза A исправление сайта — обычный PR в `main`, который меняет
`src/`; конвертера, закреплённой базы и parity-чеков в `project-checks.json`
с 2026-11-17 нет.

Порядок один для каждого исправления, выпущенного через `main`: слить `main` в
ветку миграции, в том же изменении закрепить этот коммит `main` как
`PARITY_BASE_SHA` (`quality.yml`, оба parity-чека в `project-checks.json`),
перенести исправление в `src/` (перегенерировать страницы конвертером с
`--ref`, поправить компоненты) и дописать абзац ниже. Обе половины держит
`compare-dist`: в обоих режимах он первым делом сверяет legacy-входы с
закреплённой базой и падает, если они расходятся. Legacy-входы — то, что
читает `build-static.cjs`: `public/`, `scripts/snippets/`, сам
`scripts/build-static.cjs` и конфиги `app-links`, `maps`, `structured-data`.
До этой проверки слияние без новой базы оставалось зелёным, если исправление
меняло то, что конвертер заменяет компонентами (текст футера, сниппет
аналитики): конвертер выводит свои контракты из того же дерева, страницы с
его выводом совпадали, а сравнение шло со старой базой.

Сверка идёт двумя способами. Пока кандидат несёт legacy-сборку, с базой
сравнивается его дерево. С этапа A2b legacy-дерева в ветке нет, эта строка
отчёта пишет `skipped`, и работает вторая: `compare-dist` обходит коммиты на
пути от базы к кандидату (потомки базы, они же предки кандидата) и требует,
чтобы каждый, кто ещё несёт `scripts/build-static.cjs`, нёс legacy-входы базы.
Коммит исправления из `main`, влитый после закрепления базы, как раз такой
коммит с другими входами. Поэтому слияние без новой базы падает и тогда, когда
в самой ветке сравнивать уже нечего: иначе конфликт, разрешённый удалением,
без переноса и без новой базы оставался бы зелёным, а исправление пропадало бы
в релизе A. База обязана быть предком кандидата: без этого пути нет, и
проверка падает с просьбой влить этот коммит `main` (в мелком клоне — получить
историю целиком). Оговорки: коммит `main`, который legacy-входы не трогает,
новой базы не требует; удаление legacy-входов по частям при оставленном
`build-static.cjs` считается изменением; коммиты ветки старше базы на пути не
лежат и не проверяются, с какой бы базой они ни делались. На истории ветки до
A2b правило срабатывает только на двух merge-коммитах, где `main` уже влит, а
новую базу закрепил следующий коммит того же PR.

### После A2b: что делает слияние `main`

Legacy-файлов в ветке нет, и `git merge origin/main` обходится с файлами,
изменёнными в `main`, по-разному. Проверено 2026-11-14 на условном
исправлении; какой исход получит файл, зависит от схожести содержимого и
заранее не известен, поэтому после слияния читается `git status`.

- **«Изменён/удалён»** (`deleted by us`, в `git status` — `DU`): файл, которому
  в `src/` нет похожей пары. Так было с `public/index.html`, `404.html`,
  `/privacy/`, страницей тренера, `sitemap.xml`, `js/*-config.js`,
  `build-static.cjs` и `snippets/utm-head.html`. Решение одно: `git rm <путь>`.
  Оставленный в `public/` файл с путём маршрута Astro отдаст вместо страницы
  или эндпоинта, и `check-build` на этом падает.
- **Правка сама попала в `src/`**: git считает удалённый файл переименованным
  в похожий. Побайтные копии получают правку целиком: `public/js/*.js` →
  `src/scripts/`, `public/css/*.css` → `src/styles/`, лицензия imask →
  `src/vendor/`, `robots.txt` → `src/data/robots.production.txt`, три конфига →
  `src/data/*.config.json`. Туда же git относит сниппеты:
  `snippets/analytics-head.html` → `src/components/analytics/counters-head.html`,
  `snippets/app-download-badges.html` → `src/components/AppDownloadBadges.astro`.
  Для скриптов, стилей и конфигов это и есть перенос. Правку в компоненте нужно
  прочитать: сниппет и компонент устроены по-разному.
- **Конфликт содержимого** (`UU`) в `src/pages/**`: так было с `/offer/` и
  `/klubnaya-karta/`. Страницу руками не сливают: берётся своя сторона
  (`git checkout --ours <путь>`), затем страница перегенерируется конвертером
  от новой базы.
- **Новый файл** из `main` (новая страница в `public/`) приезжает без
  конфликта. В `public/` он остаться не может: `check-routes` падает на лишнем
  маршруте. Страница переносится конвертером, файл удаляется.

Дальше как раньше, всё в одном изменении:

1. закрепить влитый коммит `main` как `PARITY_BASE_SHA` в `quality.yml` и в
   обоих parity-чеках `project-checks.json`, даже если конфликтов не было;
2. перегенерировать затронутые страницы: `node
   scripts/migrate/html-to-astro.cjs --ref <новая база> --page <путь>` (с
   `--force` для страницы из `manual.json`). Конвертер читает legacy из git по
   `--ref`, рабочее дерево ему не нужно; `--all --force` покажет, что остальные
   страницы и записи тренеров не изменились;
3. прочитать правки, которые git сам внёс в компоненты, скрипты, стили и
   данные, и донести то, чего он не внёс (сниппет без пары, логика
   `build-static.cjs`);
4. прогнать оба `compare:dist` с новой базой и тесты конвертера
   (`REQUIRE_LEGACY_BASE=1 node --test` для трёх файлов из шага job
   `compare-dist`), дописать абзац ниже.

Что ловит ошибку: слияние без новой базы и без переноса — проверка истории в
`compare-dist`; перенос без новой базы или новая база без переноса —
сравнение страниц и ассетов с базой и тест «страницы равны выводу
конвертера»; оставленный legacy-файл — `check-build` (путь маршрута) или
`check-routes` (лишний маршрут).

### Перенесённые исправления

События форм из [PR #99](https://github.com/zvenfit/zvenfit-frontend/pull/99)
перенесены из `public/js/lead-form.js` в `src/scripts/lead-form.js`.
Runtime-тесты в этой ветке проверяют Astro-источник. Закреплённая legacy-база
для `compare-dist` обновлена до `2758dfe37adc15c604260a87a519372fd08e3a07`.
HTML страниц в этом исправлении не менялся; конвертированные страницы A1
остаются прежними. Для нового SHA повторяются профили `a1` production и staging.

Общий модуль событий сайта также перенесён в `src/scripts/analytics.js`, формы и
расписание используют его API; Base.astro подключает хешированный скрипт в head.
Нормализатор parity явно сопоставляет этот ассет с legacy `/js/analytics.js`.
Runtime-тесты читают `src/scripts`; `check-build` проверяет loader и исключение 404.
Legacy-база общего контракта после слияния
[PR #101](https://github.com/zvenfit/zvenfit-frontend/pull/101):
`03411e869c92679c82f72fb326c7e90a76cfb66f`.

Контакты MAX из [PR #103](https://github.com/zvenfit/zvenfit-frontend/pull/103)
меняют только `public/contacts/platforms/index.html`: описание страницы и новую
карточку с двумя ссылками `max.ru`. Страница ещё не конвертирована, поэтому в
`src/` переносить нечего; A2a сгенерирует её из новой базы. Метод контакта `max`
и хост `max.ru` уже есть в `src/scripts/analytics.js`. Legacy-база после #103:
`d7d838f7ef4218e55056731a10ed85a8d0ff6736`.

Обновление `@grpc/grpc-js` до 1.14.7 из
[PR #104](https://github.com/zvenfit/zvenfit-frontend/pull/104) (релиз `v3.1.2`)
меняет только `functions/lead-intake/package-lock.json`: фронтенд, legacy-сборка
и корневой lock-файл не затронуты, переносить в `src/` нечего. Legacy-база
после #104: `12d025bcae0e83821fc86dea66caa004509d59ab`.

Исправление реквизитов из
[PR #106](https://github.com/zvenfit/zvenfit-frontend/pull/106) (релиз `v3.1.3`)
меняет по одной строке в `public/offer/index.html` и
`public/privacy/index.html`: буква «О» из «ОГРНИП» стояла в конце номера ИНН.
Обе страницы перегенерированы конвертером с `--ref` на новую базу; в
`src/pages/offer/index.astro` и `src/pages/privacy/index.astro` изменилась
только эта строка. Остальные 18 страниц и 21 запись тренеров на новой базе
конвертер выдаёт без изменений; `lastmod` обеих страниц в исправлении не
менялся. Legacy-база после #106:
`b4c7de821bedd2741605f194eaf8ed4334877086`.

Закрепление ревизии автотестов из
[PR #110](https://github.com/zvenfit/zvenfit-frontend/pull/110) (релиз `v3.1.4`)
меняет только SHA `zvenfit-autotests` в `main.yml` и `staging.yml`: с `b7430bb`
на `775c88461fc3fa2ae7de6274d2b2d6ad3ff788f0`
([zvenfit-autotests#8](https://github.com/zvenfit/zvenfit-autotests/pull/8)).
Legacy-входы не затронуты, переносить в `src/` нечего; слияние прошло без
конфликтов, оба workflow получили правку как есть. С этой ревизии сетевой
фильтр автотестов пропускает шрифты из
`https://cdn.jsdelivr.net/fontsource/fonts/`: туда таблица стилей Bunny Fonts,
которую импортирует сайт, теперь отправляет за файлами Roboto и Roboto
Condensed. `quality.yml` и `production-smoke.yml` автотестов берут последний
патч Node 22 (`check-latest`): условие этапа A3 про автотесты выполнено.
Текущая legacy-база:
`d5aeb4a95be8759028064da03b0f40e89ca38db7`.

## 1. Решение и его границы

Сайт остаётся контентным: по плану интеграции с FitBase запись живёт в
приложении, личного кабинета и авторизации на сайте не будет, но на страницах
услуг и тренеров появятся API-виджеты (ближайшие занятия, свободные места).
Нужен не фреймворк приложения, а генератор статики со слоем исходников:
layout, компоненты, данные, конвейер ассетов.

| Вариант | Почему нет |
| --- | --- |
| Статус-кво, расширять маркеры `build-static.cjs` | 40 страниц правятся руками, 36 regex-замен по готовому HTML, общая часть `<head>` живёт в 41 копии, меню в 4 вариантах |
| Vite сам по себе | бандлер, слоя шаблонов не даёт |
| Next.js со static export | React на всех страницах ради трёх виджетов; в export-режиме нет оптимизации картинок и редиректов; смысл появляется только с сервером, которого в Yandex Cloud у нас нет |
| SvelteKit, Nuxt static | фреймворк на каждой странице без выигрыша для контентного сайта |
| Eleventy | крепкий план Б: HTML как есть, data cascade, `eleventy-img`; слабее компонентная модель и схемы данных, агенты снова будут плодить варианты разметки |

Выбор: **Astro, статический вывод, без клиентского фреймворка по умолчанию.**
Островок на Preact или Svelte допустим позже для отдельного виджета, например
расписания, с обоснованием в PR. Это не часть миграции.

**Форма миграции: два релиза.** Релиз A переводит сборку и все 41 страницу
разом в одной ветке и сразу выводит legacy-сборку; релиз B переносит ассеты.
Инкрементальный путь с двойной сборкой отвергнут 2026-10-19: все блокеры
первого независимого ревью сидели в переходной механике.

Проверено 2026-10-20: Astro 7.4.1 требует Node ≥ 22.22 (последний Node 22 —
22.23.3; CI обоих репозиториев берёт `node-version: '22'`, что без
`check-latest: true` может дать более старый 22.x из кэша раннера; локально
24). Компилятор Astro 7 строже к невалидному HTML; `compressHTML` по
умолчанию `'jsx'` и убирает пробелы и переводы строк между элементами на
разных строках; Astro инлайнит обработанные скрипты меньше порога
`assetsInlineLimit`, Vite инлайнит мелкие CSS и `?url`-ассеты. Всё закрыто
настройками раздела 4.

## 2. Инварианты

Что не меняется в релизах A и B:

- URL всех 40 страниц и `404.html`, завершающий слэш, `index.html` в каталогах
  (`build.format: 'directory'`, `trailingSlash: 'always'`).
- `dist/` как единственный артефакт и Object Storage как хостинг. HTML,
  `robots.txt`, `sitemap.xml` без кэша, хэшированные ассеты `immutable`.
- Cloud Functions, API Gateway staging, Basic auth, релизный конвейер
  staging → E2E → production, владение E2E у `zvenfit-autotests`.
- Фирменный стиль; `zvenfit.webflow.css` остаётся глобальной таблицей;
  `webflow.js` и jQuery остаются до пункта 10 ревью.
- На production: аналитика, GTM и UTM. На staging: сторонней аналитики и GTM
  нет; UTM и технический бикон (кроме 404) остаются как в legacy, API через
  same-origin gateway, `noindex`, `robots.txt` побайтно
  `User-agent: *\nDisallow: /\n`. На development (CI автотестов, `npm run
  dev`): аналитики нет, это осознанное отклонение от сегодняшней сборки, UTM и
  бикон есть, `noindex` нет, `site` всегда `https://zvenfit.ru`.
- **Строгий паритет в релизе A.** Разметка, тексты, ссылки, meta, JSON-LD,
  inline-скрипты и атрибуты `data-wf-*`/`w-node-*` не меняются. Единственное
  согласованное отклонение: `public/offer/index.html` подключает `webflow.js`
  без `defer`, общий layout выровняет его с остальными. Браузерная проверка
  2026-10-27: без `defer` legacy `/offer/` падает с `Uncaught TypeError: s is
  not a function` в `webflow.js` (jQuery с `defer` загружается позже, класс
  `w-mod-ix` не выставляется); у Astro-страницы с `defer` ошибки нет. H1 тренеров, H1
  главной, уровни заголовков (пункты 6, 8, 11), GTM, отказ от рантайма
  Webflow, унификация меню и футеров идут отдельными PR после релиза A.

Что меняется и записано как изменение, а не инвариант: правила деплоя
(раздел 6): `js/*-config.js` переходят из `immutable` в no-cache, `--delete`
снимается с прохода ассетов, проход HTML делится на две команды. Всё это
вводится подготовительным PR в `main` на legacy до ветки A (R14); релизы A и
B workflow деплоя не меняют. Очистка устаревших `_astro/*` — отдельная
ручная процедура вне релизного workflow (R13).

## 3. Факты, от которых отталкивается план

Снято с репозитория 2026-10-04 … 2026-10-22; числа считаются по 41 файлу,
если не сказано иное.

### Страницы и общие блоки

- 40 `index.html` плюс `404.html`, 827 KB исходного HTML. Меню: `menu1` на
  главной, `menu2` на 9 страницах услуг, `menu3` на 9 страницах и `404`,
  `menu2-coach` на 21 странице тренеров. 35 страниц несут `data-wf-page` и
  `data-wf-site` на `<html>`, 34 — комментарий Webflow «Last Published».
  Общая часть `<head>` после нормализации почти везде одинакова, но живёт в
  41 копии; содержательно отличаются главная, клубная карта и `404`. Четыре
  страницы несут `data-zvenfit-page` (`club-card`, `group-fitness`, `gym`,
  `mini-groups`), на него опираются проверки и CSS.
- Футер есть на 18 страницах. На 14 это Webflow-пара `section-4` (десктоп) и
  `section-3` (мобильный) с разделителем и iframe карты. Главная,
  `/contacts/platforms/` и `404.html` несут эту же пару плюс новый блок
  `footer-grid`/`footer-locations`. У `/raspisanie/` есть `section-4` и
  `footer-grid`, но нет `section-3` и карты. 23 страницы без футера: все 21
  тренер, `/promos/` и `/promos/apps/`.
- Страницы тренеров. Общий скелет у всех: `menu2-coach` → фото с
  модификатором класса (у одной страницы без модификатора) → карточка с
  именем (`h2.heading-page`) и ролью (`h3.text-block`) → разделитель →
  карточка со списками (`ul.list`, заголовки `li.heading-3`, десять
  вариантов текста и регистра) → разделитель. У 8 страниц дальше идёт
  `section-2` «Сертификаты» с карточками `cat_card areas` (34 ссылки на
  `documents/` в бакете у 7 тренеров, одна из них PDF; у одной страницы
  `section-2` пустой). В конце ссылка на следующего тренера
  (`link-block-page4`; цепочки образуют три цикла на 14, 5 и 2 страницы) и
  кнопка «записаться к …» с именем в дательном падеже. На каждой странице 6
  общих `id="w-node-…"`; у Натальи Шулеповой ещё 6 на карточках сертификатов
  (12 всего). Суффикс равен последним 8 hex `data-wf-page`;
  `zvenfit.webflow.css` содержит правила для этих id (раскладка грида).
  Слайдеров на страницах тренеров нет: `w-slider` живёт на 8 страницах услуг
  и главной. JSON-LD `Person` и хлебные крошки строятся из блока `trainers`
  в `structured-data.config.json` на 21 запись с полями `name`, `jobTitle`,
  `location`.
- Интерактив Webflow: выпадашки на 15 страницах, слайдеры на 9, табы на 3,
  интеракции `data-w-id` на 30. `coaches-show-more.js` подключён только на
  `/gruppovye-trenirovki/`. На странице формы 4 inline-скрипта и 5 внешних:
  jQuery и `webflow.js`, маска телефона `imask` с `unpkg.com` (пункт 1 ревью
  PRJ-007), `lead-config.js`, `lead-form.js`.

### Сборка и проверки

- `build-static.cjs` (1027 строк): минификация CSS и удаление локального
  `webflow.js` до цикла; на каждую страницу: strip GTM на staging → замена
  iframe карты на регион из `maps.config.json` → сниппеты head (аналитика
  кроме staging, UTM) → Open Graph из title и description → JSON-LD из
  `structured-data.config.json` (полный граф на `/` и `/contacts/platforms/`,
  `Person` для 21 тренера) → бейджи приложений (без футерного блока на
  `/contacts/platforms/` и `/promos/apps/`) → скрипты карт → трафик-бикон
  (кроме 404) → `noindex` на staging → класс `slash-prefix` → cache-bust
  `?v=ASSET_VERSION`. После цикла: `robots.txt` для staging, подстановка
  `LEAD_API_URL`, `SCHEDULE_API_URL`, `TRAFFIC_API_URL` в `js/*-config.js` (в
  development пустые значения заменяются на `http://localhost:3000`,
  `…/schedule`, `…/traffic`), запись `maps-config.js` с `apiKey` из
  `Y_MAPS_API_KEY`, фото организаций с Яндекс Карт по сети с fallback.
- `check-build.cjs` делает 33 проверки: `dist/index.html`, `maps-config.js`
  без плейсхолдера и с `window.ZVENFIT_MAPS` (исполняется в `vm`), CDN-адрес
  `webflow.js` на каждой странице из `public/` (и падение, если таких страниц
  ноль), форма (дубли `id`, `method="post"`, нативный select, `role="alert"`),
  клубная карта (дубли `id`, canonical, `?v=` у CSS и скриптов,
  `data-map-set`, ≥ 8 CTA, `main#main-content`, `#contacts`, стили со scope по
  `data-zvenfit-page`), ссылка «Самостоятельно» в тренажёрном зале, логотип
  512×512, трафик-скрипты на главной, `404` без бикона, логотип в JSON-LD,
  SVG-шеврон нативного select и `prefers-reduced-motion` точными строками в
  `public/css/zvenfit.webflow.css`.
- `webflow-layout.test.cjs` требует `checkedPages > 0` и читает две страницы из
  `public/` на уровне модуля; входит в `test:scripts` и `test:layout`.
  `check-staging-build.cjs` проверяет `noindex`, отсутствие аналитики,
  байт-в-байт `robots.txt` и staging-адреса в `dist/js/*-config.js`.
  `test:build` и `test-staging-build.cjs` вызывают `build-static.cjs`
  напрямую; `test-staging-build.cjs` сам задаёт `NODE_ENV`, адреса и
  `ASSET_VERSION`, потому что деплой вызывает его без окружения.
- `smoke-production.cjs` запускается в деплое после заливки и на staging, и
  на production: ищет на форме `<script src="…/js/lead-form.js">`,
  `/js/traffic-beacon.js`, `/js/lead-config.js`, `/js/traffic-config.js`, на
  расписании `/js/schedule.js` и `/js/schedule-config.js`, скачивает конфиги
  и читает `window.ZVENFIT_*`. Регулярка требует литерал `/js/<имя>`, query
  необязателен.
- `deploy-lead-intake.test.cjs` требует `ASSET_VERSION: ${{ github.run_number }}`
  в `_deploy-environment.yml`, **ровно три** команды `aws s3 sync` (состояние до
  подготовительного PR этапа 0),
  `timeout-minutes ≤ 20` у каждого job, job `quality` без `name:` и `paths:`,
  и запрещает npm-скрипты по маскам `playwright|e2e` (имя) и
  `playwright|tests?[:/]e2e|tests?[:/]staging` (команда).
- Деплой до подготовительного PR (`_deploy-environment.yml`, то же в
  `deploy:yc`): три прохода `aws s3 sync --delete`: (1) всё кроме `*.html`,
  `robots.txt`, `sitemap.xml` с `immutable`; (2) `robots.txt` и `sitemap.xml`
  no-cache; (3) `*.html` no-cache. Конфиги `js/*-config.js` сегодня уходят с
  `immutable` и живут только благодаря `?v=`. В CI каждый файл `dist`
  перезаливается всегда: `build-static.cjs` пересоздаёт `dist/`, время
  изменения файлов новее объектов в бакете, и новый `Cache-Control`
  применяется; не перезаливаются файлы только при ручном `deploy:yc` из
  старого `dist`. `--metadata-directive REPLACE` при загрузке с диска ничего
  не делает, но регулярка теста деплоя использует его как границу команды.
- Окружение: workflow передаёт `NODE_ENV` (`staging`/`production`),
  `LEAD_API_URL`, `SCHEDULE_API_URL`, `TRAFFIC_API_URL`, `Y_MAPS_API_KEY`,
  `ASSET_VERSION`; CI автотестов и `npm run dev` используют
  `NODE_ENV=development`. Astro режимы задаются `--mode`; `.env.<mode>`
  читается по режиму, `.env` и `.env.local` всегда; экспортированный
  `NODE_ENV` просачивается в Vite и делает `import.meta.env.PROD` ложным при
  `staging`.
- Дополнительная проверка 2026-10-22: `stripGoogleTagManager` в
  [build-static.cjs](../scripts/build-static.cjs) (строки 352–357)
  захватывает текст от ближайшего `<script` до GTM, пересекая закрывающие
  теги. Изолированный прогон функции по исходному HTML показал удаление
  `favicon` и `apple-touch-icon` на всех проверенных страницах; на клубной
  карте также теряется собственный `og:image`, после чего
  `injectOpenGraphHead` (строки 413–416) подставляет `og:image` из конфига
  вместо `club-card/hero.webp`. Потеря bootstrap Webflow (`w-mod-js`) на трёх
  перепроверенных страницах не воспроизвелась и в условие не входит. В
  production функция не вызывается (строка 903). Исправление на legacy до
  открытия A — условие этапа 0; этот дефект не становится исключением из R6
  и не переносится в Astro.
- Корневого `tsconfig.json` нет; `.astro/` не в `.gitignore`; ESLint линтит
  `public/js/**/*.js` как модули, `max-lines` 300 для всех файлов с
  исключением для `schedule.js` и `yandex-map.js`, `plugin:prettier/recommended`,
  `import/no-default-export`, override для `*.ts` с `parserOptions.project`
  только из tsconfig функций; Prettier без плагина для `.astro`. 10 страниц
  длиннее 300 строк. Репозиторий на GitHub публичный.

### Ассеты

- В бакете `zvenfit/v2` по данным ревью 2026-09-30 122 файла без
  `Cache-Control`; листинг закрыт, размер неизвестен. Из репозитория
  ссылаются 132 уникальных URL: 81 фон в `zvenfit.webflow.css` (из них 47
  фото тренеров в `images/coaches/`), 8 в `klubnaya-karta.v1.css`, favicon и
  webclip в `<link>`, сертификаты в `<a href>`, `og:image` из конфига
  (`webclip.png`) и собственный `og:image` клубной карты, три SVG-бейджа из
  `app-links.config.json`, два пина и 8 фото локаций из `maps.config.json`,
  вендорные файлы и шрифт. На всём сайте один тег `<img>`. По уникальным
  файлам: JPEG 63, WebP 37, PNG 16, SVG 10, GIF 1. Вывод: компонент `<Image>`
  Astro почти не применим, выигрыш по весу даёт скрипт на sharp с
  переписыванием CSS.
- Шрифты: Roadrage как `roadrage.ttf` из бакета через `@font-face`; Roboto и
  Roboto Condensed через `@import` с `fonts.bunny.net` (с ноября 2026 эта
  таблица стилей ссылается на файлы шрифтов на
  `cdn.jsdelivr.net/fontsource/fonts/`). Вендорные файлы из
  бакета: `normalize.min.css`, `webflow.min.css`, `jquery-3.5.1.min.js`,
  `webflow.js?v=`; с `unpkg.com` — `imask`.
- `robots.txt` запрещает `/js/` и `/css/`; уже после релиза A под `/js/`
  остаются только конфиги, стили и скрипты лежат в `/_astro/` (пункт 7 ревью).

### Скрипты

- 2546 строк: `schedule.js` 1272, `yandex-map.js` 768, `utm-attribution.js`
  230, `lead-form.js` 194, остальное мелочь. Четыре файла обёрнуты в IIFE,
  три выполняются на верхнем уровне. Общих переменных между файлами нет,
  только `window.ZVENFIT_LEAD_API`, `window.ZVENFIT_SCHEDULE_API`,
  `window.ZVENFIT_TRAFFIC_API` и `window.ZVENFIT_MAPS`. `traffic-beacon.js`
  читает свой конфиг сразу при выполнении, остальные лениво: порядок
  «конфиг раньше потребителя» обязателен.
- jQuery в нашем коде не используется, только рантаймом Webflow. `webflow.js`
  требует глобальный jQuery, загруженный раньше классическим скриптом.
- Имена чанков Astro для обработанных `<script>` берутся из компонента, а не
  из basename файла; basename сохраняют только `?url`-ассеты
  (`_astro/[name].[hash][extname]`).

### Автотесты

- 12 спек, 11 вызовов `blockNonEssentialResources` в 10 файлах: 6 с
  настройками по умолчанию, 5 с `allowLayoutResources`, из них 4 ещё и с
  `allowRuntimeResources`. Хелпер режет `image` и `media` всегда, остальное
  не с origin сайта блокирует и по флагам пропускает CSS и шрифты с хоста
  бакета, с `fonts.bunny.net` и, с ревизии `775c884`, из
  `cdn.jsdelivr.net/fontsource/fonts/`, а также `js/` с хоста бакета.
  Same-origin запросы других типов проходят всегда. Пока вендорные CSS/JS и
  шрифты остаются в бакете (до релиза B), условия тестов не меняются.
- Стабы `tests/support/api-stubs.ts` перехватывают `**/js/lead-config.js*` и
  `**/js/schedule-config.js*`; `traffic-config.js` не стабится.
- Webflow-классы в локаторах: `.w-dropdown-list`, `.w-dropdown-toggle`,
  `.w-slider`, `.section-3`, `.section-4`, `.div-block-6` в пяти файлах;
  маршруты берутся из `dist/sitemap.xml` (`<loc>https://zvenfit.ru/…`).
- CI автотестов (`quality.yml`, ежедневный `production-smoke.yml`) чекаутит
  `zvenfit-frontend@main`, `npm ci`, `NODE_ENV=development npm run build` на
  `node-version: '22'` (с ревизии `775c884` с `check-latest: true`), затем
  раздаёт `dist/`. Локальный прогон:
  `ZVENFIT_FRONTEND_PATH=<checkout> npm run check` в `zvenfit-autotests`
  (`tsc --noEmit` и все спеки кроме `staging/**`), статический сервер отдаёт
  `<checkout>/dist`, ничего не собирает.
- Релизный E2E на staging это `tests/staging/staging.spec.ts`, 8 тестов, с
  Basic auth и настоящими конфигами. Environment staging разрешает деплой
  только из `main`: прогнать ветку на staging до merge нельзя.
- Состояние на 2026-10-20: gateway staging теряет около половины
  TCP-соединений на уровне handshake, приложение при установленном
  соединении отвечает нормально. Релиз #79 (14 октября) упал на staging-smoke
  с `fetch failed`, production выкачен вручную с `skip_staging`, релиз #80
  отменён и не выкачен; production на #79, `main` на #80, последний зелёный
  staging E2E 5 октября. Причина установлена 2026-10-22: инцидент Yandex
  Cloud #2136 с 11 октября 04:00 МСК (повреждение дата-центра во Владимире,
  платформа в аварийном режиме, не закрыт на 22 октября). Из той же сети
  вход Cloud Functions `functions.yandexcloud.net`, через который production
  ходит за расписанием и заявками, отвечает 4 раза из 10, сайт через CDN
  стабилен. Со стороны репозитория чинить нечего; восстановление staging и
  функций — ожидание окончания инцидента, условие входа в ветку A (этап 0).

## 4. Целевая структура

```
astro.config.mjs            site 'https://zvenfit.ru', trailingSlash 'always',
                            compressHTML false, build.inlineStylesheets 'never',
                            vite.build.assetsInlineLimit 0, vite.build.cssMinify false,
                            интеграция zvenfit:site-css (scripts/lib/site-css.cjs)
tsconfig.json               extends astro/tsconfigs/strict
src/
  layouts/Base.astro        <html lang data-wf-page data-wf-site data-zvenfit-page>,
                            head, CSS, скрипты
  components/
    Menu.astro              variant: home | service | coach | plain  (menu1/2/2-coach/3)
    Footer.astro            Webflow-пара section-4/section-3 с MapRegion;
                            флаги withGrid, withMobile, withMap
    MapRegion.astro         регион карты из maps.config.json (замена iframe)
    Analytics.astro         Top.Mail.Ru + Метрика + GTM (до пункта 5), mode production;
                            placement: head | body, исходное место каждого блока
    UtmHead.astro           снипет UTM
    OpenGraph.astro         из title/description/og:image страницы
    StructuredData.astro    из structured-data.config.json и коллекции тренеров
    AppDownloadBadges.astro, AppDownloadPlatforms.astro, AppDownloadPromo.astro
    TrafficBeacon.astro
  pages/                    40 страниц, 404.astro, sitemap.xml.ts, robots.txt.ts,
                            js/lead-config.js.ts, js/schedule-config.js.ts,
                            js/traffic-config.js.ts, js/maps-config.js.ts
                            js/vendor/imask-7.6.1.LICENSE.txt.ts (текст из vendor/)
    trenery/[slug].astro    из коллекции
  content.config.ts         коллекция trainers; схема в lib/trainer-schema.ts
                            (zod из astro/zod, раздел 7, A2)
  content/trainers/*.json   21 запись
  data/                     app-links, maps, structured-data, map-photos snapshot
  scripts/                  schedule.js, lead-form.js, yandex-map.js, utm, beacon,
                            coaches-show-more.js, accordion-horizontal.js:
                            классические скрипты через импорт ?url (релиз A)
  vendor/                   imask (релиз A, после пункта 1 PRJ-007); jquery,
                            webflow.js, normalize.min.css, webflow.min.css (релиз B)
  styles/                   zvenfit.webflow.css, klubnaya-karta.v1.css, fonts.css
  assets/ (релиз B)         images/, fonts/
public/                     в A две images/*.svg; favicon и webclip добавляются в B
scripts/migrate/html-to-astro.cjs   одноразовый конвертер; удалён 2026-11-17, после
                                    приёмки релиза A
scripts/migrate/manual.json         страницы с ручными правками и причины; удалён
                                    вместе с конвертером, причины перенесены (раздел 7)
scripts/compare-dist.cjs            проверка паритета (остаётся как инструмент)
scripts/check-routes.cjs            общий guard маршрутов и ресурсов для Astro и legacy
                                    (появляется на legacy подготовительным PR этапа 0);
                                    с 2026-11-17 читает только исходники Astro
scripts/inventory-bucket.cjs        инвентаризация бакета (этап 0)
scripts/optimize-images.cjs         sharp-конвейер (релиз B)
scripts/snapshot-bucket.sh          снимок бакета перед релизом A (этап 0)
scripts/deploy.config.json          профиль сборки legacy | a | b (появляется на legacy)
scripts/cleanup-bucket-assets.cjs   очистка устаревших ассетов бакета, dry-run по умолчанию
scripts/__tests__/cleanup-bucket-assets.test.cjs   тесты очистки на фикстурах
.github/workflows/cleanup-assets.yml   ручной запуск очистки, workflow_dispatch
```

Конфиги контента `app-links.config.json`, `maps.config.json` и
`structured-data.config.json` переезжают из `scripts/` в `src/data/` в
релизе A; блок `trainers` уходит в коллекцию. Служебный
`scripts/deploy.config.json` остаётся рядом со скриптами деплоя.

### Данные общих компонентов

- `Menu.astro`: кроме `variant`, получает `secondary: { label, href,
  target?, dataBack? }`, `ctaTarget?`, `logo: 'svg' | 'text'`, `logoLabel?`,
  `logoEmbedClass?` и точные `wNode` из исходной страницы. Именованные слоты
  `cta`, `secondary`, `reviews`, `contacts` соответствуют
  `link-block-page1` … `link-block-page4`; у coach — `back` и `next`.
  Идентификаторы не восстанавливаются из одного общего префикса для всех
  страниц. `dataBack: true` выводит `data-back="true"`, отсутствие флага —
  отсутствие атрибута. У coach также передаётся `nextSlug`.
- Значения извлекаются из страницы, а не назначаются только по классу меню:
  тарифы, карты с доменами `yandex.ru` и `yandex.kz`, ссылка назад и CTA
  различаются внутри одного варианта. Текстовый логотип расписания,
  `aria-label`, `target` и классы обёртки сохраняются. Ссылка групповых
  тренировок на `yandex.kz` остаётся по R6; возможное исправление — отдельный
  PR после A.
- `Footer.astro`: кроме `withGrid`, `withMobile`, `withMap`, получает
  `location: 'chekhova' | 'nakhabinskoe'` и `anchorId?`. Вторая локация —
  у групповых тренировок; адрес, телефон и часы сохраняются. `id="contacts"`
  выводится только там, где он был. Юридическая ссылка на текущую страницу
  получает прежние `w--current` и `aria-current="page"` по
  `Astro.url.pathname`; остальные атрибуты и порядок классов сохраняются.
- Клубная карта сразу записывается в `manual.json`: собственные меню с
  img-логотипом и футер с отличающимися `rel` и часами остаются в странице.
  `Menu.astro`/`Footer.astro` к этим блокам не применяются. Любое другое
  различие, не выражаемое данными компонента, также требует записи в
  `manual.json`, а не молчаливой унификации.
- `Analytics.astro` выводит блок только при `MODE === 'production'`.
  Head-блок сохраняет порядок GTM и сниппета Top.Mail.Ru/Метрики, включая
  `noscript`. Вызов с `placement="body"` стоит на месте исходного GTM
  `noscript`, а не в едином хвосте layout: у тренеров он может предшествовать
  jQuery, у формы — скриптам формы. Скрипты карт и трафика добавляются после
  исходного содержимого body в прежнем порядке.

Как это реализовано в A2a (2026-11-13):

- `Menu.astro`: позиции ссылок заданы props, а не слотами. `plain` —
  `secondary` с номером блока `block` (класс `link-block-pageN`), `logo`,
  `logoLabel`, `logoText`; `home` — `wNode: { call, cta, contacts }`;
  `service` — `secondary`, `ctaTarget?`, `logoEmbedClass`,
  `wNode: { cta, secondary, reviews, contacts }`; `coach` — `nextSlug`,
  `wNode: { back, next }`. Идентификаторы `w-node-*` передаются со страницы как
  есть: у `/trenazhernyj-zal/mini-gruppy/` они несут суффикс страницы
  персональных тренировок, а CSS адресует их буквально.
- Выпадающее меню (`w-dropdown`, 9 вариантов на 15 страницах) в контракт
  `Menu.astro` не входит и остаётся разметкой страницы.
- `Footer.astro`: `location: 'chekhova' | 'nahabinskoe-shosse'` (ключи
  локаций из `structured-data.config.json`), `withGrid`, `withMobile`,
  `withMap`, `badges`, `anchorId` (секция `section-4`) и `mobileAnchorId`
  (секция `section-3`): на страницах с якорями это `contacts` и `contact`.
  Блок с двумя клубами — `FooterGrid.astro`; десктопная и мобильная секции
  отличаются в нём одним неразрывным пробелом в строке часов.
- `Analytics.astro` получил `frameTitle`: у клубной карты iframe GTM несёт
  `title`.

Шаблоны общих компонентов сохраняют межтеговые whitespace-узлы legacy:
между inline-block ссылками меню пробелы влияют на отступы.
`compressHTML: false` позволяет сохранить их; допустимые технические
нормализации ограничены правилами раздела 8.

### Скрипты в релизе A: классические, через `?url`

Существующие семь скриптов в релизе A не становятся модулями. Они лежат в
`src/scripts/`, импортируются как `?url` и подключаются
`<script is:inline src={url}>` с исходными атрибутами каждой страницы:
у всех семи есть `defer`, у `accordion-horizontal.js` и
`coaches-show-more.js` также `type="text/javascript"`. Эндпоинты подключаются
отдельно: `lead-config.js` без `defer`, `schedule-config.js`,
`traffic-config.js`, `maps-config.js` с `defer`. Ничего сверх исходных
атрибутов не добавляется, кроме согласованного `defer` у Webflow на `/offer/`.
Имя файла сохраняется в
`_astro/lead-form.<хэш>.js`, семантика не меняется (без strict mode, порядок
как сейчас), smoke находит их по basename, хэш даёт `immutable`. Перевод в
модули и TypeScript — отдельная итерация после миграции.

### TypeScript

- Astro компилирует frontmatter `.astro`-файлов как TypeScript.
  `tsconfig.json` расширяет `astro/tsconfigs/strict`; `@astrojs/check` и
  существующий `typescript` 5.x в devDependencies; `astro check` в
  `quality.yml` с этапа A1: типы компонентов, props и схем коллекций.
- Схема коллекции тренеров на zod (`import { z } from 'astro/zod'`) даёт
  типы данных без ручного описания; ошибка в JSON-записи ломает сборку.
- Эндпоинты и новые клиентские скрипты пишутся сразу на TypeScript.
- Перевод существующих скриптов на модули и `.ts` — отдельная итерация после
  миграции вместе с их ревизией (раздел «После миграции»). Порядок: сначала
  `// @ts-check` с JSDoc, потом модули, потом `.ts` файл за файлом; поведение
  не меняется, проверка — те же E2E.
- Общие типы контрактов API между функциями и скриптами сайта — кандидат для
  общего пакета по PRJ-009, в миграцию не входит.

### Конвертер

Конвертер удалён 2026-11-17, после приёмки релиза A: страницы и записи
тренеров с этого дня правятся руками. Раздел оставлен как описание того, как
они получены; код читается из истории, например
`git show ba8dd91:scripts/migrate/html-to-astro.cjs`.

`scripts/migrate/html-to-astro.cjs` детерминирован: та же страница на входе
даёт тот же `.astro` на выходе. Читает исходник по полному SHA legacy-базы
(`--ref <SHA>` из отчёта этапа), а не из меняющегося `main` или рабочего дерева,
потому что после A2 в ветке `public/` страниц нет. Что делает:

- вынимает title, description, canonical, `og:image` страницы (у клубной карты
  свой), `data-wf-page`, `data-wf-site`, `data-zvenfit-page`, вариант меню,
  данные меню/футера из контракта выше, флаги карт и CSS страницы,
  `sitemap: { updated, changefreq, priority }` из исходного sitemap во
  frontmatter;
- тело переносит как есть; экранирует фигурные скобки в тексте; ставит
  `is:inline` всем `<script>`, включая теги только с `src` (иначе Astro
  соберёт их как модуль); `<style>` в страницах нет;
- заменяет известные общие блоки (head, меню, футер, бейджи, маркеры) на
  компоненты; применяет `slash-prefix` один раз;
- извлекает GTM из head и body: сырой блок заменяется вызовом компонента
  на том же месте; атрибуты всех `script` и `link` сохраняются;
- проверяет обратимость меню и футера: отрендеренный production-блок с
  извлечёнными props сравнивается с блоком legacy production **dist** по
  правилам раздела 8. В исходном `public/` ещё находятся iframe и маркеры сборщика,
  поэтому он не является эталоном результата компонента. Неизменность этих
  блоков на staging доказывается сравнением режимов раздела 8. Несовпадение даёт
  ненулевой код, diff и необходимость записи причины в `manual.json`;
- для страниц из `scripts/migrate/manual.json` завершается ненулевым кодом с
  причиной; перезапись только с `--force`, после чего ручная правка
  переносится заново и фиксируется в том же файле.

С A2a (2026-11-13) конвертер состоит из трёх модулей: `html-to-astro.cjs`
(CLI, head, тело страницы), `shared-blocks.cjs` (контракты меню и футеров:
эталон футера берётся из `/privacy/` и `/` того же ref) и `trainer-page.cjs`
(строгая грамматика страницы тренера). Дополнения к списку выше:

- страница тренера (`/trenery/trener-*/`) превращается в запись коллекции
  `src/content/trainers/<slug>.json`; каждое отклонение разметки, попавшее в
  блок `legacy` записи, должно быть названо в `manual.json`
  (`trainers.legacy`: причина и список записей), иначе `--all` завершается
  ошибкой;
- у страницы из `manual.json` поле `keep` перечисляет блоки (`menu`,
  `footer`), которые при `--force` остаются разметкой страницы; iframe карты и
  маркеры бейджей внутри них всё равно заменяются компонентами. Поэтому
  клубная карта перегенерируется детерминированно, ручной правки после
  конвертера нет;
- маркеры секций приложений заменяются компонентами с отступом сниппета,
  свои скрипты — импортами `?url`, конфиги остаются на путях `/js/*-config.js`;
- `viewbox` у inline-SVG записывается как `viewBox`: HTML-парсер восстанавливает
  регистр внутри SVG, дерево то же, а типы Astro принимают только написание
  из спецификации;
- `--all` без `--force` конвертирует всё, кроме страниц из `manual.json`, и
  завершается ненулевым кодом, перечислив их;
- тест `html-to-astro.test.cjs` сверяет закоммиченные страницы и записи
  тренеров с выводом конвертера: до A2b от `HEAD`, пока `public/` был в
  дереве, с A2b от закреплённой базы. До релиза A эти файлы не правятся
  руками.

Факты о компиляторе Astro 7.4.2, установленные в A1 (2026-10-27) и учтённые
конвертером и компонентами:

- HTML-комментарии внутри дочернего содержимого компонента (default- и
  именованные слоты, `<Fragment>`) и внутри выражений `{…}` компилятор
  удаляет; комментарии на верхнем уровне шаблона страницы, layout и
  компонента сохраняются. Комментарии GTM, Webflow и любые комментарии из
  тела страницы выводятся через `set:html`.
- Символ U+00A0 и другие Unicode-разделители (категория Zs, U+0085) в тексте
  шаблона компилятор превращает в обычный пробел; в шаблонах и конвертере они
  записываются сущностями (`&nbsp;`, `&#x2009;`). U+200D (ZWJ) сохраняется.
- Фигурные скобки в тексте читаются как выражения даже внутри обычных
  элементов; в значениях атрибутов они литеральны. Конвертер экранирует их
  как `&#123;`/`&#125;` везде, кроме содержимого `<script>` и `<style>`.
- Пробелы в начале и в конце шаблона компонента отрезаются; пробелы между
  узлами внутри шаблона и внутри слотов сохраняются (при `compressHTML:
  false`). Поэтому пробелы между соседними компонентами задаёт вызывающий
  шаблон (`{'\n  '}`), а не сам компонент.
- Прямо в дочернем содержимом компонента (default-слот) пробельный текст,
  идущий после выражения `{…}` перед следующим элементом, компилятор
  отбрасывает; внутри обычного элемента и после вызова компонента он
  сохраняется (установлено в A2a, 2026-11-13). В шаблоне тренеров такие
  промежутки заданы выражениями.
- После `<!DOCTYPE html>` компилятор ставит перевод строки; parse5 его не
  видит. Самозакрывающиеся `<img … />` выводятся как `<img …>`; дерево то же.
- CSS, импортированный через `?url`, Vite 8 по умолчанию минифицирует
  lightningcss, а Astro собирает с целью `esnext`. Минификатор тогда выбирает
  самый короткий современный синтаксис: `(max-width: 767px)` становится
  диапазонным `(width<=767px)` (38 из 42 media-запросов
  `zvenfit.webflow.css`), `top/right/bottom/left` сливаются в `inset`. Safari
  до 16.4 и Chrome до 104 диапазонный запрос отбрасывают целиком, то есть на
  таких устройствах перестают применяться все брейкпоинты. Найдено 2026-11-12
  сверкой объявлений собранных таблиц; ни HTML-паритет, ни сверка вычисленных
  стилей в актуальном Chromium этого не показывают. Поэтому
  `vite.build.cssMinify: false`, а интеграция `zvenfit:site-css`
  (`scripts/lib/site-css.cjs`) после сборки минифицирует
  `zvenfit.webflow.<хэш>.css` тем же clean-css level 2, что и
  `build-static.cjs`: файл побайтно равен legacy `zvenfit.webflow.min.css`.
  Остальные таблицы выходят неминифицированными, как их отдавал legacy (Vite
  при этом всё равно поднимает `@import` и `@charset` в начало файла, поэтому
  интеграция берёт исходник, а не то, что выдал Vite). Хэш в имени считается
  от исходника, а файл отдаётся как `immutable`: другой вывод минификатора
  при том же исходнике не дошёл бы до тех, у кого файл уже в кэше. Поэтому
  версия clean-css закреплена в `scripts/lib/site-css.cjs`, и сборка падает,
  если установлена другая. `build.cssTarget` и браузерный `build.target` не
  задаются: с ними Astro сам прогоняет CSS через lightningcss. `compare-dist`
  сравнивает собранные байты таблиц, `check-build` сверяет файл с clean-css
  от исходника и запрещает диапазонные media-запросы в любом CSS из `_astro/`
  (в `@media` и в `@import`).

## 5. Карта замен `build-static.cjs`

| Сейчас | После релиза A |
| --- | --- |
| копирование `public/` в `dist/` | вывод Astro в `dist/`; `public/` только статика |
| маркеры и сниппеты head, бейджи, секции приложений | компоненты в layout и на страницах |
| Open Graph из title/description | `OpenGraph.astro` из props страницы |
| JSON-LD из конфига | `StructuredData.astro`: те же данные, полный граф на `/` и `/contacts/platforms/`, `Person` 21 тренера из коллекции |
| замена iframe карты | `MapRegion.astro` по `maps.config.json`; ключи страниц в прежней конвенции (`'/404.html'`, `'/contacts/platforms/'`) |
| скрипты карт и трафика | layout по props `hasMaps`, `trackViews`; `traffic-config.js` всегда раньше бикона |
| лицензия `imask` (`js/vendor/imask-7.6.1.LICENSE.txt`) копируется вместе с `public/` | эндпоинт `src/pages/js/vendor/imask-7.6.1.LICENSE.txt.ts` отдаёт текст из `src/vendor/` по прежнему адресу: в минифицированном файле баннера лицензии нет, а MIT требует текст вместе с копией; `check-build` сверяет байты `dist` с исходником |
| `?v=ASSET_VERSION` для своих файлов | хэши в `_astro/` через `?url`; `?v=` остаётся только у бакетного `webflow.js` до релиза B |
| минификация CSS | тот же clean-css level 2 после сборки (интеграция `zvenfit:site-css`), минификатор Vite выключен; байты `zvenfit.webflow.css` равны legacy; `klubnaya-karta.v1.css` импортируется на своей странице и выходит как исходник |
| `js/*-config.js` с подстановкой URL | эндпоинты `src/pages/js/*-config.js.ts` с теми же путями и содержимым `window.ZVENFIT_* = '…'`; переменные читаются при сборке как есть; в `development` пустые значения заменяются на `http://localhost:3000`, `…/schedule`, `…/traffic`, в `staging` и `production` пустое значение валит сборку |
| `maps-config.js` с `apiKey` | эндпоинт `js/maps-config.js.ts` из данных, снимка фото и `Y_MAPS_API_KEY`; пустой ключ допускается как в legacy, правило обязательных API URL на него не распространяется |
| strip GTM, `noindex`, `robots.txt` для staging | ветвление только по `import.meta.env.MODE` (никогда по `PROD`/`DEV`) в обеих частях `Analytics.astro`, layout и `robots.txt.ts`; layout заменяет существующий robots meta на `noindex, nofollow`, а не добавляет второй (в том числе у 404 с исходным `noindex, follow`) |
| фото организаций с Яндекс Карт при сборке | отдельная команда `maps:snapshot` обновляет `src/data/map-photos.json`; это не npm lifecycle `prebuild`. Ключи и массивы URL имеют формат `maps.config.json.locationPhotos`. Обычная сборка читает фиксированный снимок и сеть не трогает; механизм сравнения с legacy — раздел 8 |
| `slash-prefix` | применяется конвертером, в сборке не нужен |
| ручной `sitemap.xml` | `src/pages/sitemap.xml.ts`: страницы через `import.meta.glob('./**/*.astro', { eager: true })` с `export const sitemap = { updated, changefreq, priority }` в каждой; `404.astro` и `trenery/[slug].astro` исключены из glob, маршруты тренеров берутся из коллекции. Все значения импортируются из исходного XML: 9 значений priority и 4 changefreq, lastmod у всех 40 URL. Формат как сейчас (`loc`, `lastmod`, `changefreq`, `priority`); интеграция `@astrojs/sitemap` не подходит, она пишет `sitemap-index.xml` |
| `robots.txt` | `src/pages/robots.txt.ts`: production как сейчас, staging побайтно `User-agent: *\nDisallow: /\n` |

Релиз B: вендорные jQuery, `webflow.js`, `normalize.min.css`, `webflow.min.css`
переезжают в `src/vendor/`, подключаются через `?url` и
`<script is:inline src>` / `<link>` в прежнем порядке (jQuery, затем
`webflow.js`); `ASSET_VERSION` исчезает из сборки, workflow и теста деплоя.

## 6. Сборка, режимы и деплой

- `npm run build` = `MODE=${NODE_ENV:-production}; ASTRO_TELEMETRY_DISABLED=1
  NODE_ENV=production astro build --mode "$MODE"`: режим берётся из
  `NODE_ENV`, но в процесс Astro уходит нормализованный `NODE_ENV`, чтобы
  `import.meta.env.PROD` не зависел от окружения. Режимы `production`,
  `staging`, `development`. Переменные окружения не переименовываются.
- Порядок проходов `aws s3 sync` в `_deploy-environment.yml` и `deploy:yc`
  **с подготовительного PR этапа 0** (решение R7, срок уточнён R14): три
  прохода, четыре команды. (1) ассеты без `--delete`, `immutable`, с
  исключениями `*.html`, `robots.txt`, `sitemap.xml`, `js/*-config.js`;
  (2) `robots.txt` и `sitemap.xml`, no-cache, `--delete` внутри фильтра;
  (3) сначала `js/*-config.js`, затем `*.html`, обе команды no-cache, с
  `--delete` внутри своих фильтров (R15): снятая страница исчезает релизом,
  как сегодня, а конфиг обновляется раньше ссылающегося на него HTML.
  `--delete` запрещён только в проходе 1: ассеты в релизе не удаляются
  никогда. Каждая следующая команда выполняется только после успешной
  предыдущей; в журнале остаётся последняя завершённая фаза. Частичная
  заливка не считается успешным релизом и восстанавливается повторным
  полным прогоном или откатом по разделу 9.
- После фактической сборки в `deploy-site`, до первого `sync`, выполняются
  `check-routes.cjs` и `check-build.cjs` из разворачиваемого дерева;
  на staging также `check-staging-build.cjs`. Для `check-routes` выбирается
  `--source public` при `profile: 'legacy'`, `--source astro` — для `a` и `b`
  (с 2026-11-17 источника `public` и профиля `legacy` в `check-routes` нет:
  остались `a` и `b`, оба читают исходники Astro).
  Проверяется именно загружаемый `dist`, а не только отдельная сборка job `quality`.
  Проверка равенства множеств маршрутов получает ожидаемые пути из исходников
  (индексируемое множество тоже из исходников: для legacy `public/` минус
  `404.html`, не из meta в `dist`, потому что staging ставит `noindex` всем
  страницам):
  статические `src/pages/**/*.astro` плюс slugs коллекции, без эндпоинтов и
  динамического шаблона; для legacy — HTML из `public/`. Они должны точно
  совпасть с HTML в `dist`, а индексируемая часть — с `sitemap.xml`; `404.html`
  существует отдельно. На старте это 41 HTML и 40 URL. Ручного списка для
  каждого нового тренера нет. Пустой `dist`, пропавший или подменённый маршрут,
  отсутствие одного из четырёх конфигов, crawl-файлов или локального ресурса
  блокируют первый `sync`. Проверки содержимого и режима сохраняются;
  production `404.html` штатно содержит `noindex, follow`.
  Общий `check-routes.cjs` реализует guard множеств и обязательных ресурсов
  без зависимости от Astro и не откатывается при возврате legacy.
  Режим полного набора включён по умолчанию; частичный `--profile a1`
  разрешён только внутри ветки A1 (три legal без требования 404, по разделу 8),
  в deploy он запрещён. С A2b частичного профиля нет: `check-routes` и
  `check-build` не принимают `--profile` и всегда проверяют полный набор.
  Проверки содержимого остаются в `check-build.cjs`
  соответствующей версии, а не копируются из Astro в legacy.
- В `scripts/deploy.config.json` одно поле: `profile: 'legacy' | 'a' | 'b'`.
  Подготовительный PR вводит его со значением `legacy`, ветка A ставит `a`,
  ветка B — `b`; тест проверяет соответствие профиля дереву (есть
  `src/pages` ↔ профиль не `legacy`). Частичного профиля `a1` здесь нет.
  С 2026-11-17 значение `legacy` не принимается: `check-routes`, `check-build`
  и тест деплоя знают только `a` и `b`.
- **Очистка устаревших ассетов — отдельная ручная процедура вне релизного
  workflow (решение R13).** Файл `.github/workflows/cleanup-assets.yml`,
  только `workflow_dispatch`, входы: `environment` (staging | production),
  `execute` (по умолчанию `false`, то есть dry-run), `min_age_days` (значение
  из отчёта этапа 0, не меньше наибольшего из TTL HTML на edge, browser TTL
  и 36 часов вытеснения CDN), `prefixes` (по умолчанию `_astro/`).
  Аутентификация через `environment:` и OIDC, как в уже существующем
  `telegram-delivery-backup.yml`; `concurrency: group: deploy`,
  `cancel-in-progress: false`, чтобы очистка не шла параллельно с релизом;
  `timeout-minutes` ≤ 20. Workflow оборачивает
  `scripts/cleanup-bucket-assets.cjs`, пригодный и для локального запуска; у
  скрипта unit-тесты на фикстурах. Кандидат на удаление: ключ под указанным
  префиксом, которого нет в свежесобранном production-`dist` того же SHA, что
  живёт на production, и чей `LastModified` старше порога. Предусловие:
  множество ссылок на `/_astro/…` в HTML, лежащем в бакете, равно множеству
  в `dist`; иначе скрипт останавливается («живой HTML не из этой сборки:
  релиз идёт или упал»). Список кандидатов печатается в summary; удаление
  только при `execute: true`. Запускает владелец, не раньше TTL HTML после
  последнего релиза или отката. Выходит отдельным PR после релиза A
  (раздел 7), не в подготовительном PR и не в squash A. Legacy `js/`, `css/`,
  `images/` чистятся после B той же процедурой с явным входом `prefixes`;
  префиксы по R4 и R9 и бакет `zvenfit/v2` процедурой не затрагиваются.
  Lifecycle-правило бакета по возрасту не используется: паузы между релизами
  достигают месяцев, и оно удалило бы живые ассеты. Автоматическая очистка
  внутри релиза — отдельное решение после релиза B (раздел 12).
- Проверка CDN на этапе 0 (решение R12) — мера свежести HTML, не условие
  удаления: кэширует ли CDN HTML и ответы с `no-cache` без `max-age`,
  фактический TTL на edge и в браузере, режим query-string ресурса
  (`ignoreQueryString`), заголовки bare-ключей `/js/*-config.js` на edge.
  Если CDN кэширует HTML — минимальная правка CDN с подтверждением владельца
  и записью в ADR: режим «как у источника» для HTML или шаг purge после
  прохода 3 без ожидания квитанции (purge у Yandex занимает до 15 минут и
  релиз не блокирует). Результаты проверки задают `min_age_days` процедуры
  очистки и правило её запуска. Политика CDN в `deploy.config.json` не
  моделируется; чтения настроек CDN и квитанций purge в релизном workflow
  нет.
- `deploy-lead-intake.test.cjs` проверяет три прохода и четыре команды
  `sync`, их порядок, guard до первой загрузки, отсутствие `--delete` в
  проходе 1, фильтры `js/*-config.js` в проходах 1 и 3, паритет `deploy:yc`
  с workflow по фильтрам и порядку, а не только по числу команд; запрещены
  `continue-on-error` и запуск следующих фаз через `if: always()`.
  Регулярка теста, использующая `--metadata-directive REPLACE` как границу
  команды, либо сохраняет флаг, либо переписывается в том же PR. Unit
  fixtures для guard: пустой каталог, отсутствующий маршрут и замена маршрута
  другим при сохранённом числе файлов. Тесты очистки: пустой список, объект
  моложе порога, объект из `dist`, расхождение ссылок живого HTML с `dist` →
  отказ; для `cleanup-assets.yml`: `timeout-minutes`, группа `deploy`,
  `execute` по умолчанию `false`.
- Dev после релиза A: `npm run dev` = сборка функций + `mock-server` на :3000
  + `astro dev --mode development --port 4173`. `watch-static.cjs` удаляется.
  `.env.development` читается только в этом режиме, `.env` и `.env.local` —
  всегда. Сделано в A2b; прежний сценарий «собрать и раздать `dist/`» остался
  как `npm run dev:dist` (сборка в режиме development, `serve dist` на :4173,
  тот же mock API).
- Релизный конвейер не меняется: merge в `main` → staging → 8 тестов E2E →
  production → smoke. `skip_staging` для релизов A и B и для их revert не
  используется (решение R11). A, B, rollback и их повторы идут через общую
  concurrency-группу `deploy` с `cancel-in-progress: false`; ручной
  параллельный `deploy:yc` не является путём этих релизов. Новый порядок
  проходов впервые выходит подготовительным PR на legacy (этап 0), поэтому
  релизы A и B и их откаты workflow деплоя не меняют.

## 7. Этапы

### Этап 0. Условия входа, решения, инвентаризация

Условия входа в ветку A, все обязательны:

- **Staging восстановлен**: ручной `staging.yml` на текущем `main` прошёл
  деплой, smoke и 8 тестов E2E зелёным; релиз #80 выпущен обычным путём,
  production равен `main`. Нестабильность gateway и Cloud Functions с
  11 октября — следствие инцидента Yandex Cloud #2136 (раздел 3); условие
  выполняется после его закрытия, обращение в поддержку по этому поводу не
  требуется. До закрытия merge в `main` откладываются или идут с `[skip ci]`
  для документации.
- **Подготовительный PR защиты деплоя смержен и обкатан** (решение R14,
  вариант 2a): `chore(ci)` в `main` на legacy после восстановления staging и
  до открытия ветки A. Содержимое: проходы раздела 6 (проход 1 без `--delete`
  и с `--exclude "js/*-config.js"`, проход 3 из двух команд с no-cache),
  guard `check-routes.cjs --source public` и `check-build.cjs` в `deploy-site`
  до первого `sync`, `scripts/deploy.config.json` со значением `legacy`, то
  же в `deploy:yc`, переписанный `deploy-lead-intake.test.cjs`. PR проходит
  обычный релиз staging → E2E → production → smoke, затем обкатывается не
  менее чем одним обычным legacy-релизом (исправление GTM, imask) и одним
  ручным `staging.yml`. После релиза `HEAD` на `/js/*-config.js` через edge
  показывает `no-cache, must-revalidate` и свежий `Last-Modified`; если edge
  держит bare-ключ с `immutable`, делается одноразовый purge четырёх путей.
  Порядок PR этапа 0: защита → исправление GTM → imask → пометка в
  `AGENTS.md`. Ветка A наследует workflow и меняет только `profile`; откат A
  или B становится чистым `git revert` squash-коммита (раздел 9).
- **Пункт 1 PRJ-007 сделан на legacy**: `imask` отдаётся со своего хостинга с
  `defer`, форма отправляется и без маски. Ветка A наследует `src/vendor/imask`.
- **Удаление GTM на legacy исправлено отдельным PR до заморозки**: захват
  `stripGoogleTagManager` не пересекает закрывающий тег `script` или
  `noscript` и удаляет только GTM-блоки, их комментарии и явно заданные
  прилегающие пробелы. Unit-фикстура head клубной карты сохраняет bootstrap,
  оба icon-link, `og:image`, `twitter:image` и порядок соседей; страница без
  GTM остаётся побайтно прежней. При одинаковом окружении и фиксированном
  снимке фото production до/после совпадает побайтно; staging smoke и 8 E2E
  проходят обычный релиз из `main`. Исправленный SHA входит в закреплённую
  legacy-базу сравнения.
  Это подготовительная правка существующего сборщика, не дополнительный
  релиз миграции; строгий паритет A отсчитывается от исправленной базы.
- Снимок бакета `zvenfit-frontend` перед релизом A скриптом
  `scripts/snapshot-bucket.sh` (локальные ключи, `aws s3 sync` в каталог вне
  репозитория); versioning бакета не включается. Скрипт написан на этапе A3
  (2026-11-16), запуск описан в `knowledge-base/staging-runbook.md`. Снимок
  перед релизом A снят 2026-11-16: 61 объект, сборка релиза `v3.1.4`; лежит
  вне репозитория и хранится до релиза B.
- Проверки инфраструктуры, результат в `knowledge-base/`: кэширует ли CDN
  HTML и ответы с `no-cache` без `max-age`, фактический TTL на edge и в
  браузере, режим query-string ресурса, заголовки bare-ключей
  `/js/*-config.js` на edge; права purge для deploy SA — только если purge
  выбран по R12; environment-bound OIDC принимает нерелизный workflow
  (прецедент `telegram-delivery-backup.yml`). Из результатов выводятся
  `min_age_days` и правило запуска очистки. Итог: `knowledge-base/cdn-runbook.md`;
  purge голых ключей конфигов выполнен 2026-10-26 полной очисткой ресурса,
  точечный purge по путям до edge не доходил.
  Лицензии Roadrage, экспортированного рантайма
  Webflow (`webflow.js`, `webflow.min.css`), `normalize` (MIT), `imask` (MIT),
  Roboto (Apache 2.0). Итог в ADR 002: у шрифта Road Rage (сборка «RUS BY
  LYAJKA») в метаданных «только для личного использования», коммерческая
  лицензия куплена владельцем, хранится вне репозитория.
- Проверить GitHub CodeQL default setup или существующий workflow и имя
  ожидаемого check: отсутствие результата не считается зелёной проверкой.
  Зафиксировать scope действующего SWS/ARL-правила и базовые измерения для B
  (раздел 13); значения секретов и Basic auth в отчёт не включаются.
- `scripts/inventory-bucket.cjs`: все ссылки на `storage.yandexcloud.net/zvenfit/v2`
  из HTML, CSS, `scripts/*.json` и сниппетов с размерами (HEAD-запросы),
  группировкой по типу и пометкой, что остаётся в бакете (`documents/`,
  `images/coaches/`).
- ADR `knowledge-base/decisions/002-astro-migration.md` с итогами R1–R15 и
  ссылкой на этот план; запись в `knowledge-base/_index.md`.
- PR в `main`: пометка в `AGENTS.md` о ветке A (правило о стеке остаётся),
  `docs/future/README.md`, `repo-manifest.json.project_ids` со всеми
  связанными карточками (сверить с Workspace, включая PRJ-009), карточка
  проекта в Workspace с зависимостью из PRJ-007. `.cursor/rules/*` на этом
  этапе не переписываются, только пометка. PRJ-009 добавлен в `project_ids`
  на этапе A3 (2026-11-16), в ветке A, а не отдельным PR в `main`: мост
  Workspace для REP-001 перечисляет PRJ-006, PRJ-007 и PRJ-009.
- Правило координации с другими проектами на время ветки A: `functions/`
  свободны; `AGENTS.md`, `repo-manifest.json`, корневой `package.json`,
  `.github/` меняются маленькими PR в `main` (защита деплоя уже там), затем
  `git merge main` в ветку A;
  у конфигурации Dependabot один владелец.
- Заморозка `public/**`, `scripts/snippets/**`, `scripts/*.config.json`,
  `scripts/build-static.cjs` с открытия ветки A. Hotfix (решение R10): ошибка,
  мешающая оставить заявку, неверная цена или юридический текст; новые
  тренеры, акции и правки текстов ждут релиза A. Процедура hotfix: PR в
  `main` → обычный релиз legacy → `git merge main` в ветку A →
  обновление полного SHA legacy-базы в отчёте → страницы регенерируются
  конвертером с `--ref <SHA>` (страницы из `manual.json`
  переносятся вручную), правки CSS, скриптов, конфигов и сниппетов
  переносятся по diff → повтор compare-dist профиля текущего этапа
  (`a1` до полной конвертации, затем `a`). Перед итоговым merge всегда
  повторяется полный гейт. Окно
  заморозки по оценке раздела 14: 2–4 недели.

### Ветка A и структура PR

Работа идёт в ветке `feature/astro-release-a`. Внутрь неё стековые PR: A1
(каркас и проверки), A2a (конвертация и коллекция, с отчётом compare-dist и
`manual.json`), A2b (удаление legacy), A3 (документация). Итоговый PR из
ветки в `main` один, squash с типом `feat(frontend): …` (minor-версия
релиза). Предмет ревью владельца: отчёт compare-dist, `manual.json`, layout и
компоненты, переписанные проверки и workflow, а не тела 41 страницы.
Откат A или B — чистый `git revert` squash-коммита и обычный релиз по R11;
защита деплоя к этому моменту уже живёт в `main` и в diff релиза не входит.
Сразу после merge A revert-кандидат фактического SHA открывается как draft
PR и проходит `quality`, чтобы откат был готов заранее.

### Этап A1. Инструменты и проверки

- Пин `astro` 7.4.x, `@astrojs/check`, `prettier-plugin-astro`,
  `eslint-plugin-astro`; `engines.node >= 22.23.4` в корне, `.nvmrc` 22.23.4
  (astro 7.4.2 требует Node ≥ 22.23.4, проверено при установке 2026-10-27;
  редакция 5.1 исходила из 7.4.1 и 22.22),
  `check-latest: true` у `setup-node` в обоих workflow этого репозитория;
  `astro.config.mjs`, `tsconfig.json`, `.astro/` в `.gitignore`;
  `ASTRO_TELEMETRY_DISABLED=1` в скриптах `package.json`.
- На A1–A2a `astro.config.mjs` задаёт `publicDir: 'static'`: там только
  копии `images/zvenfit-logo.svg` и `images/club-card-logo.svg`. Legacy
  `public/` заморожен и не попадает в Astro-сборку; favicon/webclip до B
  остаются бакетными. `npm run build` переключается на команду Astro из
  раздела 6 уже в A1; legacy-сборка нужна только в worktree базы compare-dist.
- Layout и компоненты раздела 4; `Base.astro` воспроизводит бакетные адреса
  `normalize.min.css`, `webflow.min.css`, jQuery и `webflow.js?v=ASSET_VERSION`
  как у legacy-страниц; prop `data-zvenfit-page`.
- Эндпоинты конфигов и `maps-config` (нужны уже здесь: их требуют
  `check-staging-build` и smoke); проверка в `astro dev` и `astro build`, что
  `js/lead-config.js.ts` отдаётся по `/js/lead-config.js`.
- Конвертер и `manual.json`; `scripts/compare-dist.cjs` (раздел 8) с
  devDependency `parse5` и его job в `quality.yml` с `timeout-minutes`,
  `fetch-depth: 0`, явными SHA базы/кандидата и профилем; `npm ci` в
  одноразовых worktree. `github.base_ref` не выбирает базу сравнения.
- Проверки переписываются один раз, таблица `check-build.cjs`:

  | Проверка | Судьба |
  | --- | --- |
  | CDN-адрес `webflow.js` по страницам `public/`, падение при нуле страниц | удаляется; вместо неё: каждая страница `dist/` ссылается на бакетный `webflow.js?v=` (до B), локального `dist/js/webflow.js` нет |
  | `?v=` у CSS и скриптов клубной карты и главной | `_astro/<имя>.<хэш>` для стилей и скриптов; конфиги `/js/*-config.js` без `?v=` |
  | `404` без бикона, бикон на остальных | по basename `traffic-beacon.<хэш>.js` |
  | строки в `public/css/zvenfit.webflow.css` и `dist/css/klubnaya-karta.v1.css` | читаются из `src/styles/*.css` (исходники, не минифицированный вывод) |
  | форма, клубная карта (`id`, canonical, CTA, `main`, `#contacts`), «Самостоятельно», логотип, `maps-config` в `vm`, `traffic-config` без плейсхолдера, логотип в JSON-LD | без изменений |
  | новые | `data-wf-page` валиден, дубли `id` и покрытие `w-node-*` по `dist/` (перенос из `check-webflow-layout.cjs`), маркер `data-zvenfit-page` для отзывов (перенос из `webflow-layout.test.cjs`), наличие Метрики, Top.Mail.Ru, GTM, UTM и бикона на каждой странице кроме `404` в режиме `production`, запрет `data-astro-cid-*` и `astro-island`, отсутствие страниц одновременно в `public/` и `src/pages` |

  `check-webflow-layout.cjs`, `webflow-layout.test.cjs` и `test:layout`
  удаляются; `test:build` = `astro check` + `npm run build` +
  `check-routes --source astro` + `check-build`;
  `test-staging-build.cjs` вызывает `npm run build` с `NODE_ENV=staging` и
  сохраняет самообеспечение окружением; смысл staging-проверок сохраняется.
  Все проверки получают согласованный профиль раздела 8: только `a1`
  частичный, `a` и `b` полные. В A1 проверки содержимого страниц ограничены
  `/offer/`, `/privacy/`, `/payment-policy/`; sitemap сравнивается по этим
  маршрутам. Локальные ресурсы обязательны; ссылки на ещё не перенесённые
  страницы допустимы только из полного inventory legacy-базы. Проверка дублей
  между `public/` и `src/pages` включается в A2b. Итоговый PR в `main` и
  deploy-guard не могут использовать частичный профиль.
- `smoke-production.cjs` и его тест: `extractScriptUrl` принимает
  `/_astro/<имя>.<хэш>.js` для `lead-form.js`, `schedule.js`,
  `traffic-beacon.js` (имена гарантированы `?url`); конфиги по-прежнему
  `/js/*-config.js`.
- Деплой унаследован из `main` (подготовительный PR этапа 0): A1 ставит
  `profile: 'a'` в `deploy.config.json` и добавляет ветку guard
  `--source astro`; workflow, `deploy:yc` и тест деплоя не меняются.
- ESLint: `src/**/*.{js,ts,astro}`; корневой `tsconfig.json` в
  `parserOptions.project`; `src/pages/**/*.astro` исключены из `max-lines` и
  `prettier/prettier` до пункта 10 ревью; `max-lines` выключен для
  `src/scripts/schedule.js` и `yandex-map.js`; `import/no-default-export`
  выключен для `astro.config.mjs`. Prettier по сконвертированным страницам не
  запускается, пока compare-dist не чист. `project-checks.json`: `layout`
  заменяется на `parity` (`writes`, `requires_network`); новые npm-скрипты не
  попадают под маски теста деплоя.
- Документация внутри ветки: `AGENTS.md` (с сохранением маркера
  `<!-- personal-ai-workspace-code-policy:v1 -->`), README «Где менять код»,
  `.cursor/rules/*` обновляются уже здесь, чтобы агент в ветке не читал
  устаревшие инструкции.
- Готово, когда: `astro check` зелёный; сборка проходит в трёх режимах, в
  том числе с экспортированным `NODE_ENV=staging` и `development` как в CI;
  compare-dist профиля `a1` чист по трём юридическим страницам в production
  и staging; проверена обработка `noscript` внутри head компилятором Astro
  без переноса блока и изменения содержимого. Реальные имена файлов в
  `dist/_astro/` совпадают с ожиданиями smoke и `check-build`.

### Этап A2. Конвертация всех страниц, коллекция тренеров, вывод legacy

- A2a. Конвертер прогоняется по 41 файлу; ручные правки фиксируются в
  `manual.json`; каждая страница проходит компилятор Astro и проверку
  обратимости общих блоков. Все проверки переключаются на полный профиль `a`.
- Коллекция `trainers`: `slug`, `wfPage`, `name`, `nameDative`, `jobTitle`,
  `location`, `photoClass?`, `groups: [{ heading, itemsHtml[] }]`,
  `certificates?: [{ title, href, wNode? }]`, `certificatesSectionEmpty?`,
  `nextSlug`, `updated`, `sitemap: { changefreq, priority }`,
  `meta: { title, description }`,
  `fitbaseTrainerId?`. Шесть `w-node-*` — константы шаблона с суффиксом
  `wfPage.slice(-8)`. Дополнительные шесть id сертификатов Натальи Шулеповой
  сохраняются в `certificates[].wNode`; без них теряется паритет с CSS.
  Sitemap-значения всех 21 записей импортируются явно из исходного XML
  (у Ефима priority `0.65`, у остальных `0.6`); умолчания допустимы только
  для будущих записей. Одна схема и один шаблон на все 21 страницу;
  отклонения вне схемы фиксируются в `manual.json`. `StructuredData.astro`
  берёт `Person` из коллекции, блок
  `trainers` конфига удаляется.
- Скрипты через `?url` по разделу 4; `sitemap.xml.ts`, `robots.txt.ts`,
  снимок фото карт.
- Итог A2a (2026-11-13), отклонения от схемы выше:
  - `slug` — имя файла записи, в данных не дублируется;
  - `name`, `jobTitle`, `location` перенесены из блока `trainers` конфига
    JSON-LD и с текстом страницы не совпадают (например, «Анастасия Панова»
    против «Панова Анастасия Александровна»), поэтому заголовок и роль
    страницы хранятся отдельно: `headingHtml`, `roleHtml`;
  - у сертификата есть `descriptionHtml`, без него карточку не собрать;
    `plainDescription` отмечает единственное описание без `<strong>`;
  - различия legacy-страниц в разметке, а не в содержании, лежат в блоке
    `legacy` записи: `markup` (7 страниц экспорта Webflow и 14 написанных
    вручную: пустая строка перед меню и GTM `noscript` перед jQuery),
    `webflowComments`, `gtm`, `ctaRegularSpace`, `certificateIndent`,
    `certificateLinkRel`, `backFallbackPath`. Причины и записи перечислены в
    `manual.json`; новой записи блок `legacy` не нужен;
  - новой записи нужны стили (найдено при проверке PR, 2026-11-14).
    Страницу тренера оформляет только таблица стилей, запасного варианта по
    классам нет: сетку задают правила `#w-node-…-<суффикс>` для `wfPage`
    записи (у 21 записи суффиксы разные, от 11 до 17 правил на суффикс), два
    фото — `.photo_coach.<photoClass>` и `.photo_coach_mini.<photoClass>`,
    а правила фото без модификатора показывают фото Ефима. Поэтому новой
    записи нужен либо `wfPage` существующей страницы той же вёрстки, либо
    свои правила `w-node` в `zvenfit.webflow.css`, и `photoClass`, для
    которого в CSS есть оба правила фото. До релиза A таблицу стилей менять
    нельзя (её байты входят в контракт паритета), новые тренеры ждут релиза.
    Сборка такую запись не останавливает; `check-build` падает на странице
    тренера, если для любого её `w-node` id нет правила (порог 90 % для
    экспортированных страниц здесь не действует), если для класса фото нет
    правила с `background-image` или класса фото нет вовсе. Без класса фото
    проходит только `trener-efim`: его фото и есть правила без модификатора;
  - схема записи вынесена в `src/lib/trainer-schema.ts` и ужесточена
    (2026-11-14, все 21 запись проходят без изменений): `updated` —
    календарная дата, а не три группы цифр (то же для `sitemap.updated`
    страниц, проверка в `src/lib/sitemap.ts`); `href` сертификата — только
    `https:`; `webflowComments` — только комментарии, без разметки между
    ними; имя файла записи обязано быть `trener-<имя>.json`, иначе сборка
    падает в `getStaticPaths` (по этому имени ищутся `Person` и хлебная
    крошка). Оба модуля без импортов Astro, тесты загружают их напрямую;
  - блок `trainers` в `scripts/structured-data.config.json` больше не
    читается, но остаётся в файле: конфиги заморожены до A2b. В A2b блок
    удаляется; в `src/data/` вместе с остальным конфигом он не переезжает.
  - найдено при проверке PR (2026-11-14): legacy-сборка отдавала
    `js/vendor/imask-7.6.1.LICENSE.txt` копированием `public/`, а Astro
    выпускал только сам скрипт через `?url`. Текст возвращён эндпоинтом по
    прежнему адресу (раздел 5), `check-build` падает, если файла нет или его
    байты отличаются от `src/vendor/`. `compare-dist` этого не видел: он
    сверял страницы, скрипты и стили, на которые ссылается HTML, конфиги,
    `robots.txt`, `sitemap.xml` и `images/` кандидата, но не набор файлов
    двух `dist/` целиком. Теперь при полном профиле учитывается каждый файл
    обеих сборок (раздел 8); на коммите до исправления сравнение падает
    ровно на этом файле.
- A2b. `build-static.cjs`, `watch-static.cjs`, сниппеты, все `public/**/*.html`,
  `public/css`, `public/js`, `public/sitemap.xml`, `public/robots.txt`
  удаляются; конфиги контента в `src/data/`. `clean-css` остаётся в
  `package.json`: им минифицируется `zvenfit.webflow.css` в сборке Astro
  (раздел 4). Смена минификатора или его версии — отдельная задача после
  миграции, с явным списком поддерживаемых браузеров, проверкой на старых
  Safari и Chrome и решением для кэша: имя собранного файла от минификатора
  не зависит.
  После проверки побайтного равенства двух SVG в `static/images/` и
  `public/images/` временный `static/` удаляется, override `publicDir`
  снимается; исходные `public/images/` остаются. Включается запрет дублирования
  страниц в `public/` и `src/pages`.
- Итог A2b (2026-11-14), отклонения от пункта выше:
  - до первого изменения сборки production (переменные `quality.yml`), staging
    и development сохранены вне репозитория; после всех изменений `diff -r`
    трёх пар пуст: этап не меняет ни одного байта `dist/`;
  - перед удалением проверено, что `public/css/*`, восемь своих скриптов,
    imask с лицензией и `robots.txt` побайтно равны источникам в `src/`, два
    SVG в `static/` и `public/images/` — одни и те же blob, а 21 запись
    коллекции несёт те же `name`, `jobTitle`, `location`, что удалённый блок
    `trainers`;
  - конвертер `scripts/migrate/**` остаётся до релиза A (раздел 4): через него
    переносятся исправления. Его тесты читали `public/` из `HEAD` и
    выключались, когда из дерева исчезал `public/sitemap.xml`; теперь они
    читают legacy из закреплённой базы. В мелком checkout (job `quality`,
    деплой) этого коммита нет, там тесты пропускаются с причиной; job
    `compare-dist` запускает их с `REQUIRE_LEGACY_BASE=1`, где отсутствие базы
    — ошибка, а `legacy-base.test.cjs` следит, чтобы в этом шаге были
    перечислены все такие файлы;
  - запрет дублей шире, чем «страницы в `public/` и `src/pages`»: `check-build`
    отказывает любому файлу `public/`, чей путь совпадает с маршрутом —
    страницей, страницей тренера из коллекции или эндпоинтом (`robots.txt`,
    `sitemap.xml`, конфиги, лицензия). Опыт на сборке: Astro 7.4.2 в таком
    случае пропускает маршрут с предупреждением, отдаёт файл из `public/` и
    завершается с кодом 0, а `check-routes` видит прежний 41 маршрут.
    Переключатель `LEGACY_DUPLICATES` удалён: второго состояния у него не
    осталось, проверка выполняется всегда;
  - частичный профиль `a1` удалён вместе с ветками проверок (раздел 8); в
    allow-list из поля `profiles` пяти правил ушло только имя `a1`;
  - npm-скрипты: `dev` по разделу 6; временный `dev:astro` и `dev:full`
    удалены; `dev:dist` собирает development-сборку и раздаёт `dist/`.
    `dev:watch` оставлен псевдонимом `dev`: его называет подсказка об ошибке
    на странице расписания (`src/scripts/schedule.js`), а байты скрипта до
    релиза A входят в контракт паритета. После релиза A текст подсказки
    меняется на `npm run dev`, псевдоним удаляется (сделано 2026-11-17);
  - тесты, потерявшие предмет, удалены явно: `build-static-strip-gtm.test.cjs`
    (staging-страницы без GTM держат `check-staging-build` и staging-режим
    `compare-dist`), проверка опций clean-css legacy-сборки в
    `site-css.test.cjs` (байты таблицы сверяет `compare-dist`), два теста
    частичного профиля и проверка `internalLinks`. Фикстуры `check-build`
    стали полным сайтом, у проверок полного сайта появились свои случаи;
  - `compare-dist` получил проверку истории (раздел «Перенос исправлений из
    legacy»): сверке дерева кандидата после удаления legacy сравнивать нечего;
  - `main.yml`, `staging.yml`, `_deploy-environment.yml` не менялись; в
    `quality.yml` у job `compare-dist` один новый шаг (тесты конвертера).
- Готово, когда: compare-dist чист по всем 41 страницам по контракту раздела 8
  (поведенческие исключения только из раздела 2), `test:build`,
  `test:build:staging`, `test:scripts`, `lint`
  зелёные, `dist/` не содержит `data-astro-cid-*`.

### Этап A3. Гейт, документация, релиз A

- Pre-merge гейт (раздел 8) пройден, отчёт локального прогона автотестов
  приложен к PR; revert-кандидат A собран до merge (сборка, `test:scripts`,
  `test:build`), сразу после merge A revert-кандидат фактического SHA открыт
  как draft PR и прошёл `quality`. Документация: README,
  `AGENTS.md` (раздел 14),
  `knowledge-base/_index.md`, `knowledge-base/site-information-architecture.md`,
  `TODO.md` (закрыт «Auto-generate sitemap»), `docs/launch-checklist.md`
  (пункт про `ASSET_VERSION` теперь только о `webflow.js`).
- До merge: в `zvenfit-autotests` `check-latest: true` для Node в `quality.yml`
  и `production-smoke.yml` (их CI собирает фронтенд из `main` и с релиза A
  выполняет `astro build`); пин SHA здесь отдельным PR. Сделано 2026-11-16:
  ревизия автотестов `775c88461fc3fa2ae7de6274d2b2d6ad3ff788f0`
  ([zvenfit-autotests#8](https://github.com/zvenfit/zvenfit-autotests/pull/8)),
  пин — [PR #110](https://github.com/zvenfit/zvenfit-frontend/pull/110) (релиз
  `v3.1.4`), перенос в ветку A —
  [PR #111](https://github.com/zvenfit/zvenfit-frontend/pull/111).
- Merge → релиз. Первые 30 минут: доля 404 в `edge.requests_status` CDN и
  page views site-traffic в Monium не хуже предыдущего часа (смотрит агент);
  сверка Метрики за сутки (смотрит владелец); CI автотестов и ежедневный
  production-smoke зелёные.
- Следом отдельные PR: пункт 6 (H1 и title тренеров в одном шаблоне), пункт 8
  (H1 главной), пункт 11 (уровни заголовков).
- Итог документации A3 (2026-11-16):
  - `AGENTS.md`, README и `.cursor/rules/*` описывают `main` после релиза A,
    а не ветку: legacy-сборки в дереве нет, исправление сайта — обычный PR в
    `main`. Порядок переноса исправлений на время ветки остаётся в разделе
    «Перенос исправлений из legacy»;
  - рецепт отката записан в `knowledge-base/staging-runbook.md`, раздел
    «Frontend rollback» (runbook ведётся по-английски), со ссылкой из
    `docs/launch-checklist.md`; там же раздел о снимке бакета;
  - `scripts/snapshot-bucket.sh` (хвост этапа 0) кроме `aws s3 sync` умеет
    `yc storage s3 cp` (`SNAPSHOT_TOOL=yc`: активный профиль CLI, статический
    ключ не нужен; команды `yc storage s3` и `s3api` помечены в CLI как
    preview). Бакет только читается. Копия сверяется с листингом бакета:
    каждый объект, его размер и MD5 там, где ETag — MD5, лишних файлов нет,
    пустой листинг — ошибка. Путь `yc` впервые отработал на настоящем бакете
    2026-11-16 (снимок перед релизом A, CLI 1.30.0): разбор листинга правок не
    потребовал.
    Проверка листинга и сверки вынесена в `scripts/lib/bucket-snapshot.cjs`,
    тест на заглушках обоих инструментов —
    `scripts/__tests__/snapshot-bucket.test.cjs`;
  - снимок фото карт `src/data/map-photos.json` обновлён 2026-11-16 командой
    `npm run maps:snapshot` по решению владельца (прежний был от 2026-10-27):
    у локации `chekhova` сменились 4 адреса из 12, у `nahabinskoe-shosse` 2
    из 12, первое фото у обеих прежнее. Legacy-сборка брала список при каждой
    сборке, поэтому до обновления production показывал более свежий список,
    чем снимок. После обновления гейт повторён целиком;
  - найдено при подготовке: после релиза A проверки паритета остаются
    включёнными. Тест «страницы равны выводу конвертера» и job `compare-dist`
    с legacy-базой падают на первой же правке разметки, текста, основной
    таблицы стилей или браузерного скрипта, а обязательная `quality` этого не
    показывает: её checkout мелкий, тесты конвертера в ней пропускаются, а
    `compare-dist` — отдельный job. Поэтому первый PR после релиза A, который
    меняет страницы (пункты 6, 8 и 11, новый тренер), идёт после удаления
    конвертера с тестами и шагом CI или вместе с ним. Тот же PR решает, что
    `compare-dist` сравнивает до ветки B: раздел 8 описывает только профиль
    `b` для ветки B и снятие job после релиза B. Срочное исправление сайта
    (форма заявки, цена, юридический текст) этого PR не ждёт: `compare-dist`
    не обязательная проверка, исправление сливается с красным job, и в его PR
    об этом сказано.

### После релиза A: конвертер и сравнение с legacy сняты (2026-11-17)

Первый PR после релиза A. На сайте он меняет только текст одной подсказки,
остальное — инструменты: убирает то, что держало страницы на выводе
конвертера, и выключает сравнение с legacy-базой, которое после первой же
правки контента стало бы красным навсегда.

- **Приёмка.** Релиз A (`v3.2.0`, `ba8dd91`) принят 2026-11-17; чеклист с
  результатами — [комментарий к PR
  113](https://github.com/zvenfit/zvenfit-frontend/pull/113#issuecomment-6948139200).
  Черновик отката ([PR 116](https://github.com/zvenfit/zvenfit-frontend/pull/116))
  закрыт без слияния, его ветка удалена. До приёмки `main` не менялся, чтобы
  откат оставался слиянием готового PR.
- **Удалено.** `scripts/migrate/**` (CLI, контракты общих блоков, грамматика
  страницы тренера, `manual.json`); тесты `html-to-astro`, `shared-blocks`,
  `trainer-page`, `legacy-base` и помощник `helpers/legacy-base.cjs`, читавший
  legacy-дерево из закреплённой базы; job `compare-dist` в `quality.yml` с
  шагом тестов конвертера; чеки `parity` и `parity-staging` в
  `project-checks.json`; `pinnedBaseSha` в `parity-harness.cjs`. Страницы и
  записи тренеров с этого дня — исходники, которые правят руками.
- **Что хранил `manual.json`.** Две вещи, обе перенесены:
  - клубная карта — единственная страница со своими меню и футером вместо
    `Menu.astro` и `Footer.astro`: у меню логотип `<img>`, `aria-label`, `rel`
    у ссылки на карту и нет Webflow-id; футер обёрнут в
    `div#contacts.club-card-contacts`, у него тире в часах работы, `rel` у
    юридических ссылок и заголовок телефона в одну строку; комментарии GTM с
    одним пробелом, у `noscript`-iframe есть `title`. Записано в `AGENTS.md`
    (Task → file map);
  - причины полей блока `legacy` у записей тренеров — теперь в комментариях
    к полям схемы `src/lib/trainer-schema.ts`. Какие записи несут какое поле,
    видно в самих записях: `markup` у всех 21 (7 `webflow`, 14 `handwritten`),
    `webflowComments` у 20 (нет у Ефима), `ctaRegularSpace` у 7, `gtm` и
    `backFallbackPath` только у Ефима, `certificateIndent` у Оксаны,
    `certificateLinkRel` и `plainDescription` у Натальи Шулеповой,
    `certificatesSectionEmpty` у Олега. Сам блок `legacy` и унификация
    разметки — отдельная задача.
- **Что стало с проверкой паритета.** Решение владельца и агента от
  2026-11-16: инструмент не выбрасывается, а до ветки B не запускается на
  каждый PR; профиль `b` приводится в рабочее состояние при открытии ветки B
  (раздел 8, «Состояние инструмента после релиза A»). Правило «срочное
  исправление сливается с красным `compare-dist`» из итога A3 больше не нужно:
  красного job нет.
- **Что вместо неё.** Ничего автоматического: правку разметки больше не
  заметит ни одна проверка. `check-routes`, `check-build` и автотесты держат
  контракты и поведение, не каждый узел. Правка, которая не должна менять
  сайт, доказывается двумя сборками с одинаковыми переменными и `diff -r` двух
  `dist/` (`AGENTS.md`, Verification). Сборка воспроизводима: дважды собранное
  дерево `ba8dd91` дало одинаковые байты во всех трёх режимах.
- **`check-routes`.** Источник `public` и профиль `legacy` убраны: после
  релиза A ими пользовались только фикстуры теста. Фикстуры теперь — исходники
  Astro, их читает та же функция, что и деплой; `legacy` в
  `deploy.config.json` и `--source public` дают ошибку.
- **Единственное изменение сайта.** Подсказка об ошибке на странице
  расписания называла `npm run dev:watch`; теперь `npm run dev`, псевдоним из
  `package.json` удалён. У `schedule.js` новый хэш
  (`schedule.Cr7PKIEM.js` → `schedule.BO7FJ-8J.js`), на него ссылается
  `/raspisanie/`.
- **Доказательство.** Сборки `ba8dd91` и головы PR в режимах production
  (переменные job `quality`), staging и development, `diff -r`: в каждом
  режиме 61 файл, отличия два — переименованный `_astro/schedule.<хэш>.js`
  (внутри только два текста подсказки) и одна строка в `raspisanie/index.html`
  со ссылкой на него; остальные 59 файлов побайтно равны. Последний прогон
  `compare:dist` до снятия job, на `426c91e` (ветка без конвертера, ещё с
  job и с прежней подсказкой): `PASS` в production и staging, 41 маршрут,
  11 своих ассетов побайтно, те же пять правил allow-list. На `b3e8604` (с
  новой подсказкой) профиль `a` называет ровно одно расхождение,
  `schedule.js`.
- **Откат релиза A после этого PR** — уже не слияние готового revert: один
  `git revert ba8dd91` поверх этих коммитов останавливается на конфликтах.
  Откат делается двумя revert по порядку: сначала этот PR, затем релиз
  (раздел 9).

### PR очистки ассетов (после релиза A, до B)

- `scripts/cleanup-bucket-assets.cjs`, `.github/workflows/cleanup-assets.yml`,
  тесты на фикстурах и раздел «Очистка ассетов» в
  `knowledge-base/staging-runbook.md` (когда запускать, порог, dry-run, как
  читать summary, восстановление — повторный релиз текущего SHA через
  staging). `min_age_days` берётся из отчёта этапа 0; до отчёта только
  dry-run.
- Первый прогон — dry-run на staging и production; удаление впервые
  разрешается после закрытия окна отката релиза A.

### Этап B1. Подготовка автотестов

B1 вышел 5 декабря 2026 года (МСК) в `v3.4.2`, фронтенд
`b3044b23b516a7df89b74523749786e610a21cbb`. В `main.yml` и `staging.yml`
обе ссылки на автотесты (`uses` и `autotests_ref`) закреплены на
`c938a244b5409abe22d61938fc1c0e3a9f381469`. На этой версии прошли восемь
браузерных тестов staging, затем состоялась выкладка в production.
[PR фронтенда #142](https://github.com/zvenfit/zvenfit-frontend/pull/142) ·
[Staging E2E](https://github.com/zvenfit/zvenfit-frontend/actions/runs/47417620975/job/145401949404) ·
[Релиз v3.4.2](https://github.com/zvenfit/zvenfit-frontend/releases/tag/v3.4.2)

До B1 запросы к вендорным ресурсам на домене сайта под `/_astro/` проходили
даже при выключенных флагах. После B1 загрузкой jQuery и Webflow JS управляет
`allowRuntimeResources`, а вендорными стилями и шрифтами — `allowLayoutResources`.
CSS сайта `zvenfit.webflow.min.css` и собственный `schedule.<hash>.js`
загружаются во всех четырёх сочетаниях флагов. При выпуске B эти правила
проверяются на staging с фактически перенесёнными ресурсами.
[PR автотестов #9](https://github.com/zvenfit/zvenfit-autotests/pull/9) ·
[Проверка принятого коммита](https://github.com/zvenfit/zvenfit-autotests/actions/runs/47415611014/job/145330395049)

При открытии ветки B, до первого PR в неё, здесь же приводится в рабочее
состояние профиль `b` проверки паритета и возвращается его job в
`quality.yml`: в production-режиме он сейчас не работает (раздел 8,
«Состояние инструмента после релиза A», три причины по порядку).

### Этап B2. Ассеты и кэш, релиз B (пункты 2 и 4 ревью)

- `scripts/optimize-images.cjs` на sharp: из оригиналов по инвентаризации
  генерирует WebP нужных ширин по фактической ширине карточек. Картинки без
  людей — в `src/assets/images/`, CSS переписывается на локальные пути через
  Vite, `image-set()` там, где нужен fallback; в репозиторий коммитятся только
  оптимизированные файлы (решение R5). **Фото тренеров (`images/coaches/`,
  47 файлов) не попадают в git**: оптимизированные копии заливаются в бакет
  под новым префиксом с `Cache-Control`, CSS ссылается на них (решение R9).
- Roadrage в WOFF2 с `font-display`, Roboto самохостинг вместо
  `fonts.bunny.net`; вендорные CSS/JS в `src/vendor/` через `?url`;
  `ASSET_VERSION` удаляется из сборки, workflow, `.env.example` и теста деплоя.
- `og:image` конфига и клубной карты, SVG-бейджи, пины карт и фото локаций
  переезжают в `src/assets/`; favicon и webclip в `public/` под новыми именами
  с версией, потому что они не хэшируются и попадают под `immutable`.
- Сертификаты тренеров остаются в бакете (решение R4): им выставляется
  `Cache-Control` отдельно. Операции с бакетом (`Cache-Control` на
  `documents/` и `images/coaches/`, заливка оптимизированных фото, архив
  оригиналов) — шаги владельца или по его явному одобрению.
- `check-build.cjs`: запрет локального `webflow.js` снимается; `dist/`
  может ссылаться на бакет только по префиксам `documents/` и новому
  префиксу фото тренеров.
- Документы: `knowledge-base/staging-runbook.md` (`ASSET_VERSION`, кэш CDN и
  браузера), `docs/launch-checklist.md`, `docs/setup.md`, `.env.example`;
  `robots.txt` без `/js/` и `/css/` уходит в пункт 7 ревью вместе с `Host` и
  `Crawl-delay`.
- Готово, когда: главная на телефоне ≤ 1,5 МБ (по согласованию с владельцем
  приложить замер до и после из раздела 13 к карточке проекта), в `dist/` нет ссылок на бакет кроме двух префиксов, pre-merge
  гейт профиля `b` пройден с новым SHA автотестов, релиз прошёл staging и
  E2E; dry-run очистки даёт цифру «объём сохранённых файлов» для отчёта. До
  merge приложены измерения раздела 13: added bytes, холодные установка/сборка/CI и оценка запросов/трафика.
  Проверена фактическая область SWS/ARL: same-origin CSS, JS и шрифты теперь
  идут через gateway. Локальный прогон ветки даёт оценку запросов за скользящие
  60 секунд; фактическая проверка staging выполняется после merge только из
  `main`, в рамках обычного гейта. Нужны отсутствие 429 от ARL в полном
  staging-прогоне и сохранение Basic auth/изоляции. Если проверка не проходит,
  production блокируется; ослабление защиты не является исправлением теста.
  Browser-проверки и измерения через Playwright принадлежат только autotests.

### После миграции, в рамках PRJ-007 и TODO

- Пункт 5: цели из кода, GTM убирается в `Analytics.astro`.
- Пункт 10: отказ от `webflow.js` и jQuery, свои выпадашки, слайдеры, табы;
  обновление пяти файлов автотестов с Webflow-классами; снятие исключений
  `max-lines` и Prettier для страниц. Инвентаризация 2026-10-26: выпадающее
  меню на 15 страницах, слайдеры на 9, табы на 3, 19 интеракций IX2 на 30
  страницах, обёртка формы на 1; 197 КБ `webflow.js` и 89 КБ jQuery на
  страницу. Делегированный submit-обработчик рантайма снимал блокировку
  кнопки формы и показывал блок ошибки во время запроса (исправлено в
  v3.0.9 остановкой события) — ещё один довод за отказ.
  Браузерная проверка 2026-10-27: рантайм при инициализации `.w-form-fail`
  заменяет `role="alert"` блока ошибки формы на `role="region"` (`aria-live`
  сохраняется); ещё один довод. Там же: legacy-сборка в режиме development
  оставляет боевую аналитику (сборщик вырезает её только для staging), поэтому
  локальные прогоны legacy ведутся из staging-сборки с локальными API.
- Пункт 3: вид расписания на телефоне, при необходимости островок.
- TODO «Footer duplication» и «Navigation hierarchy»: один футер и одно меню.
- Ревизия клиентских скриптов (по ощущению владельца в 2,5 тысячах строк
  много лишнего): замер реально выполняемого кода (Coverage в DevTools на
  staging и прогон E2E), удаление мёртвых веток и дублей, перевод в модули и
  TypeScript по порядку из раздела 4.

## 8. Паритет и pre-merge гейт

`scripts/compare-dist.cjs` получает обязательные `--base-sha`,
`--candidate-sha` (полные 40 hex), `--profile a|b` (до A2b был и частичный
`a1`), `--mode production|staging` и `--snapshot <path>`. Профиль и SHA базы явно
заданы в проверяемой конфигурации job `quality.yml` и отчёте PR; `main`,
`github.base_ref` и текущее dirty-дерево не подставляются по умолчанию.
(С 2026-11-17 job в `quality.yml` нет: между релизом A и веткой B сравнение
запускается только вручную, см. «Состояние инструмента после релиза A» ниже.)
Сборки выполняются в одноразовых worktree после `npm ci`, с фиксированным
снимком и явно заданными не секретными переменными. `--mode production`
сравнивает production-вывод базы и кандидата. `--mode staging` собирает
production и staging одного `--candidate-sha` и проверяет только
перечисленную ниже разницу режимов; production-эталон создаётся этим же
прогоном, произвольный готовый `dist` не принимается. Inventory профиля
читается из исходников указанной базы, повторно собирать её в staging-прогоне
не требуется. Оба прогона обязательны: проверка режимов не заменяет
паритет с базой. Для A база уже содержит исправление GTM из этапа 0.
С legacy-базой оба режима начинают с проверки legacy-входов (раздел «Перенос
исправлений из legacy»): в дереве кандидата они равны базе, пока кандидат
несёт legacy-сборку, и их не меняет ни один коммит, влитый после базы. Вторая
половина действует и после A2b, когда в кандидате legacy-дерева нет.

| Профиль | База и охват |
| --- | --- |
| `a1` (удалён в A2b) | Закреплённый legacy SHA; ровно `/offer/`, `/privacy/`, `/payment-policy/`. Sitemap сравнивался по этим трём URL, ожидаемые ссылки на остальные страницы проверялись по полному inventory базы |
| `a` | Закреплённый legacy SHA; полный набор маршрутов и sitemap, на старте 41 HTML и 40 URL. После каждого hotfix SHA обновляется и итоговый полный гейт повторяется. Последняя база — `d5aeb4a95be8759028064da03b0f40e89ca38db7`; с 2026-11-17 профиль запускается только вручную и после первой правки сайта пройти не может |
| `b` | Явный SHA принятого Astro `main`, от которого готовится B; полный набор маршрутов. После каждого изменения `main` во время ветки B база обновляется, изменения переносятся в B и полный гейт повторяется. Это уже не legacy-сборка. В production-режиме профиль пока не работает (ниже) |

В итоговых PR в `main` разрешены только полные профили `a` и `b`.
Частичный `a1` использовался только для внутреннего PR A1 и удалён в A2b
вместе с ветками проверок: `compare-dist`, `check-build` и `check-routes`
всегда видят полный набор маршрутов. Проверки сборки
и staging получают профиль из `scripts/deploy.config.json`, а не независимые
списки `--pages`.

Общий снимок — тот же `src/data/map-photos.json`, который используется
кандидатом при деплое, с ключами и массивами URL формата `locationPhotos`.
Для legacy-базы harness в одноразовом worktree заменяет только поле
`scripts/maps.config.json.locationPhotos` этим снимком и проверяет равенство
всех остальных полей коммиту базы. Только дочерний процесс legacy build
получает первым в `PATH` каталог с `curl`-заглушкой, возвращающей код 22:
сборщик использует детерминированный fallback вместо сети. Исходники в
основных checkout не меняются; единственный fixture override фиксируется
в отчёте вместе с SHA-256 снимка и путём harness. Для Astro-базы B обе сборки
читают тот же снимок. Обновление снимка во время сравнения и подмена уже
собранного `maps-config.js` запрещены.

Ожидаемая разница candidate production → candidate staging:

- отсутствуют только блоки сторонней аналитики и GTM из обоих размещений
  `Analytics.astro`, включая их `noscript` и служебные комментарии GTM;
  UTM, бикон, Webflow bootstrap, icon-link и остальные meta сохраняются;
- robots meta становится единственным `noindex, nofollow`, включая 404;
  `robots.txt` побайтно равен `User-agent: *\nDisallow: /\n`;
- только значения API URL в `lead-config.js`, `schedule-config.js`,
  `traffic-config.js` заменены на заданные staging-адреса. Пути четырёх
  конфигов и остальное содержимое не меняются; `maps-config.js` при одинаковых
  снимке и ключе совпадает побайтно.

Пробелы вокруг удалённого блока аналитики описаны двумя правилами
(`scripts/lib/html-parity.cjs`): M1 — пробельный текст после удалённого узла
отбрасывается, если на staging там нет такого же текста, и только там, где
пробел не мог отобразиться: рядом с текстом, который уже кончается или
начинается пробелом, рядом с элементом, блочным по умолчанию, или у края
такого блока. Узлы, которые ничего не рисуют (комментарии, `script`, `style`,
`noscript`, `link`, `meta`, `title`, `template`), при этом пропускаются.
Пробел, пропавший между строчным содержимым, — ошибка: «foo bar» читалось бы
на staging как «foobar». Блочность определяется по имени тега; страницу,
которая превращает блок в строчный элемент через CSS, сравнение разметки не
видит. M2 (добавлено в A2a) —
если пробельный текст стоит и перед блоком, на staging это один текстовый
узел, и он должен быть равен в точности «текст до» плюс «текст после». M2
нужно страницам, где GTM `noscript` стоит в теле перед jQuery или между двумя
скриптами (14 тренеров, групповые тренировки, страницы с GTM без комментариев).

Это фиксированные правила профиля, а не сравнение с ошибочным staging-выводом
старого SHA. Пробелы на границах удалённых блоков описываются точными
правилами ниже; общий пропуск whitespace или всех комментариев недопустим.
Любая другая разница между режимами валит проверку. Исправленный legacy
staging уже прошёл релизный гейт на этапе 0, до начала A.

Правила сравнения:

- HTML разбирается одним парсером `parse5` с `scriptingEnabled: true` и
  `sourceCodeLocationInfo: true`; сравниваются doctype, структура и порядок
  узлов, все имена и значения атрибутов, текст. Порядок атрибутов неважен,
  порядок и значения классов сохраняются. Это включает `aria-*`, `rel`,
  `target`, `style`, все `data-*`, `defer`, `async`, `type`, `nomodule`,
  head-метаданные и фактическое место аналитики в head/body. Новые дубли id
  и пропавшие узлы — ошибка. У `noscript` сохраняется исходное содержимое:
  [parse5 при включённом scripting разбирает его как текст](https://parse5.js.org/interfaces/parse5.ParserOptions.html).
- По умолчанию текстовые пробелы сохраняются. Схлопывание ASCII
  `[ \t\r\n]+` допустимо только в явно перечисленных правилах профиля для
  узлов, где оно не меняет отображение; общее `\s+` и удаление всех
  межтеговых пробелов запрещены. NBSP остаётся значимым, в том числе после
  разбора `&nbsp;`. Содержимое `pre`, `textarea`, `script`, `style`,
  `noscript` такой нормализации не подвергается. У `template` сравнивается
  его фрагмент содержимого (parse5 хранит его отдельно от дочерних узлов), у
  `pre` — все дочерние узлы, включая элементы. Обычные комментарии,
  которые компилятор убирает, также требуют явного правила, а не общего
  игнорирования всех комментариев.
- Inline JS и переносимые классические JS сравниваются побайтно; JSON-LD —
  как разобранный JSON. Если A1 выявит переформатирование inline JS самим
  компилятором, альтернативный JS-aware алгоритм требует отдельного
  обоснования и тестов: он сохраняет AST, литералы, regex, шаблоны и значимые
  переводы строк для ASI. Простого сравнения токенов без переводов строк или
  схлопывания пробелов недостаточно. Наличие идентификатора счётчика не
  заменяет проверку содержимого script/noscript.
- URL нормализуются только по явной таблице конкретных ресурсов. Для A:
  свои `/js/<имя>.js?v=` и CSS ↔ соответствующие `_astro/`-файлы; у четырёх
  конфигов убирается `?v=`; бакетные адреса сохраняются. Существование целевых
  ресурсов и порядок подключений проверяются. Свои скрипты и таблицы стилей
  сверяются побайтно в собранном виде: `js/<имя>.js` и
  `css/zvenfit.webflow.min.css` базы против `_astro/<имя>.<хэш>`; у таблиц
  дополнительно сверяются исходники. Для B отдельная таблица
  описывает перенос вендоров, шрифтов, изображений, версионированных favicon
  и webclip, включая ссылки из CSS и конфигов. Общая маскировка любых хэшей
  или query-параметров запрещена; изменения текста, атрибутов и логики под
  видом переезда URL не допускаются.
- `sitemap.xml` сравнивается по множеству `loc` и всем полям `lastmod`,
  `changefreq`, `priority`; `robots.txt` — побайтно. Дополнительно сверяются
  множества маршрутов исходников, dist и sitemap по разделу 6.
- Учитывается каждый файл обеих сборок. Файл либо уже
  сравнён как страница, свой ассет, конфиг, `robots.txt` или `sitemap.xml`,
  либо обязан лежать на другой стороне по тому же пути с теми же байтами;
  файл кандидата без пары в базе — ошибка. Так находится то, что legacy
  отдавал копированием `public/` и на что не ссылается ни одна страница
  (текст лицензии вендора). Частичный профиль, пока он существовал, собирал
  только свои страницы и сверял лишь `images/` кандидата.

Allow-list задаёт профиль/режим, маршрут, точный узел или поле, ожидаемые
before/after, число совпадений и причину. Неописанное расхождение, неверное
число совпадений или неиспользованное правило в его области действия валят
проверку. Разрешённый `defer` у Webflow на `/offer/` записывается таким
правилом. Исключения не отключают проверку страницы или класса атрибутов.
После релиза B job в `quality.yml` снимается, скрипт остаётся инструментом.
Job с профилем `a` снят раньше, 2026-11-17, после приёмки релиза A; с профилем
`b` он возвращается при открытии ветки B и снимается после релиза B.

### Состояние инструмента после релиза A (2026-11-17)

Между релизом A и веткой B собранный сайт на каждый PR ни с чем не
сравнивается: job `compare-dist` убран из `quality.yml`, чеки `parity` и
`parity-staging` — из `project-checks.json`, функция `pinnedBaseSha`
(читала `PARITY_BASE_SHA` из workflow) — из `scripts/lib/parity-harness.cjs`.
`scripts/compare-dist.cjs`, `scripts/lib/html-parity.cjs`,
`parity-harness.cjs`, `parity-profile.cjs`, `scripts/parity-allowlist.json` и
их тесты остаются: инструмент нужен ветке B. Тест в
`parity-profile.test.cjs` держит это состояние: пока workflow не закрепляет
базу, её не закрепляет и `project-checks.json`.

Профиль `a` остаётся ручной сверкой с legacy-сборкой:
`npm run compare:dist -- --base-sha d5aeb4a95be8759028064da03b0f40e89ca38db7
--candidate-sha HEAD --profile a --mode production --snapshot
src/data/map-photos.json`. Он зелёный, пока сайт равен legacy: последний такой
прогон — на `426c91e` (дерево сразу после удаления конвертера), `PASS` в
production и staging. С первой правки страницы, текста, таблицы стилей или
браузерного скрипта он падает по своему назначению, и его отчёт становится
списком отличий от legacy-сайта. Первая такая правка — подсказка в
`schedule.js` (раздел 7): на `b3e8604` отчёт production называет ровно одно
расхождение, `script schedule.js: bytes differ`.

**Профиль `b` нужно привести в рабочее состояние при открытии ветки B**, до
первого PR в неё, и тогда же вернуть job в `quality.yml` (и парные чеки в
`project-checks.json`) с явным SHA Astro-базы. Пробный прогон 2026-11-17
(`--profile b`, база `ba8dd91`, кандидат `b3e8604`, то есть две Astro-сборки,
отличающиеся одним скриптом):

- `--mode staging` проходит: режим собирает только кандидата (production и
  staging), а список страниц берёт из исходников базы;
- `--mode production` падает с 200 расхождениями, из которых настоящее одно.
  Причины, по порядку, в котором их придётся чинить:
  1. `normalizeAssetUrl` в `scripts/lib/html-parity.cjs` узнаёт хэшированный
     адрес `/_astro/<имя>.<хэш>` только на стороне кандидата, а у базы ждёт
     legacy-адреса `/js/<имя>.js?v=` и `/css/…`. У Astro-базы адрес остаётся
     как есть и не совпадает с токеном кандидата: 190 расхождений атрибутов
     (148 `src`, 42 `href`), а реестр ассетов базы остаётся пустым, откуда ещё
     9 сообщений «script … referenced by the candidate but never by the base»;
  2. из-за пустого реестра свои ассеты сверяются как непарные файлы по пути:
     единственное настоящее отличие, переименованный `schedule.js`,
     названо «the base build ships it and the candidate does not» вместо
     несовпадения байт скрипта;
  3. за этим скрыт известный дефект: `compareProduction` в
     `scripts/compare-dist.cjs` читает исходники таблиц стилей базы из
     `public/css/<имя>`, а у Astro-базы они лежат в `src/styles/<имя>`. Пока
     реестр пуст, эта сверка не выполняется; после исправления пункта 1 она
     начнёт падать на обеих таблицах.

Сверх этого профилю `b` нужна своя таблица переноса ассетов релиза B (абзац
о нормализации URL выше) и свои правила allow-list: все пять нынешних правил
относятся к профилю `a`.

Pre-merge гейт для итогового PR A и для PR B, выполняет агент и прикладывает
отчёт комментарием к PR (SHA обоих репозиториев, версия Playwright, команда и
окружение сборки, итог reporter):

1. `npm run lint`, `npm run test:scripts`, `npm run test:build`,
   `npm run test:build:staging`; обязательные отдельные compare-dist в
   `production` и `staging` полным профилем, без расхождений вне allow-list.
   Production-сравнение с базой включает весь код аналитики и noscript,
   staging-прогон проверяет дельту режимов того же кандидата; браузерный
   перехват запросов аналитики не является обязательным дополнительным гейтом.
2. Сборка ветки `NODE_ENV=development npm run build`; в `zvenfit-autotests`
   `git checkout <SHA из main.yml>`, `npm ci`, `npx playwright install
   chromium`, `ZVENFIT_FRONTEND_PATH=<checkout ветки> npm run check` (11 спек,
   staging исключён конфигом; порт 43987 свободен).
3. При красных тестах: регрессия фронтенда — чинится в ветке; устаревшее
   допущение теста (путь, `?v=`, класс) — сначала PR в `zvenfit-autotests`,
   новый пин SHA отдельным PR здесь, повтор гейта.
4. `quality` и проверенный на этапе 0 CodeQL check зелёные. Отчёт также
   содержит SHA базы сравнения, профиль, оба режима, digest снимка и полный
   список применённых исключений. Значения секретов в отчёт не попадают.

Staging и 8 тестов E2E после merge — релизный гейт, а не критерий готовности.

## 9. Откат и остановка

- Откат релиза A или B — чистый `git revert` squash-коммита (допустима кнопка
  Revert на GitHub) и обычный релиз staging → E2E → production → smoke по
  R11, без `skip_staging`. Защита деплоя (проходы раздела 6, guard,
  `deploy.config.json`, тесты) к моменту релиза A уже живёт в `main`
  (подготовительный PR этапа 0, R14), поэтому revert физически не может её
  убрать, а любой PR с возвратом `--delete` в проход ассетов падает на
  контрактном тесте в `quality`.
- Конфликты revert: modify/delete в `src/` при hotfix, сделанном после A, —
  принять удаление и перенести hotfix в `public/` по diff; корневые
  `package.json` и lockfile — версии до A целиком с повторным наложением
  нужных обновлений; функции и более поздние hotfix в `functions/`
  сохраняются. Откат B тем же revert возвращает `ASSET_VERSION` в сборку и
  окружение. Для отката A `check-routes.cjs --source public` и legacy
  `check-build.cjs` возвращаются самим revert.
- Первый проход восстановит нужные ресурсы из проверенного артефакта до
  переключения HTML, даже если их раньше удалила ручная очистка; отдельный
  журнал поколений не требуется. Очистку не запускать, пока открыто окно
  отката: TTL HTML после последнего релиза или отката.
- После приёмки релиза A (2026-11-17) его заготовка отката закрыта
  ([PR 116](https://github.com/zvenfit/zvenfit-frontend/pull/116)), а поверх
  релиза лежат коммиты, которые меняют те же файлы. Один `git revert ba8dd91`
  на таком `main` останавливается на конфликтах: правки содержимого в
  `package.json`, `project-checks.json`, `check-routes.cjs` и тестах,
  «изменён/удалён» у файлов, которые релиз A добавил, и конфликты в
  документах. Откат делается по порядку, одним PR: сначала revert каждого
  коммита `main` после релиза, от нового к старому, затем revert `ba8dd91`.
  В таком порядке каждый revert чистый: после последнего из них дерево равно
  дереву релиза, а revert релиза приводит его к дереву `d5aeb4a` (проверено
  2026-11-17, когда после релиза было только снятие конвертера). Цена: вместе
  с релизом уходит всё, что слито после него. Коммит, который должен пережить
  откат, из списка исключается, а его конфликты разрешаются по правилам
  пункта «Конфликты revert» выше. Для дефекта, найденного после приёмки,
  первым рассматривается исправление вперёд.
- Рецепт отката записан в `knowledge-base/staging-runbook.md` (раздел
  «Frontend rollback») со ссылкой из `docs/launch-checklist.md`. Revert-кандидат
  A собирается до merge (сборка, `test:scripts`, `test:build`), а сразу после
  merge A revert-кандидат фактического SHA открывается draft PR и проходит
  `quality`; перед реальным откатом гейт R8 повторяется для его SHA.
- Время отката зависит от конвейера, обещание «около 10 минут» не является
  гарантией. При ошибке любого прохода последующие не выполняются; повтор
  или новый rollback PR проходит тот же путь, прямой откат production не
  используется.
- Сценарии падения релиза A: (1) упал staging smoke или E2E — production не
  тронут, fix-forward новым PR, если причина понятна за час, иначе revert;
  (2) упал production smoke после заливки — автоотката сайта нет, немедленный
  revert PR, при CDN-кэше HTML — purge по R12; (3) staging прошёл, а
  production ведёт себя иначе из-за CDN — сигналы 30 минут из A3, при
  ухудшении revert; (4) CI автотестов или ежедневный production-smoke
  покраснели после merge — fix-forward здесь или временный пин ref фронтенда
  в их workflow до исправления.
- Условие остановки ветки A: страница, которую не удаётся привести к паритету
  за разумное время, блокирует релиз; решение владельца: ждать, принять
  отклонение в allow-list или закрыть ветку без merge.
- Оригиналы ассетов в бакете не удаляются до отдельного решения после
  релиза B; снимок бакета перед A хранится до релиза B.

## 10. Риски

| Риск | Мера |
| --- | --- |
| Компилятор Astro 7 падает на невалидном HTML экспорта | конвертер прогоняет страницу через компилятор; правки фиксируются в `manual.json` |
| `compressHTML: 'jsx'` ломает раскладку | `compressHTML: false` навсегда |
| Astro и Vite инлайнят мелкие скрипты и CSS | `assetsInlineLimit: 0`, `inlineStylesheets: 'never'` |
| Минификатор Vite при цели `esnext` переписывает media-запросы в диапазонный синтаксис; Safari до 16.4 и Chrome до 104 теряют адаптивную вёрстку | `cssMinify: false` и clean-css level 2 как в legacy; побайтная сверка собранного CSS в `compare-dist`, самостоятельная проверка в `check-build` |
| Имена чанков не содержат basename | скрипты через `?url`; проверка реальных имён в `dist/` в A1 |
| Фигурные скобки и `<script src>` без `is:inline` | конвертер экранирует и ставит директиву всем скриптам |
| `webflow.js` и интеракции зависят от `data-wf-page`, `data-wf-site`, `w-node-*` | атрибуты в props layout и в коллекции тренеров; проверка в `check-build` |
| jQuery и `webflow.js` перестают быть глобальными при бандлинге | только `?url` и `<script is:inline src>`, порядок jQuery → `webflow.js` |
| Порядок CSS: normalize → webflow → zvenfit → страница | явный порядок в `Base.astro`, проверка в compare-dist |
| `NODE_ENV=staging` делает `PROD` ложным | нормализация в скрипте сборки, ветвление только по `MODE` |
| Smoke после деплоя ищет жёсткие пути скриптов | адаптация в A1, конфиги на прежних путях, basename через `?url` |
| Конфиги под `immutable` без `?v=` | no-cache проход и `--exclude` в A1 |
| `s3 sync --delete` удаляет ассеты при живом старом HTML | в релизе `--delete` только у HTML и crawl-файлов в их фильтрах; очистка `_astro/*` вне релиза: dry-run по умолчанию, порог возраста не меньше TTL HTML, «не в dist», предусловие по живому HTML; защита выпущена до A отдельным PR, revert её не затрагивает |
| Очистка параллельно с релизом или после упавшего релиза | `concurrency: group: deploy` у `cleanup-assets.yml`, порог возраста, предусловие равенства ссылок живого HTML и `dist` |
| Тихая потеря аналитики на перенесённой странице | обязательный production compare содержимого, атрибутов и размещения script/noscript, детекторы 30 минут, сверка Метрики |
| Длинная ветка A и правки `public/` на `main` | заморозка, процедура hotfix, обновление явного SHA базы и повтор полного гейта |
| `max-lines` и Prettier по телам страниц | исключения в ESLint, Prettier не запускается по страницам |
| E2E меняют условия, когда вендорные ассеты уходят с бакета | этап B1 до релиза B, пин SHA |
| CI автотестов собирает фронтенд сам | `check-latest` для Node там с ревизии `775c884` (2026-11-16, до релиза A), проверка после merge |
| Favicon и webclip под `immutable` без хэша | версия в имени файла |
| Персональные данные в публичном репозитории | сертификаты и фото тренеров остаются в бакете (R4, R9); `secret_scan.py` и просмотр партии перед коммитом |
| Рост зависимостей, sharp с нативными бинарниками | `npm ci` в CI, Dependabot version updates, CodeQL без изменений |
| Staging нестабилен | условие входа этапа 0, релиз без `skip_staging` |
| Перенос ресурсов на same-origin увеличивает запросы к staging gateway и ARL | оценка до merge B и фактический staging-гейт из main; измерения запросов, 429, времени CI и расходов |

## 11. Решения

Приняты владельцем 2026-10-19, 2026-10-21, 2026-10-22 и 2026-10-26.
Канонический список с датами и следствиями — ADR
`knowledge-base/decisions/002-astro-migration.md`; здесь кратко:

- **R1. Идём в миграцию.**
- **R2. Два релиза**: A — сборка и страницы, B — ассеты.
- **R3. Конфиги API** — эндпоинты на прежних путях `/js/*-config.js` плюс
  no-cache правило в деплое (не позднее подготовительного PR до ветки A,
  R14).
- **R4. Сертификаты и дипломы тренеров** остаются в бакете.
- **R5. Картинки, шрифты и вендорные файлы** — оптимизированные в
  репозиторий, оригиналы в бакете как архив.
- **R6. Строгий паритет** в релизе A, пункты 6, 8, 11 отдельными PR после.
- **R7. Деплой**: ассеты без `--delete` → crawl-файлы → HTML и конфиги →
  очистка. Это порядок шагов, а не место исполнения: очистка — отдельная
  ручная процедура (R13); применяется не позднее подготовительного PR до
  ветки A (R14).
- **R8. Гейт E2E**: полный набор локально до merge, 8 тестов в релизе.
- **R9. Фото тренеров** не попадают в git: оптимизированные копии в бакет с
  `Cache-Control`.
- **R10. Hotfix на время ветки A**: заявки, цены, юридические тексты;
  остальное ждёт релиза A.
- **R11. Revert** только через staging, без `skip_staging`.
- **R12. CDN**: при кэше HTML допускается минимальная правка CDN с
  подтверждением владельца и записью в ADR; это мера свежести HTML, не
  условие удаления.
- **R13. Очистка устаревших ассетов** (2026-10-22) — вне релизного workflow:
  отдельный `workflow_dispatch` с dry-run по умолчанию и механическим guard;
  автоматическая очистка в релизе — отдельное решение после B.
- **R14. Срок R3 и R7** (2026-10-22) — не позднее подготовительного PR в
  `main` до ветки A; откат A и B — чистый `git revert`.
- **R15. `--delete` в проходах 2 и 3** (2026-10-22) остаётся внутри их
  фильтров; снимается только с прохода ассетов.
- **R16. Ключ кэша CDN** (2026-10-26) — после релиза B параметр `v`
  убирается из ключа кэша; до того whitelist остаётся.

По умолчанию, пересматриваются по запросу:

- Снимок бакета перед релизом A вместо включения versioning.
- Пункт 1 PRJ-007 (маска телефона) делается сейчас на legacy, до ветки A.
- Dependabot version updates для корневого `package.json` и функций,
  еженедельно, с группировкой minor и patch; security-алерты уже включены.
- Фото организаций с Яндекс Карт — снимок в `src/data/`, обновление скриптом.
- Островки на клиентском фреймворке — не в миграции, решение при пункте 3.
- Текст правила `AGENTS.md` — раздел 14.

Открытые, вне этого плана: дата открытия ветки A (после восстановления
staging); пункты 3, 5 и 13 PRJ-007.

## 12. Не входит

Редизайн, чистка Webflow CSS, ревизия и перевод существующих скриптов на
модули и TypeScript (итерация после миграции), изменение текстов и цен,
отказ от рантайма Webflow, GTM, юридические вопросы, восстановление staging
(отдельная задача и условие входа), настройки редиректов и `robots.txt`
(пункт 7 ревью), настройки CDN сверх минимальной правки по R12,
автоматическая очистка ассетов в релизном workflow (отдельное решение после
релиза B по данным инвентаризации и dry-run очистки).

## 13. Метрики результата

- Правка футера или меню: один файл вместо 18 или 40.
- Новый тренер: один JSON, ноль HTML; H1 и title тренеров: один шаблон.
- Перед мобильным замером владелец подтверждает, нужен ли он для выбранного
  релиза. По умолчанию замер выключен. Для согласованного сравнения снимаем
  две серии, до и после выкладки. Каждая охватывает все страницы сборки,
  включая главную, клубную карту, расписание и прямой адрес `/404.html`.
  Сейчас это 41 URL, по три холодных открытия каждого. Для каждого URL вместе
  с LCP сравниваем переданный объём, запросы, TTFB, FCP, Load и CLS.
  Цель после релиза B для главной — ≤ 1,5 МБ.
  [Методика и исходные значения](#page-measurements)
- Первые 30 минут после релиза: доля 404 в `edge.requests_status` CDN и page
  views site-traffic в Monium не хуже предыдущего часа.
- Просмотры в Метрике и Top.Mail.Ru за сутки после каждого релиза не ниже
  медианы предыдущей недели с поправкой на день недели.
- Покрытие индекса в Вебмастере и Search Console без выпадений через две
  недели после релиза A.
- Ссылок на бакет в `dist/`: ноль, кроме `documents/` и префикса фото
  тренеров.
- Время сборки в CI и локально, для сравнения с 2026-10-19.
- Для B в один отчёт ревью: добавленные байты оптимизированных ассетов и
  рост Git, холодные `npm ci`/сборка/проверки и общий CI относительно этапа 0,
  число запросов gateway за прогон и пиковые скользящие 60 секунд, трафик,
  429 и оценка ежемесячной разницы расходов Yandex Cloud. У оценки указаны
  объём нагрузки, регион, дата и источник тарифа, а не выдуманная фиксированная
  цена; объём накопленных `_astro/*` берётся из summary dry-run очистки,
  расчёт по действующему прайс-листу с датой и регионом.
  Во время локальной оценки учитывается отключённый HTTP cache при
  `page.route` в autotests. Владелец получает сводку и отклонения; технические
  прогоны и подготовку отчёта выполняет агент. Лимиты CI и существующая защита
  staging должны выдерживать обычный релиз без ручных обходов.

<a id="page-measurements"></a>

### Мобильная загрузка по страницам до и после переноса

**Было.** 4 декабря 2026 года, 02:06–02:10 МСК, измерен опубликованный
`v3.4.1` (`7e97b057c97307cb09a87c23d8b696d44d49d641`). В выборке все 40 URL
из sitemap и прямой адрес `/404.html`. Все 123 открытия вернули HTTP 200,
включая прямую загрузку страницы ошибки. Все разрешённые запросы завершились
успешно. Главная передала 10,61 МБ, из них 9,09 МБ изображений. Основной
контент появился через 1,51 с, загрузка завершилась через 2,65 с.
[Исходный релиз](https://github.com/zvenfit/zvenfit-frontend/releases/tag/v3.4.1)

**Как читать таблицы.** В каждой ячейке слева стоит медиана трёх холодных
открытий этого URL. Справа будет медиана трёх открытий после переноса. Прочерк
означает, что замер ещё предстоит. Объём учитывает сетевое сжатие
(`Network.loadingFinished.encodedDataLength`, 1 МБ = 1 000 000 байт).
В скобках указано число запросов к домену сайта. TTFB — время до первого
байта HTML, FCP — до первой отрисовки контента, LCP — до отрисовки крупнейшего
видимого элемента, Load — до завершения события `load`. CLS отражает сдвиги
вёрстки при начальной загрузке. INP требует взаимодействий с сайтом и в эту
серию измерений не входит.

**Условия замера.** Playwright 1.62.1, Chromium 151.0.7922.34, эмуляция
Pixel 7 (412 × 839 CSS-пикселей, DPR 2,625). Ограничения сети — 40 Мбит/с
на загрузку и 10 Мбит/с на отправку, задержка 40 мс, замедление CPU в 4 раза.
Для каждого открытия создаётся новый контекст с отключёнными HTTP-кэшем
и service worker. Загружаются HTML и статика сайта, бакета ZvenFit, Bunny Fonts
и Fontsource на jsDelivr. Сценарий исключает аналитику, iframe и вызовы API.
Страница открывается без прокрутки и кликов. Показания снимаются после 500 мс
сетевого покоя, готовности шрифтов и двух кадров отрисовки.

**Данные и измеритель.** В [точных медианах v3.4.1](metrics/mobile-v3.4.1.json)
сохранены 10 исходных значений для каждого из 41 URL. Объёмы даны в байтах,
тайминги — в миллисекундах, CLS — без округления до трёх знаков. Файл содержит
SHA фронтенда, период исходной серии и SHA-256 исходного JSONL. Скрипт замера
и `package-lock.json` побайтно совпадают с использованными 4 декабря.
[Закреплённая версия автотестов](https://github.com/zvenfit/zvenfit-autotests/tree/7f70dd6f33fba5c8ce3ed5a52c99b788d7b4767e)

**Охват.** В v3.5.0 это 16 основных страниц (главная, клубная карта, расписание,
форма заявки, контакты, групповые, персональные и парные тренировки, тренажёрный
зал и мини-группы, три страницы пилатеса, акции, приложение, каталог тренеров),
21 карточка тренера, три юридические страницы и 404. При ручном запуске CI
измеритель сверяет фактические HTML-файлы сборки с маршрутами из sitemap плюс
`/404.html`. Расхождение останавливает прогон и показывает пропущенные пути.

**Замер в CI по запросу.** При подготовке релиза сначала спросить владельца,
нужен ли замер. Если нужен, до выкладки запустить **Mobile page metrics** в
репозитории автотестов с полным SHA текущего production. После выкладки
повторить с новым SHA и указать идентификатор первой серии в поле `before`.
Браузер сверяет `x-amz-meta-deployed-sha` у каждого открытого документа.
В сводке парного запуска будут оба SHA и дельты по страницам, в артефакте
каждой серии — точные медианы. Артефакты доступны 30 дней. Для долгосрочного
сравнения сохранить обе серии. Обычные PR и выкладки выполняются без замера.
[Ручной workflow](https://github.com/zvenfit/zvenfit-autotests/actions/workflows/mobile-page-metrics.yml)

При локальном замере использовать sitemap соответствующей сборки, одну машину,
тот же браузер и профиль. В CI оба запуска используют один тип раннера,
но виртуальные машины могут различаться. В отчёте указать дату, оба SHA и
результат по каждому URL. Добавленные и удалённые страницы отметить отдельно
без дельты. Для миграции B сохраняется фиксированная база production v3.4.1.
При сравнении с ней указывать среду запуска каждой серии.

Для нового замера использовать закреплённую ниже версию. Она проверяет
покрытие, SHA каждого HTML и целостность байтов по типам ресурсов. При
редиректе или ответе 204, 205, 304 на запрос статики серия отклоняется. По исходным данным v3.4.1 определить
задним числом наличие редиректов нельзя. Для прямых загрузок настройки
измерения и расчёт медиан совпадают. CLI проверяет совместимость отпечатков
измерителя и версию браузера. Каждая успешная серия CI сохраняется до
парного сравнения.
В отдельном checkout автотестов установить зависимости этой версии.

```bash
git switch --detach 7ed51773aabd437bc7bcca95aa97f5db788aad1f
npm ci
npx playwright install chromium
```

Команды выполняются в этом checkout. Переменные `FRONTEND_BEFORE` и
`FRONTEND_AFTER` — абсолютные пути к соответствующим сборкам с `dist/sitemap.xml`,
`RUN_DIR` — каталог для результатов за пределами автотестов. `BASELINE_JSON` —
абсолютный путь к файлу `docs/metrics/mobile-v3.4.1.json` из этого плана.
В `BEFORE_SHA` и `AFTER_SHA` указать полные SHA релизов.

```bash
# До выкладки
EXPECTED_DEPLOYED_SHA="${BEFORE_SHA:?}" PLAYWRIGHT_BASE_URL=https://zvenfit.ru ZVENFIT_FRONTEND_PATH="$FRONTEND_BEFORE" \
  node scripts/measure-mobile-pages.cjs > "$RUN_DIR/before.jsonl"
# После выкладки
EXPECTED_DEPLOYED_SHA="${AFTER_SHA:?}" PLAYWRIGHT_BASE_URL=https://zvenfit.ru ZVENFIT_FRONTEND_PATH="$FRONTEND_AFTER" \
  node scripts/measure-mobile-pages.cjs > "$RUN_DIR/after.jsonl"
node scripts/compare-mobile-pages.cjs "$RUN_DIR/before.jsonl" "$RUN_DIR/after.jsonl"
node scripts/compare-mobile-pages.cjs "$BASELINE_JSON" "$RUN_DIR/after.jsonl"
```

В таблицах ниже заполнить «стало» по результатам согласованного замера после публикации перенесённой страницы.
Указать дату и SHA в первой таблице, дельту объёма — в МБ и процентах,
дельты LCP и Load — в секундах. Сравнение вычитает точные медианы до
форматирования. Отрицательная разница означает уменьшение объёма или времени.

#### Переданный объём и запросы

| URL | Объём, МБ | Изображения, МБ | JS + CSS + шрифты, МБ | Запросы всего (к сайту) | Δ объёма, МБ / % | Дата и SHA после переноса |
|---|---:|---:|---:|---:|---:|---|
| `/` | 10,61 → — | 9,09 → — | 1,51 → — | 34 (8) → — | — | — |
| `/404.html` | 1,59 → — | 0,08 → — | 1,51 → — | 23 (5) → — | — | — |
| `/contacts/platforms/` | 1,60 → — | 0,08 → — | 1,51 → — | 26 (8) → — | — | — |
| `/forma-dlya-zayavki/` | 1,64 → — | 0,08 → — | 1,55 → — | 30 (11) → — | — | — |
| `/gruppovye-trenirovki/` | 7,17 → — | 5,56 → — | 1,60 → — | 50 (10) → — | — | — |
| `/klubnaya-karta/` | 3,23 → — | 1,63 → — | 1,59 → — | 38 (10) → — | — | — |
| `/offer/` | 0,43 → — | 0,08 → — | 0,33 → — | 24 (8) → — | — | — |
| `/parnye-trenirovki/` | 13,76 → — | 12,11 → — | 1,64 → — | 49 (9) → — | — | — |
| `/payment-policy/` | 0,42 → — | 0,08 → — | 0,33 → — | 24 (8) → — | — | — |
| `/personalnye-trenirovki/` | 13,76 → — | 12,11 → — | 1,64 → — | 49 (9) → — | — | — |
| `/pilates-na-reformere/` | 7,85 → — | 6,25 → — | 1,59 → — | 37 (8) → — | — | — |
| `/pilates-na-reformere/gruppovye/` | 10,73 → — | 9,09 → — | 1,62 → — | 45 (9) → — | — | — |
| `/pilates-na-reformere/individualnyy/` | 10,73 → — | 9,09 → — | 1,62 → — | 45 (9) → — | — | — |
| `/privacy/` | 0,39 → — | 0,08 → — | 0,30 → — | 25 (8) → — | — | — |
| `/promos/` | 1,55 → — | 0,08 → — | 1,47 → — | 19 (6) → — | — | — |
| `/promos/apps/` | 1,62 → — | 0,08 → — | 1,54 → — | 26 (6) → — | — | — |
| `/raspisanie/` | 1,53 → — | 0,08 → — | 1,44 → — | 19 (8) → — | — | — |
| `/trenazhernyj-zal/` | 12,38 → — | 10,80 → — | 1,57 → — | 39 (8) → — | — | — |
| `/trenazhernyj-zal/mini-gruppy/` | 13,73 → — | 12,11 → — | 1,61 → — | 47 (9) → — | — | — |
| `/trenery/` | 8,22 → — | 6,70 → — | 1,51 → — | 44 (8) → — | — | — |
| `/trenery/trener-anastasiya-dachevskaya/` | 1,80 → — | 0,29 → — | 1,50 → — | 22 (6) → — | — | — |
| `/trenery/trener-anastasiya-izvekova/` | 1,76 → — | 0,25 → — | 1,50 → — | 22 (6) → — | — | — |
| `/trenery/trener-anastasiya-panova/` | 1,71 → — | 0,20 → — | 1,50 → — | 22 (6) → — | — | — |
| `/trenery/trener-anna/` | 2,72 → — | 1,22 → — | 1,50 → — | 23 (6) → — | — | — |
| `/trenery/trener-efim/` | 2,59 → — | 1,09 → — | 1,50 → — | 23 (6) → — | — | — |
| `/trenery/trener-elena-isaeva/` | 1,76 → — | 0,26 → — | 1,50 → — | 22 (6) → — | — | — |
| `/trenery/trener-elena/` | 2,62 → — | 1,11 → — | 1,50 → — | 23 (6) → — | — | — |
| `/trenery/trener-ella/` | 2,81 → — | 1,30 → — | 1,50 → — | 23 (6) → — | — | — |
| `/trenery/trener-evgeniya-bashlakova/` | 1,78 → — | 0,28 → — | 1,50 → — | 22 (6) → — | — | — |
| `/trenery/trener-kseniya-dubrovskaya/` | 1,93 → — | 0,42 → — | 1,50 → — | 23 (6) → — | — | — |
| `/trenery/trener-kseniya-oschepkova/` | 1,74 → — | 0,23 → — | 1,50 → — | 22 (6) → — | — | — |
| `/trenery/trener-margarita-gribinichenko/` | 1,78 → — | 0,27 → — | 1,50 → — | 22 (6) → — | — | — |
| `/trenery/trener-nadezhda-alekseeva/` | 1,75 → — | 0,24 → — | 1,50 → — | 22 (6) → — | — | — |
| `/trenery/trener-natalya-didenko/` | 2,01 → — | 0,50 → — | 1,50 → — | 22 (6) → — | — | — |
| `/trenery/trener-natalya-illarionova/` | 1,73 → — | 0,22 → — | 1,50 → — | 22 (6) → — | — | — |
| `/trenery/trener-natalya-shulepova/` | 1,93 → — | 0,43 → — | 1,50 → — | 23 (6) → — | — | — |
| `/trenery/trener-oksana/` | 2,81 → — | 1,30 → — | 1,50 → — | 23 (6) → — | — | — |
| `/trenery/trener-oleg/` | 2,73 → — | 1,23 → — | 1,50 → — | 23 (6) → — | — | — |
| `/trenery/trener-olga/` | 2,69 → — | 1,19 → — | 1,50 → — | 23 (6) → — | — | — |
| `/trenery/trener-shorena-dzhakhaya/` | 1,85 → — | 0,34 → — | 1,50 → — | 22 (6) → — | — | — |
| `/trenery/trener-veronika-voznaya/` | 1,79 → — | 0,28 → — | 1,50 → — | 22 (6) → — | — | — |

#### Скорость загрузки и стабильность вёрстки

| URL | TTFB, с | FCP, с | LCP, с | Load, с | CLS | Δ LCP / Load, с |
|---|---:|---:|---:|---:|---:|---:|
| `/` | 0,13 → — | 0,44 → — | 1,51 → — | 2,65 → — | 0,003 → — | — |
| `/404.html` | 0,23 → — | 0,77 → — | 0,77 → — | 1,28 → — | 0,003 → — | — |
| `/contacts/platforms/` | 0,19 → — | 0,49 → — | 0,49 → — | 1,02 → — | 0,089 → — | — |
| `/forma-dlya-zayavki/` | 0,18 → — | 0,49 → — | 0,49 → — | 1,04 → — | 0,003 → — | — |
| `/gruppovye-trenirovki/` | 0,19 → — | 0,58 → — | 0,58 → — | 2,06 → — | 0,040 → — | — |
| `/klubnaya-karta/` | 0,20 → — | 0,59 → — | 0,86 → — | 1,32 → — | 0,008 → — | — |
| `/offer/` | 0,17 → — | 0,48 → — | 0,48 → — | 0,86 → — | 0,000 → — | — |
| `/parnye-trenirovki/` | 0,13 → — | 0,54 → — | 3,13 → — | 3,30 → — | 0,016 → — | — |
| `/payment-policy/` | 0,17 → — | 0,55 → — | 0,55 → — | 0,90 → — | 0,000 → — | — |
| `/personalnye-trenirovki/` | 0,16 → — | 0,60 → — | 3,16 → — | 3,36 → — | 0,016 → — | — |
| `/pilates-na-reformere/` | 0,19 → — | 0,54 → — | 1,61 → — | 2,15 → — | 0,187 → — | — |
| `/pilates-na-reformere/gruppovye/` | 0,18 → — | 0,71 → — | 2,14 → — | 2,92 → — | 0,016 → — | — |
| `/pilates-na-reformere/individualnyy/` | 0,14 → — | 0,60 → — | 2,45 → — | 2,77 → — | 0,016 → — | — |
| `/privacy/` | 0,17 → — | 0,55 → — | 0,55 → — | 0,93 → — | 0,000 → — | — |
| `/promos/` | 0,10 → — | 0,55 → — | 0,55 → — | 1,04 → — | 0,000 → — | — |
| `/promos/apps/` | 0,10 → — | 0,46 → — | 0,46 → — | 0,96 → — | 0,004 → — | — |
| `/raspisanie/` | 0,14 → — | 0,50 → — | 0,50 → — | 0,94 → — | 0,171 → — | — |
| `/trenazhernyj-zal/` | 0,17 → — | 0,58 → — | 0,58 → — | 3,10 → — | 0,187 → — | — |
| `/trenazhernyj-zal/mini-gruppy/` | 0,16 → — | 0,73 → — | 3,40 → — | 3,57 → — | 0,016 → — | — |
| `/trenery/` | 0,15 → — | 0,50 → — | 1,86 → — | 2,17 → — | 0,121 → — | — |
| `/trenery/trener-anastasiya-dachevskaya/` | 0,37 → — | 0,67 → — | 0,88 → — | 1,20 → — | 0,023 → — | — |
| `/trenery/trener-anastasiya-izvekova/` | 0,20 → — | 0,49 → — | 0,60 → — | 0,98 → — | 0,000 → — | — |
| `/trenery/trener-anastasiya-panova/` | 0,13 → — | 0,42 → — | 0,55 → — | 0,95 → — | 0,001 → — | — |
| `/trenery/trener-anna/` | 0,19 → — | 0,48 → — | 0,98 → — | 1,18 → — | 0,000 → — | — |
| `/trenery/trener-efim/` | 0,12 → — | 0,44 → — | 0,70 → — | 1,01 → — | 0,022 → — | — |
| `/trenery/trener-elena-isaeva/` | 0,12 → — | 0,45 → — | 0,61 → — | 0,96 → — | 0,001 → — | — |
| `/trenery/trener-elena/` | 0,16 → — | 0,53 → — | 0,78 → — | 1,08 → — | 0,022 → — | — |
| `/trenery/trener-ella/` | 0,13 → — | 0,48 → — | 0,88 → — | 1,18 → — | 0,022 → — | — |
| `/trenery/trener-evgeniya-bashlakova/` | 0,14 → — | 0,44 → — | 0,66 → — | 0,98 → — | 0,001 → — | — |
| `/trenery/trener-kseniya-dubrovskaya/` | 0,19 → — | 0,50 → — | 0,68 → — | 1,08 → — | 0,001 → — | — |
| `/trenery/trener-kseniya-oschepkova/` | 0,15 → — | 0,45 → — | 0,66 → — | 0,93 → — | 0,000 → — | — |
| `/trenery/trener-margarita-gribinichenko/` | 0,15 → — | 0,44 → — | 0,58 → — | 0,93 → — | 0,000 → — | — |
| `/trenery/trener-nadezhda-alekseeva/` | 0,17 → — | 0,46 → — | 0,69 → — | 0,95 → — | 0,000 → — | — |
| `/trenery/trener-natalya-didenko/` | 0,27 → — | 0,56 → — | 0,80 → — | 1,03 → — | 0,001 → — | — |
| `/trenery/trener-natalya-illarionova/` | 0,16 → — | 0,47 → — | 0,69 → — | 1,06 → — | 0,001 → — | — |
| `/trenery/trener-natalya-shulepova/` | 0,14 → — | 0,43 → — | 0,57 → — | 0,94 → — | 0,001 → — | — |
| `/trenery/trener-oksana/` | 0,21 → — | 0,50 → — | 0,91 → — | 1,16 → — | 0,000 → — | — |
| `/trenery/trener-oleg/` | 0,10 → — | 0,46 → — | 0,92 → — | 1,10 → — | 0,001 → — | — |
| `/trenery/trener-olga/` | 0,15 → — | 0,46 → — | 0,75 → — | 1,05 → — | 0,000 → — | — |
| `/trenery/trener-shorena-dzhakhaya/` | 0,15 → — | 0,48 → — | 0,66 → — | 1,00 → — | 0,000 → — | — |
| `/trenery/trener-veronika-voznaya/` | 0,16 → — | 0,49 → — | 0,63 → — | 1,00 → — | 0,001 → — | — |

## 14. Оценка и документация

Рабочие дни агентной разработки с ревью владельца, без ожиданий релизов, с
поправкой 20–30 % по совету первого независимого ревью. Восстановление
staging не оценивается, это отдельная задача.

| Этап | Оценка |
| --- | --- |
| 0. Условия входа, подготовительный PR защиты деплоя, инвентаризация, ADR, карточка, пункт 1 PRJ-007 | 3–5 |
| A1. Инструменты, конвертер, переписанные проверки | 3–4 |
| A2. Конвертация 41 страницы, коллекция тренеров, вывод legacy | 4–6 |
| A3. Гейт, документация, релиз A | 1–2 |
| PR очистки ассетов после A | 0,5–1 |
| Довески после A (пункты 6, 8, 11) | 1–2 |
| B1. Автотесты и пин SHA | 1–2 |
| B2. Ассеты, фото тренеров в бакет, релиз B | 3–5 |

Текст правила для `AGENTS.md` в ветке A с этапа A1 и в `main` после релиза A
(на этапе 0 в `main` остаётся прежнее правило с пометкой о ветке):

> Фронтенд собирается Astro в статический `dist/`; страницы живут в
> `src/pages`, общая разметка в `src/layouts` и `src/components`, данные в
> `src/content` и `src/data`, статика как есть в `public/`. Клиентский
> фреймворк на страницах не используется; островок допустим для отдельного
> виджета с обоснованием в PR. Не предполагать React или Next.

Маршрутизация знаний: этот файл — техническая часть; после merge PR этапа 0
он переезжает в `docs/astro-migration.md`. Статус этапов и открытые вопросы
ведутся в карточке проекта Workspace, итоги решений — в ADR
`knowledge-base/decisions/002-astro-migration.md`, со взаимными ссылками и
без дублирования текста.
