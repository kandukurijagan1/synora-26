import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.simats.crispr26',
  appName: "CRISPR '26",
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
};

export default config;
