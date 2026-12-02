# Сборка приложений в GitHub

Workflow `.github/workflows/build-apps.yml` запускается при изменениях `mobile/` в main и вручную через Actions → Build Together apps → Run workflow.

Готовые файлы доступны в Artifacts завершённого запуска в течение 30 дней.

- Together-Android-APK содержит standalone APK с JS-бандлом. Release-конфигурация использует стандартный debug-сертификат Expo для личного тестирования. Для распространения и устойчивых обновлений нужен собственный keystore, сохранённый в GitHub Secrets.
- Together-iPhone-unsigned-IPA содержит arm64-приложение для физического iPhone. IPA нужно подписать своим Apple Account через AltStore/Sideloadly перед установкой. Срок подписи и доступные возможности зависят от аккаунта Apple. Это сборка без APNs. EAS-профиль `private` подходит для подписанной ad hoc сборки при наличии Apple Developer Program и зарегистрированного устройства.

Сборки используют API https://together-cd74195c.easyhost.fun и стиль карты https://tiles.openfreemap.org/styles/liberty. Серверные пароли и ключи в приложение не включаются.

Перед входом нужно установить настоящие OWNER_EMAIL и PARTNER_EMAIL и настроить SMTP отправки одноразовых кодов на сервере. Два адреса example и отсутствие SMTP позволяют запустить сервер, но вход требует завершения этой настройки.

Автоматизации «Команд», разрешения геолокации и добровольное включение обмена настраиваются владельцем на iPhone. Подробности в [shortcuts.md](shortcuts.md).
