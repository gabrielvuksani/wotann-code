import SwiftUI

// MARK: - DispatchView (watchOS)
//
// V9 T5.9 (F12) — Apple Watch dispatch surface. Subscribes via
// `WatchService` to the RPC `watch.dispatch.subscribe` stream and
// renders active agent status. Tap a row to request the iPhone
// launch the full app at that agent (Handoff via
// `WKApplicationRefreshBackgroundTask` + URL payload).
//
// Smart Stack relevance: when an agent is running we raise the
// relevance signal so iOS 18 Smart Stack surfaces the watch face
// widget. Signals are capped at 1.0 and are best-effort.

struct DispatchView: View {
    @EnvironmentObject var phoneSession: PhoneSessionDelegate
    @StateObject private var watchService = WatchService()

    var body: some View {
        NavigationStack {
            List {
                Section("New Task") {
                    if watchService.templates.isEmpty {
                        Text(watchService.isLoadingTemplates ? "Loading templates..." : "No dispatch templates")
                            .font(.caption)
                            .foregroundColor(.secondary)
                    } else {
                        ForEach(watchService.templates) { template in
                            NavigationLink {
                                TemplateDispatchForm(template: template, watchService: watchService)
                            } label: {
                                TemplateRow(template: template)
                            }
                        }
                    }
                }

                Section("Active Dispatches") {
                    if watchService.dispatches.isEmpty {
                        Text("No active dispatches")
                            .font(.caption)
                            .foregroundColor(.secondary)
                    } else {
                        ForEach(watchService.dispatches) { dispatch in
                            Button {
                                watchService.launchiPhone(for: dispatch)
                            } label: {
                                DispatchRow(dispatch: dispatch)
                            }
                        }
                    }
                }

                if let error = watchService.errorMessage {
                    Section {
                        Text(error)
                            .font(.caption2)
                            .foregroundColor(.red)
                    }
                }
            }
            .navigationTitle("Dispatch")
            .onAppear {
                watchService.start(phoneSession: phoneSession)
            }
            .onDisappear {
                watchService.stop()
            }
        }
    }
}

// MARK: - Template Dispatch

private struct TemplateDispatchForm: View {
    let template: WatchDispatchTemplate
    @ObservedObject var watchService: WatchService
    @State private var textSlots: [String: String] = [:]
    @State private var boolSlots: [String: Bool] = [:]

    var body: some View {
        List {
            Section {
                Text(template.description)
                    .font(.caption)
                    .foregroundColor(.secondary)
            }

            if template.slots.isEmpty {
                Section {
                    Text("No inputs required")
                        .font(.caption)
                }
            } else {
                Section("Inputs") {
                    ForEach(template.slots) { slot in
                        if slot.type == "boolean" {
                            Toggle(slot.prompt ?? slot.name, isOn: binding(for: slot))
                        } else {
                            TextField(slot.prompt ?? slot.name, text: textBinding(for: slot))
                        }
                    }
                }
            }

            Section {
                Button {
                    dispatch()
                } label: {
                    Label("Dispatch", systemImage: "paperplane.fill")
                }
                .disabled(watchService.isDispatching)
            }
        }
        .navigationTitle(template.title)
    }

    private func textBinding(for slot: WatchDispatchSlot) -> Binding<String> {
        Binding(
            get: { textSlots[slot.name] ?? "" },
            set: { textSlots[slot.name] = $0 }
        )
    }

    private func binding(for slot: WatchDispatchSlot) -> Binding<Bool> {
        Binding(
            get: { boolSlots[slot.name] ?? false },
            set: { boolSlots[slot.name] = $0 }
        )
    }

    private func dispatch() {
        var slots: [String: Any] = [:]
        for slot in template.slots {
            switch slot.type {
            case "boolean":
                slots[slot.name] = boolSlots[slot.name] ?? false
            case "number":
                let raw = textSlots[slot.name]?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
                if !raw.isEmpty, let value = Double(raw) {
                    slots[slot.name] = value
                } else if slot.required {
                    watchService.errorMessage = "\(slot.prompt ?? slot.name) must be a number"
                    return
                }
            default:
                let raw = textSlots[slot.name]?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
                if slot.required && raw.isEmpty {
                    watchService.errorMessage = "\(slot.prompt ?? slot.name) is required"
                    return
                }
                if let maxLength = slot.maxLength, raw.count > maxLength {
                    watchService.errorMessage = "\(slot.prompt ?? slot.name) is too long"
                    return
                }
                if !raw.isEmpty { slots[slot.name] = raw }
            }
        }
        watchService.dispatch(template: template, slots: slots)
    }
}

private struct TemplateRow: View {
    let template: WatchDispatchTemplate

    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(template.title)
                .font(.caption.bold())
                .lineLimit(2)
            Text(template.description)
                .font(.caption2)
                .foregroundColor(.secondary)
                .lineLimit(2)
        }
        .padding(.vertical, 2)
    }
}

// MARK: - DispatchRow

private struct DispatchRow: View {
    let dispatch: WatchDispatch

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(dispatch.title)
                .font(.caption.bold())
                .foregroundColor(.primary)
                .lineLimit(2)
            ProgressView(value: dispatch.progress)
                .tint(dispatch.statusColor)
            HStack {
                Text(dispatch.status.capitalized)
                    .font(.caption2)
                    .foregroundColor(dispatch.statusColor)
                Spacer()
                Text(dispatch.cost, format: .currency(code: "USD"))
                    .font(.caption2.monospacedDigit())
                    .foregroundColor(.secondary)
            }
        }
        .padding(.vertical, 2)
    }
}

// MARK: - Model

struct WatchDispatch: Identifiable, Equatable {
    let id: String
    let title: String
    let status: String
    let progress: Double
    let cost: Double

    var isRunning: Bool { status == "running" }
    var statusColor: Color {
        switch status {
        case "running":   return .blue
        case "completed": return .green
        case "failed":    return .red
        default:          return .orange
        }
    }
}

struct WatchDispatchTemplate: Identifiable, Equatable {
    let id: String
    let title: String
    let description: String
    let slots: [WatchDispatchSlot]

    init?(payload: [String: Any]) {
        guard let id = payload["id"] as? String,
              let title = payload["title"] as? String,
              let description = payload["description"] as? String else {
            return nil
        }
        self.id = id
        self.title = title
        self.description = description
        let slotPayloads = payload["slots"] as? [[String: Any]] ?? []
        self.slots = slotPayloads.compactMap(WatchDispatchSlot.init(payload:))
    }
}

struct WatchDispatchSlot: Identifiable, Equatable {
    var id: String { name }
    let name: String
    let type: String
    let required: Bool
    let prompt: String?
    let maxLength: Int?

    init?(payload: [String: Any]) {
        guard let name = payload["name"] as? String,
              let type = payload["type"] as? String else {
            return nil
        }
        self.name = name
        self.type = type
        self.required = payload["required"] as? Bool ?? false
        self.prompt = payload["prompt"] as? String
        self.maxLength = payload["maxLength"] as? Int
    }
}
