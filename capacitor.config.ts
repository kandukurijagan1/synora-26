import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.simats.crispr26',
  appName: 'SYNORA',
  webDir: 'dist',
  server: {
    androidScheme: 'https',
    // Keep external auth & Apps Script flows out of plain WebView
    allowNavigation: ['kkxhnsqtigeqgcbljniu.supabase.co'],
  },
  android: {
    allowMixedContent: false,
    captureInput: true,
    webContentsDebuggingEnabled: false,
  },
  plugins: {
    FirebaseAuthentication: {
      skipNativeAuth: true,
      providers: ['google.com'],
    },
  },
};

export default config;
