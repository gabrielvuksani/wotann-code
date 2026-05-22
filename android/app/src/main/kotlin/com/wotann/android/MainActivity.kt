package com.wotann.android

import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.runtime.mutableStateOf
import androidx.core.splashscreen.SplashScreen.Companion.installSplashScreen
import com.wotann.android.ui.shell.MainShell
import com.wotann.android.ui.theme.WotannTheme
import dagger.hilt.android.AndroidEntryPoint

@AndroidEntryPoint
class MainActivity : ComponentActivity() {
    private val routeState = mutableStateOf("home")
    private val sharedTextState = mutableStateOf<String?>(null)

    override fun onCreate(savedInstanceState: Bundle?) {
        // Splash screen MUST be installed before super.onCreate.
        installSplashScreen()

        super.onCreate(savedInstanceState)

        // Edge-to-edge so the M3 nav surface can extend under the
        // system bars. The status-bar / nav-bar tinting is handled by
        // the Compose theme.
        enableEdgeToEdge()
        handleRouteIntent(intent)

        setContent {
            WotannTheme {
                MainShell(
                    initialRoute = routeState.value,
                    sharedText = sharedTextState.value,
                )
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleRouteIntent(intent)
    }

    private fun handleRouteIntent(intent: Intent?) {
        if (intent == null) return
        val explicitRoute = intent.getStringExtra(EXTRA_ROUTE)
        val routeFromUri = intent.data?.host?.takeIf { it.isNotBlank() }
        val sharedText = if (intent.action == Intent.ACTION_SEND) {
            intent.getStringExtra(Intent.EXTRA_TEXT)
        } else {
            null
        }
        sharedTextState.value = sharedText
        routeState.value = explicitRoute ?: routeFromUri ?: if (sharedText != null) "chat" else "home"
    }

    companion object {
        const val EXTRA_ROUTE = "com.wotann.android.extra.ROUTE"
    }
}
