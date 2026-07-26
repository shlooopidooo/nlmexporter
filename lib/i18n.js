// Localization system for NotebookLM Exporter (Firefox)

const I18n = {
  currentLang: 'en',

  languages: {
    uk: 'Українська',
    en: 'English',
    es: 'Español'
  },

  translations: {},

  async init() {
    const storage = await browser.storage.sync.get(['language']);
    this.currentLang = storage.language || this.detectBrowserLanguage();
    await this.loadTranslations();
    this.applyTranslations();
    return this.currentLang;
  },

  // Pick the first SUPPORTED language from the browser's preference list.
  // uk* → uk; Spanish and closely related (es*, ca, gl, ast) → es; else en.
  detectBrowserLanguage() {
    const prefs = (navigator.languages && navigator.languages.length)
      ? navigator.languages
      : [navigator.language || 'en'];
    for (const raw of prefs) {
      const lang = String(raw).toLowerCase();
      if (lang.startsWith('uk')) return 'uk';
      if (/^(es|ca|gl|ast)(-|$)/.test(lang)) return 'es';
      if (lang.startsWith('en')) return 'en';
    }
    return 'en';
  },

  async loadTranslations() {
    try {
      const url = browser.runtime.getURL(`_locales/${this.currentLang}/messages.json`);
      const response = await fetch(url);
      const messages = await response.json();
      this.translations = {};
      for (const [key, value] of Object.entries(messages)) {
        this.translations[key] = value.message;
      }
    } catch (error) {
      console.error('Failed to load translations:', error);
      if (this.currentLang !== 'en') {
        this.currentLang = 'en';
        await this.loadTranslations();
      }
    }
  },

  get(key, substitutions = {}) {
    let text = this.translations[key] || key;
    for (const [placeholder, value] of Object.entries(substitutions)) {
      text = text.replace(new RegExp(`\\$${placeholder.toUpperCase()}\\$`, 'g'), value);
    }
    return text;
  },

  applyTranslations() {
    document.querySelectorAll('[data-i18n]').forEach(el => {
      const key = el.getAttribute('data-i18n');
      if (key) el.textContent = this.get(key);
    });
    document.querySelectorAll('[data-i18n-placeholder]').forEach(el => {
      const key = el.getAttribute('data-i18n-placeholder');
      if (key) el.placeholder = this.get(key);
    });
    document.querySelectorAll('[data-i18n-title]').forEach(el => {
      const key = el.getAttribute('data-i18n-title');
      if (key) el.title = this.get(key);
    });
  },

  async setLanguage(lang) {
    if (this.languages[lang]) {
      this.currentLang = lang;
      await browser.storage.sync.set({ language: lang });
      await this.loadTranslations();
      this.applyTranslations();
      return true;
    }
    return false;
  },

  getLanguage() { return this.currentLang; },
  getAvailableLanguages() { return this.languages; }
};

if (typeof window !== 'undefined') {
  window.I18n = I18n;
}
