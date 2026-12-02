import { useSyncExternalStore } from 'react';
import type { DevicePreferences } from '../services/appearance.types';
import {
  getDevicePreferences,
  subscribeDevicePreferences,
} from '../services/devicePreferences';

/** This device's appearance preferences; they update when they change here or in another tab. */
export function useDevicePreferences(): DevicePreferences {
  return useSyncExternalStore(
    subscribeDevicePreferences,
    getDevicePreferences,
    getDevicePreferences,
  );
}
