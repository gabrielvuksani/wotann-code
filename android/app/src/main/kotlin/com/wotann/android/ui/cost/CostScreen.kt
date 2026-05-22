package com.wotann.android.ui.cost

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
fun CostScreen() {
    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text("Cost") },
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
            Text("Spend summary")
            CostCard("Today", "$0.00", "No bridge usage reported on this phone.")
            CostCard("This month", "$0.00", "Desktop cost tracker remains source of truth.")
            CostCard("Cap status", "No cap", "Set caps from desktop until mobile RPC config ships.")
        }
    }
}

@Composable
private fun CostCard(title: String, value: String, subtitle: String) {
    Card(modifier = Modifier.fillMaxWidth()) {
        Column(modifier = Modifier.padding(16.dp)) {
            Text(title)
            Text(value)
            Text(subtitle)
        }
    }
}
