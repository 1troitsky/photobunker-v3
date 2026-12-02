# Technical Specification Photobunker V3

**Статус:** Переделываем Photobunker V2 (photobunker-new): полностью меняем интерфейс; переписываем архитектуру; подключаем реальные платежи через web3; после готовности приложения возможно меняем название на SpyPhoto; 

**Фактический статус:** подготовливаем UI/UX; разбираемся со старым кодом; пишем план переезда на 3-ю версию.

**Фактические изменения:** Полностью Cloud-First + Local-First UX (Cache); Резервный S3 на будущее и собственный S3 у пользователей; Экстренное удаление подключено; Единый ключа для восстановления всего совместимый с Matrix; Восстановление файлов после аварийного удаления из последнего бэкапа реализовано как полноценный сценарий; Контроллеры без риска регрессий; Физические хранилища вызываются из конкретного места - единый Storage Manager; четкое разделение хранилища и Recovery Vault; списки пользовательских файлов без проблем масштабирования; без команд выполняющих очистку просроченных и осиротевших объектов; без синтаксических ошибок; готовая межаккаунтная выдача файлов; учёт тарифных квот и бэкапов; независимая система бэкапов и восстановления аккаунта после Panic (экстренное и внезапное удаление данных - как облачное так и локальное); единая стратегия пагинации.

## File architecture

Cloud-First + Local-First UX. Зашифрованные файлы хранятся в S3/Garage, на устройстве — зашифрованный кэш и очередь офлайн-загрузок. Интерфейс работает без ожидания сервера. В будущем — собственные S3. Пользователь сможет подключить своё хранилище вместо App Cloud. Резервный S3. Возможность автоматически копировать важные файлы во второе независимое хранилище. При отказе основного — восстановление из резервного.

Два важных принципа:
- Файл имеет постоянный ID, независимо от того, где он хранится.
- Система должна поддерживать несколько физических копий одного файла, их проверку и восстановление, а не просто переключение адреса S3.

!!!Нужно сделать аудит текущего кода и написать конкретно о текущих проблемах (физическое хранилища вызываются напрямую из разных мест, огромные контроллеры, риск долгих транзакций, проблемы масштабирования, потенциально критические проблемы и так далее) и удачных решениях!!!


## Архитектура хранения и безопасности

### 1. Хранение данных
- **Cloud-First + Local-First UX:** основное хранилище — S3-совместимое облако, локально — зашифрованный кэш и очередь офлайн-операций.
- Все операции с файлами выполняются через единый **Storage Manager**, независимо от физического хранилища.
- Архитектура предусматривает подключение пользовательского S3, резервного S3 с автоматической репликацией важных данных и IPFS в будущем.
- Один логический файл может иметь несколько физических копий. Поддерживаются контроль целостности, синхронизация, восстановление и политики TTL.

### 2. Key-Only Identity
- Анонимная регистрация без email, телефона и пароля.
- Один **Account Recovery Key** для входа на новом устройстве, восстановления аккаунта, ключей шифрования и резервных копий.
- Потеря Recovery Key и доступа ко всем доверенным устройствам означает безвозвратную потерю аккаунта.
- Поддержка доверенных устройств, их отзыва и перевыпуска Recovery Key.

### 3. Zero-Knowledge / End-to-End Encryption
- Все фотографии, файлы, миниатюры и чувствительные метаданные шифруются непосредственно на устройстве до локального сохранения и отправки в облако.
- Сервер хранит только ciphertext и минимально необходимые технические метаданные.
- Приватные ключи и ключи расшифрования недоступны серверу и разработчику.
- Для файлов используются независимые ключи шифрования (DEK), защищённые ключевой иерархией аккаунта.
- Предусмотреть безопасную передачу доступа между пользователями, отзыв разрешений и ротацию ключей.

### 4. Recovery Vault / Backup
- Независимое зашифрованное резервное хранилище, логически отделённое от рабочих данных.
- Восстановление последнего подтверждённого бэкапа по Account Recovery Key.
- Бэкап включает необходимые файлы, метаданные, структуру аккаунта и криптографические материалы для восстановления.
- Поддержка автоматического резервирования по тарифу и будущего размещения копий на независимых S3.

