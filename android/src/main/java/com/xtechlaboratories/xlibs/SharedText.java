package com.xtechlaboratories.xlibs;

import android.app.Activity;
import android.content.ComponentName;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Bundle;
import android.widget.Toast;

// Text another app shares, which shows nothing itself: it opens the app on the link that adds the text, and the page asks before it does.
public class SharedText extends Activity {

    private static final String LINK = "com.xtechlaboratories.xlibs.SHARED_TEXT_LINK";
    // Android refuses to pass an app much more than this at once.
    private static final int LONGEST_LINK = 200_000;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        String text = shared(getIntent());
        String link = link();
        if (!text.isEmpty() && link != null) open(link + Uri.encode(text));
        finish();
    }

    private void open(String link) {
        if (link.length() > LONGEST_LINK) {
            Toast.makeText(getApplicationContext(), R.string.x_app_shared_too_long, Toast.LENGTH_LONG).show();
            return;
        }
        Intent open = HomeWidget.open_intent(this, link);
        if (open != null) startActivity(open);
    }

    // The text, after its subject where that says something more, as a browser gives a page's title beside its address.
    private static String shared(Intent intent) {
        String text = trimmed(intent.getCharSequenceExtra(Intent.EXTRA_TEXT));
        String subject = trimmed(intent.getCharSequenceExtra(Intent.EXTRA_SUBJECT));
        if (text.contains(subject)) return text;
        return text.isEmpty() ? subject : subject + "\n" + text;
    }

    private static String trimmed(CharSequence text) {
        return text == null ? "" : text.toString().trim();
    }

    private String link() {
        try {
            Bundle meta = getPackageManager().getActivityInfo(new ComponentName(this, SharedText.class), PackageManager.GET_META_DATA).metaData;
            return meta == null ? null : meta.getString(LINK);
        } catch (PackageManager.NameNotFoundException error) {
            return null;
        }
    }
}
