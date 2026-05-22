import Foundation
import Network

// MARK: - BonjourDiscovery

/// Discovers WOTANN desktop instances on the local network via Bonjour/mDNS.
/// Zero-config: phone finds desktop automatically on same WiFi.
@MainActor
class BonjourDiscovery: ObservableObject {
    @Published var discoveredHosts: [DiscoveredHost] = []
    @Published var isSearching = false

    private var browser: NWBrowser?
    private var resolveConnections: [UUID: NWConnection] = [:]

    struct DiscoveredHost: Identifiable, Hashable {
        let id: UUID
        let name: String
        let host: String
        let port: UInt16
        let requestId: String?
        let pin: String?
        let nonce: String?
        let expiresAt: Date?
        let discoveredAt: Date

        var hasUsablePairingOffer: Bool {
            guard let requestId, !requestId.isEmpty, let pin, !pin.isEmpty, let nonce, !nonce.isEmpty else { return false }
            guard let expiresAt else { return true }
            return expiresAt > Date()
        }

        init(
            id: UUID = UUID(),
            name: String,
            host: String,
            port: UInt16,
            requestId: String? = nil,
            pin: String? = nil,
            nonce: String? = nil,
            expiresAt: Date? = nil,
            discoveredAt: Date = Date()
        ) {
            self.id = id
            self.name = name
            self.host = host
            self.port = port
            self.requestId = requestId
            self.pin = pin
            self.nonce = nonce
            self.expiresAt = expiresAt
            self.discoveredAt = discoveredAt
        }
    }

    /// Start browsing for WOTANN services on the local network.
    func startDiscovery() {
        isSearching = true
        discoveredHosts = []
        cancelAllResolves()

        // Browse for WOTANN's Bonjour service type
        let params = NWParameters()
        params.includePeerToPeer = true

        browser = NWBrowser(for: .bonjour(type: "_wotann._tcp", domain: nil), using: params)

        browser?.browseResultsChangedHandler = { [weak self] results, _ in
            Task { @MainActor in
                guard let self else { return }
                for result in results {
                    self.resolveEndpoint(result)
                }
            }
        }

        browser?.stateUpdateHandler = { [weak self] state in
            Task { @MainActor in
                switch state {
                case .ready:
                    break // Browsing
                case .failed, .cancelled:
                    self?.isSearching = false
                default:
                    break
                }
            }
        }

        browser?.start(queue: .main)

        // Auto-stop after 10 seconds
        Task {
            try? await Task.sleep(for: .seconds(10))
            await MainActor.run {
                self.stopDiscovery()
            }
        }
    }

    /// Resolve a Bonjour service endpoint to an actual IP address and port
    /// by creating a temporary NWConnection and inspecting its resolved path.
    private func resolveEndpoint(_ result: NWBrowser.Result) {
        let endpoint = result.endpoint
        guard case .service(let name, _, _, _) = endpoint else { return }

        if let txtHost = Self.txtValue("host", from: result),
           let txtPortString = Self.txtValue("port", from: result),
           let txtPort = UInt16(txtPortString) {
            addDiscoveredHost(
                name: name,
                host: txtHost,
                port: txtPort,
                requestId: Self.txtValue("requestId", from: result),
                pin: Self.txtValue("pin", from: result),
                nonce: Self.txtValue("nonce", from: result),
                expiresAt: Self.txtDate("expiresAt", from: result)
            )
            return
        }

        let resolveId = UUID()
        let connection = NWConnection(to: endpoint, using: .tcp)

        resolveConnections[resolveId] = connection

        connection.stateUpdateHandler = { [weak self] state in
            Task { @MainActor in
                guard let self else { return }
                switch state {
                case .ready:
                    // Extract the resolved IP and port from the connection path
                    if let resolvedEndpoint = connection.currentPath?.remoteEndpoint,
                       case .hostPort(let host, let port) = resolvedEndpoint {
                        if let hostString = Self.resolvedHostString(host) {
                            self.addDiscoveredHost(name: name, host: hostString, port: port.rawValue)
                        }
                    }

                    // Clean up the resolve connection
                    connection.cancel()
                    self.resolveConnections.removeValue(forKey: resolveId)

                case .failed, .cancelled:
                    self.resolveConnections.removeValue(forKey: resolveId)

                default:
                    break
                }
            }
        }

        connection.start(queue: .main)
    }

    /// Stop browsing.
    func stopDiscovery() {
        browser?.cancel()
        browser = nil
        cancelAllResolves()
        isSearching = false
    }

    /// Cancel all in-flight resolve connections.
    private func cancelAllResolves() {
        for (_, connection) in resolveConnections {
            connection.cancel()
        }
        resolveConnections.removeAll()
    }

    private func addDiscoveredHost(
        name: String,
        host: String,
        port: UInt16,
        requestId: String? = nil,
        pin: String? = nil,
        nonce: String? = nil,
        expiresAt: Date? = nil
    ) {
        let trimmedHost = Self.normalizedHost(host)
        guard Self.isUsableRemoteHost(trimmedHost) else { return }
        if let existingIndex = discoveredHosts.firstIndex(where: { $0.name == name }) {
            let existing = discoveredHosts[existingIndex]
            discoveredHosts[existingIndex] = DiscoveredHost(
                id: existing.id,
                name: name,
                host: trimmedHost,
                port: port,
                requestId: requestId ?? existing.requestId,
                pin: pin ?? existing.pin,
                nonce: nonce ?? existing.nonce,
                expiresAt: expiresAt ?? existing.expiresAt,
                discoveredAt: Date()
            )
            return
        }

        discoveredHosts.append(
            DiscoveredHost(
                name: name,
                host: trimmedHost,
                port: port,
                requestId: requestId,
                pin: pin,
                nonce: nonce,
                expiresAt: expiresAt,
                discoveredAt: Date()
            )
        )
    }

    private static func txtValue(_ key: String, from result: NWBrowser.Result) -> String? {
        guard case .bonjour(let record) = result.metadata,
              let value = record.dictionary[key],
              !value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            return nil
        }
        return value
    }

    private static func txtDate(_ key: String, from result: NWBrowser.Result) -> Date? {
        guard let value = txtValue(key, from: result) else { return nil }
        return ISO8601DateFormatter().date(from: value)
    }

    private static func resolvedHostString(_ host: NWEndpoint.Host) -> String? {
        switch host {
        case .ipv4(let addr):
            return normalizedHost("\(addr)")
        case .ipv6(let addr):
            let value = normalizedHost("\(addr)")
            if value.hasPrefix("fe80") || value.hasPrefix("::1") {
                return nil
            }
            return value
        case .name(let hostname, _):
            return normalizedHost(hostname)
        @unknown default:
            return normalizedHost("\(host)")
        }
    }

    private static func normalizedHost(_ host: String) -> String {
        let trimmed = host.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let percentIndex = trimmed.firstIndex(of: "%") else {
            return trimmed
        }
        return String(trimmed[..<percentIndex])
    }

    private static func isUsableRemoteHost(_ host: String) -> Bool {
        let normalized = host.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !normalized.isEmpty else { return false }
        return normalized != "127.0.0.1"
            && normalized != "localhost"
            && normalized != "::1"
            && normalized != "0.0.0.0"
    }

    /// Connect to a discovered host.
    func connect(to host: DiscoveredHost) -> (String, UInt16) {
        return (host.host, host.port)
    }
}
