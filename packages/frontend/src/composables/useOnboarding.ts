import { ref, computed, type ComputedRef } from 'vue';
import * as api from '@/api/client';

const hasCompletedOnboarding = ref<boolean | null>(null);
const isCheckingOnboarding = ref(false);
const backendError = ref<string | null>(null);

export function useOnboarding(): {
  needsOnboarding: ComputedRef<boolean>;
  isLoading: ComputedRef<boolean>;
  backendError: typeof backendError;
  checkOnboardingStatus: (force?: boolean) => Promise<boolean>;
  completeOnboarding: () => void;
  resetOnboardingState: () => void;
} {
  const needsOnboarding = computed(
    () => !backendError.value && hasCompletedOnboarding.value === false
  );
  const isLoading = computed(
    () => isCheckingOnboarding.value || (hasCompletedOnboarding.value === null && !backendError.value)
  );

  async function checkOnboardingStatus(force = false): Promise<boolean> {
    if (!force && hasCompletedOnboarding.value !== null) {
      return !hasCompletedOnboarding.value;
    }

    isCheckingOnboarding.value = true;
    backendError.value = null;
    try {
      const business = await api.getBusiness();
      hasCompletedOnboarding.value = !!(business && business.name && business.name.trim().length > 0);
      return !hasCompletedOnboarding.value;
    } catch (e) {
      // Do NOT send existing users into Onboarding when the backend is offline or errored
      console.error('Failed to check onboarding status:', e);
      backendError.value = e instanceof Error ? e.message : 'Unable to connect to local CRM backend';
      return false;
    } finally {
      isCheckingOnboarding.value = false;
    }
  }

  function completeOnboarding(): void {
    hasCompletedOnboarding.value = true;
    backendError.value = null;
  }

  function resetOnboardingState(): void {
    hasCompletedOnboarding.value = null;
    backendError.value = null;
  }

  return {
    needsOnboarding,
    isLoading,
    backendError,
    checkOnboardingStatus,
    completeOnboarding,
    resetOnboardingState,
  };
}
