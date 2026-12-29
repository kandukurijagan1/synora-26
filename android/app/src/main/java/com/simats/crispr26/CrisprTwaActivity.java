package com.simats.crispr26;

import android.graphics.Color;
import android.os.Bundle;
import android.view.Window;
import androidx.core.view.WindowInsetsControllerCompat;
import com.google.androidbrowserhelper.trusted.LauncherActivity;

/**
 * Verified Trusted Web Activity (TWA) launcher for CRISPR '26.
 *
 * Launches https://synorahackathon.netlify.app/?app=1 inside Chrome's full
 * browser engine with zero address bar once /.well-known/assetlinks.json is
 * verified against this APK's release signing certificate SHA-256.
 *
 * Preserves native Firebase Google Sign-In, camera QR permissions, Service
 * Worker live updates (no APK rebuild needed for web edits), and proper
 * security indicators on external OAuth / third-party origins.
 */
public class CrisprTwaActivity extends LauncherActivity {
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        Window window = getWindow();
        if (window != null) {
            window.setStatusBarColor(Color.parseColor("#090514"));
            window.setNavigationBarColor(Color.parseColor("#020617"));
            WindowInsetsControllerCompat ctrl =
                new WindowInsetsControllerCompat(window, window.getDecorView());
            ctrl.setAppearanceLightStatusBars(false);
            ctrl.setAppearanceLightNavigationBars(false);
        }
    }
}
