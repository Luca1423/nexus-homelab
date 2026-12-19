package de.homelab.portal;

import android.Manifest;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.os.Build;
import android.os.Bundle;
import android.os.SystemClock;
import android.text.InputType;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.WebView;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;
import androidx.activity.EdgeToEdge;
import androidx.activity.OnBackPressedCallback;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.appcompat.app.AlertDialog;
import androidx.biometric.BiometricManager;
import androidx.biometric.BiometricPrompt;
import androidx.core.content.ContextCompat;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    static final String PREF_LOCK = "lock";
    /** how long (seconds) the app may stay in the background before it locks again */
    static final String PREF_LOCK_TIMEOUT = "lockTimeout";
    static final int DEFAULT_LOCK_TIMEOUT = 60;
    /** choices offered in the portal's settings; 0 = as soon as the app leaves the screen */
    static final int[] LOCK_TIMEOUTS = { 0, 30, 60, 300, 900, 3600 };

    private static final int AUTHENTICATORS = BiometricManager.Authenticators.BIOMETRIC_WEAK | BiometricManager.Authenticators.DEVICE_CREDENTIAL;
    private static final String LOCK_HINT = "Entsperre mit Fingerabdruck, Gesicht oder Displaysperre.";

    private SharedPreferences prefs;
    private View lockView;
    private TextView lockMessage;
    private boolean locked = true; // a fresh process always starts locked
    private boolean authInProgress = false;
    private boolean promptOnResume = false;
    private boolean warnedNoDeviceLock = false;
    private long backgroundSince = 0;
    private Runnable pendingUpdateDialog; // shown once the app is unlocked
    // Android 17+: connections into the home network need the "local network" permission, the WebView's too
    private Runnable afterLocalNetwork; // portal load waiting for the permission dialog
    private final ActivityResultLauncher<String> localNetworkRequest =
        registerForActivityResult(new ActivityResultContracts.RequestPermission(), granted -> runAfterLocalNetwork());

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        prefs = getSharedPreferences("portal", Context.MODE_PRIVATE);
        // opened from a push message or a launcher shortcut: the start page goes there once connected
        PortalPlugin.pendingPath = portalPath(getIntent());
        registerPlugin(PortalPlugin.class);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
        buildLockView();

        // back button walks the WebView history (portal pages, then the start page) before leaving the app
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                WebView webView = bridge == null ? null : bridge.getWebView();
                if (!locked && webView != null && webView.canGoBack()) {
                    webView.goBack();
                } else {
                    setEnabled(false);
                    getOnBackPressedDispatcher().onBackPressed();
                    setEnabled(true);
                }
            }
        });
    }

    /** app already running (singleTask): a push message or shortcut brings it to the front with a new link */
    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        String path = portalPath(intent);
        if (path == null || bridge == null) return;
        com.getcapacitor.PluginHandle handle = bridge.getPlugin("Portal");
        if (handle != null && handle.getInstance() instanceof PortalPlugin) ((PortalPlugin) handle.getInstance()).openPath(path);
    }

    /**
     * homelab://open/finance/transactions?add=1 → "/finance/transactions?add=1".
     * Only plain paths inside the portal; plain homelab://open just shows the app as it is.
     */
    static String portalPath(Intent intent) {
        Uri data = intent == null ? null : intent.getData();
        if (data == null || !"homelab".equals(data.getScheme()) || !"open".equals(data.getHost())) return null;
        String path = data.getEncodedPath();
        if (path == null || path.isEmpty() || path.equals("/")) return null;
        if (!path.startsWith("/") || path.startsWith("//") || path.contains("\\") || path.contains("..")) return null;
        String query = data.getEncodedQuery();
        return query == null ? path : path + "?" + query;
    }

    int lockTimeout() {
        return prefs.getInt(PREF_LOCK_TIMEOUT, DEFAULT_LOCK_TIMEOUT);
    }

    boolean lockEnabled() {
        return prefs.getBoolean(PREF_LOCK, true);
    }

    @Override
    public void onStart() {
        super.onStart();
        applyRecentsPreview();
        if (!lockEnabled()) {
            unlock();
            return;
        }
        if (authInProgress) return; // returning from the system's PIN screen (Android < 11)
        if (backgroundSince > 0 && SystemClock.elapsedRealtime() - backgroundSince > lockTimeout() * 1000L) locked = true;
        if (locked) {
            showLockView(LOCK_HINT);
            promptOnResume = true;
        }
    }

    @Override
    public void onResume() {
        super.onResume();
        // only once per return to the app; after a cancelled prompt the "Entsperren" button takes over
        if (promptOnResume && locked && !authInProgress) {
            promptOnResume = false;
            authenticate();
        }
    }

    @Override
    public void onStop() {
        super.onStop();
        if (!locked && !authInProgress) backgroundSince = SystemClock.elapsedRealtime();
    }

    /** called when the switch on the start page or in the portal's settings changes */
    void onLockSettingChanged() {
        applyRecentsPreview();
        if (!lockEnabled()) unlock();
    }

    /** fingerprint, face or a screen lock is set up, i.e. the app lock can actually check something */
    static boolean deviceLockAvailable(Context context) {
        return BiometricManager.from(context).canAuthenticate(AUTHENTICATORS) == BiometricManager.BIOMETRIC_SUCCESS;
    }

    private void setLockPref(boolean enabled) {
        prefs.edit().putBoolean(PREF_LOCK, enabled).apply();
        onLockSettingChanged();
    }

    /**
     * Switch in the portal's settings. Switching on is applied at once; switching off needs the
     * fingerprint/face/PIN prompt (or, without any screen lock, a confirmation), because embedded
     * pages can call the bridge too. done runs in every case so the portal shows the real state.
     */
    void changeLock(boolean enable, Runnable done) {
        if (locked || authInProgress || enable == lockEnabled()) {
            done.run();
            return;
        }
        if (enable) {
            setLockPref(true);
            done.run();
            return;
        }
        confirmUser("App-Sperre ausschalten", "Nexus öffnet sich dann ohne Fingerabdruck oder PIN.", "Ausschalten", () -> setLockPref(false), done);
    }

    /**
     * Time until the app locks again. Shorter applies at once; longer needs the same confirmation
     * as switching the lock off. Only the values in LOCK_TIMEOUTS are accepted.
     */
    void changeLockTimeout(int seconds, Runnable done) {
        boolean allowed = false;
        for (int t : LOCK_TIMEOUTS) allowed |= t == seconds;
        if (!allowed || locked || authInProgress || seconds == lockTimeout()) {
            done.run();
            return;
        }
        Runnable apply = () -> prefs.edit().putInt(PREF_LOCK_TIMEOUT, seconds).apply();
        if (seconds < lockTimeout()) {
            apply.run();
            done.run();
            return;
        }
        confirmUser("Sperrzeit verlängern", "Nexus bleibt dann länger ohne Fingerabdruck oder PIN offen.", "Verlängern", apply, done);
    }

    /**
     * Fingerprint/face/PIN prompt before a setting gets less safe; without any screen lock a plain
     * confirmation dialog. ok runs only when confirmed, done runs afterwards in every case.
     */
    private void confirmUser(String title, String message, String okLabel, Runnable ok, Runnable done) {
        if (!deviceLockAvailable(this)) {
            new AlertDialog.Builder(this)
                .setTitle(title + "?")
                .setMessage(message)
                .setPositiveButton(okLabel, (d, w) -> ok.run())
                .setNegativeButton("Abbrechen", null)
                .setOnDismissListener((d) -> done.run())
                .show();
            return;
        }
        authInProgress = true;
        BiometricPrompt prompt = new BiometricPrompt(this, ContextCompat.getMainExecutor(this), new BiometricPrompt.AuthenticationCallback() {
            @Override
            public void onAuthenticationSucceeded(BiometricPrompt.AuthenticationResult result) {
                authInProgress = false;
                ok.run();
                done.run();
            }

            @Override
            public void onAuthenticationError(int code, CharSequence message) {
                authInProgress = false;
                done.run();
            }
        });
        prompt.authenticate(new BiometricPrompt.PromptInfo.Builder()
            .setTitle(title)
            .setSubtitle("Mit Fingerabdruck, Gesicht oder Displaysperre bestätigen")
            .setAllowedAuthenticators(AUTHENTICATORS)
            .build());
    }

    interface ServerChosen {
        void use(String url);
    }

    private AlertDialog serverDialog;

    /** native input for the portal address (Einstellungen › Handy-App); chosen only gets a valid, changed address */
    void askServer(String current, ServerChosen chosen) {
        if (locked || (serverDialog != null && serverDialog.isShowing())) return;
        EditText input = new EditText(this);
        input.setSingleLine(true);
        input.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        input.setHint(PortalPlugin.EXAMPLE_SERVER);
        input.setText(current);
        input.setSelection(input.getText().length());
        FrameLayout box = new FrameLayout(this);
        box.setPadding(dp(22), dp(4), dp(22), 0);
        box.addView(input);
        AlertDialog dialog = new AlertDialog.Builder(this)
            .setTitle("Server-Adresse")
            .setMessage("Adresse deines Nexus-Portals. Unterwegs zuerst das VPN aktivieren.")
            .setView(box)
            .setPositiveButton("Verbinden", null) // set below so a wrong address keeps the dialog open
            .setNegativeButton("Abbrechen", null)
            .create();
        dialog.setOnShowListener((d) -> dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener((v) -> {
            String url = normalizeServer(input.getText().toString());
            if (url == null) {
                input.setError("Ungültige Adresse");
                return;
            }
            dialog.dismiss();
            if (!url.equals(current)) chosen.use(url);
        }));
        serverDialog = dialog;
        dialog.show();
    }

    /** "nexus.example.de/" → "http://nexus.example.de", like normalize() on the start page; null if invalid */
    static String normalizeServer(String value) {
        String v = value == null ? "" : value.trim();
        if (v.isEmpty() || v.matches(".*\\s.*")) return null;
        if (!v.matches("(?i)^https?://.*")) v = "http://" + v;
        Uri u = Uri.parse(v);
        String scheme = u.getScheme() == null ? "" : u.getScheme().toLowerCase();
        String host = u.getHost();
        if (!scheme.equals("http") && !scheme.equals("https")) return null;
        if (host == null || !host.matches("[A-Za-z0-9.-]+") || host.startsWith(".") || host.endsWith(".")) return null;
        if (u.getUserInfo() != null || u.getQuery() != null || u.getFragment() != null) return null;
        String path = u.getEncodedPath() == null ? "" : u.getEncodedPath().replaceAll("/+$", "");
        return scheme + "://" + host.toLowerCase() + (u.getPort() == -1 ? "" : ":" + u.getPort()) + path;
    }

    private void applyRecentsPreview() {
        // hides the app preview in the recents screen without blocking screenshots (Android 13+)
        if (Build.VERSION.SDK_INT >= 33) setRecentsScreenshotEnabled(!lockEnabled());
    }

    private void authenticate() {
        if (BiometricManager.from(this).canAuthenticate(AUTHENTICATORS) != BiometricManager.BIOMETRIC_SUCCESS) {
            // no fingerprint, face or screen lock set up: nothing to check against
            unlock();
            if (!warnedNoDeviceLock) {
                warnedNoDeviceLock = true;
                Toast.makeText(this, "App-Sperre: Keine Displaysperre eingerichtet, App bleibt ungesperrt.", Toast.LENGTH_LONG).show();
            }
            return;
        }
        authInProgress = true;
        BiometricPrompt prompt = new BiometricPrompt(this, ContextCompat.getMainExecutor(this), new BiometricPrompt.AuthenticationCallback() {
            @Override
            public void onAuthenticationSucceeded(BiometricPrompt.AuthenticationResult result) {
                authInProgress = false;
                unlock();
            }

            @Override
            public void onAuthenticationError(int code, CharSequence message) {
                authInProgress = false;
                boolean cancelled = code == BiometricPrompt.ERROR_USER_CANCELED || code == BiometricPrompt.ERROR_CANCELED || code == BiometricPrompt.ERROR_NEGATIVE_BUTTON;
                showLockView(cancelled ? LOCK_HINT : String.valueOf(message));
            }
        });
        prompt.authenticate(new BiometricPrompt.PromptInfo.Builder()
            .setTitle("Nexus entsperren")
            .setSubtitle("Fingerabdruck, Gesicht oder Displaysperre")
            .setAllowedAuthenticators(AUTHENTICATORS)
            .build());
    }

    private void unlock() {
        locked = false;
        backgroundSince = 0;
        if (lockView != null) lockView.setVisibility(View.GONE);
        if (pendingUpdateDialog != null) {
            Runnable show = pendingUpdateDialog;
            pendingUpdateDialog = null;
            show.run();
        }
        if (afterLocalNetwork != null) {
            if (localNetworkAllowed()) runAfterLocalNetwork();
            else localNetworkRequest.launch(Manifest.permission.ACCESS_LOCAL_NETWORK);
        }
    }

    /** true if the app may connect into the home network; before Android 17 there is no such permission */
    boolean localNetworkAllowed() {
        return Build.VERSION.SDK_INT < 37
            || ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_LOCAL_NETWORK) == PackageManager.PERMISSION_GRANTED;
    }

    /**
     * Runs load once Android 17+ has asked for the local network permission, whatever the answer: a portal
     * on the internet works without it, one in the home network then fails and the start page explains why.
     * While the app is locked the system dialog waits, so it never covers the fingerprint prompt.
     */
    void withLocalNetwork(Runnable load) {
        if (localNetworkAllowed()) {
            load.run();
            return;
        }
        afterLocalNetwork = load;
        if (!locked) localNetworkRequest.launch(Manifest.permission.ACCESS_LOCAL_NETWORK);
    }

    private void runAfterLocalNetwork() {
        Runnable load = afterLocalNetwork;
        afterLocalNetwork = null;
        if (load != null) load.run();
    }

    /** the app's page in the system settings, where a refused permission can be granted later */
    void openAppSettings() {
        startActivity(new Intent(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", getPackageName(), null)));
    }

    /** called by PortalPlugin when the portal's "Dateien" holds a newer homelab-x.y.z.apk */
    void offerUpdate(String version, String installed, Runnable install) {
        Runnable show = () -> new AlertDialog.Builder(this)
            .setTitle("Update verfügbar")
            .setMessage("Version " + version + " liegt im Portal bereit (installiert: " + installed + ").")
            .setPositiveButton("Jetzt aktualisieren", (d, w) -> install.run())
            .setNegativeButton("Später", null)
            .show();
        if (locked) pendingUpdateDialog = show;
        else show.run();
    }

    private void showLockView(String message) {
        lockMessage.setText(message);
        lockView.setVisibility(View.VISIBLE);
        lockView.bringToFront();
    }

    private int dp(int v) {
        return (int) TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, getResources().getDisplayMetrics());
    }

    /** full-screen cover above the WebView; swallows all touches while locked */
    private void buildLockView() {
        int blue = ContextCompat.getColor(this, R.color.ic_launcher_background);

        FrameLayout overlay = new FrameLayout(this);
        overlay.setBackgroundColor(blue);
        overlay.setClickable(true);
        overlay.setFocusable(true);

        LinearLayout column = new LinearLayout(this);
        column.setOrientation(LinearLayout.VERTICAL);
        column.setGravity(Gravity.CENTER_HORIZONTAL);
        column.setPadding(dp(32), 0, dp(32), 0);

        ImageView icon = new ImageView(this);
        icon.setImageResource(R.drawable.ic_launcher_foreground);
        column.addView(icon, new LinearLayout.LayoutParams(dp(160), dp(160)));

        TextView title = new TextView(this);
        title.setText("Nexus ist gesperrt");
        title.setTextColor(Color.WHITE);
        title.setTextSize(TypedValue.COMPLEX_UNIT_SP, 22);
        title.setTypeface(Typeface.DEFAULT_BOLD);
        title.setGravity(Gravity.CENTER);
        column.addView(title);

        lockMessage = new TextView(this);
        lockMessage.setTextColor(0xDDFFFFFF);
        lockMessage.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
        lockMessage.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams msgParams = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        msgParams.topMargin = dp(8);
        column.addView(lockMessage, msgParams);

        Button button = new Button(this);
        button.setText("Entsperren");
        button.setAllCaps(false);
        button.setTextColor(blue);
        button.setTextSize(TypedValue.COMPLEX_UNIT_SP, 16);
        button.setTypeface(Typeface.DEFAULT_BOLD);
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(Color.WHITE);
        bg.setCornerRadius(dp(12));
        button.setBackground(bg);
        button.setPadding(dp(32), 0, dp(32), 0);
        button.setOnClickListener((v) -> { if (!authInProgress) authenticate(); });
        LinearLayout.LayoutParams btnParams = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(52));
        btnParams.topMargin = dp(28);
        column.addView(button, btnParams);

        overlay.addView(column, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.CENTER));
        addContentView(overlay, new ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        lockView = overlay;
        showLockView(LOCK_HINT);
        if (!lockEnabled()) unlock();
    }
}
