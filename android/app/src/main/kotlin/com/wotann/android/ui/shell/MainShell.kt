package com.wotann.android.ui.shell

import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Build
import androidx.compose.material.icons.filled.ChatBubble
import androidx.compose.material.icons.filled.Home
import androidx.compose.material.icons.filled.Person
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.material3.adaptive.navigationsuite.NavigationSuiteScaffold
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.graphics.vector.ImageVector
import com.wotann.android.ui.chat.ChatScreen
import com.wotann.android.ui.settings.SettingsScreen
import com.wotann.android.ui.workshop.WorkshopScreen

/**
 * The four top-level destinations. Order matches the iOS spec: Home
 * (Chat) → Editor → Workshop → You (Settings).
 *
 * Why "Chat" is at the Home tab: the iOS app uses Home as the
 * default entry point and Chat is the most-used surface, so we
 * wire Home → ChatScreen and reserve a future "Home dashboard" for
 * a later phase.
 */
private enum class MainTab(
    val label: String,
    val icon: ImageVector,
) {
    Home("Home", Icons.Filled.Home),
    Chat("Chat", Icons.Filled.ChatBubble),
    Work("Work", Icons.Filled.Build),
    You("You", Icons.Filled.Person),
}

@Composable
fun MainShell(
    initialRoute: String = "home",
    sharedText: String? = null,
) {
    var currentTab by rememberSaveable(initialRoute) { mutableStateOf(tabForRoute(initialRoute)) }

    NavigationSuiteScaffold(
        navigationSuiteItems = {
            MainTab.entries.forEach { tab ->
                item(
                    selected = tab == currentTab,
                    onClick = { currentTab = tab },
                    icon = { Icon(tab.icon, contentDescription = tab.label) },
                    label = { Text(tab.label) },
                )
            }
        },
    ) {
        when (currentTab) {
            MainTab.Home -> ChatScreen(initialPrompt = sharedText)
            MainTab.Chat -> ChatScreen(initialPrompt = sharedText)
            MainTab.Work -> WorkshopScreen()
            MainTab.You -> SettingsScreen()
        }
    }
}

private fun tabForRoute(route: String): MainTab =
    when (route.lowercase()) {
        "chat", "home" -> MainTab.Home
        "work", "workshop", "task" -> MainTab.Work
        "you", "settings" -> MainTab.You
        else -> MainTab.Home
    }
