import Foundation
#if canImport(FoundationModels)
import FoundationModels
#endif

/// On-device AI model service for iOS — 3-tier architecture for FULL offline capability.
///
/// Architecture (prioritized by speed and resource usage):
/// 1. Apple Foundation Models (iOS 26+) — free, zero-footprint, instant. Simple tasks.
/// 2. FunctionGemma 270M (~200MB) — action dispatch at 142 tok/s. Tool calling.
/// 3. Gemma 4 E2B (<1.5GB) — complex reasoning via MLX Swift. Full conversations.
/// 4. Cloud fallback — Gemini/Claude API when on-device can't handle it.
/// 5. OfflineQueueService — queue for later if all else fails.
///
/// When connected to KAIROS daemon, all requests route through desktop (primary path).
/// This service activates ONLY when the daemon is unreachable.
///
/// Frameworks:
/// - Apple Foundation Models: `import FoundationModels` (iOS 26+)
/// - MLX Swift: `import MLX, MLXLLM` (iOS 18+, Apple Silicon)
/// - llama.cpp: Swift SPM bindings for GGUF models (iOS 14+)

// MARK: - On-Device Model Configuration

struct OnDeviceModelConfig: Identifiable, Hashable {
    /// Model identifier for download/caching
    let modelId: String
    var id: String { modelId }
    /// User-facing model name
    let displayName: String
    /// Hugging Face repository (MLX-quantized variant)
    let hfRepo: String
    /// Short fit note for the picker
    let bestFor: String
    /// Approximate download size in bytes
    let downloadSize: Int64
    /// Approximate RAM usage in bytes
    let ramUsage: Int64
    /// Minimum iOS version required
    let minIOSVersion: Double

    static let gemma4E2B = OnDeviceModelConfig(
        modelId: "gemma-4-e2b-q4",
        displayName: "Gemma 4 E2B",
        hfRepo: "mlx-community/gemma-4-e2b-4bit",
        bestFor: "Full offline conversations",
        downloadSize: 2_000_000_000, // ~2GB
        ramUsage: 2_500_000_000,     // ~2.5GB
        minIOSVersion: 17.0
    )

    /// FunctionGemma 270M — ultra-fast action dispatch (142 tok/s on iPhone)
    /// Purpose-built for translating natural language into function/tool calls.
    /// Only 200MB — runs on any modern iPhone.
    static let functionGemma = OnDeviceModelConfig(
        modelId: "functiongemma-270m-q4",
        displayName: "FunctionGemma 270M",
        hfRepo: "google/functiongemma-270m-it",
        bestFor: "Fast local tool routing",
        downloadSize: 200_000_000,   // ~200MB
        ramUsage: 300_000_000,       // ~300MB
        minIOSVersion: 16.0
    )

    static let phi4Mini = OnDeviceModelConfig(
        modelId: "phi-4-mini-q4",
        displayName: "Phi 4 Mini",
        hfRepo: "mlx-community/Phi-4-mini-instruct-4bit",
        bestFor: "Balanced offline reasoning",
        downloadSize: 2_200_000_000,
        ramUsage: 2_800_000_000,
        minIOSVersion: 17.0
    )

    static let available: [OnDeviceModelConfig] = [
        .functionGemma,
        .gemma4E2B,
        .phi4Mini,
    ]
}

private enum OnDeviceModelDownloadError: LocalizedError {
    case missingRequiredFile(String)
    case missingWeights
    case invalidURL(String)

    var errorDescription: String? {
        switch self {
        case .missingRequiredFile(let filename):
            return "Could not download required model file: \(filename)"
        case .missingWeights:
            return "Required model weight files are missing. The model is not ready to run."
        case .invalidURL(let filename):
            return "Invalid Hugging Face URL for \(filename)"
        }
    }
}

// MARK: - On-Device Model Service

@MainActor
final class OnDeviceModelService: ObservableObject {
    @Published var isModelLoaded = false
    @Published var isDownloading = false
    @Published var downloadProgress: Double = 0
    @Published var isGenerating = false
    @Published var lastError: String?

    @Published private(set) var config: OnDeviceModelConfig
    private let offlineQueue: OfflineQueueService

    /// Public read of the active on-device model id (e.g.
    /// "gemma-4-e2b-q4"). ChatViewModel surfaces this in the message
    /// metadata so the user sees the actual model that produced the
    /// reply rather than a hardcoded label.
    var activeModelId: String { config.modelId }

    /// Public read of the active on-device model's HuggingFace repo,
    /// useful for any UI that surfaces "Model: gemma/gemma-4-e2b-it
    /// (offline, 2.6 GB)" line.
    var activeModelRepo: String { config.hfRepo }
    var availableModels: [OnDeviceModelConfig] { OnDeviceModelConfig.available }
    var selectedModelId: String { config.modelId }

