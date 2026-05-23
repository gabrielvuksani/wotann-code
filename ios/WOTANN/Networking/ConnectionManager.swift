import Foundation
import Combine
#if canImport(UIKit)
import UIKit
#endif

// MARK: - ConnectionManager

/// Manages the WebSocket connection lifecycle and pairing with the desktop WOTANN.
@MainActor
final class ConnectionManager: ObservableObject {
    @Published var isPaired = false
    @Published var isConnected = false
    @Published var connectionStatus: ConnectionStatus = .disconnected
    @Published var connectionMode: ConnectionMode = .offline
    @Published var pairedDevice: PairedDevice?
    @Published var reconnectCount = 0
    @Published var latencyMs: Double = 0
    @Published var forceOfflineMode = false
    @Published var connectionSecurity: ConnectionSecurity = .unknown
    @Published var encryptionWarning: String?
    @Published var remoteAccess: RemoteAccessInfo = .localOnly

    enum ConnectionSecurity: String {
        case encrypted = "Encrypted (AES-256-GCM)"
        case unencrypted = "Unencrypted"
        case unknown = "Unknown"

        /// Whether the connection security state warrants a user-visible warning.
        var isInsecure: Bool { self == .unencrypted }
    }

    let rpcClient = RPCClient()
    let ecdhManager = ECDHManager()
    private let keychainManager = KeychainManager()
    private let bonjourDiscovery = BonjourDiscovery()
    private var cancellables = Set<AnyCancellable>()
    private var latencyTimer: Timer?
    private var consecutiveLatencyFailures = 0
    private var authorizationRecoveryTask: Task<Bool, Never>?
    private var encryptionNegotiationTask: Task<Void, Never>?
    private var autoDiscoverySubscriptionInstalled = false
    private var pendingConnectionMode: ConnectionMode = .local
    private let pendingRemoteAccessURLKey = "wotann.pendingRemoteAccessURL"

    /// Whether outbound/inbound messages are being encrypted.
    /// Derives from the RPC client's ECDH state — single source of truth.
    var isEncrypted: Bool { rpcClient.isEncryptionActive }

    enum ConnectionStatus: String {
        case disconnected  = "Disconnected"
        case connecting    = "Connecting..."
        case connected     = "Connected"
        case pairing       = "Pairing..."
        case reconnecting  = "Reconnecting..."
        case remote        = "Remote Bridge"
        case error         = "Error"
    }

    enum ConnectionMode: String {
        case local   = "Local"
        case remote  = "Remote"
        case offline = "Offline"
        case queued  = "Queued"
    }

    struct RemoteEndpoint: Codable, Hashable, Identifiable {
        let kind: String
        let label: String
        let host: String
        let port: Int
        let scheme: String
        let path: String?
        let query: String?
        let url: String?

        var id: String { webSocketURL?.absoluteString ?? "\(scheme)://\(host):\(port)" }
        var useTLS: Bool { scheme.lowercased() == "wss" }
        var displayName: String { label.isEmpty ? kind : label }
        var webSocketURL: URL? {
            if let url,
               let parsed = URL(string: url),
               parsed.scheme == "ws" || parsed.scheme == "wss" {
                return parsed
            }

            var components = URLComponents()
            components.scheme = scheme
            components.host = host
            components.port = port
            if let path, !path.isEmpty {
                components.path = path.hasPrefix("/") ? path : "/\(path)"
            }
            if let query, !query.isEmpty {
                components.percentEncodedQuery = query
            }
            return components.url
        }
    }

    struct RemoteSetupOption: Codable, Hashable, Identifiable {
        let id: String
        let label: String
        let detail: String
        let command: String?
        let url: String?
        let recommended: Bool
    }

    struct RemoteAccessInfo: Codable, Hashable {
        let status: String
        let mode: String
        let message: String
        let endpoints: [RemoteEndpoint]
        let setupOptions: [RemoteSetupOption]

        var isReady: Bool { status == "ready" && !endpoints.isEmpty }
        var displayStatus: String { isReady ? "Off-WiFi Ready" : "Remote Setup Required" }

        static let localOnly = RemoteAccessInfo(
            status: "missing-endpoint",
            mode: "unconfigured",
            message: "No Tailscale or Cloudflare Tunnel endpoint is available. Add Tailscale or set ~/.wotann/remote-access.json so iOS has an off-WiFi endpoint.",
            endpoints: [],
            setupOptions: [
                RemoteSetupOption(
                    id: "tailscale",
                    label: "Tailscale private mesh",
                    detail: "Install Tailscale on the Mac and iPhone, sign into the same tailnet, then refresh WOTANN.",
                    command: nil,
                    url: "https://tailscale.com/download",
                    recommended: true
                ),
                RemoteSetupOption(
                    id: "cloudflare-tunnel",
                    label: "Cloudflare Tunnel",
                    detail: "Run a named Cloudflare Tunnel or quick tunnel to the companion WebSocket port, then save its HTTPS URL. WOTANN converts it to WSS for iOS.",
                    command: "printf '{\"cloudflareTunnelUrl\":\"https://your-tunnel.trycloudflare.com\"}\\n' > ~/.wotann/remote-access.json",
                    url: "https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/",
                    recommended: false
                ),
                RemoteSetupOption(
                    id: "configured-url",
                    label: "Bring your own remote URL",
                    detail: "Use a trusted free tunnel or reverse proxy, then save its URL to ~/.wotann/remote-access.json on the Mac.",
                    command: "printf '{\"remoteUrl\":\"wss://your-host.example\"}\\n' > ~/.wotann/remote-access.json",
                    url: nil,
                    recommended: false
                ),
            ]
        )
    }

