import XCTest
@testable import WOTANNCore

// MARK: - EpisodesServiceTests
//
// Unit tests for the EpisodicMemory iOS bridge. Memory #12240 confirmed
// EpisodicMemory existed in the runtime but had zero user-facing surface;
// these tests pin the iOS-side model decoders so we never silently break
// the RPC envelope contract.
//
// QUALITY BAR #7 (per-session state): every test instantiates a fresh
// EpisodesService — never reuses across tests.

@MainActor
final class EpisodesServiceTests: XCTestCase {

    // MARK: - Per-session state (QB#7)

    func test_twoServices_independent_state() {
        let a = EpisodesService()
        let b = EpisodesService()
        XCTAssertNil(a.errorMessage)
        XCTAssertNil(b.errorMessage)
        a.errorMessage = "error A"
        b.errorMessage = "error B"
        XCTAssertEqual(a.errorMessage, "error A")
        XCTAssertEqual(b.errorMessage, "error B")
    }

    // MARK: - EpisodeSummary decoder

    func test_episodeSummary_decodes_isoTimestamp() {
        let raw: [String: RPCValue] = [
            "id":         .string("ep_123"),
            "title":      .string("Fix auth bug"),
            "outcome":    .string("success"),
            "startedAt":  .string("2026-05-17T03:45:12Z"),
            "durationMs": .int(15_000),
            "eventCount": .int(7),
            "cost":       .double(0.12),
            "tags":       .array([.string("auth"), .string("bug-fix")]),
        ]
        let summary = EpisodeSummary(rpcObject: raw)
        XCTAssertNotNil(summary, "EpisodeSummary must decode valid RPC envelope")
        XCTAssertEqual(summary?.id, "ep_123")
        XCTAssertEqual(summary?.outcome, .success)
        XCTAssertEqual(summary?.tags, ["auth", "bug-fix"])
        XCTAssertEqual(summary?.eventCount, 7)
    }

    func test_episodeSummary_rejects_missingRequiredFields() {
        // Missing `outcome`.
        let raw: [String: RPCValue] = [
            "id":        .string("ep_x"),
            "title":     .string("test"),
            "startedAt": .string("2026-05-17T03:45:12Z"),
        ]
        XCTAssertNil(EpisodeSummary(rpcObject: raw), "Missing outcome must reject")
    }

    func test_episodeSummary_rejects_invalidOutcome() {
        let raw: [String: RPCValue] = [
            "id":        .string("ep_x"),
            "title":     .string("test"),
            "outcome":   .string("not-a-real-outcome"),
            "startedAt": .string("2026-05-17T03:45:12Z"),
        ]
        XCTAssertNil(EpisodeSummary(rpcObject: raw), "Unknown outcome must reject")
    }

    // MARK: - EpisodeFull decoder

    func test_episodeFull_decodes_completedAt() {
        let event: RPCValue = .object([
            "timestamp":   .string("2026-05-17T03:50:00Z"),
            "type":        .string("edit"),
            "description": .string("wrote some code"),
            "file":        .string("src/foo.ts"),
        ])
        let raw: [String: RPCValue] = [
            "id":              .string("ep_full"),
            "title":           .string("lifecycle"),
            "taskDescription": .string("lifecycle test"),
            "outcome":         .string("success"),
            "startedAt":       .string("2026-05-17T03:45:00Z"),
            "completedAt":     .string("2026-05-17T04:00:00Z"),
            "events":          .array([event]),
            "filesModified":   .array([.string("src/foo.ts")]),
            "totalTokensUsed": .int(1500),
            "totalCost":       .double(0.0042),
            "provider":        .string("anthropic"),
            "model":           .string("claude-sonnet"),
            "strategies":      .array([.string("test-first")]),
            "errorsEncountered": .array([]),
            "lessonsLearned":  .array([.string("always validate sessions")]),
            "tags":            .array([.string("auth")]),
        ]
        let ep = EpisodeFull(rpcObject: raw)
        XCTAssertNotNil(ep)
        XCTAssertNotNil(ep?.completedAt)
        XCTAssertEqual(ep?.events.count, 1)
        XCTAssertEqual(ep?.events.first?.type, "edit")
        XCTAssertEqual(ep?.events.first?.file, "src/foo.ts")
        XCTAssertEqual(ep?.lessonsLearned, ["always validate sessions"])
    }

    func test_episodeFull_handles_missingCompletedAt() {
        let raw: [String: RPCValue] = [
            "id":              .string("ep_running"),
            "title":           .string("running"),
            "taskDescription": .string("running task"),
            "outcome":         .string("in-progress"),
            "startedAt":       .string("2026-05-17T03:45:00Z"),
            "events":          .array([]),
            "filesModified":   .array([]),
            "totalTokensUsed": .int(0),
            "totalCost":       .double(0),
            "provider":        .string("anthropic"),
            "model":           .string("model"),
            "strategies":      .array([]),
            "errorsEncountered": .array([]),
            "lessonsLearned":  .array([]),
            "tags":            .array([]),
        ]
        let ep = EpisodeFull(rpcObject: raw)
        XCTAssertNotNil(ep)
        XCTAssertNil(ep?.completedAt, "in-progress episode has no completedAt")
        XCTAssertEqual(ep?.outcome, .inProgress)
    }

    // MARK: - EpisodePattern decoder

    func test_episodePattern_decodes_confidence() {
        let raw: RPCValue = .object([
            "pattern":     .string("lesson:always validate sessions"),
            "episodeIds":  .array([.string("ep_a"), .string("ep_b")]),
            "occurrences": .int(2),
            "confidence":  .double(0.85),
        ])
        let pattern = EpisodePattern(rpcValue: raw)
        XCTAssertNotNil(pattern)
        XCTAssertEqual(pattern?.occurrences, 2)
        XCTAssertEqual(pattern?.episodeIds.count, 2)
        XCTAssertEqual(pattern?.confidence ?? 0, 0.85, accuracy: 0.001)
    }

    // MARK: - Honest stubs (QB#6)

    func test_serviceWithoutClient_setsErrorOnRefresh() async {
        let service = EpisodesService()
        await service.refresh()
        XCTAssertNotNil(service.errorMessage, "Service must surface honest error when RPC client missing")
    }
}
