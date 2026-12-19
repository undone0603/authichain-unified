package com.authichain.agentz.pip

import android.app.Activity
import android.app.PictureInPictureParams
import android.os.Build
import android.os.Bundle
import android.util.Rational
import android.view.Gravity
import android.view.View
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView

/**
 * UI-only PiP shell. It intentionally has no network, remote-control, key,
 * session-verification, or production-runtime capability.
 */
class MainActivity : Activity() {
    private lateinit var status: TextView

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        render()
    }

    private fun render() {
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            setPadding(28, 28, 28, 28)
            setBackgroundColor(0xFF101010.toInt())
        }
        val title = TextView(this).apply {
            text = "AUTHICHAIN · AGENTZ"
            textSize = 20f
            setTextColor(0xFFE1BD55.toInt())
            gravity = Gravity.CENTER
        }
        status = TextView(this).apply {
            text = "SESSION OWNERSHIP: NOT PROVEN\nRUNTIME: HOLD\nREMOTE CONTROL: DISABLED"
            textSize = 14f
            setTextColor(0xFFFFFFFF.toInt())
            gravity = Gravity.CENTER
            setPadding(0, 24, 0, 24)
        }
        val pip = Button(this).apply {
            text = "Enter picture-in-picture"
            setOnClickListener { enterSafePip() }
        }
        val note = TextView(this).apply {
            text = "Prototype UI only. No authenticated session is connected."
            textSize = 12f
            setTextColor(0xFFBBBBBB.toInt())
            gravity = Gravity.CENTER
        }
        root.addView(title)
        root.addView(status)
        root.addView(pip)
        root.addView(note)
        setContentView(root)
    }

    private fun enterSafePip() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val params = PictureInPictureParams.Builder()
                .setAspectRatio(Rational(16, 9))
                .build()
            enterPictureInPictureMode(params)
        } else {
            status.text = "PICTURE-IN-PICTURE REQUIRES ANDROID 8.0+\nRUNTIME: HOLD"
        }
    }

    override fun onPictureInPictureModeChanged(
        isInPictureInPictureMode: Boolean,
        newConfig: android.content.res.Configuration
    ) {
        super.onPictureInPictureModeChanged(isInPictureInPictureMode, newConfig)
        if (isInPictureInPictureMode) {
            status.text = "SESSION: NOT PROVEN · HOLD"
        } else {
            status.text = "SESSION OWNERSHIP: NOT PROVEN\nRUNTIME: HOLD\nREMOTE CONTROL: DISABLED"
        }
    }
}
