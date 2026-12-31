package com.biapsound.upialert;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(PaymentAlertPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
