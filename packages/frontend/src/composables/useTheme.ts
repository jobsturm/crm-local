import { ref, computed, watch, type ComputedRef } from 'vue';
import { darkTheme, type GlobalTheme } from 'naive-ui';
import type { ThemePreference } from '@crm-local/shared';
import { useSettingsStore } from '@/stores/settings';

const themePreference = ref<ThemePreference>('system');
const systemIsDark = ref(false);

function handleSystemThemeChange(e: MediaQueryListEvent | MediaQueryList): void {
  systemIsDark.value = e.matches;
}

if (typeof window !== 'undefined') {
  const mq = window.matchMedia('(prefers-color-scheme: dark)');
  systemIsDark.value = mq.matches;
  mq.addEventListener('change', handleSystemThemeChange);
}

export function useTheme(): {
  themePreference: typeof themePreference;
  resolvedTheme: ComputedRef<'light' | 'dark'>;
  naiveTheme: ComputedRef<GlobalTheme | null>;
  setThemePreference: (preference: ThemePreference) => Promise<void>;
} {
  const store = useSettingsStore();

  const resolvedTheme = computed<'light' | 'dark'>(() => {
    if (themePreference.value === 'system') {
      return systemIsDark.value ? 'dark' : 'light';
    }
    return themePreference.value;
  });

  const naiveTheme = computed<GlobalTheme | null>(() => {
    return resolvedTheme.value === 'dark' ? darkTheme : null;
  });

  async function setThemePreference(preference: ThemePreference): Promise<void> {
    const previous = themePreference.value;
    themePreference.value = preference;

    try {
      await store.updateSettings({ theme: preference });
    } catch {
      themePreference.value = previous;
    }
  }

  watch(
    () => store.settings?.theme,
    (newTheme) => {
      if (newTheme) {
        themePreference.value = newTheme;
      }
    },
    { immediate: true }
  );

  watch(
    resolvedTheme,
    (theme) => {
      if (typeof document !== 'undefined') {
        document.documentElement.classList.remove('light', 'dark');
        document.documentElement.classList.add(theme);
      }
    },
    { immediate: true }
  );

  return {
    themePreference,
    resolvedTheme,
    naiveTheme,
    setThemePreference,
  };
}
