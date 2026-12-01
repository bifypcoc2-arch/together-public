import { requireOptionalNativeModule } from 'expo-modules-core';

interface TogetherNative {
  configure(endpoint: string, key: string): Promise<void>;
  clear(): Promise<void>;
}

export default requireOptionalNativeModule<TogetherNative>('TogetherNative');
