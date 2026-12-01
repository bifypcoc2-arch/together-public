const id = process.env.TOGETHER_APP_ID || 'app.together.privatepair';
const firebase = process.env.GOOGLE_SERVICES_JSON;
const projectId = process.env.TOGETHER_EAS_PROJECT_ID;

module.exports = ({ config }) => ({
  ...config,
  name: 'Together',
  slug: 'together',
  version: '1.0.0',
  scheme: 'together',
  userInterfaceStyle: 'automatic',
  icon: './assets/icon.png',
  newArchEnabled: true,
  ios: { bundleIdentifier: id, supportsTablet: true, buildNumber: '1' },
  android: {
    package: id,
    versionCode: 1,
    ...(firebase ? { googleServicesFile: firebase } : {}),
    blockedPermissions: ['android.permission.CAMERA', 'android.permission.RECORD_AUDIO', 'android.permission.PACKAGE_USAGE_STATS', 'android.permission.ACCESS_COARSE_LOCATION', 'android.permission.ACCESS_FINE_LOCATION', 'android.permission.ACCESS_BACKGROUND_LOCATION'],
  },
  plugins: [
    ['expo-location', {
      locationAlwaysAndWhenInUsePermission: 'Allow Together to share your location with your paired partner while you enable location sharing.',
      locationWhenInUsePermission: 'Allow Together to measure your location when you choose to share it.',
      isIosBackgroundLocationEnabled: true,
      isAndroidBackgroundLocationEnabled: false,
      isAndroidForegroundServiceEnabled: false,
    }],
    'expo-notifications',
    ['expo-build-properties', {ios:{deploymentTarget:'16.0'}}],
    'expo-secure-store',
    'expo-localization',
    '@maplibre/maplibre-react-native',
    './withTogetherNative',
  ],
  extra: projectId ? { eas: { projectId } } : {},
});
