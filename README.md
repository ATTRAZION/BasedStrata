<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="app/host/public/brand/basedstrata-lockup-compact-dark.svg">
    <img src="app/host/public/brand/basedstrata-lockup-compact-light.svg" alt="BasedStrata" width="200">
  </picture>
</p>

<h3 align="center">Strata 0.2.35 + Basalt 0.11.0 — локальный чат, который сам управляет своим движком моделей</h3>

<p align="center">
  <a href="README.en.md">English</a> ·
  <a href="https://github.com/Niko1221/Strata">Strata</a> ·
  <a href="https://github.com/jesdga95/basalt">Basalt</a> ·
  <a href="https://basalt.jgulfo.com">basalt.jgulfo.com</a>
</p>

---

**BasedStrata** — рабочая сборка Strata, в которой приложение само поднимает и обслуживает движок
**Basalt**: читает его `/health` и `/metrics`, показывает живые показания в Мониторе и боковой панели
и переключает модели на лету, без перезапуска и без правки конфигов руками.

## Что умеет

- **Один движок, несколько моделей.** Профиль может перечислять несколько `.basalt`-пакетов; карточка движка
  предлагает их все, а смена модели — это штатный свап самого Basalt (`POST /v1/load`): уходящая модель
  паркуется или выгружается по порогам памяти движка. Контекст диалога запоминается отдельно для каждой модели.
- **Живой Монитор.** Токены в секунду, занятое окно контекста, очередь, версия движка — из ответов самого
  Basalt, а не из догадок.
- **Карточка движка в настройках.** Статус, версии и пути к файлам — read-only, всё на месте.
- **DeskDive в комплекте.** В установщик входит DeskDive — управление рабочим столом: снимок экрана, клик, ввод текста и ожидание. При первом запуске он сам появляется в Настройки → Инструменты как сервер инструментов `deskdive`; включить или выключить его можно кнопкой.
- **Свой стиль.** Янтарная палитра Basalt поверх изумрудной Strata, логотип BasedStrata, тёмная тема камня.

## Модели в этом профиле

| Модель | Пакет | Контекст |
|---|---|---|
| Qwen4-35B-A3B | `Qwen4-35B-A3B-NVFP4.basalt` | до 1 048 576, `spec` 32 |
| Qwen4-35B-A3B-Pi-Agent-v5-Uncensored | `Qwen4-35B-A3B-Pi-Agent-v5-Uncensored-NVFP4.basalt` | до 1 048 576, `spec` 32 |

Веса в репозиторий не входят: приложение ищет `.basalt`-пакеты в своей папке моделей и, если файла нет,
говорит, куда его положить.

## Ветки

- `basedstrata-0228` — текущая и самая свежая: Strata 0.2.35 + Basalt 0.11.0, правки поверх тега `v0.2.35`.
  Ветка по умолчанию на GitHub — она же: сюда прилетают все обновления сборки.
- `main` — зеркало апстрима Strata, для будущих rebase.

Расхождения с апстримом — только интеграция движка, бренд BasedStrata и правки Монитора.

## Сборка

```bash
cd app/host
npm install
npm run build          # dist для хоста
npm run typecheck      # tsc --noEmit
node --test --test-timeout=180000 tests/basalt-monitor.test.mjs tests/basalt-models.test.mjs tests/chat-image-fit.test.mjs
```

Установщик собирается из пяти стейджей — `control`, `harness`, `basalt`, `deskdive` и UI (ни один из них в репозитории
не лежит): `stage-control.py`, `stage-basalt.py`, `stage-harness.mjs`, `stage-deskdive.py`, затем `npm ci && npm run build`
в `app/desktop`. Подробности — в скриптах и в истории коммитов.

## Ссылки и авторство

- Код Strata — [Niko1221/Strata](https://github.com/Niko1221/Strata), MIT (файл `LICENSE`).
- Движок Basalt — [jesdga95/basalt](https://github.com/jesdga95/basalt), сайт [basalt.jgulfo.com](https://basalt.jgulfo.com).
- Этот репозиторий — личная сборка и не связан с авторами Strata и Basalt; их названия и торговые марки
  принадлежат им.