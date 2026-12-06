const messages = {
  'Select a server folder first': ['Önce bir sunucu klasörü seçin.', 'Сначала выберите папку сервера.'],
  'Choose an absolute folder path': ['Klasörün tam yolunu girin.', 'Укажите абсолютный путь к папке.'],
  'Not a directory': ['Bu yol bir klasöre ait değil.', 'Путь не указывает на папку.'],
  'Folder chooser is available on Windows; enter the path on other systems': ['Windows dışında klasörün tam yolunu girin.', 'Вне Windows введите абсолютный путь к папке.'],
  'Server is not running': ['Sunucu çalışmıyor.', 'Сервер остановлен.'],
  'Server is already running': ['Sunucu zaten çalışıyor.', 'Сервер уже запущен.'],
  'Stop the managed server before switching folders': ['Klasör değiştirmeden önce yönetilen sunucuyu durdurun.', 'Перед сменой папки остановите управляемый сервер.'],
  'Stop the managed server before editing properties': ['Ayarları düzenlemeden önce yönetilen sunucuyu durdurun.', 'Перед изменением настроек остановите управляемый сервер.'],
  'Stop the managed server before applying the recommendation': ['Öneriyi uygulamadan önce yönetilen sunucuyu durdurun.', 'Перед применением рекомендации остановите управляемый сервер.'],
  'Stop the managed server before undoing a change': ['Geri almadan önce yönetilen sunucuyu durdurun.', 'Перед откатом остановите управляемый сервер.'],
  'Stop the managed server before repairing properties': ['Onarımdan önce yönetilen sunucuyu durdurun.', 'Перед исправлением остановите управляемый сервер.'],
  'Stop the managed server before copying': ['Kopyalamadan önce yönetilen sunucuyu durdurun.', 'Перед копированием остановите управляемый сервер.'],
  'Start the managed server before measuring ticks': ['Ölçümden önce yönetilen sunucuyu başlatın.', 'Перед замером запустите управляемый сервер.'],
  'A spark measurement is already in progress': ['Bir spark ölçümü zaten sürüyor.', 'Замер spark уже выполняется.'],
  'Invalid JAR filename': ['JAR dosya adı geçersiz.', 'Недопустимое имя файла JAR.'],
  'JAR must be a regular file': ['Normal bir JAR dosyası seçin.', 'Выберите обычный файл JAR.'],
  'Java executable not found': ['Java çalıştırılabilir dosyası bulunamadı.', 'Исполняемый файл Java не найден.'],
  'Server did not stop within 60 seconds; restart cancelled': ['Sunucu 60 saniye içinde durmadı. Yeniden başlatma iptal edildi.', 'Сервер не остановился за 60 секунд. Перезапуск отменён.'],
  'Invalid command': ['Konsol komutu geçersiz.', 'Недопустимая команда консоли.'],
  'Another server operation is in progress': ['Başka bir sunucu işlemi sürüyor.', 'Уже выполняется другая операция.'],
  'Enter an absolute log or crash report path': ['Günlük veya çökme raporunun tam yolunu girin.', 'Введите абсолютный путь к журналу или отчёту о сбое.'],
  'Enter an absolute backup source': ['Yedek klasörünün tam yolunu girin.', 'Введите абсолютный путь к резервной копии.'],
  'Enter an absolute new destination path': ['Yeni hedefin tam yolunu girin.', 'Введите абсолютный путь к новому назначению.'],
  'Backup destination must be outside the source': ['Yedek hedefi kaynak klasörün dışında olmalı.', 'Папка копии должна находиться вне исходной папки.'],
  'Invalid backup schedule': ['Yedekleme zamanlaması geçersiz.', 'Недопустимое расписание копирования.'],
  'Backup folder has moved': ['Yedek klasörünün konumu değişti.', 'Папка резервных копий перемещена.'],
  'Confirm that only Toolkit starts this server': ['Bu sunucuyu yalnızca VoxelHelm’in başlattığını onaylayın.', 'Подтвердите, что сервер запускается только через VoxelHelm.'],
  'Confirm that only VoxelHelm starts this server': ['Bu sunucuyu yalnızca VoxelHelm’in başlattığını onaylayın.', 'Подтвердите, что сервер запускается только через VoxelHelm.'],
  'Interval must be a whole number from 1 to 43200 minutes': ['Aralık, 1 ile 43200 arasında bir tam dakika olmalı.', 'Интервал должен быть целым числом от 1 до 43200 минут.'],
  'Choose an absolute backup folder': ['Yedek klasörünün tam yolunu girin.', 'Укажите абсолютный путь к папке копий.'],
  'Choose an existing backup folder outside the server directory': ['Sunucu klasörü dışında bulunan mevcut bir yedek klasörü seçin.', 'Выберите существующую папку копий вне папки сервера.'],
  'Invalid property key or value': ['Ayar adı veya değeri geçersiz.', 'Недопустимое имя или значение параметра.'],
  'Expected a regular file, not a symlink': ['Sembolik bağlantı yerine normal bir dosya seçin.', 'Выберите обычный файл вместо символической ссылки.'],
  'Expected valid UTF-8 in the property file': ['Ayar dosyası geçerli UTF-8 olmalı.', 'Файл настроек должен содержать корректный UTF-8.'],
  'Property must exist exactly once in a simple key=value form': ['Ayar basit anahtar=değer biçiminde yalnızca bir kez bulunmalı.', 'Параметр должен встречаться ровно один раз в простой форме ключ=значение.'],
  'Property file changed during edit; edit cancelled': ['Ayar dosyası işlem sırasında değişti. Düzenleme iptal edildi.', 'Файл настроек изменился во время операции. Правка отменена.'],
  'Property file changed while backup was created; edit cancelled': ['Ayar dosyası yedeklenirken değişti. Düzenleme iptal edildi.', 'Файл настроек изменился во время копирования. Правка отменена.'],
  'Properties have changed since this edit; rollback cancelled': ['Ayar dosyası bu düzenlemeden sonra değişti. Geri alma iptal edildi.', 'Настройки изменились после правки. Откат отменён.'],
  'Property backup verification failed; rollback cancelled': ['Ayar yedeği doğrulanamadı. Geri alma iptal edildi.', 'Проверка резервной копии настроек не пройдена. Откат отменён.'],
  'Invalid change ID': ['Değişiklik kimliği geçersiz.', 'Недопустимый идентификатор изменения.'],
  'Invalid change record': ['Değişiklik kaydı geçersiz.', 'Недопустимая запись об изменении.'],
  'Confirm the rollback first': ['Önce geri almayı onaylayın.', 'Сначала подтвердите откат.'],
  'Preview and confirm the recommendation': ['Öneriyi önizleyin ve onaylayın.', 'Просмотрите и подтвердите рекомендацию.'],
  'Preview and confirm the repair': ['Onarımı önizleyin ve onaylayın.', 'Просмотрите и подтвердите исправление.'],
  'The preview is stale; inspect the current recommendation': ['Önizleme güncelliğini yitirdi. Güncel öneriyi inceleyin.', 'Предпросмотр устарел. Получите актуальную рекомендацию.'],
  'The repair no longer applies; inspect the current configuration': ['Bu onarım artık uygulanamıyor. Güncel ayarları inceleyin.', 'Это исправление больше неприменимо. Проверьте текущие настройки.'],
  'Install OpenSSH Client to use remote management': ['Uzak yönetim için OpenSSH istemcisini kurun.', 'Установите клиент OpenSSH для удалённого управления.'],
  'The OpenSSH operation exceeded its time or output limit': ['OpenSSH işlemi süre veya çıktı sınırını aştı.', 'Операция OpenSSH превысила лимит времени или вывода.'],
  'OpenSSH operation failed': ['OpenSSH işlemi başarısız oldu.', 'Операция OpenSSH завершилась ошибкой.'],
  'Enter an absolute SSH file path': ['SSH dosyasının tam yolunu girin.', 'Введите абсолютный путь к файлу SSH.'],
  'SSH settings require a regular file': ['SSH ayarları için normal bir dosya seçin.', 'Для настроек SSH выберите обычный файл.'],
  'Enter an SSH hostname or IP address': ['SSH ana makine adını veya IP adresini girin.', 'Введите имя узла или IP-адрес SSH.'],
  'Enter a valid SSH username': ['Geçerli bir SSH kullanıcı adı girin.', 'Введите допустимое имя пользователя SSH.'],
  'Enter an SSH port from 1 to 65535': ['1 ile 65535 arasında bir SSH bağlantı noktası girin.', 'Введите порт SSH от 1 до 65535.'],
  'Enter an absolute SFTP path using letters, numbers, spaces, dots, underscores or hyphens': ['SFTP tam yolunda harf, sayı, boşluk, nokta, alt çizgi veya kısa çizgi kullanın.', 'Укажите абсолютный путь SFTP, используя буквы, цифры, пробелы, точки, подчёркивания и дефисы.'],
  'Enter a systemd .service unit name': ['systemd .service birim adını girin.', 'Введите имя модуля systemd с расширением .service.'],
  'Unsupported service operation': ['Bu hizmet işlemi desteklenmiyor.', 'Эта операция со службой не поддерживается.'],
  'Confirm the operation on the remote host': ['Uzak sunucudaki işlemi onaylayın.', 'Подтвердите операцию на удалённом узле.'],
  'Confirm the file transfer': ['Dosya aktarımını onaylayın.', 'Подтвердите передачу файла.'],
  'Enter an absolute local file path': ['Yerel dosyanın tam yolunu girin.', 'Введите абсолютный путь к локальному файлу.'],
  'The local destination already exists': ['Yerel hedef zaten var.', 'Локальный файл назначения уже существует.'],
  'Expected a regular downloaded file': ['İndirilen öğe normal bir dosya olmalı.', 'Загруженный объект должен быть обычным файлом.'],
  'Choose a regular local file': ['Normal bir yerel dosya seçin.', 'Выберите обычный локальный файл.'],
  'The local filename contains unsupported characters': ['Yerel dosya adı desteklenmeyen karakterler içeriyor.', 'В имени локального файла есть неподдерживаемые символы.'],
  'Enable the optional AI assistant before requesting advice': ['Öneri istemeden önce yapay zekâ asistanını etkinleştirin.', 'Перед запросом совета включите ИИ-помощника.'],
  'Enter the name of an installed local Ollama model': ['Kurulu bir yerel Ollama modelinin adını girin.', 'Введите имя установленной локальной модели Ollama.'],
  'Enter a description or log excerpt of up to 4000 characters': ['4000 karaktere kadar bir açıklama veya günlük kesiti girin.', 'Введите описание или фрагмент журнала длиной до 4000 символов.'],
  'Could not reach Ollama on 127.0.0.1:11434': ['127.0.0.1:11434 adresindeki Ollama’ya ulaşılamadı.', 'Ollama по адресу 127.0.0.1:11434 недоступна.'],
  'The selected model is not installed in Ollama': ['Seçilen model Ollama’da kurulu değil.', 'Выбранная модель не установлена в Ollama.'],
  'Ollama did not verify an installed local model': ['Ollama kurulu bir yerel modeli doğrulamadı.', 'Ollama не подтвердила наличие локальной модели.'],
  'Ollama returned an empty response': ['Ollama boş yanıt verdi.', 'Ollama вернула пустой ответ.'],
  'Ollama response exceeded the size limit': ['Ollama yanıtı boyut sınırını aştı.', 'Ответ Ollama превысил допустимый размер.'],
  'Ollama returned no advice': ['Ollama bir öneri döndürmedi.', 'Ollama не вернула совет.'],
  'An AI request is already in progress': ['Bir yapay zekâ isteği zaten sürüyor.', 'Запрос к ИИ уже выполняется.'],
  'Invalid project, loader or Minecraft version': ['Proje, yükleyici veya Minecraft sürümü geçersiz.', 'Недопустимый проект, загрузчик или версия Minecraft.'],
  'Invalid Modrinth response': ['Modrinth yanıtı geçersiz.', 'Недопустимый ответ Modrinth.'],
  'Invalid SHA-512': ['SHA-512 özeti geçersiz.', 'Недопустимая контрольная сумма SHA-512.'],
  'No supported metadata': ['Desteklenen üst veri bulunamadı.', 'Поддерживаемые метаданные не найдены.'],
  'Archive entry exceeds size limit': ['Arşiv girdisi boyut sınırını aştı.', 'Элемент архива превысил допустимый размер.'],
  'Expected regular JAR file': ['Normal bir JAR dosyası gerekir.', 'Требуется обычный файл JAR.'],
  'Invalid Fabric metadata': ['Fabric üst verisi geçersiz.', 'Недопустимые метаданные Fabric.'],
  'Invalid Quilt metadata': ['Quilt üst verisi geçersiz.', 'Недопустимые метаданные Quilt.'],
  'Invalid Forge metadata': ['Forge üst verisi geçersiz.', 'Недопустимые метаданные Forge.'],
  'Invalid plugin metadata': ['Eklenti üst verisi geçersiz.', 'Недопустимые метаданные плагина.'],
  'Unknown action': ['Bilinmeyen işlem.', 'Неизвестная операция.'],
  'Request too large': ['İstek boyut sınırını aştı.', 'Запрос превысил допустимый размер.'],
  'Unknown remote action': ['Bilinmeyen uzak sunucu işlemi.', 'Неизвестная операция с удалённым сервером.'],
  'JAR must be a filename in the server directory': ['Sunucu klasöründeki JAR dosyasının adını girin.', 'Укажите имя файла JAR в папке сервера.'],
  'Log exceeds 25 MiB; select a smaller excerpt.': ['Günlük 25 MiB sınırını aşıyor. Daha küçük bir kesit seçin.', 'Размер журнала превышает 25 МиБ. Выберите меньший фрагмент.'],
  'Backup verification failed: contents differ': ['Yedek doğrulanamadı. İçerikler farklı.', 'Проверка копии не пройдена. Содержимое различается.'],
  'JAR exceeds 64 MiB': ['JAR, 64 MiB sınırını aşıyor.', 'Размер JAR превышает 64 МиБ.'],
  'Too many archive entries': ['Arşivde çok fazla girdi var.', 'В архиве слишком много элементов.'],
  'Duplicate archive entry': ['Arşivde yinelenen giriş var.', 'В архиве есть повторяющийся элемент.'],
  'Archive analysis budget exceeded': ['Arşiv inceleme sınırını aştı.', 'Превышен лимит анализа архива.'],
  'Expanded entry exceeds size limit': ['Açılan arşiv girdisi boyut sınırını aştı.', 'Распакованный элемент архива слишком велик.'],
  'Nested JAR depth limit exceeded': ['İç içe JAR derinlik sınırı aşıldı.', 'Превышен предел вложенности JAR.'],
  'Invalid Jar-in-Jar metadata': ['İç içe JAR üst verisi geçersiz.', 'Недопустимые метаданные вложенного JAR.'],
  'Invalid Jar-in-Jar path': ['İç içe JAR yolu geçersiz.', 'Недопустимый путь к вложенному JAR.'],
  'Expected a regular log file': ['Normal bir günlük dosyası gerekir.', 'Требуется обычный файл журнала.'],
  'Expected a regular log or report file': ['Normal bir günlük veya rapor dosyası gerekir.', 'Требуется обычный файл журнала или отчёта.'],
  'Log file exceeds diagnostic read limit (64 MiB)': ['Günlük dosyası tanılama okuma sınırını (64 MiB) aşıyor.', 'Размер файла журнала превышает предел анализа (64 МиБ).'],
  'Property file exceeds 2 MiB': ['Ayar dosyası 2 MiB sınırını aşıyor.', 'Файл настроек превышает 2 МиБ.'],
  'Invalid boolean property value': ['Açık/kapalı ayar için true veya false girin.', 'Для логического параметра укажите true или false.'],
  'Invalid choice property value': ['Geçerli seçeneklerden birini seçin.', 'Выберите одно из допустимых значений.'],
  'Invalid integer property value': ['Geçerli bir tam sayı girin.', 'Введите допустимое целое число.'],
  'Integer property value is outside supported range': ['Girilen sayı desteklenen aralığın dışında.', 'Числовое значение вне поддерживаемого диапазона.'],
  'Modrinth response exceeded size limit': ['Modrinth yanıtı boyut sınırını aştı.', 'Ответ Modrinth превысил допустимый размер.'],
  'Insufficient disk space for backup': [
    'Yedekleme için disk alanı yetersiz.',
    'Недостаточно места на диске для резервной копии.',
  ],
  'Backup manifest is corrupt': [
    'Yedekleme bildirimi (manifest) bozuk.',
    'Манифест резервной копии повреждён.',
  ],
  'Backup is incomplete': [
    'Yedekleme tamamlanmamış.',
    'Резервная копия не завершена.',
  ],
  'Unverified legacy backup requires explicit confirmation': [
    'Doğrulanmamış eski yedek için açık onay gerekiyor.',
    'Для неподтверждённой устаревшей резервной копии требуется явное подтверждение.',
  ],
  'Configured JAVA_HOME does not contain a valid java executable': [
    'Yapılandırılan JAVA_HOME geçerli bir java çalıştırılabilir dosyası içermiyor.',
    'Указанный JAVA_HOME не содержит допустимый исполняемый файл java.',
  ],
  'The configured server port is already in use': [
    'Yapılandırılan sunucu bağlantı noktası zaten kullanılıyor.',
    'Настроенный порт сервера уже используется.',
  ],
  'Server folder is already in use by another VoxelHelm session': [
    'Sunucu klasörü başka bir VoxelHelm oturumu tarafından kullanılıyor.',
    'Папка сервера уже используется другой сессией VoxelHelm.',
  ],
  'Server folder is already locked by another VoxelHelm process': [
    'Sunucu klasörü başka bir VoxelHelm süreci tarafından kilitlenmiş.',
    'Папка сервера уже заблокирована другим процессом VoxelHelm.',
  ],
  'World session.lock is actively locked; stop the other server before starting': [
    'Dünya session.lock dosyası etkin olarak kilitli; başlatmadan önce diğer sunucuyu durdurun.',
    'Файл session.lock мира заблокирован; остановите другой сервер перед запуском.',
  ],
  'Server EULA has not been accepted': [
    'Sunucu EULA sözleşmesi kabul edilmemiş.',
    'Лицензионное соглашение EULA сервера не принято.',
  ],
  'Accept eula.txt manually to start this server': [
    'Bu sunucuyu başlatmak için eula.txt dosyasını elle onaylayın.',
    'Чтобы запустить сервер, примите eula.txt вручную.',
  ],
  'Server is already starting, running, or stopping': [
    'Sunucu zaten başlatılıyor, çalışıyor veya durduruluyor.',
    'Сервер уже запускается, работает или останавливается.',
  ],
  'Server did not stop within 60 seconds; stop timed out': [
    'Sunucu 60 saniye içinde durmadı; durdurma zaman aşımına uğradı.',
    'Сервер не остановился за 60 секунд; время остановки истекло.',
  ],
  'Managed server did not exit; stop it before closing VoxelHelm': [
    'Yönetilen sunucu kapanmadı; VoxelHelm’i kapatmadan önce sunucuyu durdurun.',
    'Управляемый сервер не завершил работу; остановите его перед закрытием VoxelHelm.',
  ],
  'Legacy backup has no integrity manifest; files could not be verified before restore.': [
    'Eski yedekte bütünlük bildirimi yok; dosyalar geri yüklemeden önce doğrulanamadı.',
    'У старой резервной копии нет манифеста целостности; файлы не удалось проверить перед восстановлением.',
  ],
  'Server session.lock detected or live backup requested; live backups are not guaranteed consistent without stopping the server.': [
    'Sunucu session.lock algılandı veya canlı yedek istendi; sunucu durdurulmadan alınan yedeklerin tutarlılığı garanti edilmez.',
    'Обнаружен session.lock или запрошено копирование на лету; целостность копии работающего сервера не гарантируется.',
  ],
  'Wait for the current operation to finish and stop the managed server before closing VoxelHelm.': [
    'VoxelHelm’i kapatmadan önce işlemin bitmesini bekleyin ve yönetilen sunucuyu durdurun.',
    'Перед закрытием VoxelHelm дождитесь завершения операции и остановите управляемый сервер.',
  ],
  'Wait for the current operation to finish and stop the managed server before closing MineServer Toolkit.': [
    'VoxelHelm’i kapatmadan önce işlemin bitmesini bekleyin ve yönetilen sunucuyu durdurun.',
    'Перед закрытием VoxelHelm дождитесь завершения операции и остановите управляемый сервер.',
  ],
};

