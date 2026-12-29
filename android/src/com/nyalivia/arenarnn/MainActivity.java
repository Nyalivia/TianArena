package com.nyalivia.arenarnn;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import android.view.Gravity;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.webkit.ConsoleMessage;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.ScrollView;
import android.widget.TextView;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.PrintWriter;
import java.io.StringWriter;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;

/**
 * 田字格竞技场 观战 —— WebView 套壳。
 * H5 资源（index.html / styles.css / src/*.js / models/*.json）打进 APK 的 assets/www/，
 * 通过 shouldInterceptRequest 以 https://appassets.local/ 的同源虚拟地址提供给 WebView，
 * 这样 ES Modules 与 fetch(models/*.json) 都能正常工作（file:// 下两者都会被拦）。
 *
 * 诊断：任何未捕获异常都不再直接闪退——主线程弹「错误屏」显示堆栈，同时写入
 *   /sdcard/Android/data/com.nyalivia.arenarnn/files/crash.txt（以及应用私有目录），
 * 另见 logcat：adb logcat -s AndroidRuntime:E ArenaWeb:D
 */
public class MainActivity extends Activity {
    private static final String TAG = "ArenaWeb";
    private static final String HOST = "appassets.local";
    private static final String ASSET_ROOT = "www";
    private WebView webView;

    /** JS 桥：页面里的「退出游戏」调用 window.Android.exit() */
    public static class JsBridge {
        private final MainActivity act;

        JsBridge(MainActivity act) {
            this.act = act;
        }

