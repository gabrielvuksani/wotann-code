package com.wotann.android.services

import android.content.Intent
import android.nfc.NdefMessage
import android.nfc.NfcAdapter
import java.nio.charset.Charset

interface NfcService {
    /**
     * Parse a pairing payload out of an incoming NFC intent. Returns
     * null if the intent doesn't carry a valid WOTANN payload.
     */
    fun extractPairingPayload(intent: Intent): String?
}

class AndroidNfcService : NfcService {
    @Suppress("DEPRECATION")
    override fun extractPairingPayload(intent: Intent): String? {
        if (intent.action != NfcAdapter.ACTION_NDEF_DISCOVERED) return null
        val messages: List<NdefMessage> = intent.getParcelableArrayExtra(NfcAdapter.EXTRA_NDEF_MESSAGES)
            ?.filterIsInstance<NdefMessage>()
            ?: emptyList()
        for (message in messages) {
            for (record in message.records) {
                val text = decodeNdefPayload(record.payload) ?: continue
                if (text.startsWith("wotann://pair")) return text
            }
        }
        return intent.dataString?.takeIf { it.startsWith("wotann://pair") }
    }

    private fun decodeNdefPayload(payload: ByteArray): String? {
        if (payload.isEmpty()) return null
        val status = payload[0].toInt()
        val languageLength = status and 0x3F
        val encoding = if ((status and 0x80) == 0) Charsets.UTF_8 else Charset.forName("UTF-16")
        if (payload.size <= languageLength + 1) return null
        return payload.copyOfRange(languageLength + 1, payload.size).toString(encoding)
    }
}