const systemErrors = {
  ENOENT: ['Dosya veya klasör bulunamadı.', 'Файл или папка не найдены.'],
  EACCES: ['Erişim reddedildi.', 'Доступ запрещён.'],
  EPERM: ['İşlem için izin yok.', 'Недостаточно прав для операции.'],
  EEXIST: ['Hedef zaten var.', 'Файл или папка назначения уже существует.'],
  ENOSPC: ['Diskte yeterli alan yok.', 'На диске недостаточно места.'],
  EBUSY: ['Dosya başka bir işlem tarafından kullanılıyor.', 'Файл занят другим процессом.'],
};

const prefixes = {
  'Symlinks are not supported: ': ['Sembolik bağlantılar desteklenmez · ', 'Символические ссылки не поддерживаются · '],
  'Special files are not supported: ': ['Özel dosyalar desteklenmez · ', 'Специальные файлы не поддерживаются · '],
  'Backup incomplete at ': ['Tamamlanmamış yedek · ', 'Незавершённая копия · '],
  'Restore incomplete at ': ['Tamamlanmamış geri yükleme · ', 'Незавершённое восстановление · '],
  'Backup verification failed: ': ['Yedek doğrulaması başarısız · ', 'Ошибка проверки резервной копии · '],
  'Destination already exists: ': ['Hedef zaten var · ', 'Назначение уже существует · '],
  'Declared nested JAR missing: ': ['Bildirilen iç JAR bulunamadı · ', 'Заявленный вложенный JAR не найден · '],
  'Server exited: ': ['Sunucu kapandı · ', 'Сервер завершил работу · '],
  'Console input error: ': ['Konsol girdi hatası · ', 'Ошибка ввода консоли · '],
  'Launch error: ': ['Başlatma hatası · ', 'Ошибка запуска · '],
};