### 5. Panic Button / Emergency Wipe
- Обычный PIN для разблокировки приложения и отдельный аварийный PIN для уничтожения данных.
- Аварийный PIN доступен только после настройки обычного PIN. Экран ввода общий, без визуального раскрытия режима.
- При активации: немедленная блокировка, уничтожение локальных ключей и данных, отзыв сессий и устройств, удаление рабочих облачных данных.
- **Подтверждённый Recovery Vault сохраняется** и позволяет восстановить аккаунт из последнего бэкапа.
- Удаление реализуется как надёжный процесс с журналом операций, повторными попытками и подтверждением выполнения.

### 6. Remote Wipe
- Через Recovery Key пользователь может авторизоваться на другом устройстве и управлять безопасностью аккаунта.
- Поддерживается удалённый отзыв отдельных устройств, уничтожение их локального доступа, очистка рабочих облачных данных или запуск полного Panic-сценария.
- Команды выполняются через подписанные операции с контролем статуса и подтверждением результата.

### 7. Dead Man's Switch
- Настраиваемое автоматическое действие при длительном отсутствии подтверждённой активности пользователя.
- В зависимости от выбранной политики: блокировка аккаунта, отзыв устройств, удаление рабочих данных.
- Возможность сохранить Recovery Vault для последующего восстановления.

### 8. Secure Vault / Anti-Forensics
- Запрет автоматического сохранения фотографий и миниатюр в системную медиатеку.
- Только зашифрованные данные в локальных постоянных хранилищах приложения (IndexedDB/OPFS).
- Минимизация временных файлов, следов в браузерных и системных кэшах, логах и системном поиске.
- Очистка расшифрованных данных из памяти приложения после блокировки, выхода и аварийного удаления.
- Защита от утечек через превью, экспорт, историю, фоновые процессы и переключение аккаунтов.
- Максимальное использование доступных механизмов безопасности iOS, Android и браузеров.

**Архитектурный принцип PB3:** единая модульная система безопасности и хранения. Identity, Encryption, Storage, Recovery и Emergency Lifecycle разделены на независимые компоненты с чёткими контрактами. Новые провайдеры хранения и механизмы защиты подключаются без переписывания ядра приложения.

## PIN codes

В системе предусмотрено 2 вида пин-кода которые вводятся на одной и той-же странице: Пин-код для входа в приложение; Пин-код для экстренного удаления всех данных с телефона.
- Пин-код для входа 4-8 символов; 
- Пин-код удаления данных должен ровняться длине пин-кода входа в приложение.
- Пин-код удаления нельзя создать без пин-кода входа в приложение.
- Если пользователь отключает пин-код для входа - значит вместе с ним отключится пин удаления данных (пользователь обязательно видит предупреждение об этом)
- При изменении длины обычного PIN, пин-код удаления необходимо настроить заново
- Блокировка устройства на 30 мин, если исчерпаны 5 попыток ввода PIN.

### Экстренное удаление
1. Пользователь вводит экстренный PIN.
2. Приложение немедленно блокирует доступ и показывает нейтральный экран загрузки.
3. Запускается очистка локальных данных, рабочих облачных данных и отзыв сессии на устройстве. Бэкап остаётся в независимом Recovery Vault.
4. После завершения — показывается Error Authorization Page и что сессия закрыта и восстановление аккаунта (и последнего сохранённого бэкапа) — исключительно по Recovery Key.

Важное замечание - при экстренном удалении нельзя полностью уничтожать саму возможность восстановления аккаунта. Нужен отдельный защищённый Recovery Vault с минимальными данными идентификации и ключевыми конвертами. Иначе после удаления аккаунта Recovery Key станет бесполезен.


## UX/UI Architecture

