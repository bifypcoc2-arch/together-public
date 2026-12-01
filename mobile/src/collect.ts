import { Platform } from 'react-native';
import * as Background from 'expo-background-task';
import * as Battery from 'expo-battery';
import * as DeviceInfo from 'expo-device';
import * as Location from 'expo-location';
import * as Network from 'expo-network';
import * as Store from 'expo-secure-store';
import * as Task from 'expo-task-manager';

import Native from '../modules/together-native/src';
import { API, ApiError, Device, ingest, Me, options, request } from './api';

const DEVICE = 'together.device';
const FLAGS = 'together.flags';
const LOC = 'together.location';
const TELEMETRY = 'together.telemetry';

async function localDevice(): Promise<Device | null> {
  const value = await Store.getItemAsync(DEVICE);
  return value ? JSON.parse(value) as Device : null;
}

let registration: Promise<Device> | null = null;

export async function setupDevice(): Promise<Device> {
  if (Platform.OS !== 'ios' || !Native) throw new ApiError(403, 'ios_only');
  if (registration) return registration;
  const native = Native;
  registration = (async () => {
    const existing = await localDevice();
    const remote = existing ? await request<{device_id:string|null}>('/device') : null;
    const device = existing && remote?.device_id === existing.device_id
      ? existing : await request<Device>('/device', 'POST', {platform: 'ios'});
    await native.configure(API, device.token);
    await Store.setItemAsync(DEVICE, JSON.stringify(device), options);
    return device;
  })().finally(() => { registration = null; });
  return registration;
}

let collection = Promise.resolve();

function queueCollection(operation: () => Promise<void>): Promise<void> {
  const result = collection.then(operation);
  collection = result.catch(() => undefined);
  return result;
}

export function stopLocal(remove = false) {
  return queueCollection(() => stopSignals(remove));
}

async function stopSignals(remove = false) {
  await Store.deleteItemAsync(FLAGS);
  if (Platform.OS === 'ios') {
    if (await Location.hasStartedLocationUpdatesAsync(LOC)) await Location.stopLocationUpdatesAsync(LOC);
    if (await Task.isTaskRegisteredAsync(TELEMETRY)) await Background.unregisterTaskAsync(TELEMETRY);
  }
  if (remove) {
    await registration?.catch(() => undefined);
    await Store.deleteItemAsync(DEVICE);
    if (Native) await Native.clear();
  }
}

async function sendLocation(location: Location.LocationObject) {
  const flags = await Store.getItemAsync(FLAGS);
  const device = await localDevice();
  if (!flags?.includes('location') || !device) return;
  const c = location.coords;
  await ingest('location', device.token, {
    timestamp: new Date(location.timestamp).toISOString(),
    latitude: c.latitude, longitude: c.longitude, accuracy: c.accuracy,
    speed: c.speed !== null && c.speed >= 0 ? c.speed : null,
  });
}

async function sendTelemetry() {
  const flags = await Store.getItemAsync(FLAGS);
  const device = await localDevice();
  if (!flags?.includes('device') || !device) return;
  const [level, charging, network] = await Promise.all([
    Battery.getBatteryLevelAsync(), Battery.getBatteryStateAsync(), Network.getNetworkStateAsync(),
  ]);
  await ingest('device', device.token, {
    timestamp: new Date().toISOString(), model: DeviceInfo.modelName, os: DeviceInfo.osVersion,
    battery: level < 0 ? null : Math.round(level * 100),
    charging: charging === Battery.BatteryState.UNKNOWN ? null :
      charging === Battery.BatteryState.CHARGING || charging === Battery.BatteryState.FULL,
    network: network.type ?? null,
  });
}

if (Platform.OS === 'ios') {
  Task.defineTask<{locations: Location.LocationObject[]}>(LOC, async ({ data, error }) => {
    if (error || !data) return;
    for (const point of data.locations.slice(-12)) {
      try { await sendLocation(point); } catch { break; }
    }
  });

  Task.defineTask(TELEMETRY, async () => {
    try {
      await sendTelemetry();
      return Background.BackgroundTaskResult.Success;
    } catch {
      return Background.BackgroundTaskResult.Failed;
    }
  });
}

export function applyCollection(me: Me, askLocation = false) {
  return queueCollection(() => reconcile(me, askLocation));
}

async function reconcile(me: Me, askLocation: boolean) {
  if (Platform.OS !== 'ios' || me.role !== 'owner') return;
  if (!me.paired || me.settings.paused) { await stopSignals(!me.paired); return; }
  const { location, device } = me.settings.share;
  if (!location && !device) { await stopSignals(); return; }
  await setupDevice();
  await Store.setItemAsync(FLAGS, [location ? 'location' : '', device ? 'device' : ''].join(' '), options);
  if (location) {
    const foreground = await (askLocation ? Location.requestForegroundPermissionsAsync() : Location.getForegroundPermissionsAsync());
    if (!foreground.granted && askLocation) throw new ApiError(403, 'location_permission');
    if (foreground.granted) {
      const background = await (askLocation ? Location.requestBackgroundPermissionsAsync() : Location.getBackgroundPermissionsAsync());
      if (background.granted && !await Location.hasStartedLocationUpdatesAsync(LOC)) {
        await Location.startLocationUpdatesAsync(LOC, {
          accuracy: Location.Accuracy.Balanced, distanceInterval: 35,
          deferredUpdatesDistance: 75, deferredUpdatesInterval: 90000,
          pausesUpdatesAutomatically: true, activityType: Location.ActivityType.Other,
          showsBackgroundLocationIndicator: true,
        });
      }
      if (askLocation) await sendLocation(await Location.getCurrentPositionAsync({accuracy: Location.Accuracy.Balanced}));
    }
  } else if (await Location.hasStartedLocationUpdatesAsync(LOC)) {
    await Location.stopLocationUpdatesAsync(LOC);
  }
  if (device) {
    if (!await Task.isTaskRegisteredAsync(TELEMETRY)) {
      await Background.registerTaskAsync(TELEMETRY, {minimumInterval: 30});
    }
    await sendTelemetry();
  } else if (await Task.isTaskRegisteredAsync(TELEMETRY)) {
    await Background.unregisterTaskAsync(TELEMETRY);
  }
}

export async function sample() {
  const flags = await Store.getItemAsync(FLAGS);
  if (!flags || Platform.OS !== 'ios') return;
  if (flags.includes('device')) await sendTelemetry();
  if (flags.includes('location') && (await Location.getForegroundPermissionsAsync()).granted) {
    const point = await Location.getCurrentPositionAsync({accuracy: Location.Accuracy.Balanced});
    await sendLocation(point);
  }
}

export async function locationMode(): Promise<'off' | 'foreground' | 'background'> {
  if (Platform.OS !== 'ios' || !(await Location.getForegroundPermissionsAsync()).granted) return 'off';
  return (await Location.getBackgroundPermissionsAsync()).granted ? 'background' : 'foreground';
}
