import { Capacitor, registerPlugin } from '@capacitor/core';
import type { HapticsService } from '../contracts.ts';

export interface AndroidHapticsNativePlugin {
  lift(): Promise<unknown>;
}

const AndroidHapticsNative = registerPlugin<AndroidHapticsNativePlugin>('AndroidHaptics');

export const isAndroidHapticsAvailable = (): boolean =>
  Capacitor.getPlatform() === 'android' && Capacitor.isPluginAvailable('AndroidHaptics');

/**
 * Android answers one signal: an item lifting under a held finger, as the phone's own lists do.
 * The app has never vibrated for its other signals there, and still does not.
 */
export const createAndroidHaptics = (native: AndroidHapticsNativePlugin = AndroidHapticsNative): HapticsService => ({
  signal: async (signal) => { if (signal === 'lift') await native.lift(); },
});