messages['Unexpected server exit.'] = ['Sunucu beklenmedik şekilde kapandı.', 'Сервер неожиданно завершил работу.'];

const index = lang => lang === 'tr' ? 0 : lang === 'ru' ? 1 : -1;
export function technical(message, lang, code) {
  const i = index(lang);
  if (i < 0) return message;
  const text = String(message ?? '');
  const direct = Object.hasOwn(messages, text) ? messages[text]?.[i] : undefined;
  if (direct) return direct;
  const system = code && Object.hasOwn(systemErrors, code) ? systemErrors[code]?.[i] : undefined;
  if (system) return system + ' ' + text.replace(/^[A-Z]+:.*?(?=, |$),?\s*/, '');
  for (const [prefix, translations] of Object.entries(prefixes)) {
    if (text.startsWith(prefix)) return translations[i] + text.slice(prefix.length);
  }
  return message;
}

const diagnoses = {
  'java-version': [
    ['Java çalışma ortamı bu sınıfı yükleyemiyor.', 'Sunucu veya modun gerektirdiği Java sürümünü kontrol edip o sürümü kullanın.'],
    ['Среда Java не может загрузить класс.', 'Проверьте требования сервера или мода и используйте нужную версию Java.'],
  ],
  memory: [
    ['Java bellek havuzlarından birini tüketti.', 'Bellek ayarını değiştirmeden önce heap kullanımını, boş RAM’i ve tam hata izini inceleyin.'],
    ['В одном из пулов памяти Java закончилось место.', 'Перед настройкой памяти проверьте использование кучи, свободную RAM и полную трассировку.'],
  ],
  'missing-dependency': [
    ['Yükleyici bir bağımlılık sorunu bildirdi.', 'Yükleyici ayrıntılarını inceleyin ve Minecraft ile yükleyici sürümlerine uyan bağımlılıkları kurun.'],
    ['Загрузчик сообщил о проблеме с зависимостью.', 'Изучите сообщение загрузчика и установите зависимости для нужных версий Minecraft и загрузчика.'],
  ],
  mixin: [
    ['Bir mod yüklenirken mixin hatası oluştu.', 'Tam raporda adı geçen ilk modu ve hatayı bulun, ardından uyumluluğunu kontrol edin.'],
    ['Ошибка mixin при загрузке мода.', 'Найдите первый упомянутый мод и причину в полном отчёте, затем проверьте совместимость.'],
  ],
  duplicate: [
    ['Yükleyici birden fazla aynı mod kimliği buldu.', 'Dosyaları ve sürümlerini karşılaştırın. Yinelenen dosyaları taşımadan önce yedek alın.'],
    ['Загрузчик обнаружил повторяющиеся ID модов.', 'Сравните файлы и версии. Создайте резервную копию перед переносом дубликатов.'],
  ],
  port: [
    ['Ayarlanan bağlantı noktası kullanılamıyor.', 'Bağlantı noktasını başka bir sunucunun kullanıp kullanmadığını kontrol edin.'],
    ['Настроенный порт недоступен.', 'Проверьте, занят ли порт другим сервером.'],
  ],
  disk: [
    ['İşletim sistemi disk alanının yetersiz olduğunu bildirdi.', 'Yer açın ve sunucuyu başlatmadan önce dünya dosyalarıyla yedeği doğrulayın.'],
    ['Операционная система сообщила о нехватке места.', 'Освободите место и проверьте файлы мира и резервную копию перед запуском.'],
  ],
  watchdog: [
    ['Watchdog bir tick’in takıldığını bildirdi.', 'İş parçacığı dökümünü inceleyin ve adı geçen eklenti, mod veya dünya işlemini profilleyin.'],
    ['Watchdog обнаружил зависший тик.', 'Изучите дамп потоков и профилируйте указанный плагин, мод или операцию с миром.'],
  ],
  plugin: [
    ['Bir eklenti yüklenemedi.', 'İlgili hatayı ve eklentinin gereksinimlerini inceleyin.'],
    ['Не удалось загрузить плагин.', 'Изучите исключение и требования плагина.'],
  ],
  lag: [
    ['Sunucu tick’leri zamanında tamamlayamadığını bildirdi.', 'Tick sürelerini ölçün ve dünya üretimini, varlıkları, modları ve eklentileri inceleyin.'],
    ['Сервер сообщил, что не успевает обрабатывать тики.', 'Измерьте длительность тиков и проверьте генерацию мира, сущности, моды и плагины.'],
  ],
  eula: [
    ['Minecraft EULA sözleşmesi kabul edilmemiş.', 'Mojang EULA metnini inceleyin ve kabul ediyorsanız eula.txt dosyasını elle güncelleyin.'],
    ['Лицензионное соглашение Minecraft EULA не принято.', 'Ознакомьтесь с EULA Mojang и при согласии вручную примите условия в eula.txt.'],
  ],
};