Общий подход: нативность и мгновенный отклик без ожидания сети (local first); анимации при переходе; умное соблюдение истории перехода - если пользователь жмет  назад когда листает файлы в браузере, он не должен попасть на предыдущий файл (их может быть сотня), он должен попасть на предыдущий пункт меню; защата от двойных нажатий и отправки форм; ожидание загрузки интерфейса через loader; постраничная навигация; приятные блоки с предупреждениями; и так далее. Общее ощущения - скорость, надежность и плавность.


### Страницы и события

- Pincode shell **frontend - done**
- Error Authorization page **frontend - done**

- Public page (authorization is not required) **frontend - done**
    - Download application instruction

- Payment page **frontend - done**

- Welcome animation **planned**
    - Self Checking adudit
- Welcome Page **frontend - done**
    - Authorization page
- Welcome loader  **frontend - done**

- Assignments **frontend - done**
    - View/Search
        - Team Viewer/Editor
    - Assignments Editor
- Browser **frontend - done**
    - View/Search/Upload 
    - File Viewer 
        - Photo Editor 
        - Video Editor
        - Audio Editor
- Camera **frontend - done**
    - Photo/Video/Audio 
    - Presets 
- Notifications **frontend - done**
- Messanger **future page**
    - Search
    - Contacts
- Settings **frontend - done**
    - Search (by Settings) 
    - Profile 
        - Profile card
        - Profile settings
    - Contacts and Teams 
        - Teams View/Edit
        - Contacts View/Edit
        - Blacklist
    - App Appearance
        - Theme
        - Main Color
        - Dock
        - Text size
        - Launch page
        - Language
    - Notifications 
    - Security and Privacy 
        - App Pin 
        - Emergency Data Deletion PIN
        - Devices and Key
            - Reset Key 
            - Desable Device
        - Account auto-deletion 
            - if inactive (4-24 months)
    - Payments and Tariffs 
         - Tariffs
            - Compare Plans
        - Current plan
            - Extend
        - Checkout
            - Payments hystory
    - Data and Storage 
        - Storage usage
        - Backups
        - Caсhe
        - Auto-renew files
        - Transfer data
        - Remove data
    - Help, FAQ and About 
        - About
        - FAQ
        - Help
    - Terms and Policy 
        - Terms of Use
        - Privacy Policy
    - Device Info and Debugging (temproraly for developers) **future page**
        - SHA-256 test (через manifest-checksums)

#### Workflow
- Run application -> Welcome animation
- Welcome Page / Pincode shell 
    - Error Authorization page
- Welcome loader -> Application

### languages
- English
- Russian
- Ukrain
- Polski
- Turkiy
- Georgian
- German
- French
- Чешский
- Испанский
- Португальский


### Profile Card
- Avatar circle
- #UserID (not technical UUID, 8 numbers, can not be edited) + clipboard button
- @Username (slug a-z.0-9, min 3 letters, max 15) + clipboard button
- Online Status dot + name
- Send Message button (disabled for now)
- Audio Call button (disabled for now)
- About block
- Share Profile link
- Add to/Remove from contacts link
- Block contact link


### Common view
```
-----------------------------------------------------
| logo | title [status-bar]          :btn1:  :btn2: |
|---------------------------------------------------|
| :submenu#1:  :submenu#2:  :submenu#3:             |
|                                                   |
|                                                   |
|                                                   |
|                                                   |
|                                                   |
|                                                   |
|                                                   |
|                                                   |
|                   :Content:                       |
|                                                   |
|                                                   |
|                                                   |
|                                                   |
|                                                   |
|                                                   |
|                                                   |
|                                                   |
|                                                   |
|                                                   |
|                                                   |
|---------------------------------------------------|
| Assignments  Browser  Camera  Notific.  Settings  |
|---------------------------------------------------|
```

### Status bar

Маленькая область - статус/состояние страницы или загружаемого объекта (загрузка, обновление, подключение к сети и тд и тп), который выглядит как точка и маленькой надписью (чем то похож на индекатор сети в телефоне).

Статус может быть в трех состояний:

- Положительный (done, finished) значит он показывается зеленой точкой.