    struct PairedDevice: Codable {
        let id: String
        let name: String
        let host: String
        let port: Int
        let pairedAt: Date
        let remoteEndpoints: [RemoteEndpoint]?
    }

    struct PairingInfo {
        let id: String
        let pin: String
        let nonce: String
        let host: String
        let port: Int
        let remoteEndpoints: [RemoteEndpoint]
        let remoteAccess: RemoteAccessInfo
    }

    private static let pairingConnectTimeoutSeconds: TimeInterval = 12
    private static let pairingConnectPollNanoseconds: UInt64 = 200_000_000

    init() {
        if ProcessInfo.processInfo.environment["WOTANN_UI_TEST_MODE"] == "1",
           ProcessInfo.processInfo.arguments.contains("-WOTANN_UI_TEST_BYPASS_ONBOARDING") {
            pairedDevice = PairedDevice(
                id: "ui-test-daemon",
                name: "UI Test Daemon",
                host: "127.0.0.1",
                port: 3849,
                pairedAt: .now,
                remoteEndpoints: []
            )
            isPaired = true
            isConnected = false
            forceOfflineMode = true
            connectionStatus = .disconnected
            connectionMode = .offline
            connectionSecurity = .unknown
            return
        }

        // Observe the full WebSocket state. A paired app should treat
        // connecting/reconnecting as a transient transport state, not as a
        // durable "offline" product mode.
        rpcClient.$connectionState
            .receive(on: DispatchQueue.main)
            .sink { [weak self] state in
                guard let self else { return }
                switch state {
                case .connected:
                    self.isConnected = true
                    self.connectionStatus = self.pendingConnectionMode == .remote ? .remote : .connected
                    self.connectionMode = self.pendingConnectionMode
                    self.consecutiveLatencyFailures = 0
                    self.startLatencyTracking()
                    // Re-establish ECDH encryption unconditionally on every (re)connect
                    if self.isPaired {
                        Task {
                            await self.negotiateEncryption()
                            // Sync config AFTER encryption is in place
                            await self.syncConfigFromDesktop()
                        }
                    } else {
                        // Not yet paired. Do not call authenticated RPCs until
                        // pair/pair.local returns a session auth token.
                    }
                case .connecting:
                    self.isConnected = false
                    if self.isPaired && self.connectionStatus == .reconnecting {
                        self.connectionStatus = .reconnecting
                    } else {
                        self.connectionStatus = .connecting
                    }
                    self.connectionMode = .offline
                    self.stopLatencyTracking()
                case .reconnecting(_):
                    if self.isPaired {
                        self.isConnected = false
                        self.connectionStatus = .reconnecting
                        self.connectionMode = .offline
                        self.stopLatencyTracking()
                    } else {
                        self.isConnected = false
                        self.connectionStatus = .disconnected
                        self.connectionMode = .offline
                        self.stopLatencyTracking()
                    }
                case .disconnected:
                    if self.isPaired {
                        self.isConnected = false
                        self.connectionStatus = .disconnected
                        self.connectionMode = .offline
                        self.reconnectCount += 1
                        self.stopLatencyTracking()
                    } else {
                        self.isConnected = false
                        self.connectionStatus = .disconnected
                        self.connectionMode = .offline
                        self.stopLatencyTracking()
                    }
                }
            }
            .store(in: &cancellables)

        // Restore pairing from keychain
        rpcClient.authToken = keychainManager.read(.sessionToken)
        if let data = keychainManager.read(.pairingData),
           let deviceData = data.data(using: .utf8),
           let device = try? JSONDecoder().decode(PairedDevice.self, from: deviceData) {
            pairedDevice = device
            isPaired = true
            connect(host: device.host, port: device.port)
        }
    }

    // MARK: - Pairing

    /// Parse a QR code payload: wotann://pair?id=<id>&pin=<pin>&host=<host>&port=<port>
    func parsePairingQR(_ qrString: String) -> PairingInfo? {
        guard let url = URL(string: qrString),
              url.scheme == "wotann",
              url.host == "pair",
              let components = URLComponents(url: url, resolvingAgainstBaseURL: false),
              let items = components.queryItems else {
            return nil
        }

        let dict = Dictionary(uniqueKeysWithValues: items.compactMap { item -> (String, String)? in
            guard let value = item.value else { return nil }
            return (item.name, value)
        })

        guard let id = dict["id"],
              let pin = dict["pin"],
              let nonce = dict["nonce"],
              let host = dict["host"],
              let portStr = dict["port"],
              let port = Int(portStr) else {
            return nil
        }

        let endpoints = Self.remoteEndpoints(fromJSONString: dict["remoteEndpoints"])
        let access = Self.remoteAccess(fromJSONString: dict["remoteAccess"], fallbackEndpoints: endpoints)

        return PairingInfo(
            id: id,
            pin: pin,
            nonce: nonce,
            host: host,
            port: port,
            remoteEndpoints: endpoints,
            remoteAccess: access
        )
    }