export function diagnosis(item, lang) {
  const i = index(lang);
  if (i >= 0 && item && Object.hasOwn(diagnoses, item.code)) {
    return diagnoses[item.code][i];
  }
  return [item.cause, item.solution];
}

const findings = {
  'potential-missing': ['Gereken bağımlılık için uygun sağlayıcı görülmedi.', 'Подходящий поставщик обязательной зависимости не найден.'],
  'potential-missing-plugin': ['Gereken eklenti kurulu dosyalarda görünmüyor.', 'Обязательный плагин не найден среди установленных файлов.'],
  'recommended-missing': ['Önerilen bağımlılık için uygun sağlayıcı görülmedi.', 'Поставщик рекомендуемой зависимости не найден.'],
  'version-mismatch': ['Görülen sağlayıcıların hiçbiri sürüm aralığını karşılamıyor.', 'Ни один найденный поставщик не удовлетворяет диапазону версий.'],
  'recommended-version-mismatch': ['Önerilen bağımlılığın sürümü aralığı karşılamıyor.', 'Версия рекомендуемой зависимости не входит в указанный диапазон.'],
  'dependency-unknown': ['En az bir sürüm veya sürüm aralığı karşılaştırılamadı.', 'Как минимум одну версию или диапазон не удалось сравнить.'],
  'potential-breaks': ['Mod, görülen bir sağlayıcıyla yüklemeyi engelleyebilecek bir çatışma bildiriyor.', 'Мод объявляет конфликт, который может помешать загрузке с найденным поставщиком.'],
  'potential-conflicts': ['Mod, görülen bir sağlayıcıyla olası bir uyumsuzluk bildiriyor.', 'Мод объявляет возможный конфликт с найденным поставщиком.'],
  'duplicate': ['Birden fazla dosya aynı mod kimliğini bildiriyor.', 'Несколько файлов объявляют один идентификатор мода.'],
  'client-only': ['Mod veya içinde bulunduğu mod yalnızca istemci için.', 'Мод или содержащий его мод предназначен только для клиента.'],
  'dependency-overrides': ['Fabric bağımlılık geçersiz kılmaları rapordaki gereksinimleri değiştirebilir.', 'Переопределения зависимостей Fabric могут изменить требования из отчёта.'],
  'metadata-partial': ['Üst veri okundu. Yükleyici kurallarının bir bölümü değerlendirilebilir.', 'Метаданные прочитаны. Поддерживается часть правил загрузчика.'],
  'environment-unknown': ['Ortam sürümü veya gereksinimi güvenilir biçimde doğrulanamadı.', 'Не удалось достоверно проверить версию среды или требование.'],
  'environment-version-mismatch': ['Gözlenen ortam sürümü gereksinimi karşılamıyor. Günlük önceki çalıştırmaya ait olabilir.', 'Версия среды не удовлетворяет требованию. Журнал может относиться к предыдущему запуску.'],
};

export function findingText(item, lang) {
  const i = index(lang);
  if (i >= 0 && item && Object.hasOwn(findings, item.kind)) {
    return findings[item.kind][i];
  }
  return technical(item.reason, lang);
}
