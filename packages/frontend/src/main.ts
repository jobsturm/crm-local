import { createApp } from 'vue';
import { createPinia } from 'pinia';
import naive from 'naive-ui';
import App from './App.vue';
import { router } from './router';
import { createI18nInstance } from './i18n';
import * as api from './api/client';
import type { Locale } from './i18n';

function detectSystemLanguage(): Locale {
  if (typeof navigator === 'undefined') return 'en-US';
  const browserLang =
    navigator.language || (navigator as { userLanguage?: string }).userLanguage || 'en';
  const langLower = browserLang.toLowerCase();
  if (langLower.startsWith('nl')) {
    return 'nl-NL';
  }
  return 'en-US';
}

async function initApp(): Promise<void> {
  let initialLanguage: Locale = detectSystemLanguage();
  let hasStoredLanguage = false;

  try {
    const settings = await api.getSettings();
    initialLanguage = settings.language;
    hasStoredLanguage = true;
  } catch {
    // Backend may still be starting or unavailable; App.vue handles offline UI
  }

  const i18n = createI18nInstance(initialLanguage);
  const app = createApp(App);

  app.config.errorHandler = (err, _instance, info): void => {
    console.error(`[Vue Error] (${info}):`, err);
  };

  if (typeof window !== 'undefined') {
    window.addEventListener('error', (event) => {
      console.error('[Window Error]:', event.error ?? event.message);
    });
    window.addEventListener('unhandledrejection', (event) => {
      console.error('[Unhandled Rejection]:', event.reason);
    });
  }

  app.use(createPinia());
  app.use(router);
  app.use(naive);
  app.use(i18n);

  app.provide('hasStoredLanguage', hasStoredLanguage);
  app.provide('detectedLanguage', initialLanguage);

  app.mount('#app');
}

initApp().catch((err: unknown) => {
  console.error('Fatal startup error:', err);
});
