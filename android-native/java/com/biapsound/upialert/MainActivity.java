package com.biapsound.upialert;

import android.content.Intent;
import android.os.Bundle;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.IntentSenderRequest;
import androidx.activity.result.contract.ActivityResultContracts;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    private ActivityResultLauncher<IntentSenderRequest> phoneHintLauncher;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(PaymentAlertPlugin.class);
        super.onCreate(savedInstanceState);

        phoneHintLauncher = registerForActivityResult(
            new ActivityResultContracts.StartIntentSenderForResult(),
            result -> PaymentAlertPlugin.onPhoneNumberHintResult(
                this,
                result.getResultCode(),
                result.getData()
            )
        );

        PaymentAlertPlugin.handleAuthIntent(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        PaymentAlertPlugin.handleAuthIntent(intent);
    }

    public void launchPhoneNumberHint(IntentSenderRequest request) {
        if (phoneHintLauncher != null) {
            phoneHintLauncher.launch(request);
        }
    }
}
