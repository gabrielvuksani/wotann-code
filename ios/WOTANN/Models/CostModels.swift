import Foundation

// MARK: - CostSnapshot

/// A point-in-time snapshot of cost data from the desktop instance.
struct CostSnapshot: Codable {
    let todayTotal: Double
    let weekTotal: Double
    let monthTotal: Double
    let sessionTotal: Double
    let weeklyBudget: Double
    let byProvider: [ProviderCost]
    let byDay: [DayCost]
    let updatedAt: Date

    var budgetRemaining: Double {
        max(0, weeklyBudget - weekTotal)
    }

    var budgetPercent: Double {
        guard weeklyBudget > 0 else { return 0 }
        return min(1.0, weekTotal / weeklyBudget)
    }

    static let empty = CostSnapshot(
        todayTotal: 0,
        weekTotal: 0,
        monthTotal: 0,
        sessionTotal: 0,
        weeklyBudget: 50.0,
        byProvider: [],
        byDay: [],
        updatedAt: .now
    )
}

// MARK: - ProviderCost

struct ProviderCost: Identifiable, Codable, Hashable {
    var id: String { name }
    let name: String
    let amount: Double
    let requestCount: Int
}

// MARK: - DayCost

struct DayCost: Identifiable, Codable {
    var id: String { date }
    let date: String
    let amount: Double
}

// MARK: - MemoryResult

struct MemoryResult: Identifiable, Codable {
    let id: UUID
    let content: String
    let type: String
    let relevance: Double
    let timestamp: Date
}

// MARK: - Mem0

struct Mem0Fact: Identifiable, Codable, Hashable {
    let id: String
    let text: String
    let sourceTurn: Int
    let entities: [String]
    let timestamp: Date

    init?(rpcObject object: [String: RPCValue]) {
        guard let id = object["id"]?.stringValue,
              let text = object["text"]?.stringValue else {
            return nil
        }
        self.id = id
        self.text = text
        self.sourceTurn = object["sourceTurn"]?.intValue ?? 0
        self.entities = (object["entities"]?.arrayValue ?? []).compactMap { $0.stringValue }
        self.timestamp = Mem0Fact.decodeTimestamp(object["timestamp"])
    }

    private static func decodeTimestamp(_ value: RPCValue?) -> Date {
        guard let value else { return .now }
        if let iso = value.stringValue, let date = ISO8601DateFormatter().date(from: iso) {
            return date
        }
        if let ms = value.intValue {
            return Date(timeIntervalSince1970: Double(ms) / 1000.0)
        }
        if let ms = value.doubleValue {
            return Date(timeIntervalSince1970: ms / 1000.0)
        }
        return .now
    }
}

struct Mem0Retrieval: Identifiable, Codable, Hashable {
    var id: String { fact.id }
    let fact: Mem0Fact
    let score: Double
    let components: [String: Double]

    init?(rpcObject object: [String: RPCValue]) {
        guard let factObject = object["fact"]?.objectValue,
              let fact = Mem0Fact(rpcObject: factObject) else {
            return nil
        }
        self.fact = fact
        self.score = object["score"]?.doubleValue ?? Double(object["score"]?.intValue ?? 0)
        let rawComponents = object["components"]?.objectValue ?? [:]
        self.components = Dictionary(
            uniqueKeysWithValues: rawComponents.compactMap { key, value -> (String, Double)? in
                if let d = value.doubleValue { return (key, d) }
                if let i = value.intValue { return (key, Double(i)) }
                return nil
            }
        )
    }
}

// MARK: - Watch Dispatch

struct WatchDispatchSlot: Identifiable, Codable, Hashable {
    var id: String { name }
    let name: String
    let type: String
    let required: Bool
    let prompt: String?
    let maxLength: Int?

    init?(rpcObject object: [String: RPCValue]) {
        guard let name = object["name"]?.stringValue,
              let type = object["type"]?.stringValue else {
            return nil
        }
        self.name = name
        self.type = type
        self.required = object["required"]?.boolValue ?? false
        self.prompt = object["prompt"]?.stringValue
        self.maxLength = object["maxLength"]?.intValue
    }
}

struct WatchDispatchTemplate: Identifiable, Codable, Hashable {
    let id: String
    let title: String
    let description: String
    let slots: [WatchDispatchSlot]

    init?(rpcObject object: [String: RPCValue]) {
        guard let id = object["id"]?.stringValue,
              let title = object["title"]?.stringValue,
              let description = object["description"]?.stringValue else {
            return nil
        }
        let slotValues: [RPCValue] = object["slots"]?.arrayValue ?? []
        self.id = id
        self.title = title
        self.description = description
        self.slots = slotValues.compactMap { value -> WatchDispatchSlot? in
            guard let object = value.objectValue else { return nil }
            return WatchDispatchSlot(rpcObject: object)
        }
    }
}
