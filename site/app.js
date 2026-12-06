(() => {
  const html = document.documentElement;
  const langButtons = document.querySelectorAll('[data-set-lang]');
  const i18nNodes = document.querySelectorAll('[data-en][data-tr]');

  function setLang(lang) {
    const target = lang === 'tr' ? 'tr' : 'en';
    html.lang = target;
    html.setAttribute('data-lang', target);
    for (const btn of langButtons) {
      btn.classList.toggle('active', btn.getAttribute('data-set-lang') === target);
    }
    for (const el of i18nNodes) {
      const value = el.getAttribute('data-' + target);
      if (value !== null) el.textContent = value;
    }
  }

  for (const btn of langButtons) {
    btn.addEventListener('click', () => setLang(btn.getAttribute('data-set-lang')));
  }

  if (navigator.language && navigator.language.toLowerCase().startsWith('tr')) {
    setLang('tr');
  }

  const lightbox = document.getElementById('lightbox');
  const lightboxImg = document.getElementById('lightbox-img');
  const lightboxCaption = document.getElementById('lightbox-caption');
  const lightboxClose = document.getElementById('lightbox-close');

  function closeLightbox() {
    if (!lightbox) return;
    lightbox.hidden = true;
    if (lightboxImg) lightboxImg.src = '';
  }

  for (const trigger of document.querySelectorAll('.shot-trigger')) {
    trigger.addEventListener('click', () => {
      if (!lightbox || !lightboxImg || !lightboxCaption) return;
      lightboxImg.src = trigger.getAttribute('data-shot') || '';
      lightboxImg.alt = trigger.getAttribute('data-caption') || '';
      lightboxCaption.textContent = trigger.getAttribute('data-caption') || '';
      lightbox.hidden = false;
    });
  }

  if (lightboxClose) lightboxClose.addEventListener('click', closeLightbox);
  const backdrop = document.querySelector('.lightbox-backdrop');
  if (backdrop) backdrop.addEventListener('click', closeLightbox);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeLightbox();
  });

  for (const btn of document.querySelectorAll('.copy-btn')) {
    btn.addEventListener('click', async () => {
      const text = btn.getAttribute('data-copy') || '';
      if (!text || !navigator.clipboard) return;
      try {
        await navigator.clipboard.writeText(text);
        const orig = btn.textContent;
        btn.textContent = html.getAttribute('data-lang') === 'tr' ? 'Kopyalandı' : 'Copied';
        setTimeout(() => {
          btn.textContent = orig;
        }, 1400);
      } catch {
        // Ignore clipboard errors in restricted browsers
      }
    });
  }
})();