- Если произошла ошибка - то показываем красная точка c ссылкой (кнопкой) которая открыват тостер с подробной информацией об ошибке и почему она произошла и/или как ее исправить (если она произошла по вине пользователя что может быть крайне редко или почти никогда);

Е- сли статус является не завершенным процессом (загрузка, соединение и тп) - показывается желтый знак с инормацией или ссылкой на тостер.


### Dock
Док должен быть современным и удобным (для нажатия большим пальцем). Не должен прыгать и быть зафиксирован в низу экрана.
Количество элементов в доке от 3 до 6. Реккомендуемое значение 4-5.
Док можно настроить в настройках внешнего вида приложения (App Appearance).
Пункт Настройки (Settings) нельзя убрать из Dock, но можно переместить его.
Повторное нажатие на пунки меню из дока возвращает на пункт назад в данном разделе меню в котором он находится, что бы пользователь мог управлять приложением одной рукой и нетянутся к дополнительной кнопке "назад" сверху.

```
-------------------------------
|  A  |  B  |  C  |  N  |  S  |
-------------------------------
```
A - Assignments
B - Browser
C - Camera
N - Notifications
S - Settings
T - Team and Contacts
M - Messages


### Error Authorization page

Страница/Событие когда происходит ошибка глобавльная аутентификации, поломка ключа, потеря данных и так делее. Например при удалении аккаунта с другого девайса или при использовании PIN удаления данных. Возможные причины: удалённый аккаунт, недействительный ключ, аварийное удаление и неизвестная ошибка. Eдинственная ссылка на данной странице ведет на страницу welcome.


### Welcome page
```
--------------------------------
|                              |
|            LOGO              |
|         Project Name         |
|                              |
|  -------------------------   |
|  |   Create New Account  |   |
|  -------------------------   |
|  -------------------------   |
|  |    Recover Account    |   |
|  -------------------------   |
|                              |
|   Why photobunker (short)?   |
|    (auto + manual scroll)    |
|        -------------         |
|       |   :image:   |        |
|        -------------         |
|     < bla bla bla bla  >     |
|       bla bla bla bla        |
|            . . .             |
--------------------------------
```

#### Welcome loading-page
```
--------------------------------
|                              |
|            LOGO              |
|         Project Name         |
|                              |
|        [Loading icon]        |
|    Logging into the app...   |
|                              |
|   Why photobunker (short)?   |
|    (auto + manual scroll)    |
|        -------------         |
|       |   :image:   |        |
|        -------------         |
|       bla bla bla bla        |
|     < bla bla bla bla  >     |
|       bla bla bla bla        |
|                              |
|            . . .             |
--------------------------------
```

#### Why photobunker (full version for welcome loading-page)

- Снимайте — не оставляя фото в галерее
Фото не сохраняются в стандартную медиатеку. 
Работайте с материалами внутри защищённого пространства

- Сначала шифрование. Потом облако
Zero-Knowledge для нас не просто слова.
Это значит никто даже администраторы не знает о ваших данных

- От съёмки до результата. В одном месте
Соберайте людей в команду. Давайте им задания.
Получайте все материалы и сразу отправляйте материал

- Когда секунды имеют значение
Отдельный экстренный PIN для экстра защиты.
Просто введите 4 цифры и все данные удалятся

- Регистрация - всего пару кликов
Без телефона. Без почты. Без лишних вопросов.
Маленький Tor который всегда в вашем кормане

#### Why our app (short version for welcome page)

- Не оставляй фото в галерее
Фото не сохраняются в стандартную медиатеку

- Сначала шифрование. Потом облако
Никто даже администраторы не знают о ваших данных

- От съёмки до результата
Соберайте людей в команду и давайте им задания

- Когда секунды имеют значение
Экстренный PIN для удаления всех данных

- Регистрация - всего пару кликов
Без телефона. Без почты. Без лишних вопросов


### Assignments

