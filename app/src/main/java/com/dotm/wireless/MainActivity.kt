package com.dotm.wireless

import android.Manifest
import android.graphics.Bitmap
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.os.Build
import android.os.Bundle
import android.view.KeyEvent
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.webkit.JavascriptInterface
import androidx.activity.OnBackPressedCallback
import androidx.appcompat.app.AppCompatActivity
import androidx.core.app.ActivityCompat

class MainActivity : AppCompatActivity() {

    private lateinit var webView: WebView
    private var loadFailed: Boolean = false
    private val esimManager = EsimManager { success, message ->
        runOnUiThread {
            webView.evaluateJavascript("handleEsimResponse($success, '$message')", null)
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)

        webView = findViewById(R.id.webView)
        webView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            databaseEnabled = true
            cacheMode = WebSettings.LOAD_DEFAULT
            mediaPlaybackRequiresUserGesture = false
            userAgentString = buildUserAgent(WebSettings.getDefaultUserAgent(this@MainActivity))
        }
        webView.webViewClient = AppWebViewClient()
        webView.addJavascriptInterface(WebAppInterface(this), "Android")

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (webView.canGoBack()) {
                    webView.goBack()
                } else {
                    isEnabled = false
                    onBackPressedDispatcher.onBackPressed()
                }
            }
        })

        loadStartUrl()
    }

    private fun loadStartUrl() {
        loadFailed = false
        if (isOnline()) {
            webView.loadUrl(BuildConfig.APP_BASE_URL)
        } else {
            showOfflinePage()
        }
    }

    private fun isOnline(): Boolean {
        val cm = getSystemService(CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return false
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            val network = cm.activeNetwork ?: return false
            val caps = cm.getNetworkCapabilities(network) ?: return false
            return caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
        }
        @Suppress("DEPRECATION")
        return cm.activeNetworkInfo?.isConnected == true
    }

    private fun showOfflinePage() {
        loadFailed = true
        webView.loadUrl("file:///android_asset/offline.html")
    }

    private fun buildUserAgent(defaultAgent: String): String {
        return "DOTMWireless/${BuildConfig.VERSION_NAME} " +
            "(Android ${Build.VERSION.SDK_INT}; Build/${BuildConfig.VERSION_CODE}) " +
            defaultAgent
    }

    private inner class AppWebViewClient : WebViewClient() {
        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
            return false
        }

        override fun onPageStarted(view: WebView?, url: String?, favicon: Bitmap?) {
            if (url != null && !url.startsWith("file:///android_asset/offline.html")) {
                loadFailed = false
            }
        }

        override fun onReceivedError(
            view: WebView?,
            request: WebResourceRequest?,
            error: WebResourceError?
        ) {
            if (request?.isForMainFrame == true && !loadFailed) {
                showOfflinePage()
            }
        }
    }

    inner class WebAppInterface(private val activity: MainActivity) {

        @JavascriptInterface
        fun requestPermissions() {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                ActivityCompat.requestPermissions(
                    activity,
                    arrayOf(Manifest.permission.READ_PHONE_STATE),
                    PERMISSION_REQUEST_CODE
                )
            }
        }

        @JavascriptInterface
        fun requestEsim() {
            esimManager.requestEsim(activity)
        }

        @JavascriptInterface
        fun retryConnection() {
            activity.runOnUiThread { activity.loadStartUrl() }
        }
    }

    companion object {
        private const val PERMISSION_REQUEST_CODE = 123
    }
}
