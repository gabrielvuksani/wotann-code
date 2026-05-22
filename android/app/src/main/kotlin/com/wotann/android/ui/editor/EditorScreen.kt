package com.wotann.android.ui.editor

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Button
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun EditorScreen() {
    var buffer by rememberSaveable {
        mutableStateOf(
            """
            // WOTANN scratch buffer
            // Paste code here, review it on-device, then send it through Chat.
            """.trimIndent(),
        )
    }
    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text("Editor") },
            )
        },
    ) { padding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
                .padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Text("Scratch editor")
            OutlinedTextField(
                value = buffer,
                onValueChange = { buffer = it },
                modifier = Modifier
                    .fillMaxWidth()
                    .weight(1f),
                label = { Text("Code or notes") },
                supportingText = { Text("${buffer.lines().size} lines") },
            )
            Button(
                onClick = { buffer = buffer.trimEnd() + "\n\n// Reviewed in WOTANN Android." },
                enabled = buffer.isNotBlank(),
            ) {
                Text("Append review marker")
            }
            Text(
                "Bridge-backed file open/save will attach here once shared RPC schemas land.",
            )
        }
    }
}
