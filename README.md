# Together

Приватное приложение для двух аккаунтов. Источник активности, геолокации и сведений об устройстве — iPhone владельца. Партнёр открывает разрешённые данные с iOS или Android. Владелец включает категории отдельно. После паузы сервер скрывает соответствующие показания и историю от партнёра. Геолокация, батарея и статистика использования Android не собираются.

| Каталог | Содержимое |
| --- | --- |
| `api/` | FastAPI, Alembic, PostgreSQL, Redis, worker APNs / FCM и тесты |
| `mobile/` | Expo / React Native, TypeScript, MapLibre, Swift App Intent |
| `docs/` | Архитектура, настройка «Команд» и варианты хостинга |
| `.github/workflows/` | CI и ручная публикация образа в GHCR после проверок |

## Запуск сервера

Для бесплатного облачного запуска см. [Northflank Sandbox](docs/northflank.md). Для своего хоста см. [Docker Compose и Tailscale](docs/hosting.md). Выбирайте управляемый регион, соответствующий вашему месту хранения данных.

На своём сервере скопируйте `.env.example` в `.env`, укажите отдельные `OWNER_EMAIL` и `PARTNER_EMAIL`, параметры SMTP (TLS / STARTTLS) или проверенного отправителя в Brevo, публичное имя и HTTPS URL. Для Caddy направьте DNS на сервер. PostgreSQL и Redis не требуют открытых портов. Пароль PostgreSQL для Compose используйте шестнадцатеричный, чтобы избежать экранирования в URI.

```sh
openssl rand -hex 32  # POSTGRES_PASSWORD
openssl rand -hex 48  # JWT_SECRET
# DATA_KEYS — ключ Fernet, в каталоге api после установки зависимостей
python -c 'from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())'
docker compose up -d --build
docker compose ps
```

Контейнер `migrate` выполняет `alembic upgrade head` перед стартом API и worker. Проверьте `GET /health` и откройте `/docs` для OpenAPI. Сохраняйте шифрованные резервные копии PostgreSQL отдельно от сервера. Для расшифровки нужен `DATA_KEYS`. События, зоны и токены push шифруются на уровне приложения. Для базы с профилями и служебными метаданными используйте зашифрованный диск или managed encryption. Старые ключи можно добавлять через запятую после нового активного ключа. Удаление прежнего ключа до перешифрования сделает старые записи нечитаемыми.

## Сборка для физических устройств

Для нативных функций и MapLibre требуется сборка Expo с нативным кодом. В `mobile/` установите Node.js 22 и зависимости, создайте `.env.local` по образцу и укажите HTTPS-адрес API и HTTPS URL стиля MapLibre на базе OpenStreetMap. Провайдер стиля определяет доступность тайлов, оформление и атрибуцию. Для адресов можно указать `REVERSE_URL` своего или доверенного экземпляра Nominatim с HTTPS. Эта настройка отправляет координаты на выбранный сервер геокодирования. Если адрес недоступен, приложение показывает координаты.

```sh
cd mobile
npm ci
npm run typecheck
npx eas-cli@latest login
npx eas-cli@latest init
npx eas-cli@latest device:create
npx eas-cli@latest build --platform ios --profile private
npx eas-cli@latest build --platform android --profile private
```

В EAS создайте переменные окружения **production** `EXPO_PUBLIC_API_URL` и `EXPO_PUBLIC_MAP_STYLE`, а при необходимости `TOGETHER_APP_ID` и file-переменную `GOOGLE_SERVICES_JSON`. Значения `EXPO_PUBLIC_*` попадают в клиент, поэтому в них допустимы только публичные параметры сборки. `eas init` добавляет идентификатор проекта. Если динамический config не обновился автоматически, укажите его через `TOGETHER_EAS_PROJECT_ID`.

- iOS. Профиль private использует [EAS internal distribution](https://docs.expo.dev/build/internal-distribution/) и ad hoc provisioning. Требуются Apple Developer Program, уникальный bundle ID при конфликте и регистрация UDID iPhone. Откройте приватную ссылку сборки на зарегистрированном устройстве. Минимальная версия для «Команд» — iOS 16.
- Android. Профиль private собирает подписанный APK. Установите его по внутренней ссылке на телефон партнёра. Эта конфигурация проекта не отправляет APK в Google Play.
- Для локальной отладки можно использовать `npx expo run:ios --device` на Mac с Xcode или `npx expo run:android --device` с Android SDK. Бесплатный Apple Account поддерживает личное тестирование в Xcode с ограничениями provisioning, включая ограничения на push и регулярную переподпись. Для самостоятельной сборки без push задайте `TOGETHER_WITHOUT_APNS=1` перед `expo prebuild --clean`.

Войдите на каждом устройстве с соответствующего адреса. Владелец создаёт приглашение в профиле. Партнёр входит в свой аккаунт и вводит одноразовый код либо открывает QR с системной камеры. Далее владелец включает нужные категории и проходит [проверку «Команд»](docs/shortcuts.md).

### Push

APNs. Настройте App ID с Push Notifications, передайте `APNS_TEAM_ID`, `APNS_KEY_ID`, `APNS_TOPIC` и `APNS_KEY_FILE` или `APNS_KEY_P8`. `APNS_SANDBOX=1` относится к development-токенам. Для ad hoc используйте окружение, указанное в подписанном entitlement сборки.

FCM. Добавьте приложение с тем же Android package в Firebase, передайте `google-services.json` в мобильную сборку и настройте `FCM_PROJECT` и сервисный аккаунт для отправки FCM HTTP v1. Для Docker используйте `GOOGLE_APPLICATION_CREDENTIALS` с файлом в `/run/together/`. Для managed cloud допустим секрет `FCM_SERVICE_ACCOUNT_JSON`. Регистрация телефона выполняется в профиле партнёра. Уведомления на экране блокировки не содержат координаты, имена и названия приложений. Триггеры можно выбрать отдельно. Уведомления об открытии приложений требуют отдельного согласия владельца.

## Проверка и эксплуатация

```sh
cd api
python -m pip install -r requirements.txt pytest
python -m pytest -q
```

Для интеграционного сценария нужна отдельная пустая PostgreSQL с выполненными миграциями и тестовый Redis. Тест очищает тестовую базу перед началом и отказывается запускаться без явного флага `TOGETHER_INTEGRATION_TESTS=1`. Ключами из production его запускать не следует. GitHub Actions поднимает обе службы для теста и отдельно проверяет TypeScript, Expo prebuild и JS-бандлы. Ручной запуск CI на `main` публикует контейнер по SHA в GHCR. Northflank может пересобирать и развёртывать контейнер из приватного репозитория.

Для приёмки на телефонах проверьте обычные события Shortcuts, выдачу разрешений геолокации, координаты с заблокированным экраном, переход геозоны и доставку реального push. Проверьте паузу с обоих экранов, затем отвязку и повторную пару. UI показывает последнее полученное наблюдение, время измерения и время синхронизации, без обещания непрерывного мониторинга. Подписанные сборки и доступ к внешним провайдерам требуют учётных данных проекта.

Подробности доступа и ограничения платформ описаны в [архитектуре](docs/architecture.md).