    @MainActor
    init(config: OnDeviceModelConfig? = nil) {
        let stored = UserDefaults.standard.string(forKey: "selectedHuggingFaceLocalModel")
        self.config = config
            ?? OnDeviceModelConfig.available.first(where: { $0.modelId == stored })
            ?? .functionGemma
        self.offlineQueue = OfflineQueueService()
    }

    func selectModel(_ modelId: String) {
        guard let next = OnDeviceModelConfig.available.first(where: { $0.modelId == modelId }) else {
            return
        }
        config = next
        isModelLoaded = isModelDownloaded
        downloadProgress = 0
        lastError = nil
        UserDefaults.standard.set(next.modelId, forKey: "selectedHuggingFaceLocalModel")
    }

    /// Check if the device has enough resources to run on-device inference
    var canRunOnDevice: Bool {
        let totalRAM = ProcessInfo.processInfo.physicalMemory
        let availableRAM = totalRAM / 2 // Conservative: use at most half
        return Int64(availableRAM) >= config.ramUsage
    }

    /// Check if the model is already downloaded (looks for completion marker)
    var isModelDownloaded: Bool {
        let marker = modelCacheDirectory.appendingPathComponent(".wotann-model-ready")
        return FileManager.default.fileExists(atPath: marker.path)
    }

    /// Directory where the model is cached
    private var modelCacheDirectory: URL {
        let cacheDir = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first!
        return cacheDir.appendingPathComponent("wotann-models/\(config.modelId)")
    }

    /// Smart offline routing for on-device inference.
    ///
    /// Architecture: Daemon is PRIMARY for all AI. This method is ONLY called
    /// when the desktop daemon is unreachable (offline mode).
    ///
    /// Routing order (when offline):
    /// 1. If user has opted into on-device inference AND model is downloaded → run locally
    /// 2. If Apple Foundation Models available (iOS 26+) AND user opted in → use AFM
    /// 3. Otherwise → queue for delivery when desktop reconnects
    ///
    /// The `enableOnDeviceInference` flag is controlled by Settings > Voice & AI.
    func generate(prompt: String, systemPrompt: String = "", enableOnDeviceInference: Bool = false) async -> String {

        // If user hasn't opted in, always queue for desktop
        guard enableOnDeviceInference else {
            offlineQueue.enqueue(prompt: prompt)
            return "[Queued for desktop — will deliver when connection resumes]"
        }

        // Check hardware requirements
        guard canRunOnDevice else {
            offlineQueue.enqueue(prompt: prompt)
            return "[Queued — device doesn't have enough RAM for on-device inference (\(config.ramUsage / 1_000_000_000)GB required)]"
        }

        isGenerating = true
        defer { isGenerating = false }

        // Tier 1: Downloaded MLX model (if available and user opted in)
        #if canImport(MLXLLM)
        if isModelDownloaded {
            do {
                let modelURL = modelCacheDirectory
                let configuration = ModelConfiguration(directory: modelURL)
                let model = try await LLMModelFactory.shared.load(configuration: configuration)

                var fullPrompt = ""
                if !systemPrompt.isEmpty {
                    fullPrompt += "<start_of_turn>system\n\(systemPrompt)<end_of_turn>\n"
                }
                fullPrompt += "<start_of_turn>user\n\(prompt)<end_of_turn>\n<start_of_turn>model\n"

                let result = try await model.generate(
                    prompt: fullPrompt,
                    parameters: .init(temperature: 0.7, topP: 0.95, maxTokens: 2048)
                )
                return result.output
            } catch {
                lastError = error.localizedDescription
                // Fall through to next tier
            }
        }
        #endif

        // Tier 2: Apple Foundation Models (iOS 26+) — zero-download fallback
        // Only compiles when building with iOS 26+ SDK (FoundationModels framework)
        #if canImport(FoundationModels)
        if #available(iOS 26, *) {
            do {
                let session = LanguageModelSession()
                let response = try await session.respond(to: prompt)
                return response.content
            } catch {
                lastError = error.localizedDescription
                // Fall through to queue
            }
        }
        #endif

