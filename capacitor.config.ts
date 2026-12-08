import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.tictechdigital.classmesh',
  appName: 'ClassMesh P2P',
  webDir: 'dist',
  server: {
    // Allow direct HTTP connections to the offline local classroom Hub (e.g. http://192.168.x.x:3000)
    androidScheme: 'http',
    cleartext: true,
    allowNavigation: ['*'],
  },
  android: {
    allowMixedContent: true,
  },
  ios: {
    contentInset: 'automatic',
  },
};

export default config;
