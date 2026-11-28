<template>
  <NAlert
    v-if="hasUpdate || isDownloading"
    :type="isReadyToInstall ? 'success' : 'info'"
    :title="alertTitle"
    closable
    @close="dismissUpdate"
  >
    <template #default>
      <NSpace vertical :size="8">
        <NText v-if="status === 'available'">
          {{ t('update.newVersionAvailable', { version: updateInfo?.version }) }}
        </NText>
        <NText v-else-if="status === 'downloading'">
          {{ isMac ? t('update.downloadingToDownloads') : t('update.downloading') }}
        </NText>
        <NText v-else-if="status === 'downloaded'">
          {{ isMac ? t('update.readyToOpen', { version: updateInfo?.version }) : t('update.readyToInstall', { version: updateInfo?.version }) }}
        </NText>

        <!-- Progress bar -->
        <NProgress
          v-if="isDownloading && progress"
          type="line"
          :percentage="Math.round(progress.percent)"
          :indicator-placement="'inside'"
          processing
        />

        <!-- Action buttons -->
        <NSpace :size="8">
          <NButton
            v-if="status === 'available'"
            type="primary"
            size="small"
            @click="downloadUpdate"
          >
            {{ t('update.download') }}
          </NButton>
          <NButton
            v-else-if="status === 'downloading'"
            size="small"
            @click="cancelDownload"
          >
            {{ t('update.cancelDownload') }}
          </NButton>
          <template v-else-if="status === 'downloaded' && isMac">
            <NButton
              type="primary"
              size="small"
              @click="openUpdate"
            >
              <template #icon>
                <NIcon :component="OpenOutline" />
              </template>
              {{ t('update.openInstaller') }}
            </NButton>
            <NButton
              size="small"
              @click="revealUpdate"
            >
              <template #icon>
                <NIcon :component="FolderOpenOutline" />
              </template>
              {{ t('update.showInFinder') }}
            </NButton>
          </template>
          <NButton
            v-else-if="status === 'downloaded'"
            type="primary"
            size="small"
            @click="confirmAndInstall"
          >
            {{ t('update.installNow') }}
          </NButton>
          <NButton
            v-if="status === 'available'"
            size="small"
            quaternary
            @click="dismissUpdate"
          >
            {{ t('update.later') }}
          </NButton>
        </NSpace>
      </NSpace>
    </template>
  </NAlert>

  <!-- Error alert -->
  <NAlert
    v-if="error"
    type="error"
    :title="t('update.error')"
    closable
    @close="dismissUpdate"
  >
    {{ error }}
  </NAlert>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { NAlert, NSpace, NText, NProgress, NButton, NIcon, useDialog } from 'naive-ui';
import { FolderOpenOutline, OpenOutline } from '@vicons/ionicons5';
import { useI18n } from 'vue-i18n';
import { useAutoUpdate } from '@/composables/useAutoUpdate';

const { t } = useI18n();
const dialog = useDialog();
const {
  status,
  updateInfo,
  progress,
  error,
  hasUpdate,
  isDownloading,
  isReadyToInstall,
  isMac,
  downloadUpdate,
  cancelDownload,
  installUpdate,
  revealUpdate,
  openUpdate,
  dismissUpdate,
} = useAutoUpdate();

const alertTitle = computed(() => {
  if (isReadyToInstall.value) return t('update.readyTitle');
  if (isDownloading.value) return t('update.downloadingTitle');
  return t('update.availableTitle');
});

function confirmAndInstall(): void {
  dialog.info({
    title: t('update.installConfirmTitle'),
    content: t('update.installConfirmContent', { version: updateInfo.value?.version ?? '' }),
    positiveText: t('update.installNow'),
    negativeText: t('cancel'),
    onPositiveClick: () => {
      void installUpdate();
    },
  });
}
</script>