```
--------------------------------
| pb | Assignments      [+][s] |
|                              |
|  -------------------------   |
|  | assignment #1       : |   |
|  | :info:                |   |
|  | --------------- :bar: |   |
|  -------------------------   |
|  -------------------------   |
|  | assignment #2       : |   |
|  | :info:                |   |
|  | --------------- :bar: |   |
|  -------------------------   |
|  -------------------------   |
|  | assignment #3       : |   |
|  | :info:                |   |
|  | --------------- :bar: |   |
|  -------------------------   |
|-------------------------------
|            dock              |
--------------------------------
s - search
+ - add assignment
: - options
```

- btn1: Add assignment
- btn2: Search
- btn3: Settings
- Submenu1: Active
- Submenu2: Archive
- Submenu3: All
- Content (Assignments list (click/touch assignment -> view assignment details))
    - Title
    - Status
    - Start date
    - Description
    - Progress bar / End Date
    - Take assignment (move to camera with the assignment options)
    - View files (if allowed -> file bowser)
    - Edit button
        - View assignment details
        - Edit assignment (if allowed)
        - Change status (if allowed)
        - Add dublicate assignment

#### Settings
- Show first: Active; All; Archive.
- Sort: Create date; Edit date; Add photo date.

#### Add/Edit/Dublicate
- Common
    - Title
    - Description
    - Start date (NowTime by default and minimal value)
        - Prohibit adding files before the Start date? (no by default)
    - Finish date (Tomorrow by minimal value, no finish date by default)
        - Prohibit adding files after the Finish date? (no by default)
    - Auto-remove files after: date (Finish date is minimum value); never (by default; files keeps by tariffs rules and are automatically renewed following the renewal of the tariff plan)
    - Auto-remove assignment after: date (Finish date is minimum value); never
        - remove files?
- Files
    - Choose preset
        - Jumo to camera setting
    - Files types
        - Photo 
            - Needed photos (count 1–9999 — optional; this is only for the progress bar and does not affect the task itself.)
            - Photo instructions
        - Video 
            - Needed video-files (count 1–999 — optional; this is only for the progress bar and does not affect the task itself.)
            - Video instructions
        - Audio 
            - Needed audio-files (count 1–999 — optional; this is only for the progress bar and does not affect the task itself.)
            - Audio instructions
- Participants
    - Choose Тeam
        - Jump to Team settings
    - Participants
        - Add Participant 
            - Contacts
            - Search (by UserID/UserSlug)
- Rules
    - AssignmentID as a PartOfName (Example NAME0001) (Yes by default)
    - Allow to upload files from other applications, devices and so on? (default yes)
    - Allow to view photos in public cards? (default yes)
        - Show Contributor/Team? (default no)
        - Show added date? (default no)
        - Show editting date? (default no)
        - Show gps coordinates? (default yes)
        - Show descpription? (default yes)
        - Show tags? (default no)
        - Show metadata? (default no)
    - Category is required (No by default)
        - Paticular category?
            - Categories list
    - Tag is required (No by default)
        - Paticular tags?
            - Tags list
    - Description is required (No by default)
        - Min leingh (10 simbols)
    - Chaneging file is allowed? (Yes by default)
        - Ceep original? (No by default)
    - Original file removing is allowed? (Yes by default) - not attempt on private gallery, participant can delete any photo from hisown gallery anyway.
    - Browsing is allowed? (by default)
        - Only thumbneils (80x80px) 
    - Sharing photos is allowed? (Yes by default)
        - Only between the participants (Yes by default)
        - Only for curators (No by default)
   

### Browser
```
---------------------------------
| pb | Browser     [+][v][F][S] |
|                               |
|  root->folder->subfolder      |
|                               |
|   -----------   -----------   |
|  | MyPhotos  | | Favorites |  |
|  | 23 photos | | 23 photos |  |
|   -----------   -----------   |
|   -----------   -----------   |
|  | Assignm.1 | | Photo 1   |  |
|  | 23 photos | | 24/10/26  |  |
|   -----------   -----------   |
|   -----------   -----------   |
|  | Photo 2   | | Photo 3   |  |
|  | 22/10/26  | | 14/09/26  |  |
|   -----------   -----------   |
|                               |
|--------------------------------
|             dock              |
---------------------------------
+ - Add folder
v - Select files
F - Find/Search
S - Settings
```

