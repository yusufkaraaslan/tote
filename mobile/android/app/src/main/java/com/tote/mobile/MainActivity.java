package com.tote.mobile;

import android.os.Bundle;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override public void onCreate(Bundle savedInstanceState) {
        registerPlugin(ToteNativePlugin.class);
        registerPlugin(ToteAlertsPlugin.class);
        registerPlugin(ToteDraftsPlugin.class);
        registerPlugin(ToteFilesPlugin.class);
        registerPlugin(ToteUpdaterPlugin.class);
        registerPlugin(ToteSpeechPlugin.class);
        registerPlugin(ToteDiscoveryPlugin.class);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
    }
}
