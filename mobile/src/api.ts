import * as SecureStore from 'expo-secure-store';
import { getRandomBytesAsync } from 'expo-crypto';

export const API = (process.env.EXPO_PUBLIC_API_URL ?? '').replace(/\/$/, '');
export const MAP_STYLE = process.env.EXPO_PUBLIC_MAP_STYLE ?? '';
export const configured = /^https:\/\//.test(API);
export const options = { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY };

export type Category = 'activity' | 'location' | 'device' | 'status';
export type Alert = 'zone_enter' | 'zone_exit' | 'battery' | 'paused' | 'stale' | 'status' | 'app_opened';
export interface Settings {
  retention: number; paused: boolean; open_alerts: boolean;
  share: Record<Category, boolean>; alerts: Record<Alert, boolean>;
}
export interface Me { id: string; name: string; email: string; username?: string | null; paired: boolean; role: 'owner' | 'partner'; settings: Settings }
export interface Observation { id: string; occurred: string; received: string }
export interface Activity extends Observation { app_name: string | null; event: 'app_opened' | 'app_closed' | 'activity_updated' | 'sharing_paused' | 'sharing_resumed' | 'zone_enter' | 'zone_exit'; label?: string | null }
export interface Point extends Observation { latitude: number; longitude: number; accuracy: number | null; speed: number | null }
export interface Telemetry extends Observation { battery: number | null; model: string | null; os: string | null; charging: boolean | null; network: string | null }
export interface Session { app: string; start: string; end: string | null; seconds: number | null; estimated_end: boolean }
export interface Dashboard {
  name: string; paused: boolean; availability: Record<Category, boolean>;
  latest: { location: Point | null; device: Telemetry | null; status: (Observation & { text: string }) | null };
  activity: Activity | null; duration: Session | null; activity_received: string | null; sync: string | null; observed: string | null; feed: Activity[];
}
export interface History {
  activity: Activity[]; locations: Point[]; sessions: Session[];
  totals: { app: string; seconds: number }[]; truncated: boolean;
}
export interface Zone { id: string; name: string; latitude: number; longitude: number; radius: number }
export interface Invite { code: string; url: string; expires: string }
export interface Device { token: string; device_id: string }
export interface Tokens { access_token: string; refresh_token: string }

export class ApiError extends Error {
  constructor(public status: number, public reason: string) { super(reason); }
}

let access: string | null = null;
let refreshing: Promise<string> | null = null;
let generation = 0;
const refreshKey = 'together.refresh';
const bindingKey = 'together.device-binding';
let binding: Promise<string> | null = null;

export function deviceSecret(): Promise<string> {
  if (!binding) {
    binding = (async () => {
      const saved = await SecureStore.getItemAsync(bindingKey);
      if (saved !== null) {
        if (!/^[a-f0-9]{64}$/.test(saved)) throw new Error('Invalid device binding');
        return saved;
      }
      const bytes = await getRandomBytesAsync(32);
      const secret = Array.from(bytes, value => value.toString(16).padStart(2, '0')).join('');
      await SecureStore.setItemAsync(bindingKey, secret, options);
      return secret;
    })().catch(error => {
      binding = null;
      throw error;
    });
  }
  return binding;
}

async function raw<T>(path: string, method: string, body?: unknown, headers?: Record<string, string>): Promise<T> {
  if (!configured) throw new ApiError(0, 'config');
  let res: Response;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    res = await fetch(API + path, { method, signal: controller.signal, redirect: 'error',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json', ...headers },
      ...(body === undefined ? {} : {body: JSON.stringify(body)}) });
  } catch {
    throw new ApiError(0, 'network');
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) {
    const data: {detail?: unknown} = await res.json().catch(() => ({}));
    throw new ApiError(res.status, typeof data.detail === 'string' ? data.detail : 'request_failed');
  }
  return (res.status === 204 ? undefined : await res.json()) as T;
}

export async function keep(pair: Tokens) {
  await SecureStore.setItemAsync(refreshKey, pair.refresh_token, options);
  access = pair.access_token;
}

export async function login(username: string, password: string): Promise<void> {
  const device_secret = await deviceSecret();
  const pair = await raw<Tokens>('/auth/login', 'POST', {username: username.trim(), password, device_secret});
  await keep(pair);
}

export async function forget() {
  generation++;
  access = null;
  await SecureStore.deleteItemAsync(refreshKey);
}

export async function restore(): Promise<boolean> {
  return !!(await SecureStore.getItemAsync(refreshKey));
}

export async function accessToken(): Promise<string> {
  if (access) return access;
  if (!refreshing) {
    const version = generation;
    refreshing = (async () => {
      const token = await SecureStore.getItemAsync(refreshKey);
      if (!token) throw new ApiError(401, 'session_expired');
      try {
        const pair = await raw<Tokens>('/auth/refresh', 'POST', {
          refresh_token: token, device_secret: await deviceSecret(),
        });
        if (version !== generation) throw new ApiError(401, 'session_expired');
        await keep(pair);
        if (version !== generation) {
          await forget();
          throw new ApiError(401, 'session_expired');
        }
        return pair.access_token;
      } catch (error) {
        if (error instanceof ApiError && (error.status === 401 || error.reason === 'device_bound') && version === generation) await forget();
        throw error;
      }
    })().finally(() => { refreshing = null; });
  }
  return refreshing;
}

export async function request<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const token = await accessToken();
  try {
    return await raw<T>(path, method, body, { Authorization: 'Bearer ' + token });
  } catch (error) {
    if (!(error instanceof ApiError) || error.status !== 401) throw error;
    if (access === token) access = null;
    return raw<T>(path, method, body, { Authorization: 'Bearer ' + await accessToken() });
  }
}

export const publicRequest = <T>(path: string, body: unknown) => raw<T>(path, 'POST', body);
export const ingest = (category: Category, token: string, body: unknown) =>
  raw<{accepted: boolean}>('/ingest/' + category, 'POST', body, {'X-Device-Key': token});
