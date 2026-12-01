# Бесплатный хостинг для одной пары

Если домашний сервер и Oracle недоступны, начните с [Northflank Sandbox](northflank.md).

## Домашний компьютер и Tailscale Personal

Оба телефона и сервер должны находиться в одной приватной сети Tailscale. Для владельца и партнёра используйте отдельные аккаунты. Включите MagicDNS и HTTPS Certificates в настройках сети. [Документация Tailscale Serve](https://tailscale.com/kb/1312/serve).

1. Установите Docker Compose и Tailscale на круглосуточно доступный компьютер и Tailscale на оба телефона.
2. Выполните `tailscale status` и скопируйте полное DNS-имя сервера формата `machine.example.ts.net`.
3. Укажите это имя в `TOGETHER_HOST`, а полный HTTPS-адрес в `PUBLIC_URL` и в мобильном `EXPO_PUBLIC_API_URL`.
4. Заполните остальные переменные по README и запустите `docker compose -f compose.yaml -f compose.tailnet.yaml up -d --build api worker`.
5. На сервере выполните `tailscale serve --bg http://127.0.0.1:8000`. Убедитесь, что оба телефона могут открыть `https://machine.example.ts.net/health`. При использовании правил доступа разрешите доступ к серверу только обоим аккаунтам на TCP 443.
6. Проверьте автоматизацию «Команд» по мобильной сети. Выключение домашнего компьютера, пропадание домашнего интернета или отключение Tailscale на телефоне прерывает доступ.

Tailscale Personal бесплатен для вашей пары. Возможны расходы на электроэнергию и на независимые сервисы SMTP, карты или сборки.

## Oracle Cloud Always Free

Выберите домашний регион в ЕС и доступный `VM.Standard.A1.Flex` с 1 OCPU и 4–6 ГБ RAM с пометкой Always Free. У Oracle есть квоты и ограничения ёмкости по регионам. Oracle также может отозвать простаивающую бесплатную VM. Делайте зашифрованные резервные копии PostgreSQL и храните ключ шифрования отдельно. [Документация Always Free](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm).

Можно использовать тот же вариант Tailscale либо публичный DNS и штатный запуск Docker Compose с Caddy. Для публичного HTTPS направьте DNS на сервер и откройте только необходимые порты. PostgreSQL и Redis не публикуются наружу.