- btn1: Add folder (shown only if possible in the derictory)
- btn2: Select (shown only if possible in the derictory)
- btn3: Search
- btn4: Settings
- Submenu1: All
- Submenu2: My photos
- Submenu3: Assignments
- Submenu4: Archive 
- Tags
- Content (Photos)
    - Miniature / thumbnail (click/touch -> view photo)
    - Title
    - Dates (shot date / edit date)
    - End date (deleting time)
    - Tags 
    - Edit button
        - Add/edit tag
        - View photo
        - View photo-card
        - View original
        - Edit photo
        - Delete photo
        - Share photo (share photo-card link)
- Content (folders)
    - Miniatures / thumbnails (4 images if gallery view)
    - Title
    - Dates (start date / last-added-to-folder date)


#### View file
```
---------------------------------
| pb | View photo   [F][C][D][R]|
|-------------------------------|
|                               |
|                               |
|                               |
|                               |
|                               |
|           :photo:             |
|      *fix size of window*     |
|                               |
|                               |
|                               |
|                               |
|-------------------------------|
| Name  #id  Description  Dates |
|   [Info] [Pub Card] [Edit]    |
|          <- 1/1 ->            | 
|--------------------------------
|             dock              |
---------------------------------
```
F - To Favorites
C - Copy to clipboard
D - Download to device
R - Remove/Delete
Short Name + Id + Short Description + Shot/Edit date and Delete Date (How many days left), if user need more information he can click [info] button.

##### Details/Info
- ID
- Name
- Assignment
- Description
- Tags (categories)
- Coordinates
- Created at / Created by
- Edited at / Edited by (if edited)
- Deleting at (red color with link to change date if able)
- Resolution
- Filesize
- Preset
- Show original (if exist)
- Delete (if it has permissions)


#### Edit photo/audio/video
- Edit infomation
    - Edit delete date
        - Auto-renew (following the renewal of the tariff plan) (on by default)
    - Edit Assignment (If you change it, the image is moved to the assignment folder)
    - Name
    - Description
    - GPS (in one field, separated by comma)
    - Tags/Category
        - Tags list
        - Add tag
        - Select tags
        - Delete/Edit tag
    - Allow to view in public card?
        - Show added date?
        - Show edited date?
        - Show gps coordinates?
        - Show descpription?
        - Show tags?
        - Show metadata?
- Edit photo
    - Crop/Rotate
    - Brightness/contrast/saturation
    - Brush/Pensil/Eraser
    - Text
        - Size
        - Color
    - Figures
        - Color
        - Shape (arrows, circle, square, star)
        - Filling
- Edit video
    - Cut video
    - Stop cader
        - Save stop cader
- Edit audio
    - Cut audio
        - Save fragment
- Check (for Curators)
    - Status/Decision
    - Comment

#### Browser Settings
- Show first: All; My photos; Assignments; Archive.
- View: tree; list; gallery.
- Sort: Newest; Oldes; Edit date; Name; 
- Tags: add/edit tags.

### Camera
- Assignment
- Camera preset
    - Presets list
        - Dublicate preset
        - Delete/Edit preset

#### Camera settings and presets
- name (auto: prodfile number)
- description (not nessesary)
- resolution
    - Max
    - High
    - Medium
    - Low
    - Custom
- Ratio
    - 1:1
    - 4:3
    - 3:2
    - 16:9
    - Custom
- Metadata
    - Date
    - Time
    - Camera information
    - Geo
- auto-delete photos after
    - No delete
    - 1 hour
    - 3 hours
    - 12 hours
    - 24 hours
    - 5 days
    - 7 days
    - 14 days
    - 21 days
    - 30 days
    - custom


### Public card (shown in new browser window)

