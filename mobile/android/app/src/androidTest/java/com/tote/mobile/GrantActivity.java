package com.tote.mobile;

import android.app.Activity;
import android.content.*;
import android.net.Uri;
import android.os.Bundle;

/** Runs in the test APK's UID. Share one fixed test file as an external app. */
public final class GrantActivity extends Activity {
    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        Uri sample = Uri.parse("content://com.tote.fixture.incoming/sample");
        Intent share = new Intent(Intent.ACTION_SEND)
            .setComponent(new ComponentName("com.tote.mobile","com.tote.mobile.MainActivity"))
            .setType("application/octet-stream")
            .putExtra(Intent.EXTRA_STREAM,sample)
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        share.setClipData(ClipData.newRawUri("sample",sample));
        if (getIntent().getBooleanExtra("pair",false)) {
            Uri other=Uri.parse("content://com.tote.fixture.incoming/unknown");
            share.setAction(Intent.ACTION_SEND_MULTIPLE);
            share.putParcelableArrayListExtra(Intent.EXTRA_STREAM,new java.util.ArrayList<>(java.util.List.of(sample,other)));
            share.getClipData().addItem(new ClipData.Item(other));
        }
        startActivity(share);
        finish();
    }
}
