package com.wotann.android.ui.workshop

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Card
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun WorkshopScreen() {
    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text("Workshop") },
            )
        },
    ) { padding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
                .padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
            horizontalAlignment = Alignment.Start,
        ) {
            Text("Agent runs")
            WorkshopCard("No active runs", "Start from Chat or the Quick Settings tile.")
            Text("Quick actions")
            WorkshopCard("Build", "Create a new implementation task.")
            WorkshopCard("Review", "Inspect recent agent edits before shipping.")
            WorkshopCard("Files", "Open the Android scratch editor for pasted code.")
        }
    }
}

@Composable
private fun WorkshopCard(title: String, subtitle: String) {
    Card(modifier = Modifier.fillMaxWidth()) {
        Column(modifier = Modifier.padding(16.dp)) {
            Text(title)
            Text(subtitle)
        }
    }
}