        @JavascriptInterface
        public void exit() {
            act.runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    act.finish();
                }
            });
        }

        @JavascriptInterface
        public String info() {
            return "arena-rnn android " + Build.MODEL + " sdk" + Build.VERSION.SDK_INT;
        }
    }

    @SuppressLint({"SetJavaScriptEnabled", "AddJavascriptInterface"})
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        installCrashGuard();
        try {
            boot();
        } catch (Throwable t) {
            showError("启动失败", t);
        }
    }

    private void boot() {
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        hideSystemBars();

        webView = new WebView(this);
        webView.setBackgroundColor(0xFF070A10);
        WebSettings s = webView.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);           // localStorage（设置项持久化）
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setTextZoom(100);                     // 不让系统字体缩放打乱横屏布局
        s.setSupportZoom(false);
        s.setBuiltInZoomControls(false);
        s.setDisplayZoomControls(false);
        s.setCacheMode(WebSettings.LOAD_NO_CACHE);

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onConsoleMessage(ConsoleMessage m) {
                Log.d(TAG, m.message() + " @ " + m.sourceId() + ":" + m.lineNumber());
                return true;
            }
        });
        webView.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest req) {
                try {
                    return serveAsset(req.getUrl());
                } catch (Throwable t) {
                    Log.e(TAG, "serveAsset failed", t);
                    return null;
                }
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
                Uri u = req.getUrl();
                return u == null || !HOST.equals(u.getHost());   // 只允许本地虚拟域，外链一律不跳
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                Log.i(TAG, "page finished: " + url);
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest req, android.webkit.WebResourceError err) {
                Log.e(TAG, "web error " + err.getErrorCode() + " " + err.getDescription() + " for " + req.getUrl());
            }
        });

        webView.addJavascriptInterface(new JsBridge(this), "Android");

        setContentView(webView);
        webView.loadUrl("https://" + HOST + "/index.html");
    }

    private WebResourceResponse serveAsset(Uri u) {
        if (u == null || !HOST.equals(u.getHost())) return null;
        String path = u.getPath();
        if (path == null || path.isEmpty() || "/".equals(path)) path = "/index.html";
        if (path.contains("..")) return null;
        try {
            InputStream in = getAssets().open(ASSET_ROOT + path);
            Map<String, String> headers = new HashMap<>();
            headers.put("Cache-Control", "no-cache");
            return new WebResourceResponse(mimeOf(path), "utf-8", 200, "OK", headers, in);
        } catch (IOException e) {
            return new WebResourceResponse("text/plain", "utf-8", 404, "Not Found", null,
                    new ByteArrayInputStream("not found".getBytes()));
        }
    }

    private static String mimeOf(String path) {
        String p = path.toLowerCase(Locale.US);
        if (p.endsWith(".html") || p.endsWith(".htm")) return "text/html";
        if (p.endsWith(".js") || p.endsWith(".mjs")) return "text/javascript";
        if (p.endsWith(".css")) return "text/css";
        if (p.endsWith(".json")) return "application/json";
        if (p.endsWith(".png")) return "image/png";
        if (p.endsWith(".jpg") || p.endsWith(".jpeg")) return "image/jpeg";
        if (p.endsWith(".svg")) return "image/svg+xml";
        if (p.endsWith(".ico")) return "image/x-icon";
        if (p.endsWith(".txt") || p.endsWith(".md")) return "text/plain";
        return "application/octet-stream";
    }

    private void hideSystemBars() {
        try {
            if (Build.VERSION.SDK_INT >= 30) {
                WindowInsetsController c = getWindow().getInsetsController();
                if (c != null) {
                    c.hide(WindowInsets.Type.statusBars() | WindowInsets.Type.navigationBars());
                    c.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
                }
            } else {
                getWindow().getDecorView().setSystemUiVisibility(
                        View.SYSTEM_UI_FLAG_FULLSCREEN | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                                | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY | View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                                | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN);
            }
        } catch (Throwable t) {
            Log.w(TAG, "hideSystemBars failed", t);
        }
    }

    // ---------------- 崩溃诊断 ----------------
    private void installCrashGuard() {
        final Thread.UncaughtExceptionHandler prev = Thread.getDefaultUncaughtExceptionHandler();
        Thread.setDefaultUncaughtExceptionHandler(new Thread.UncaughtExceptionHandler() {
            @Override
            public void uncaughtException(final Thread t, final Throwable e) {
                final String report = buildReport(e);
                try {
                    writeCrashFile(report);
                } catch (Throwable ignore) {
                }
                Log.e(TAG, "UNCAUGHT on " + t.getName(), e);
                try {
                    new Handler(Looper.getMainLooper()).post(new Runnable() {
                        @Override
                        public void run() {
                            showError("未捕获异常（线程 " + t.getName() + "）", e);
                        }
                    });
                } catch (Throwable ignore) {
                    if (prev != null) prev.uncaughtException(t, e);
                }
            }
        });
    }

    private String buildReport(Throwable e) {
        StringWriter sw = new StringWriter();
        PrintWriter pw = new PrintWriter(sw);
        pw.println("time: " + new SimpleDateFormat("yyyy-MM-dd HH:mm:ss", Locale.US).format(new Date()));
        pw.println("device: " + Build.MANUFACTURER + " " + Build.MODEL + " / Android " + Build.VERSION.RELEASE + " (sdk " + Build.VERSION.SDK_INT + ")");
        try {
            if (Build.VERSION.SDK_INT >= 26) {
                android.content.pm.PackageInfo pi = WebView.getCurrentWebViewPackage();
                pw.println("webview: " + (pi == null ? "null" : pi.packageName + " " + pi.versionName));
            }
        } catch (Throwable ignore) {
        }
        pw.println("app: " + BuildConfigInfo.VERSION);
        pw.println();
        e.printStackTrace(pw);
        pw.flush();
        return sw.toString();
    }

    private void writeCrashFile(String report) throws IOException {
        File dir = getExternalFilesDir(null);           // /sdcard/Android/data/<pkg>/files/
        if (dir != null) {
            dir.mkdirs();
            FileOutputStream fos = new FileOutputStream(new File(dir, "crash.txt"));
            fos.write(report.getBytes("UTF-8"));
            fos.close();
        }
        FileOutputStream fos2 = new FileOutputStream(new File(getFilesDir(), "crash.txt"));
        fos2.write(report.getBytes("UTF-8"));
        fos2.close();
    }

    private void showError(String title, Throwable e) {
        try {
            String report = buildReport(e);
            try {
                writeCrashFile(report);
            } catch (Throwable ignore) {
            }
            TextView tv = new TextView(this);
            tv.setText(title + "\n\n" + report + "\n（已写入 files/crash.txt；adb logcat -s AndroidRuntime:E 也可看到）");
            tv.setTextSize(11);
            tv.setTextColor(0xFFFFE0E0);
            tv.setBackgroundColor(0xFF1A0E0E);
            tv.setPadding(24, 24, 24, 24);
            tv.setGravity(Gravity.START);
            tv.setTextIsSelectable(true);
            ScrollView sv = new ScrollView(this);
            sv.setBackgroundColor(0xFF1A0E0E);
            sv.addView(tv);
            setContentView(sv);
        } catch (Throwable ignore) {
        }
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) hideSystemBars();
    }

    @Override
    protected void onResume() {
        super.onResume();
        try {
            if (webView != null) webView.onResume();
        } catch (Throwable ignore) {
        }
    }

    @Override
    protected void onPause() {
        try {
            if (webView != null) webView.onPause();
        } catch (Throwable ignore) {
        }
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        try {
            if (webView != null) {
                webView.loadUrl("about:blank");
                webView.destroy();
                webView = null;
            }
        } catch (Throwable ignore) {
        }
        super.onDestroy();
    }

    @Override
    public void onBackPressed() {
        try {
            if (webView != null && webView.canGoBack()) {
                webView.goBack();
                return;
            }
        } catch (Throwable ignore) {
        }
        super.onBackPressed();
    }

    /** 版本信息（避免引入 BuildConfig 生成） */
    static final class BuildConfigInfo {
        static final String VERSION = "0.1.1";
    }
}
