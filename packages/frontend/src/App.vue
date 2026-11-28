<script setup lang="ts">
import { ref, onMounted, onUnmounted } from 'vue';
import { useI18n } from 'vue-i18n';
import {
  NConfigProvider,
  NMessageProvider,
  NDialogProvider,
  NLayout,
  NLayoutContent,
  NFlex,
  NSpace,
  NSpin,
  NResult,
  NButton,
  NAlert,
} from 'naive-ui';
import AppSidebar from '@/components/AppSidebar/AppSidebar.vue';
import UpdateNotification from '@/components/UpdateNotification/UpdateNotification.vue';
import OnboardingView from '@/views/OnboardingView/OnboardingView.vue';
import { useTheme } from '@/composables/useTheme';
import { useOnboarding } from '@/composables/useOnboarding';
import * as api from '@/api/client';

const { t } = useI18n();
const { naiveTheme } = useTheme();
const { needsOnboarding, isLoading, backendError, checkOnboardingStatus, completeOnboarding } =
  useOnboarding();

const backendRestarting = ref(false);
const recoveryNotice = ref<string | null>(null);
const hasElectron = typeof window !== 'undefined' && Boolean(window.electronAPI);
const unsubscribers: Array<() => void> = [];

async function checkVaultRecoveryNotice(): Promise<void> {
  try {
    const status = await api.getVaultStatus();
    recoveryNotice.value = status.recoveryNotice;
  } catch {
    // Ignore if backend unavailable
  }
}

async function handleDismissRecoveryNotice(): Promise<void> {
  recoveryNotice.value = null;
  await api.dismissVaultRecoveryNotice().catch(() => undefined);
}

async function handleRetryConnection(): Promise<void> {
  await checkOnboardingStatus(true);
  if (!backendError.value) {
    await checkVaultRecoveryNotice();
  }
}

function handleOpenLogs(): void {
  void window.electronAPI?.openLogsFolder();
}

onMounted(async () => {
  if (window.electronAPI?.onBackendEvent) {
    unsubscribers.push(
      window.electronAPI.onBackendEvent('backend:restarting', () => {
        backendRestarting.value = true;
      }),
      window.electronAPI.onBackendEvent('backend:ready', () => {
        backendRestarting.value = false;
        if (backendError.value) {
          void handleRetryConnection();
        }
      }),
      window.electronAPI.onBackendEvent('backend:failed', () => {
        backendRestarting.value = false;
      })
    );
  }

  await checkOnboardingStatus();
  if (!backendError.value) {
    await checkVaultRecoveryNotice();
  }
});

onUnmounted(() => {
  for (const unsub of unsubscribers) {
    unsub();
  }
});

function handleOnboardingComplete(): void {
  completeOnboarding();
}
</script>

<template>
  <NConfigProvider :theme="naiveTheme">
    <NMessageProvider>
      <NDialogProvider>
        <!-- Loading state -->
        <NLayout v-if="isLoading" position="absolute">
          <NFlex justify="center" align="center">
            <NSpace vertical align="center" :size="16">
              <NSpin size="large" />
            </NSpace>
          </NFlex>
        </NLayout>

        <!-- Backend Offline / Error Recovery -->
        <NLayout v-else-if="backendError" position="absolute">
          <NFlex justify="center" align="center">
            <NResult
              status="error"
              :title="t('app.backendOfflineTitle')"
              :description="t('app.backendOfflineDescription')"
            >
              <template #footer>
                <NSpace justify="center" :size="12">
                  <NButton type="primary" @click="handleRetryConnection">
                    {{ t('retry') }}
                  </NButton>
                  <NButton v-if="hasElectron" @click="handleOpenLogs">
                    {{ t('app.openLogs') }}
                  </NButton>
                </NSpace>
              </template>
            </NResult>
          </NFlex>
        </NLayout>

        <!-- Onboarding -->
        <OnboardingView
          v-else-if="needsOnboarding"
          @complete="handleOnboardingComplete"
        />

        <!-- Main App -->
        <NLayout v-else has-sider position="absolute">
          <AppSidebar />
          <NLayoutContent content-style="padding: 24px;">
            <NSpace vertical :size="16">
              <NAlert v-if="backendRestarting" type="warning">
                {{ t('app.backendRestarting') }}
              </NAlert>
              <NAlert
                v-if="recoveryNotice"
                type="warning"
                :title="t('app.recoveryNoticeTitle')"
                closable
                @close="handleDismissRecoveryNotice"
              >
                {{ recoveryNotice }}
              </NAlert>
              <UpdateNotification />
              <RouterView />
            </NSpace>
          </NLayoutContent>
        </NLayout>
      </NDialogProvider>
    </NMessageProvider>
  </NConfigProvider>
</template>
