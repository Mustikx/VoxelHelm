(() => {
  'use strict';

  const RELEASE_FALLBACK = {
    tag: 'v1.1.0',
    publishedAt: '2026-12-14',
    url: 'https://github.com/Mustikx/VoxelHelm/releases/tag/v1.1.0',
    assets: [
      {
        id: 'win-x64-setup',
        group: 'win-x64',
        name: 'VoxelHelm-v1.1.0-Setup-x64.exe',
        label: { en: 'Windows x64 Installer (NSIS)', tr: 'Windows x64 Kurulum (NSIS)', ru: 'Установщик Windows x64 (NSIS)' },
        size: '117.3 MB',
        sha256: '0d38a6e0ecbc851a2b94bf97c4fb7b82fe3b7c423d828b639b7a276519ef43c7',
        url: 'https://github.com/Mustikx/VoxelHelm/releases/download/v1.1.0/VoxelHelm-v1.1.0-Setup-x64.exe'
      },
      {
        id: 'win-x64-portable',
        group: 'win-x64',
        name: 'VoxelHelm-v1.1.0-Portable-x64.exe',
        label: { en: 'Windows x64 Portable EXE', tr: 'Windows x64 Taşınabilir EXE', ru: 'Портативный EXE Windows x64' },
        size: '360.1 MB',
        sha256: '81a39d4e2cd21c7f8e1535f6914b7b8c9128899d15894e76a3b42538078c7315',
        url: 'https://github.com/Mustikx/VoxelHelm/releases/download/v1.1.0/VoxelHelm-v1.1.0-Portable-x64.exe'
      },
      {
        id: 'win-arm64-setup',
        group: 'win-arm64',
        name: 'VoxelHelm-v1.1.0-Setup-arm64.exe',
        label: { en: 'Windows ARM64 Installer (NSIS)', tr: 'Windows ARM64 Kurulum (NSIS)', ru: 'Установщик Windows ARM64 (NSIS)' },
        size: '111.5 MB',
        sha256: '6a1516393ae349a55f556607b8313b0368347a93043a7984acb73ad78a2c7f47',
        url: 'https://github.com/Mustikx/VoxelHelm/releases/download/v1.1.0/VoxelHelm-v1.1.0-Setup-arm64.exe'
      },
      {
        id: 'win-arm64-portable',
        group: 'win-arm64',
        name: 'VoxelHelm-v1.1.0-Portable-arm64.exe',
        label: { en: 'Windows ARM64 Portable EXE', tr: 'Windows ARM64 Taşınabilir EXE', ru: 'Портативный EXE Windows ARM64' },
        size: '358.7 MB',
        sha256: 'e0f8727dc0193d5041a05573b37fbb70a4d8657b76178da96c2907ae68e11b93',
        url: 'https://github.com/Mustikx/VoxelHelm/releases/download/v1.1.0/VoxelHelm-v1.1.0-Portable-arm64.exe'
      },
      {
        id: 'linux-x64-targz',
        group: 'linux-x64',
        name: 'VoxelHelm-v1.1.0-Linux-x64.tar.gz',
        label: { en: 'Linux x64 Archive (.tar.gz)', tr: 'Linux x64 Arşivi (.tar.gz)', ru: 'Архив Linux x64 (.tar.gz)' },
        size: '121.2 MB',
        sha256: '8f75adaff41b72957c3cc90cb55ce533e375009869a57b7e114451d031dc71f8',
        url: 'https://github.com/Mustikx/VoxelHelm/releases/download/v1.1.0/VoxelHelm-v1.1.0-Linux-x64.tar.gz'
      },
      {
        id: 'linux-arm64-appimage',
        group: 'linux-arm64',
        name: 'VoxelHelm-v1.1.0-Linux-arm64.AppImage',
        label: { en: 'Linux ARM64 AppImage', tr: 'Linux ARM64 AppImage', ru: 'Linux ARM64 AppImage' },
        size: '121.5 MB',
        sha256: 'bd668e0785559eec18ab2b914c867ffc25fe74e056b1c339f70c031e0c2e4530',
        url: 'https://github.com/Mustikx/VoxelHelm/releases/download/v1.1.0/VoxelHelm-v1.1.0-Linux-arm64.AppImage'
      },
      {
        id: 'linux-arm64-deb',
        group: 'linux-arm64',
        name: 'VoxelHelm-v1.1.0-Linux-arm64.deb',
        label: { en: 'Linux ARM64 Debian/Ubuntu (.deb)', tr: 'Linux ARM64 Debian/Ubuntu (.deb)', ru: 'Пакет Linux ARM64 (.deb)' },
        size: '91.8 MB',
        sha256: '2794df1bec7bbaee1b5b770ea2f1cb226f6bf6a6486984285e9335611f2a028f',
        url: 'https://github.com/Mustikx/VoxelHelm/releases/download/v1.1.0/VoxelHelm-v1.1.0-Linux-arm64.deb'
      },
      {
        id: 'linux-arm64-targz',
        group: 'linux-arm64',
        name: 'VoxelHelm-v1.1.0-Linux-arm64.tar.gz',
        label: { en: 'Linux ARM64 Archive (.tar.gz)', tr: 'Linux ARM64 Arşivi (.tar.gz)', ru: 'Архив Linux ARM64 (.tar.gz)' },
        size: '121.1 MB',
        sha256: '97138e60b4311ce826595935231f6ba2c2775e5be5c9dc056691ebc21d738753',
        url: 'https://github.com/Mustikx/VoxelHelm/releases/download/v1.1.0/VoxelHelm-v1.1.0-Linux-arm64.tar.gz'
      }
    ]
  };

  const DEMO_SCENES = {
    console: {
      title: {
        en: 'Hardened Server Lifecycle & Live Console',
        tr: 'Güçlendirilmiş Yaşam Döngüsü ve Canlı Konsol',
        ru: 'Защищённый жизненный цикл и живая консоль'
      },
      desc: {
        en: 'Direct spawn (shell: false), strict JAVA_HOME checks, exclusive port probing, folder & world session.lock protection, and structured failure codes.',
        tr: 'Doğrudan süreç başlatma (shell: false), sıkı JAVA_HOME doğrulaması, özel port denetimi, klasör/dünya kilidi ve yapılandırılmış hata kodları.',
        ru: 'Прямой запуск (shell: false), строгая проверка JAVA_HOME, проверка порта, блокировка папки/мира и структурированные коды ошибок.'
      },
      points: {
        en: ['Never auto-modifies eula.txt without explicit user action', '60s graceful stop/restart timeout recovery', 'Structured lastFailureCode: eula-not-accepted, port-in-use, bad-java'],
        tr: ['Kullanıcı onayı olmadan eula.txt dosyasını asla değiştirmez', '60 sn zarif durdurma/yeniden başlatma zaman aşımı kurtarması', 'Yapılandırılmış hata kodları: eula-not-accepted, port-in-use, bad-java'],
        ru: ['Никогда не изменяет eula.txt без явного действия пользователя', 'Корректное завершение с таймаутом 60 сек', 'Коды ошибок: eula-not-accepted, port-in-use, bad-java']
      },
      code: `$ node src/cli.js --lang en run /srv/paper-1.21.4 paper.jar
[VoxelHelm] Lock acquired: ~/.voxelhelm/locks/a9f3c1...lock
[VoxelHelm] Java verified: Temurin 21.0.5 (/usr/lib/jvm/temurin-21)
[VoxelHelm] Port 25565 exclusive probe: OK
[19:42:10 INFO]: Starting minecraft server version 1.21.4
[19:42:15 INFO]: Done (4.812s)! For help, type "help"`
    },
    doctor: {
      title: {
        en: '106-Rule Offline Smart Server Doctor',
        tr: '106 Kurallı Çevrimdışı Sunucu Doktoru',
        ru: 'Офлайн-доктор сервера (106 правил)'
      },
      desc: {
        en: 'Scans ~21 MB logs in ~187 ms with zero AI required. Redacts IPs, URL credentials, and tokens automatically before displaying or exporting.',
        tr: 'Yapay zekâ gerektirmeden ~21 MB günlüğü ~187 ms içinde tarar. IP adreslerini, URL kimliklerini ve tokenları otomatik maskeler.',
        ru: 'Сканирует ~21 МБ логов за ~187 мс без ИИ. Автоматически скрывает IP, токены и пароли перед отображением.'
      },
      points: {
        en: ['Linear-time ReDoS-safe pattern matching', 'Detects Java version mismatches, missing dependencies, EULA, and port conflicts', 'Optional session-only local Ollama (127.0.0.1:11434) explanation'],
        tr: ['ReDoS güvenli doğrusal zamanlı kural eşleştirme', 'Java sürüm uyuşmazlıkları, eksik bağımlılıklar ve port çakışmalarını yakalar', 'İsteğe bağlı oturum içi yerel Ollama (127.0.0.1:11434) desteği'],
        ru: ['Защита от ReDoS (линейное время анализа)', 'Находит несовпадения Java, отсутствующие зависимости и конфликты портов', 'Опциональный локальный Ollama (127.0.0.1:11434)']
      },
      code: `$ voxelhelm doctor /srv/fabric-1.21.4
[Doctor] Health Score: 64 / 100 (2 warnings, 1 error)
[ERROR] Rule VH-JAVA-002 (line 14): UnsupportedClassVersionError (class file 65.0)
        -> Install/select Java 21 (voxelhelm java-install 21)
[WARN]  Rule VH-NET-004  (line 89): Redacted IP [REDACTED_IP] failed auth
[OK]    0 secrets exposed in diagnostic output`
    },
    lab: {
      title: {
        en: 'Binary-Search Faulty Mod Isolation Lab',
        tr: 'Hatalı Mod İkili Arama İzolasyon Laboratuvarı',
        ru: 'Лаборатория бинарного поиска битых модов'
      },
      desc: {
        en: 'When a modded server crashes among 150+ mods, VoxelHelm bisects mods in log2(N) steps to pinpoint the exact crashing JAR.',
        tr: '150+ modlu bir sunucu çöktüğünde VoxelHelm, modları log2(N) adımda ikiye bölerek çökmeye yol açan JAR dosyasını bulur.',
        ru: 'При сбое сборки из 150+ модов VoxelHelm делит моды пополам за log2(N) шагов и находит проблемный JAR.'
      },
      points: {
        en: ['Non-destructive .disabled toggling inside isolated lab state', 'Pre-migration mod compatibility check before upgrading MC/loader', 'Modrinth & CurseForge unified search with SHA-512 verification'],
        tr: ['İzole laboratuvar durumunda güvenli .disabled geçişi', 'Sürüm yükseltmeden önce mod uyumluluk ön taraması', 'SHA-512 doğrulamalı Modrinth ve CurseForge birleşik arama'],
        ru: ['Безопасное переключение .disabled внутри изолированной среды', 'Проверка совместимости модов перед обновлением версии', 'Поиск Modrinth и CurseForge с проверкой SHA-512']
      },
      code: `[Sandbox Lab] 128 mods detected -> Binary search (~7 steps max)
[Step 1/7] Testing batch A (64 mods)... CRASH (exit 1)
[Step 2/7] Testing batch A1 (32 mods)... PASS
[Step 3/7] Testing batch A2 (32 mods)... CRASH
...
[Isolated] Culprit identified: example-incompatible-mod-1.4.2.jar`
    },
    backup: {
      title: {
        en: 'SHA-256 Manifest Backups & Atomic Restore',
        tr: 'SHA-256 Manifestli Atomik Yedekleme ve Geri Yükleme',
        ru: 'Атомарные бэкапы с SHA-256 манифестом'
      },
      desc: {
        en: 'Stages snapshots atomically on the same filesystem, checks ENOSPC before copying, blocks symlinks/junctions, and verifies every file before restore.',
        tr: 'Yedekleri aynı dosya sisteminde atomik olarak hazırlar, ENOSPC disk alanı kontrolü yapar, symlink/junction engeller ve geri yüklemeden önce doğrular.',
        ru: 'Атомарная подготовка на той же ФС, проверка свободного места (ENOSPC), блокировка симлинков и проверка каждого файла перед восстановлением.'
      },
      points: {
        en: ['Writes .voxelhelm-manifest.json with per-file SHA-256 digests', 'Flags legacy manifestless backups and requires explicit --allow-unverified', 'Detects active world session.lock and emits live-backup warnings'],
        tr: ['Her dosya için SHA-256 özetli .voxelhelm-manifest.json üretir', 'Manifestsiz eski yedeklerde açık --allow-unverified onayı ister', 'Aktif session.lock tespitinde canlı yedek uyarısı verir'],
        ru: ['Создаёт .voxelhelm-manifest.json с SHA-256 каждого файла', 'Требует --allow-unverified для старых бэкапов без манифеста', 'Предупреждает при активном session.lock мира']
      },
      code: `$ voxelhelm backup /srv/survival /backups/survival-2026-12-14
[Backup] ENOSPC preflight: 42.8 GB free, 1.4 GB needed -> OK
[Backup] Manifest written: 1,842 files hashed (SHA-256)
$ voxelhelm verify-backup /backups/survival-2026-12-14
[Verify] PASS — 1,842/1,842 files match .voxelhelm-manifest.json`
    },
    headless: {
      title: {
        en: 'Headless Web Daemon, systemd & Docker',
        tr: 'Headless Web Daemon, systemd ve Docker',
        ru: 'Headless Web-демон, systemd и Docker'
      },
      desc: {
        en: 'Run the full VoxelHelm web UI on any Linux VPS or ARM64 board (~65 MiB idle RAM, zero Electron) with Prometheus /metrics and /healthz.',
        tr: 'Herhangi bir Linux VPS veya ARM64 cihazda Electron olmadan (~65 MiB boşta RAM) tam web arayüzünü Prometheus /metrics ve /healthz ile çalıştırın.',
        ru: 'Запускайте полный веб-интерфейс на любом Linux VPS или ARM64 без Electron (~65 МиБ ОЗУ) с Prometheus /metrics и /healthz.'
      },
      points: {
        en: ['Binds strictly to 127.0.0.1 by default (use SSH tunnel or TLS reverse proxy)', 'Writes session URL with 0600 permissions to headless-url.txt', 'Includes hardened deploy/systemd/voxelhelm.service & non-root Dockerfile'],
        tr: ['Varsayılan olarak yalnızca 127.0.0.1 dinler (SSH tüneli veya TLS proxy kullanın)', 'Oturum URL adresini 0600 izinli headless-url.txt dosyasına yazar', 'Sertleştirilmiş systemd servisi ve non-root Dockerfile içerir'],
        ru: ['Слушает только 127.0.0.1 по умолчанию (SSH-туннель или TLS-прокси)', 'Записывает URL сессии с правами 0600 в headless-url.txt', 'Включает systemd-юнит и non-root Dockerfile']
      },
      code: `$ voxelhelm --data-dir /var/lib/voxelhelm headless --port 48721
[Headless] Listening on http://127.0.0.1:48721 (session URL saved to headless-url.txt)
$ curl -s http://127.0.0.1:48721/healthz
{"ok":true,"version":"1.1.0","platform":"linux","arch":"x64","uptimeSec":12}`
    }
  };

  let currentLang = 'en';
  let currentFilter = 'all';
  let activeDemo = 'console';
  let releaseData = RELEASE_FALLBACK;

  function detectInitialLang() {
    const params = new URLSearchParams(window.location.search);
    const q = params.get('lang');
    if (q && ['en', 'tr', 'ru'].includes(q)) return q;
    try {
      const saved = localStorage.getItem('vh_lang');
      if (saved && ['en', 'tr', 'ru'].includes(saved)) return saved;
    } catch { /* ignore */ }
    const nav = (navigator.language || '').toLowerCase();
    if (nav.startsWith('tr')) return 'tr';
    if (nav.startsWith('ru')) return 'ru';
    return 'en';
  }

  function applyTheme(theme) {
    const t = theme === 'light' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', t);
    try { localStorage.setItem('vh_theme', t); } catch { /* ignore */ }
    const btn = document.getElementById('theme-toggle');
    if (btn) {
      btn.textContent = t === 'light' ? 'Dark' : 'Light';
      btn.setAttribute('aria-pressed', String(t === 'light'));
    }
  }

  function initTheme() {
    let saved = null;
    try { saved = localStorage.getItem('vh_theme'); } catch { /* ignore */ }
    if (saved === 'light' || saved === 'dark') {
      applyTheme(saved);
    } else if (window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches) {
      applyTheme('light');
    } else {
      applyTheme('dark');
    }
  }

  function setLang(lang) {
    currentLang = ['en', 'tr', 'ru'].includes(lang) ? lang : 'en';
    document.documentElement.lang = currentLang;
    document.documentElement.setAttribute('data-lang', currentLang);
    try { localStorage.setItem('vh_lang', currentLang); } catch { /* ignore */ }

    document.querySelectorAll('[data-set-lang]').forEach(btn => {
      btn.classList.toggle('active', btn.getAttribute('data-set-lang') === currentLang);
    });

    document.querySelectorAll('[data-en]').forEach(el => {
      const val = el.getAttribute('data-' + currentLang) || el.getAttribute('data-en');
      if (val !== null) el.textContent = val;
    });

    renderDemo(activeDemo);
    renderDownloads();
  }

  function renderDemo(key) {
    activeDemo = DEMO_SCENES[key] ? key : 'console';
    const scene = DEMO_SCENES[activeDemo];
    document.querySelectorAll('.demo-tab').forEach(tab => {
      tab.setAttribute('aria-selected', String(tab.getAttribute('data-demo') === activeDemo));
    });
    const titleEl = document.getElementById('demo-title');
    const descEl = document.getElementById('demo-desc');
    const listEl = document.getElementById('demo-list');
    const codeEl = document.getElementById('demo-code');
    if (titleEl) titleEl.textContent = scene.title[currentLang] || scene.title.en;
    if (descEl) descEl.textContent = scene.desc[currentLang] || scene.desc.en;
    if (codeEl) codeEl.textContent = scene.code;
    if (listEl) {
      listEl.replaceChildren();
      for (const item of (scene.points[currentLang] || scene.points.en)) {
        const li = document.createElement('li');
        li.textContent = item;
        listEl.appendChild(li);
      }
    }
  }

  function renderDownloads() {
    const grid = document.getElementById('dl-grid');
    if (!grid) return;
    grid.replaceChildren();

    const filtered = releaseData.assets.filter(a => currentFilter === 'all' || a.group === currentFilter);
    const dlLabel = currentLang === 'tr' ? 'İndir' : currentLang === 'ru' ? 'Скачать' : 'Download';
    const copyLabel = currentLang === 'tr' ? 'Kopyala' : currentLang === 'ru' ? 'Копировать' : 'Copy';

    for (const asset of filtered) {
      const card = document.createElement('article');
      card.className = 'dl-card';

      const top = document.createElement('div');
      top.className = 'dl-card-top';
      const h3 = document.createElement('h3');
      h3.textContent = asset.label[currentLang] || asset.label.en;
      const size = document.createElement('span');
      size.className = 'dl-size';
      size.textContent = asset.size;
      top.append(h3, size);

      const fileLine = document.createElement('div');
      fileLine.className = 'micro-note';
      fileLine.textContent = asset.name;

      const shaBox = document.createElement('div');
      shaBox.className = 'sha-box';
      const code = document.createElement('code');
      code.textContent = 'SHA-256: ' + (asset.sha256 || 'See SHA256SUMS.txt');
      const copyBtn = document.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className = 'btn ghost btn-sm';
      copyBtn.textContent = copyLabel;
      copyBtn.addEventListener('click', async () => {
        if (!asset.sha256 || !navigator.clipboard) return;
        try {
          await navigator.clipboard.writeText(asset.sha256);
          copyBtn.textContent = currentLang === 'tr' ? 'Kopyalandı' : currentLang === 'ru' ? 'Скопировано' : 'Copied';
          setTimeout(() => { copyBtn.textContent = copyLabel; }, 1400);
        } catch { /* ignore */ }
      });
      shaBox.append(code, copyBtn);

      const actions = document.createElement('div');
      actions.className = 'cta-row';
      actions.style.marginBottom = '0';
      const link = document.createElement('a');
      link.className = 'btn primary btn-sm';
      link.href = asset.url;
      link.textContent = dlLabel + ' (' + releaseData.tag + ')';
      actions.appendChild(link);

      card.append(top, fileLine, shaBox, actions);
      grid.appendChild(card);
    }

    document.querySelectorAll('.dl-filter').forEach(btn => {
      btn.classList.toggle('active', btn.getAttribute('data-filter') === currentFilter);
    });
  }

  async function detectPlatform() {
    const ua = navigator.userAgent || '';
    let isWin = /Windows/i.test(ua);
    let isLinux = /Linux/i.test(ua) && !/Android/i.test(ua);
    let isArm = /ARM64|aarch64/i.test(ua);

    try {
      if (navigator.userAgentData && navigator.userAgentData.getHighEntropyValues) {
        const hi = await navigator.userAgentData.getHighEntropyValues(['architecture', 'platform']);
        if (hi.platform === 'Windows') isWin = true;
        if (hi.platform === 'Linux') isLinux = true;
        if (hi.architecture === 'arm') isArm = true;
      }
    } catch { /* ignore */ }

    const detectedEl = document.getElementById('detected-os');
    if (isWin) {
      currentFilter = isArm ? 'win-arm64' : 'win-x64';
      if (detectedEl) detectedEl.textContent = isArm ? 'Windows ARM64' : 'Windows x64';
    } else if (isLinux) {
      currentFilter = isArm ? 'linux-arm64' : 'linux-x64';
      if (detectedEl) detectedEl.textContent = isArm ? 'Linux ARM64' : 'Linux x64';
    } else {
      currentFilter = 'all';
      if (detectedEl) detectedEl.textContent = 'Source / Cross-Platform';
    }
    renderDownloads();
  }

  async function refreshLatestRelease() {
    try {
      const res = await fetch('https://api.github.com/repos/Mustikx/VoxelHelm/releases/latest', {
        headers: { Accept: 'application/vnd.github+json' }
      });
      if (!res.ok) return;
      const data = await res.json();
      if (!data || !data.tag_name || !Array.isArray(data.assets)) return;
      const badge = document.getElementById('live-release-tag');
      if (badge) badge.textContent = data.tag_name;
      if (data.tag_name !== RELEASE_FALLBACK.tag) {
        releaseData = {
          tag: data.tag_name,
          publishedAt: (data.published_at || '').slice(0, 10),
          url: data.html_url || RELEASE_FALLBACK.url,
          assets: data.assets
            .filter(a => /\.(exe|AppImage|deb|rpm|tar\.gz|dmg|zip)$/i.test(a.name))
            .map(a => ({
              id: a.name,
              group: /arm64/i.test(a.name)
                ? (/\.exe$/i.test(a.name) ? 'win-arm64' : 'linux-arm64')
                : (/\.exe$/i.test(a.name) ? 'win-x64' : 'linux-x64'),
              name: a.name,
              label: { en: a.name, tr: a.name, ru: a.name },
              size: (a.size / (1024 * 1024)).toFixed(1) + ' MB',
              sha256: (a.digest || '').replace(/^sha256:/, ''),
              url: a.browser_download_url
            }))
        };
        if (releaseData.assets.length > 0) renderDownloads();
      }
    } catch { /* keep static fallback */ }
  }

  // Event wiring
  document.querySelectorAll('[data-set-lang]').forEach(btn => {
    btn.addEventListener('click', () => setLang(btn.getAttribute('data-set-lang')));
  });

  const themeBtn = document.getElementById('theme-toggle');
  if (themeBtn) {
    themeBtn.addEventListener('click', () => {
      const curr = document.documentElement.getAttribute('data-theme');
      applyTheme(curr === 'light' ? 'dark' : 'light');
    });
  }

  document.querySelectorAll('.demo-tab').forEach(tab => {
    tab.addEventListener('click', () => renderDemo(tab.getAttribute('data-demo')));
  });

  document.querySelectorAll('.dl-filter').forEach(btn => {
    btn.addEventListener('click', () => {
      currentFilter = btn.getAttribute('data-filter') || 'all';
      renderDownloads();
    });
  });

  document.querySelectorAll('.copy-btn').forEach(btn => {
    btn.addEventListener('click', async () => {
      const text = btn.getAttribute('data-copy') || '';
      if (!text || !navigator.clipboard) return;
      try {
        await navigator.clipboard.writeText(text);
        const orig = btn.textContent;
        btn.textContent = currentLang === 'tr' ? 'Kopyalandı' : currentLang === 'ru' ? 'Скопировано' : 'Copied';
        setTimeout(() => { btn.textContent = orig; }, 1400);
      } catch { /* ignore */ }
    });
  });

  // Lightbox
  const lightbox = document.getElementById('lightbox');
  const lightboxImg = document.getElementById('lightbox-img');
  const lightboxCaption = document.getElementById('lightbox-caption');
  const closeLightbox = () => {
    if (!lightbox) return;
    lightbox.hidden = true;
    if (lightboxImg) lightboxImg.src = '';
  };
  document.querySelectorAll('.shot-trigger').forEach(tr => {
    tr.addEventListener('click', () => {
      if (!lightbox || !lightboxImg || !lightboxCaption) return;
      lightboxImg.src = tr.getAttribute('data-shot') || '';
      lightboxImg.alt = tr.getAttribute('data-caption') || '';
      lightboxCaption.textContent = tr.getAttribute('data-caption') || '';
      lightbox.hidden = false;
    });
  });
  document.getElementById('lightbox-close')?.addEventListener('click', closeLightbox);
  document.querySelector('.lightbox-backdrop')?.addEventListener('click', closeLightbox);
  document.addEventListener('keydown', e => { if (e.key === 'Escape') closeLightbox(); });

  initTheme();
  setLang(detectInitialLang());
  detectPlatform();
  refreshLatestRelease();
})();
