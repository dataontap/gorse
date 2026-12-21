package com.dotm.wireless

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.telephony.TelephonyManager
import androidx.core.content.ContextCompat
import okhttp3.Callback
import okhttp3.Call
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import org.json.JSONObject
import java.io.IOException

class EsimManager(private val callback: (Boolean, String) -> Unit) {

    private val client = OkHttpClient()
    private val API_URL = "${BuildConfig.API_BASE_URL}/imei"

    private fun checkPermission(context: Context): Boolean {
        return ContextCompat.checkSelfPermission(
            context,
            Manifest.permission.READ_PHONE_STATE
        ) == PackageManager.PERMISSION_GRANTED
    }

    @SuppressLint("HardwareIds")
    fun requestEsim(context: Context) {
        if (!checkPermission(context)) {
            callback(false, "Permission not granted")
            return
        }

        try {
            val telephonyManager = context.getSystemService(Context.TELEPHONY_SERVICE) as TelephonyManager

            val imei1 = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                telephonyManager.getImei(0)
            } else {
                @Suppress("DEPRECATION")
                telephonyManager.deviceId
            }

            val imei2 = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                try { telephonyManager.getImei(1) } catch (e: Exception) { null }
            } else null

            val json = JSONObject().apply {
                put("imei1", imei1)
                imei2?.let { put("imei2", it) }
            }

            val mediaType = "application/json".toMediaType()
            val body = json.toString().toRequestBody(mediaType)

            val request = Request.Builder()
                .url(API_URL)
                .addHeader("X-App-Version", BuildConfig.VERSION_NAME)
                .addHeader("X-Build-Number", BuildConfig.VERSION_CODE.toString())
                .post(body)
                .build()

            client.newCall(request).enqueue(object : Callback {
                override fun onFailure(call: Call, e: IOException) {
                    callback(false, "Network error: ${e.message}")
                }

                override fun onResponse(call: Call, response: Response) {
                    val responseData = JSONObject(response.body?.string() ?: "{}")
                    if (response.isSuccessful) {
                        callback(true, responseData.optString("message", "Success"))
                    } else {
                        callback(false, responseData.optString("message", "Error"))
                    }
                }
            })

        } catch (e: Exception) {
            callback(false, "Error: ${e.message}")
        }
    }
}
