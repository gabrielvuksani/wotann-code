package com.wotann.android.ui.settings

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.wotann.android.domain.providers.ProviderPickerState
import com.wotann.android.domain.providers.ProviderRepository
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch

@HiltViewModel
class ProviderPickerViewModel @Inject constructor(
    private val repository: ProviderRepository,
) : ViewModel() {
    val state: StateFlow<ProviderPickerState> = repository.observeState()

    init {
        refresh(force = false)
    }

    fun refresh(force: Boolean = true) {
        viewModelScope.launch {
            repository.refresh(force)
        }
    }

    fun selectProvider(providerId: String, modelId: String? = null) {
        viewModelScope.launch {
            repository.selectProvider(providerId, modelId)
        }
    }
}
