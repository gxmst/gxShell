package com.gxshell.mobile

import android.Manifest
import android.annotation.SuppressLint
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.ServiceConnection
import android.content.pm.PackageManager
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.IBinder
import android.webkit.JavascriptInterface
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import org.json.JSONObject

class MainActivity : AppCompatActivity() {
    private lateinit var webView: WebView
    private var coreService: CoreService? = null
    private var bound = false
    private var loaded = false
    private var pendingFileCallback: ValueCallback<Array<Uri>>? = null
    private data class PendingExport(val requestId: String, val content: String)
    private var pendingExport: PendingExport? = null
    private lateinit var container: FrameLayout

    private val coreStoppedReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            if (intent?.action == CoreService.ACTION_CORE_STOPPED) {
                finishAndRemoveTask()
            }
        }
    }

    private val filePickerLauncher = registerForActivityResult(
        ActivityResultContracts.OpenDocument(),
    ) { uri: Uri? ->
        val cb = pendingFileCallback
        pendingFileCallback = null
        if (cb != null) {
            cb.onReceiveValue(if (uri != null) arrayOf(uri) else null)
        }
    }

    private val exportFileLauncher = registerForActivityResult(
        ActivityResultContracts.CreateDocument("application/octet-stream"),
    ) { uri: Uri? ->
        val export = pendingExport ?: return@registerForActivityResult
        if (uri == null) {
            finishExport(export, "cancelled")
        } else {
            // Document providers can write to slow removable or network storage.
            Thread {
                val result = try {
                    val stream = checkNotNull(contentResolver.openOutputStream(uri, "wt"))
                    stream.use { it.write(export.content.toByteArray(Charsets.UTF_8)) }
                    "saved"
                } catch (_: Exception) {
                    "failed"
                }
                runOnUiThread { finishExport(export, result) }
            }.start()
        }
    }

    private fun finishExport(export: PendingExport, status: String) {
        if (pendingExport !== export) return
        pendingExport = null
        sendExportResult(export.requestId, status)
    }

    private fun sendExportResult(requestId: String, status: String) {
        if (isFinishing || isDestroyed) return
        webView.evaluateJavascript(
            "window.onGxExportResult?.(${JSONObject.quote(requestId)}, ${JSONObject.quote(status)})",
            null,
        )
    }

    private val notificationPermissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission(),
    ) { _ -> }

    private val readyListener: (String?, String?) -> Unit = { url, err ->
        runOnUiThread {
            if (url != null && !loaded) {
                loaded = true
                webView.loadUrl(url)
            } else if (err != null) {
                Toast.makeText(this, "Core error: $err", Toast.LENGTH_LONG).show()
            }
        }
    }

    private val connection = object : ServiceConnection {
        override fun onServiceConnected(name: ComponentName?, service: IBinder?) {
            val local = (service as CoreService.LocalBinder).getService()
            coreService = local
            bound = true
            local.addReadyListener(readyListener)
        }

        override fun onServiceDisconnected(name: ComponentName?) {
            coreService = null
            bound = false
        }
    }

    inner class AndroidBridge {
        // Each core launch gets a different loopback port and WebView origin.
        // Only the three display choices belong to this native store.
        private val display = getSharedPreferences("mobile-display", Context.MODE_PRIVATE)

        @JavascriptInterface
        fun getDisplayPreference(key: String): String? = when (key) {
            "theme", "lang", "fontSize" -> display.getString(key, null)
            else -> null
        }

        @JavascriptInterface
        fun setDisplayPreference(key: String, value: String) {
            val valid = when (key) {
                "theme" -> value == "light" || value == "dark"
                "lang" -> value == "en" || value == "zh-CN"
                "fontSize" -> value.length == 2 && (value.toIntOrNull() ?: 0) in 10..20
                else -> false
            }
            if (valid) display.edit().putString(key, value).apply()
        }

        @JavascriptInterface
        fun saveExportFile(requestId: String, filename: String, content: String) {
            runOnUiThread {
                if (isDestroyed || isFinishing) return@runOnUiThread
                if (pendingExport != null) {
                    sendExportResult(requestId, "busy")
                    return@runOnUiThread
                }
                val export = PendingExport(requestId, content)
                pendingExport = export
                try {
                    exportFileLauncher.launch(filename.ifBlank { "gxShell-mobile-backup.gxbak" })
                } catch (_: Exception) {
                    finishExport(export, "failed")
                }
            }
        }

        @JavascriptInterface
        fun setLightTheme(light: Boolean) {
            runOnUiThread {
                if (!isDestroyed) applyTheme(light)
            }
        }
    }

    private fun applyTheme(light: Boolean) {
        val color = Color.parseColor(if (light) "#f4f5f8" else "#101114")
        container.setBackgroundColor(color)
        webView.setBackgroundColor(color)
        WindowCompat.getInsetsController(window, container).apply {
            isAppearanceLightStatusBars = light
            isAppearanceLightNavigationBars = light
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        requestNotificationPermissionIfNeeded()

        val filter = IntentFilter(CoreService.ACTION_CORE_STOPPED)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            registerReceiver(coreStoppedReceiver, filter, RECEIVER_NOT_EXPORTED)
        } else {
            registerReceiver(coreStoppedReceiver, filter)
        }

        webView = WebView(this).apply {
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.databaseEnabled = true
            settings.cacheMode = WebSettings.LOAD_NO_CACHE
            settings.allowFileAccess = false
            settings.allowContentAccess = true
            settings.setSupportMultipleWindows(false)
            addJavascriptInterface(AndroidBridge(), "AndroidBridge")

            webViewClient = object : WebViewClient() {
                override fun shouldOverrideUrlLoading(
                    view: WebView?,
                    request: WebResourceRequest?,
                ): Boolean {
                    val host = request?.url?.host ?: return false
                    return host != "127.0.0.1" && host != "localhost"
                }
            }

            webChromeClient = object : WebChromeClient() {
                override fun onShowFileChooser(
                    webView: WebView?,
                    filePathCallback: ValueCallback<Array<Uri>>?,
                    fileChooserParams: FileChooserParams?,
                ): Boolean {
                    pendingFileCallback?.onReceiveValue(null)
                    pendingFileCallback = filePathCallback
                    return try {
                        filePickerLauncher.launch(arrayOf("*/*"))
                        true
                    } catch (_: Exception) {
                        pendingFileCallback = null
                        false
                    }
                }
            }
        }
        WindowCompat.setDecorFitsSystemWindows(window, false)
        window.statusBarColor = Color.TRANSPARENT
        window.navigationBarColor = Color.TRANSPARENT
        container = FrameLayout(this).apply { addView(webView) }
        ViewCompat.setOnApplyWindowInsetsListener(container) { view, insets ->
            val edges = insets.getInsets(
                WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout() or
                    WindowInsetsCompat.Type.ime(),
            )
            view.setPadding(edges.left, edges.top, edges.right, edges.bottom)
            WindowInsetsCompat.CONSUMED
        }
        applyTheme(false)
        setContentView(container)

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                webView.evaluateJavascript("window.onGxBack?.() === true") { handled ->
                    if (handled != "true" && !isDestroyed) {
                        if (webView.canGoBack()) webView.goBack() else moveTaskToBack(true)
                    }
                }
            }
        })

        val serviceIntent = Intent(this, CoreService::class.java)
        ContextCompat.startForegroundService(this, serviceIntent)
        bindService(serviceIntent, connection, Context.BIND_AUTO_CREATE)
    }

    private fun requestNotificationPermissionIfNeeded() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            if (ContextCompat.checkSelfPermission(
                    this,
                    Manifest.permission.POST_NOTIFICATIONS,
                ) != PackageManager.PERMISSION_GRANTED
            ) {
                notificationPermissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
            }
        }
    }

    override fun onDestroy() {
        try {
            unregisterReceiver(coreStoppedReceiver)
        } catch (_: Exception) {
        }
        coreService?.removeReadyListener(readyListener)
        if (bound) {
            unbindService(connection)
            bound = false
        }
        pendingFileCallback?.onReceiveValue(null)
        pendingFileCallback = null
        pendingExport = null
        webView.destroy()
        super.onDestroy()
    }
}