    /// Complete pairing with the desktop.
    func pair(with host: BonjourDiscovery.DiscoveredHost) async throws {
        do {
            let info = try await requestPairingOffer(host: host.host, port: Int(host.port))
            try await pair(with: info)
            return
        } catch {
            if !host.hasUsablePairingOffer {
                throw error
            }
        }

        guard let requestId = host.requestId, let pin = host.pin else {
            throw ConnectionError.invalidPairingOffer
        }
        try await pair(
            with: PairingInfo(
                id: requestId,
                pin: pin,
                nonce: host.nonce ?? "",
                host: host.host,
                port: Int(host.port),
                remoteEndpoints: [],
                remoteAccess: .localOnly
            )
        )
    }

    func pair(with info: PairingInfo) async throws {
        connectionStatus = .pairing
        let devicePairId = keychainManager.getDeviceId()
        var pairingMode: ConnectionMode = .local

        rpcClient.connect(host: info.host, port: info.port)
        do {
            try await waitForPairingSocket()
        } catch {
            guard await connectToFirstAvailableRemoteEndpoint(info.remoteEndpoints) != nil else {
                throw error
            }
            pairingMode = .remote
        }

        // QR and deep-link pairing carry a one-time request ID in `info.id`.
        // Bonjour/manual flows register a direct local session instead.
        if info.pin != "000000" {
            let response = try await rpcClient.send("pair", params: [
                "requestId": .string(info.id),
                "pin": .string(info.pin),
                "nonce": .string(info.nonce),
                "deviceName": .string(deviceName),
                "deviceId": .string(devicePairId),
            ])

            guard response.error == nil, response.result?.objectValue?["success"]?.boolValue != false else {
                connectionStatus = .error
                throw ConnectionError.pairingFailed
            }
            try storeAuthToken(from: response)
        } else {
            let response = try await rpcClient.send("pair.local", params: [
                "requestId": .string(info.id),
                "pin": .string(info.pin),
                "nonce": .string(info.nonce),
                "deviceName": .string(deviceName),
                "deviceId": .string(devicePairId),
            ])

            guard response.error == nil, response.result?.objectValue?["success"]?.boolValue != false else {
                connectionStatus = .error
                throw ConnectionError.pairingFailed
            }
            try storeAuthToken(from: response)
        }

        // ECDH key exchange with exponential-backoff retry up to 30s
        await negotiateEncryption(deviceId: devicePairId)

        let device = PairedDevice(
            id: devicePairId,
            name: "Desktop",
            host: info.host,
            port: info.port,
            pairedAt: .now,
            remoteEndpoints: info.remoteEndpoints
        )

        // Persist
        if let data = try? JSONEncoder().encode(device),
           let string = String(data: data, encoding: .utf8) {
            try? keychainManager.save(string, for: .pairingData)
        }

        pairedDevice = device
        remoteAccess = info.remoteAccess
        isPaired = true
        isConnected = true
        connectionStatus = .connected
        connectionMode = pairingMode

        await syncConfigFromDesktop()

        HapticService.shared.trigger(.pairingSuccess)
    }

    private func requestPairingOffer(host: String, port: Int) async throws -> PairingInfo {
        connectionStatus = .pairing
        rpcClient.connect(host: host, port: port)
        try await waitForPairingSocket()

        let response = try await rpcClient.send("pair.offer")
        guard response.error == nil,
              let offer = response.result?.objectValue,
              let requestId = offer["requestId"]?.stringValue ?? offer["id"]?.stringValue,
              let pin = offer["pin"]?.stringValue,
              let nonce = offer["nonce"]?.stringValue,
              !requestId.isEmpty,
              !pin.isEmpty,
              !nonce.isEmpty else {
            connectionStatus = .error
            throw ConnectionError.invalidPairingOffer
        }

        let offerHost = offer["host"]?.stringValue?.trimmingCharacters(in: .whitespacesAndNewlines)
        let offerPort = offer["port"]?.intValue
            ?? offer["port"]?.doubleValue.map(Int.init)
            ?? port
        let resolvedHost: String
        if let offerHost, !offerHost.isEmpty {
            resolvedHost = offerHost
        } else {
            resolvedHost = host
        }

        let endpoints = Self.remoteEndpoints(from: offer["remoteEndpoints"])
        let access = Self.remoteAccess(from: offer["remoteAccess"], fallbackEndpoints: endpoints)

        return PairingInfo(
            id: requestId,
            pin: pin,
            nonce: nonce,
            host: resolvedHost,
            port: offerPort,
            remoteEndpoints: endpoints,
            remoteAccess: access
        )
    }

    private static func remoteEndpoints(from value: RPCValue?) -> [RemoteEndpoint] {
        guard let entries = value?.arrayValue else { return [] }
        return entries.compactMap { entry in
            guard let object = entry.objectValue else { return nil }
            let rawURL = object["url"]?.stringValue?
                .trimmingCharacters(in: .whitespacesAndNewlines)
            let parsedURL = rawURL.flatMap(URL.init(string:))
            let host = object["host"]?.stringValue?.trimmingCharacters(in: .whitespacesAndNewlines)
                ?? parsedURL?.host
                ?? ""
            guard !host.isEmpty else { return nil }
            let scheme = (object["scheme"]?.stringValue
                ?? parsedURL?.scheme
                ?? "ws").lowercased()
            guard scheme == "ws" || scheme == "wss" else { return nil }
            let port = object["port"]?.intValue
                ?? object["port"]?.doubleValue.map(Int.init)
                ?? parsedURL?.port
                ?? (scheme == "wss" ? 443 : 80)
            let path = object["path"]?.stringValue
                ?? ((parsedURL?.path.isEmpty == false && parsedURL?.path != "/") ? parsedURL?.path : nil)
            let query = object["query"]?.stringValue ?? parsedURL?.query
            return RemoteEndpoint(
                kind: object["kind"]?.stringValue ?? "remote",
                label: object["label"]?.stringValue ?? "Remote",
                host: host,
                port: port,
                scheme: scheme,
                path: path,
                query: query,
                url: rawURL
            )
        }
    }

