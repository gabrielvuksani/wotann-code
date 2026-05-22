package com.wotann.android

import android.app.Application
import dagger.hilt.android.HiltAndroidApp

/**
 * Boot class. Hilt rewrites this at compile time to inject the DI
 * graph. The class itself stays minimal — heavy init goes in lazy
 * Hilt providers, not in onCreate().
 */
@HiltAndroidApp
class WotannApplication : Application()