Публичная карточка - это когда пользователи из других устройств могут посмотреть файл или файлы без входа и установки приложения. Это нужно что бы поделится какой-то работай с кем-то у кого нет приложения (и/или он не является частью команды выполняющее задание) для каких либо целей - в половине случаев команда вообще выполняет задания, что бы потом продать доступ к публичной карточке. Поэтому это очень серьезная функция, которая являетяс дополнительной монитезацией для пользователя (расплачиваются с покупателями они самостоятельно - наше приложение в этом не учавствует) и для нас дополнительным источником рекламы нашего приложения. Публичная карточка не должна иметь дока и каких-то других обязательных элементов, которое нужны для приложения. Главная задача это показать файл и нужную инфнормацию об этом файле и дополнительно предложить установить приложение (в качестве рекламы). Ниже описано, как я примерно вижу эту публичную карточку.

infomation:
- Header
    - Logo
    - Project name
- Title / ID
- Image
- Description
- The Card Time Living / Image Deleting date (How many days left) 
- GPS Coordinates + Widget map!
- Share link + copy icon
- GPS Coordinates + Widget map!
- Additional information (only if accessible)
    - Shot date 
    - Edit date
    - Tags
    - Contributor/Team + link to profile card

!!!В публичную карточку не долно попадать оригинальное фото, особено если мета-данные запрещены, что бы никаких данных о фотографии случайно не попали в общий доступ!!!

#### mobile view*
```
---------------------------------
| logo           [download app] |
| Filename #id        [C][D][S] | 
|-------------------------------|
|                               |
|                               |
|                               |
|                               |
|                               |
|            :file:             |
|     *not fix window size*     |
|                               |
|                               |
|                               |
|                               |
|-------------------------------|
| info...                       |
---------------------------------
```
C - Copy link to clipboard
D - Download file
S - Share

#### desctop view
```
-----------------------------------------------
| logo                         [Download App] |
|                                             |
|       Filename #id          [C][D][S]       | 
|       -------------------------------       |
|       |                             |       | 
|       |                             |       |
|       |           :file:            |       | 
|       |                             |       |
|       |                             |       | 
|       |                             |       |
|       -------------------------------       |
|       info...                               |
|                                             |
-----------------------------------------------
```
C - Copy link to clipboard
D - Download file
S - Share


## SaaS Tariffs

Оплату принимаем через Depay или другиx Web3 операторов - разумеется с возможноостью экстренной замены

### Free
No Backups
3 assignments / month
Max 50 encrypted files or 1GB encrypted cloud data.
Max files-living 14 days
Encryption of all data
Emergency-data-removing without keeping data in cloud

### Go
4 Max Backup/week 
2 Auto-backup/week
30 assignments / month
Max 250 encrypted files or 30GB encrypted cloud data.
Max files time-living 30 days
Grace period 15 days
Encryption of all data 
Emergency-data-removing with keeping data in cloud (if Backup is exist)
15$ for 1 month | 6 month 10% discount | 1 year 15% discount

### Pro
7 Max backups/week
5 Auto-backups/week (по будням - расписание можно изменить)
100 assignments / month
2000 encrypted files or 200GB encrypted cloud data
Max files time-living 90 days
Grace period 30 days
Encryption of all data
Emergency-data-removing with keeping data in cloud
Remote control: Emergency-data-removing and Backups
30$ for 1 month | 6 month 15% discount | 1 year 20% discount

### Unlimited
Unlimited Backups 
Auto-backup every day 
Unlimited assignments
Unlimited encrypted files or 500gb encrypted cloud data
Unlimited files time-living (while plan is active)
Grace period 60 days
Encryption of all data
Emergency-data-removing with keeping data in cloud
Remote control: Emergency-data-removing and Backups
Priority Support
50$ for 1 month | 6 month 20% discount | 1 year 30% discount

### Unlimited+
The same as Unlimited
3 Auto-backups per day 
Max 1tb encrypted cloud data
Grace period 90 days
Your own Matrix server 
Your own S3 Server
100$ for 1 month | 6 month 20% discount | 1 year 30% discount