        // Tier 3: Queue for desktop delivery
        offlineQueue.enqueue(prompt: prompt)
        return "[Queued for desktop — on-device models unavailable. Will deliver when connection resumes.]"
    }

    /// Download the model for offline use from Hugging Face.
    /// Downloads metadata first, discovers actual shard names from the safetensors
    /// index when present, then only marks the model ready after all required
    /// weight files exist locally.
    func downloadModel() async throws {
        guard !isDownloading else { return }
        isDownloading = true
        downloadProgress = 0
        lastError = nil

        defer { isDownloading = false }

        let modelDir = modelCacheDirectory
        try FileManager.default.createDirectory(at: modelDir, withIntermediateDirectories: true)

        let baseURL = "https://huggingface.co/\(config.hfRepo)/resolve/main"
        let indexFilename = "model.safetensors.index.json"
        let metadataFiles = ["config.json", "tokenizer.json", "tokenizer_config.json"]
        let estimatedTotalSteps = Double(metadataFiles.count + 2)
        var completedSteps = 0

        func advanceProgress() {
            completedSteps += 1
            downloadProgress = min(0.95, Double(completedSteps) / estimatedTotalSteps)
        }

        for filename in metadataFiles {
            let ok = try await downloadFile(
                filename,
                baseURL: baseURL,
                destinationDirectory: modelDir,
                required: filename != "tokenizer_config.json"
            )
            if !ok && filename != "tokenizer_config.json" {
                throw OnDeviceModelDownloadError.missingRequiredFile(filename)
            }
            advanceProgress()
        }

        _ = try await downloadFile(
            indexFilename,
            baseURL: baseURL,
            destinationDirectory: modelDir,
            required: false
        )
        advanceProgress()

        let indexPath = modelDir.appendingPathComponent(indexFilename)
        let weightFiles = parseWeightFilenames(from: indexPath)
        let weightsToDownload = weightFiles.isEmpty ? ["model.safetensors"] : weightFiles

        var downloadedWeightCount = 0
        for filename in weightsToDownload {
            let ok = try await downloadFile(
                filename,
                baseURL: baseURL,
                destinationDirectory: modelDir,
                required: true
            )
            if !ok {
                throw OnDeviceModelDownloadError.missingRequiredFile(filename)
            }
            if ok { downloadedWeightCount += 1 }
            downloadProgress = min(
                0.98,
                0.80 + (0.18 * Double(downloadedWeightCount) / Double(max(weightsToDownload.count, 1)))
            )
        }

        guard downloadedWeightCount == weightsToDownload.count,
              hasRequiredWeightFiles(weightsToDownload, in: modelDir) else {
            throw OnDeviceModelDownloadError.missingWeights
        }

        let markerPath = modelDir.appendingPathComponent(".wotann-model-ready")
        try "Downloaded \(config.modelId) from \(config.hfRepo)".write(to: markerPath, atomically: true, encoding: .utf8)
        downloadProgress = 1.0
        isModelLoaded = true
    }

    private func downloadFile(
        _ filename: String,
        baseURL: String,
        destinationDirectory: URL,
        required: Bool
    ) async throws -> Bool {
        guard let url = URL(string: "\(baseURL)/\(filename)") else {
            throw OnDeviceModelDownloadError.invalidURL(filename)
        }
        let destPath = destinationDirectory.appendingPathComponent(filename)

        if FileManager.default.fileExists(atPath: destPath.path) {
            return true
        }

        do {
            let (tempURL, response) = try await URLSession.shared.download(from: url)
            guard let httpResponse = response as? HTTPURLResponse, httpResponse.statusCode == 200 else {
                if required { lastError = "Missing required file: \(filename)" }
                return false
            }

            if FileManager.default.fileExists(atPath: destPath.path) {
                try FileManager.default.removeItem(at: destPath)
            }
            try FileManager.default.moveItem(at: tempURL, to: destPath)
            return true
        } catch {
            lastError = "Failed to download \(filename): \(error.localizedDescription)"
            if required { throw error }
            return false
        }
    }

    private func parseWeightFilenames(from indexPath: URL) -> [String] {
        guard FileManager.default.fileExists(atPath: indexPath.path),
              let indexData = try? Data(contentsOf: indexPath),
              let index = try? JSONSerialization.jsonObject(with: indexData) as? [String: Any],
              let weightMap = index["weight_map"] as? [String: String] else {
            return []
        }
        return Array(Set(weightMap.values)).sorted()
    }

    private func hasRequiredWeightFiles(_ filenames: [String], in directory: URL) -> Bool {
        filenames.allSatisfy { filename in
            FileManager.default.fileExists(
                atPath: directory.appendingPathComponent(filename).path
            )
        }
    }

    /// Remove downloaded model to free storage
    func deleteModel() throws {
        let modelDir = modelCacheDirectory
        if FileManager.default.fileExists(atPath: modelDir.path) {
            try FileManager.default.removeItem(at: modelDir)
        }
        isModelLoaded = false
    }

    /// Get the estimated storage impact
    var storageEstimate: String {
        let gb = Double(config.downloadSize) / 1_000_000_000
        return String(format: "%.1f GB", gb)
    }
}

// MARK: - OfflineQueueService Convenience

extension OnDeviceModelService {
    /// Convenience to queue a prompt via the offline service
    private func queueForLater(_ prompt: String) {
        offlineQueue.enqueue(prompt: prompt)
    }
}