    private static func remoteEndpoints(fromJSONString value: String?) -> [RemoteEndpoint] {
        guard let value,
              let data = value.data(using: .utf8),
              let endpoints = try? JSONDecoder().decode([RemoteEndpoint].self, from: data) else {
            return []
        }
        return endpoints.filter { !$0.host.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
    }

    private static func remoteAccess(
        from value: RPCValue?,
        fallbackEndpoints: [RemoteEndpoint]
    ) -> RemoteAccessInfo {
        guard let object = value?.objectValue else {
            if fallbackEndpoints.isEmpty {
                return .localOnly
            }
            return RemoteAccessInfo(
                status: "ready",
                mode: remoteAccessMode(for: fallbackEndpoints),
                message: "Off-WiFi access is ready through a remote endpoint advertised by this daemon.",
                endpoints: fallbackEndpoints,
                setupOptions: RemoteAccessInfo.localOnly.setupOptions
            )
        }

        let endpoints = remoteEndpoints(from: object["endpoints"])
        let options = remoteSetupOptions(from: object["setupOptions"])
        return RemoteAccessInfo(
            status: object["status"]?.stringValue ?? (endpoints.isEmpty ? "missing-endpoint" : "ready"),
            mode: object["mode"]?.stringValue ?? (endpoints.isEmpty ? "unconfigured" : "configured-url"),
            message: object["message"]?.stringValue ?? RemoteAccessInfo.localOnly.message,
            endpoints: endpoints,
            setupOptions: options.isEmpty ? RemoteAccessInfo.localOnly.setupOptions : options
        )
    }

    private static func remoteAccess(
        fromJSONString value: String?,
        fallbackEndpoints: [RemoteEndpoint]
    ) -> RemoteAccessInfo {
        guard let value,
              let data = value.data(using: .utf8),
              let access = try? JSONDecoder().decode(RemoteAccessInfo.self, from: data) else {
            if fallbackEndpoints.isEmpty {
                return .localOnly
            }
            return RemoteAccessInfo(
                status: "ready",
                mode: remoteAccessMode(for: fallbackEndpoints),
                message: "Off-WiFi access is ready through remote endpoints embedded in the pairing code.",
                endpoints: fallbackEndpoints,
                setupOptions: RemoteAccessInfo.localOnly.setupOptions
            )
        }
        return access
    }

    private static func remoteAccessMode(for endpoints: [RemoteEndpoint]) -> String {
        if endpoints.contains(where: { $0.kind == "tailnet" }) {
            return "tailscale"
        }
        if endpoints.contains(where: { $0.kind == "cloudflare-tunnel" }) {
            return "cloudflare-tunnel"
        }
        return "configured-url"
    }

    private static func remoteSetupOptions(from value: RPCValue?) -> [RemoteSetupOption] {
        guard let entries = value?.arrayValue else { return [] }
        return entries.compactMap { entry in
            guard let object = entry.objectValue,
                  let id = object["id"]?.stringValue,
                  let label = object["label"]?.stringValue,
                  let detail = object["detail"]?.stringValue else {
                return nil
            }
            return RemoteSetupOption(
                id: id,
                label: label,
                detail: detail,
                command: object["command"]?.stringValue,
                url: object["url"]?.stringValue,
                recommended: object["recommended"]?.boolValue ?? false
            )
        }
    }

    private func waitForPairingSocket() async throws {
        let connectDeadline = Date().addingTimeInterval(Self.pairingConnectTimeoutSeconds)
        while Date() < connectDeadline {
            if rpcClient.isConnected {
                return
            }
            try await Task.sleep(nanoseconds: Self.pairingConnectPollNanoseconds)
        }

        connectionStatus = .error
        throw ConnectionError.timeout
    }

    // MARK: - Connection

    func connect(host: String, port: Int, useTLS: Bool = false, mode: ConnectionMode = .local) {
        pendingConnectionMode = mode
        if !(isPaired && connectionStatus == .reconnecting) {
            connectionStatus = .connecting
        }
        rpcClient.connect(host: host, port: port, useTLS: useTLS)
        // State updates happen via the rpcClient.$isConnected observer
    }

    func connect(endpoint: RemoteEndpoint, mode: ConnectionMode = .remote) {
        pendingConnectionMode = mode
        if !(isPaired && connectionStatus == .reconnecting) {
            connectionStatus = .connecting
        }
        if let url = endpoint.webSocketURL {
            rpcClient.connect(url: url)
        } else {
            rpcClient.connect(host: endpoint.host, port: endpoint.port, useTLS: endpoint.useTLS)
        }
    }

    func disconnect() {
        rpcClient.disconnect()
        stopLatencyTracking()
        connectionStatus = .disconnected
        connectionMode = .offline
        pendingConnectionMode = .local
        connectionSecurity = .unknown
        encryptionWarning = nil
        consecutiveLatencyFailures = 0
        encryptionNegotiationTask?.cancel()
        encryptionNegotiationTask = nil
    }

    /// Attempt to reconnect using saved pairing data.
    /// Tries the last local endpoint first, then daemon-synced remote endpoints.
    func reconnect() async {
        guard let device = pairedDevice else { return }
        connectionStatus = .reconnecting
        connectionMode = .offline

        // Try local WebSocket first
        connect(host: device.host, port: device.port)

        // Wait up to 5 seconds for local connection
        for _ in 0..<10 {
            try? await Task.sleep(nanoseconds: 500_000_000)
            if isConnected { return }
        }

        await connectToRemoteEndpoints(device.remoteEndpoints ?? [])
        if !isConnected {
            markConnectionUnavailable()
        }
    }

    /// Ensure there is a live transport before an interactive send. This
    /// avoids treating short WebSocket reconnect windows as user-visible
    /// offline mode.
    func ensureConnectedForRequest(timeout: TimeInterval = 6) async -> Bool {
        if rpcClient.isConnected {
            reconcileConnectedState()
            return true
        }

        guard isPaired else { return false }

        connectionStatus = .reconnecting
        autoDiscover()

        if let device = pairedDevice {
            connect(host: device.host, port: device.port)
        }

        let deadline = Date().addingTimeInterval(timeout)
        let startedAt = Date()
        var attemptedDiscoveryEndpoint: String?
        var attemptedRemoteEndpoints = false

        while Date() < deadline {
            if rpcClient.isConnected {
                reconcileConnectedState()
                return true
            }

            if let discovered = bonjourDiscovery.discoveredHosts.first {
                let endpoint = "\(discovered.host):\(discovered.port)"
                if attemptedDiscoveryEndpoint != endpoint {
                    attemptedDiscoveryEndpoint = endpoint
                    connectToDiscoveredHost(discovered)
                }
            }

            if !attemptedRemoteEndpoints,
               Date().timeIntervalSince(startedAt) > 2,
               let remoteEndpoints = pairedDevice?.remoteEndpoints,
               !remoteEndpoints.isEmpty {
                attemptedRemoteEndpoints = true
                await connectToRemoteEndpoints(remoteEndpoints, perEndpointTimeout: 1.5)
            }

            try? await Task.sleep(nanoseconds: 200_000_000)
        }

        markConnectionUnavailable()
        return false
    }

    func unpair() {
        disconnect()
        keychainManager.delete(.pairingData)
        keychainManager.delete(.sessionToken)
        keychainManager.delete(.sessionTokenExpiresAt)
        keychainManager.delete(.sessionTokenRotationDueAt)
        keychainManager.delete(.sharedSecret)
        pairedDevice = nil
        isPaired = false
        reconnectCount = 0
        connectionSecurity = .unknown
        connectionMode = .offline
        ecdhManager.rotateKeys()
        encryptionNegotiationTask?.cancel()
        encryptionNegotiationTask = nil
    }

    // MARK: - ECDH Encryption Negotiation

    /// Total wall-clock budget for ECDH negotiation before giving up.
    /// The desktop may still be finishing its own session setup on fresh connects,
    /// so we keep retrying with exponential backoff for up to this many seconds.
    private static let ecdhTotalBudgetSeconds: Double = 30

    /// Base delay between ECDH attempts (doubles each attempt, capped at budget).
    private static let ecdhBaseDelaySeconds: Double = 0.5

    /// Server-side encrypted WebSocket framing is not implemented yet. Keep the
    /// key exchange diagnostic path live, but do not flip RPCClient into binary
    /// AES-GCM frames until the daemon can decrypt requests and encrypt replies.
    private static let encryptedRPCFramingEnabled = false

    /// Attempt ECDH key exchange with the desktop, retrying with exponential
    /// backoff until the 30-second budget is exhausted. If the daemon returns
    /// a valid peer key before encrypted framing is implemented on both sides,
    /// record the diagnostic success but keep RPC transport in plaintext.
    /// - Parameter deviceId: Optional device ID for the exchange. Uses paired device ID if nil.
    private func negotiateEncryption(deviceId: String? = nil) async {
        if let existing = encryptionNegotiationTask {
            await existing.value
            return
        }

        let task = Task { @MainActor in
            await self.performEncryptionNegotiation(deviceId: deviceId)
        }
        encryptionNegotiationTask = task
        await task.value
        encryptionNegotiationTask = nil
    }

    private func performEncryptionNegotiation(deviceId: String? = nil) async {
        let pairId = deviceId ?? pairedDevice?.id ?? keychainManager.getDeviceId()
        var lastError: Error?
        let deadline = Date().addingTimeInterval(Self.ecdhTotalBudgetSeconds)
        var attempt = 1
        rpcClient.clearEncryption()
        _ = ecdhManager.rotateKeys()

        while Date() < deadline {
            do {
                let localPublicKey = ecdhManager.publicKeyData
                let keyExchangeResponse = try await rpcClient.send("security.keyExchange", params: [
                    "publicKey": .string(localPublicKey.base64EncodedString()),
                    "deviceId": .string(pairId),
                ])

                guard case .object(let obj) = keyExchangeResponse.result else {
                    lastError = NSError(
                        domain: "WOTANN.ECDH",
                        code: 1,
                        userInfo: [NSLocalizedDescriptionKey: "key exchange response did not contain a result object"]
                    )
                    print("[WOTANN] ECDH attempt \(attempt) failed: \(lastError?.localizedDescription ?? "invalid response")")
                    continue
                }

                if let serverError = obj["error"]?.stringValue {
                    lastError = NSError(
                        domain: "WOTANN.ECDH",
                        code: 2,
                        userInfo: [NSLocalizedDescriptionKey: serverError]
                    )
                    print("[WOTANN] ECDH attempt \(attempt) failed: \(serverError)")
                    continue
                }

                guard let peerKeyBase64 = obj["publicKey"]?.stringValue ?? obj["serverPublicKey"]?.stringValue else {
                    lastError = NSError(
                        domain: "WOTANN.ECDH",
                        code: 3,
                        userInfo: [NSLocalizedDescriptionKey: "key exchange response missing publicKey"]
                    )
                    print("[WOTANN] ECDH attempt \(attempt) failed: missing publicKey")
                    continue
                }

                guard let peerKeyData = Data(base64Encoded: peerKeyBase64) else {
                    lastError = NSError(
                        domain: "WOTANN.ECDH",
                        code: 4,
                        userInfo: [NSLocalizedDescriptionKey: "key exchange response publicKey was not valid base64"]
                    )
                    print("[WOTANN] ECDH attempt \(attempt) failed: invalid publicKey base64")
                    continue
                }

                try ecdhManager.completeKeyExchange(peerPublicKeyData: peerKeyData)

                if Self.encryptedRPCFramingEnabled {
                    rpcClient.setEncryption(ecdhManager)
                    connectionSecurity = .encrypted
                    encryptionWarning = nil
                    // Persist the derived key so background clients can
                    // rehydrate the same encrypted session.
                    if let keyData = ecdhManager.derivedKeyData {
                        try? keychainManager.save(keyData.base64EncodedString(), for: .sharedSecret)
                    }
                } else {
                    connectionSecurity = .unencrypted
                    encryptionWarning = "Local RPC encryption is not enabled because this daemon build does not support encrypted WebSocket frames yet."
                    keychainManager.delete(.sharedSecret)
                    print("[WOTANN] ECDH key exchange succeeded, but encrypted RPC framing is disabled; continuing over plaintext local RPC.")
                }
                return
            } catch {
                lastError = error
                print("[WOTANN] ECDH attempt \(attempt) failed: \(error.localizedDescription)")
            }

            // Exponential backoff: 0.5s, 1s, 2s, 4s, 8s, capped at remaining budget
            let uncapped = Self.ecdhBaseDelaySeconds * pow(2.0, Double(attempt - 1))
            let remaining = deadline.timeIntervalSince(Date())
            guard remaining > 0 else { break }
            let delay = min(uncapped, remaining)
            try? await Task.sleep(nanoseconds: UInt64(delay * 1_000_000_000))
            attempt += 1
        }

        // Budget exhausted — fall back to unencrypted with a warning
        rpcClient.clearEncryption()
        keychainManager.delete(.sharedSecret)
        connectionSecurity = .unencrypted
        encryptionWarning = "Encryption unavailable -- connection is not secured. Data is transmitted in plaintext."
        print("[WOTANN] ECDH key exchange failed after \(attempt) attempts over \(Int(Self.ecdhTotalBudgetSeconds))s: \(lastError?.localizedDescription ?? "unknown"). Connection is unencrypted.")
    }

    // MARK: - Config Auto-Sync

    /// Pull all config from the desktop and apply locally.
    /// Called automatically on every successful connection.
    /// This is the single source of truth — iOS never needs manual config entry
    /// for anything the desktop already has configured.
    func syncConfigFromDesktop() async {
        do {
            let response = try await rpcClient.send("config.sync")
            guard case .object(let config) = response.result else { return }

            let remoteEndpoints = Self.remoteEndpoints(from: config["remoteEndpoints"])
            remoteAccess = Self.remoteAccess(from: config["remoteAccess"], fallbackEndpoints: remoteEndpoints)
            if config["remoteEndpoints"] != nil {
                updatePairedDeviceRemoteEndpoints(remoteEndpoints)
            }

            // Apply provider and model from desktop
            if let provider = config["provider"]?.stringValue, !provider.isEmpty {
                syncedProvider = provider
            }
            if let model = config["model"]?.stringValue, !model.isEmpty {
                syncedModel = model
            }

            // Store desktop hostname for UI
            if let host = config["hostname"]?.stringValue {
                syncedDesktopHostname = host
            }

            await flushPendingRemoteAccessURLIfNeeded()
            print("[WOTANN] Config synced from desktop: remoteEndpoints=\(remoteEndpoints.count), provider=\(syncedProvider ?? "default")")
        } catch {
            if await recoverFromUnauthorized(error) {
                return
            }
            // Config sync is best-effort — don't block connection
            print("[WOTANN] Config sync failed (non-fatal): \(error.localizedDescription)")
        }
    }

    /// Persist an off-WiFi endpoint on the paired daemon from iOS.
    /// This keeps Settings functional: users can configure the remote bridge
    /// while still on the same network instead of copying a shell command.
    @discardableResult
    func configureRemoteAccess(url: String) async throws -> RemoteAccessInfo {
        let response = try await rpcClient.send("remote.access.configure", params: [
            "url": .string(url),
        ])
        if let error = response.error { throw error }
        if response.result?.objectValue?["success"]?.boolValue == false {
            let message = response.result?.objectValue?["error"]?.stringValue
                ?? "Remote endpoint configuration failed"
            throw RPCError(code: -32000, message: message)
        }

        let endpoints = Self.remoteEndpoints(from: response.result?.objectValue?["endpoints"])
        let access = Self.remoteAccess(from: response.result, fallbackEndpoints: endpoints)
        remoteAccess = access
        updatePairedDeviceRemoteEndpoints(access.endpoints)
        return access
    }

    func stageRemoteAccessURL(_ url: String) {
        let trimmed = url.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty {
            UserDefaults.standard.removeObject(forKey: pendingRemoteAccessURLKey)
        } else {
            UserDefaults.standard.set(trimmed, forKey: pendingRemoteAccessURLKey)
        }
    }

    private func flushPendingRemoteAccessURLIfNeeded() async {
        guard rpcClient.isConnected,
              let pending = UserDefaults.standard.string(forKey: pendingRemoteAccessURLKey),
              !pending.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
        do {
            _ = try await configureRemoteAccess(url: pending)
            UserDefaults.standard.removeObject(forKey: pendingRemoteAccessURLKey)
        } catch {
            print("[WOTANN] Pending remote access sync failed (will retry): \(error.localizedDescription)")
        }
    }

    /// Remove the persisted off-WiFi endpoint from the paired daemon.
    @discardableResult
    func clearRemoteAccessEndpoint() async throws -> RemoteAccessInfo {
        let response = try await rpcClient.send("remote.access.clear")
        if let error = response.error { throw error }

        let endpoints = Self.remoteEndpoints(from: response.result?.objectValue?["endpoints"])
        let access = Self.remoteAccess(from: response.result, fallbackEndpoints: endpoints)
        remoteAccess = access
        updatePairedDeviceRemoteEndpoints(access.endpoints)
        return access
    }

    /// Recover from a stale daemon session token without forcing the user back
    /// through QR scanning. This happens after daemon restarts when the paired
    /// device record survives but the old auth token no longer validates.
    func recoverFromUnauthorized(_ error: Error) async -> Bool {
        guard isUnauthorized(error), pairedDevice != nil else { return false }

        if let existing = authorizationRecoveryTask {
            return await existing.value
        }

        let task = Task { @MainActor in
            defer { self.authorizationRecoveryTask = nil }
            return await self.refreshPairingAfterUnauthorized()
        }
        authorizationRecoveryTask = task
        return await task.value
    }

    private func refreshPairingAfterUnauthorized() async -> Bool {
        guard let device = pairedDevice else { return false }

        rpcClient.authToken = nil
        keychainManager.delete(.sessionToken)
        connectionStatus = .pairing

        do {
            let info = try await requestPairingOffer(host: device.host, port: device.port)
            try await pair(with: info)
            consecutiveLatencyFailures = 0
            return true
        } catch {
            connectionStatus = .error
            print("[WOTANN] Session refresh after unauthorized failed: \(error.localizedDescription)")
            return false
        }
    }

    private func isUnauthorized(_ error: Error) -> Bool {
        if let rpcError = error as? RPCError {
            return rpcError.message.lowercased() == "unauthorized"
        }
        return error.localizedDescription.lowercased().contains("unauthorized")
    }

    /// Provider synced from desktop (nil = use local default).
    @Published var syncedProvider: String?
    /// Model synced from desktop (nil = use local default).
    @Published var syncedModel: String?
    /// Desktop hostname (for display in Settings).
    @Published var syncedDesktopHostname: String?

    // MARK: - Offline Queue Mode

    /// Called when a message is enqueued via OfflineQueueService.
    /// Transitions connectionMode to `.queued` so the UI reflects pending messages.
    func markQueued() {
        if !isConnected {
            connectionMode = .queued
        }
    }

    // MARK: - Bonjour Auto-Discovery

    /// Attempt to find the desktop via mDNS and connect automatically.
    func autoDiscover() {
        if !autoDiscoverySubscriptionInstalled {
            // Observe discovered hosts
            bonjourDiscovery.$discoveredHosts
                .receive(on: DispatchQueue.main)
                .sink { [weak self] hosts in
                    guard let self, self.isPaired, !self.rpcClient.isConnected, let first = hosts.first else { return }
                    self.connectToDiscoveredHost(first)
                }
                .store(in: &cancellables)
            autoDiscoverySubscriptionInstalled = true
        }

        if !bonjourDiscovery.isSearching {
            bonjourDiscovery.startDiscovery()
        }
    }

    private func connectToDiscoveredHost(_ host: BonjourDiscovery.DiscoveredHost) {
        updatePairedDeviceEndpoint(host: host.host, port: Int(host.port))
        connect(host: host.host, port: Int(host.port))
    }

    private func connectToRemoteEndpoints(
        _ endpoints: [RemoteEndpoint],
        perEndpointTimeout: TimeInterval = 2
    ) async {
        _ = await connectToFirstAvailableRemoteEndpoint(endpoints, perEndpointTimeout: perEndpointTimeout)
    }

    private func connectToFirstAvailableRemoteEndpoint(
        _ endpoints: [RemoteEndpoint],
        perEndpointTimeout: TimeInterval = 2
    ) async -> RemoteEndpoint? {
        for endpoint in endpoints {
            guard !rpcClient.isConnected else { return endpoint }
            connectionStatus = .remote
            connectionMode = .remote
            connect(endpoint: endpoint, mode: .remote)

            let deadline = Date().addingTimeInterval(perEndpointTimeout)
            while Date() < deadline {
                if rpcClient.isConnected {
                    reconcileConnectedState()
                    return endpoint
                }
                try? await Task.sleep(nanoseconds: 200_000_000)
            }
        }
        return nil
    }

    private func updatePairedDeviceEndpoint(host: String, port: Int) {
        guard let device = pairedDevice else { return }
        guard device.host != host || device.port != port else { return }

        let updated = PairedDevice(
            id: device.id,
            name: device.name,
            host: host,
            port: port,
            pairedAt: device.pairedAt,
            remoteEndpoints: device.remoteEndpoints
        )
        pairedDevice = updated
        savePairedDevice(updated)
    }

    private func updatePairedDeviceRemoteEndpoints(_ endpoints: [RemoteEndpoint]) {
        guard let device = pairedDevice else { return }
        guard device.remoteEndpoints != endpoints else { return }

        let updated = PairedDevice(
            id: device.id,
            name: device.name,
            host: device.host,
            port: device.port,
            pairedAt: device.pairedAt,
            remoteEndpoints: endpoints
        )
        pairedDevice = updated
        savePairedDevice(updated)
    }

    private func savePairedDevice(_ device: PairedDevice) {
        if let data = try? JSONEncoder().encode(device),
           let string = String(data: data, encoding: .utf8) {
            try? keychainManager.save(string, for: .pairingData)
        }
    }

    private func reconcileConnectedState() {
        if rpcClient.isConnected {
            isConnected = true
            connectionStatus = pendingConnectionMode == .remote ? .remote : .connected
            connectionMode = pendingConnectionMode
        }
    }

    private func markConnectionUnavailable() {
        guard !rpcClient.isConnected else {
            reconcileConnectedState()
            return
        }
        isConnected = false
        connectionStatus = .disconnected
        connectionMode = .offline
        pendingConnectionMode = .local
        stopLatencyTracking()
    }

    // MARK: - Latency Tracking

    private func startLatencyTracking() {
        stopLatencyTracking()
        latencyTimer = Timer.scheduledTimer(withTimeInterval: 10, repeats: true) { [weak self] _ in
            Task { @MainActor [weak self] in
                await self?.measureLatency()
            }
        }
    }

    private func stopLatencyTracking() {
        latencyTimer?.invalidate()
        latencyTimer = nil
    }

    /// Threshold of consecutive latency-check failures before forcing a reconnect.
    private static let latencyFailureThreshold = 2

    private func measureLatency() async {
        let start = Date()
        do {
            _ = try await rpcClient.send("status")
            latencyMs = Date().timeIntervalSince(start) * 1000
            // Success resets the failure counter
            consecutiveLatencyFailures = 0
        } catch {
            if await recoverFromUnauthorized(error) {
                latencyMs = 0
                consecutiveLatencyFailures = 0
                return
            }
            latencyMs = -1
            consecutiveLatencyFailures += 1
            print("[WOTANN] Latency check failed (\(consecutiveLatencyFailures)/\(Self.latencyFailureThreshold)): \(error.localizedDescription)")
            // After N consecutive failures the engine state is stale — force a reconnect
            if consecutiveLatencyFailures >= Self.latencyFailureThreshold {
                print("[WOTANN] Latency failure threshold reached — forcing reconnect")
                consecutiveLatencyFailures = 0
                rpcClient.disconnect()
            }
        }
    }

    // MARK: - Helpers

    private var deviceName: String {
        #if targetEnvironment(simulator)
        return "iPhone Simulator"
        #elseif canImport(UIKit)
        return UIDevice.current.name
        #else
        return ProcessInfo.processInfo.hostName
        #endif
    }

    private func storeAuthToken(from response: RPCResponse) throws {
        guard let token = response.result?.objectValue?["authToken"]?.stringValue,
              !token.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            throw ConnectionError.missingAuthToken
        }
        rpcClient.authToken = token
        try? keychainManager.save(token, for: .sessionToken)
        if let expiresAt = response.result?.objectValue?["authTokenExpiresAt"]?.stringValue {
            try? keychainManager.save(expiresAt, for: .sessionTokenExpiresAt)
        }
        if let rotationDueAt = response.result?.objectValue?["authTokenRotationDueAt"]?.stringValue {
            try? keychainManager.save(rotationDueAt, for: .sessionTokenRotationDueAt)
        }
    }

    enum ConnectionError: LocalizedError {
        case notConnected
        case pairingFailed
        case missingAuthToken
        case invalidPairingOffer
        case timeout

        var errorDescription: String? {
            switch self {
            case .notConnected:  return "Not connected to desktop"
            case .pairingFailed: return "Pairing failed"
            case .missingAuthToken: return "Desktop paired but did not return a session token"
            case .invalidPairingOffer: return "Desktop did not return a valid pairing offer"
            case .timeout:       return "Connection timed out"
            }
        }
    }
}
