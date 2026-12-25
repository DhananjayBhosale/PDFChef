package com.dhananjaytech.zenpdf_allpdftoolsinoneplace;

import android.view.HapticFeedbackConstants;
import android.view.View;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * The tick under a finger when a held page or file lifts off its list. It is the phone's own
 * long-press feedback, so it needs no permission and follows the phone's touch-feedback setting.
 */
@CapacitorPlugin(name = "AndroidHaptics")
public final class AndroidHapticsPlugin extends Plugin {
    @PluginMethod
    public void lift(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            View view = getBridge().getWebView();
            if (view != null) view.performHapticFeedback(HapticFeedbackConstants.LONG_PRESS);
            call.resolve();
        });
    }
}
