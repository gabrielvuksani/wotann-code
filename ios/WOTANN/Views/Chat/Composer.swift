import SwiftUI
import PhotosUI
import CoreTransferable
import UniformTypeIdentifiers
#if canImport(UIKit)
import UIKit
#endif

// MARK: - Composer

/// Phase C chat composer: 44pt pill that expands to 160pt when typing.
/// Leading `+` action, trailing 56pt mic (idle) that morphs into a 32pt
/// arrow send button when text is present. Above the pill: current model
/// chip, cost estimate, and Autopilot toggle. Below: contextual accessory
/// row for slash commands, @mentions, #skills, and a Stop button while
/// streaming.
///
/// All visual logic is immutable — each render returns fresh views. The
/// composer owns no chat state beyond the text binding; send / cancel /
/// voice callbacks are supplied by the parent view.
struct Composer: View {
    @Binding var text: String
    var isStreaming: Bool
    var isEnhancing: Bool
    var currentModel: String
    var currentProvider: String
    var estimatedCost: Double
    var autopilotOn: Bool
    var onSend: () -> Void
    var onEnhance: () -> Void
    var onCancel: () -> Void
    var onVoicePressHold: () -> Void
    var onPlus: () -> Void
    var onToggleAutopilot: () -> Void
    var onModelPicker: (() -> Void)? = nil
    var onSlashCommand: (() -> Void)? = nil
    var onMention: (() -> Void)? = nil
    var onSkill: (() -> Void)? = nil
    /// Fired when a `@file:<path>` token is tapped on a previously-sent
    /// message OR when the user resolves the mention picker with a path.
    /// ChatView wires this to `EditorView` to open the file full-screen.
    var onMentionFile: ((String) -> Void)? = nil
    var quotedReply: String?
    var onClearQuote: (() -> Void)? = nil
    /// Round 63 turn-25 (Lane C) — multimodal attachment funnel. Each
    /// callback hands the parent fresh JPEG/PNG bytes ready to forward
    /// as `images:` on the next `chat.send`. Pairs with the daemon-side
    /// VisionInput conversion in handleChatSend (kairos-rpc.ts) so
    /// vision-capable adapters can encode them.
    ///
    /// `onImagesAttached` is the multi-image variant — appends the
    /// supplied bytes to whatever the parent already holds, capped by
    /// `maxAttachedImages`. PhotosPicker, the camera sheet, and the
    /// video keyframe extractor all funnel through this single callback.
    var onImagesAttached: (([Data]) -> Void)? = nil
    /// Round 63 turn-25 — surface a user-visible attachment error
    /// (camera permission revoked, video had zero duration, etc.). The
    /// parent typically routes this into `viewModel.attachmentError` so
    /// ChatView shows an alert.
    var onAttachmentError: ((String) -> Void)? = nil
    /// Currently-attached image bytes (multi-image). The composer
    /// renders one thumbnail per entry with an individual clear button.
    var attachedImagesData: [Data] = []
    /// Per-index clear callback. The parent removes the entry at the
    /// supplied index from its own state; composer only renders the UI.
    var onClearAttachedImage: ((Int) -> Void)? = nil
    /// Cap on how many images can be attached at once. PhotosPicker's
    /// own `maxSelectionCount` mirrors this; we apply it again on the
    /// camera/video paths so a clever user can't exceed it by mixing
    /// sources.
    var maxAttachedImages: Int = 4

    @FocusState private var isFocused: Bool
    @State private var isPressingMic = false
    @State private var showFilePathSheet = false
    @State private var draftFilePath: String = ""
    /// Round 63 turn-25 — Photo Library picker selection (multi-image).
    /// Cleared on each successful attach so the parent owns the actual
    /// `Data` bytes.
    @State private var photoPickerItems: [PhotosPickerItem] = []
    /// Round 63 turn-25 — Separate state for the video picker so its
    /// `maxSelectionCount: 1` doesn't clash with the image picker's
    /// multi-select. Both share the same `processPhotoPickerSelection`
    /// pipeline once items arrive.
    @State private var videoPickerItem: [PhotosPickerItem] = []
    /// Round 63 turn-25 — show the camera capture sheet.
    @State private var showCameraCapture = false
    /// Round 63 turn-25 — show "extracting keyframes..." while a video
    /// runs through KeyframeExtractor. We render a small inline progress
    /// chip so the user knows something is happening on a 30s 1080p clip.
    @State private var isExtractingVideoFrames = false

    private var hasText: Bool {
        !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    private var isExpanded: Bool { isFocused || hasText }

    var body: some View {
        VStack(spacing: 8) {
            statusRow
            if let quoted = quotedReply, !quoted.isEmpty {
                quoteCard(quoted)
            }
            if !attachedImagesData.isEmpty || isExtractingVideoFrames {
                attachedImagesRow
            }
            pill
            accessoryRow
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 10)
        .onChange(of: photoPickerItems) { _, newItems in
            guard !newItems.isEmpty else { return }
            // Snapshot + clear immediately so a fresh selection doesn't
            // re-fire the loop. The Task captures the snapshot.
            let items = newItems
            photoPickerItems = []
            Task { await processPhotoPickerSelection(items) }
        }
        .onChange(of: videoPickerItem) { _, newItems in
            guard !newItems.isEmpty else { return }
            let items = newItems
            videoPickerItem = []
            Task { await processPhotoPickerSelection(items) }
        }
        .background(WTheme.Colors.surface)
        .sheet(isPresented: $showFilePathSheet) {
            mentionPathSheet
        }
        #if canImport(UIKit)
        .fullScreenCover(isPresented: $showCameraCapture) {
            CameraSheet(
                onCapture: { jpeg in
                    appendImagesRespectingCap([jpeg])
                    showCameraCapture = false
                },
                onCancel: { showCameraCapture = false },
                onError: { msg in
                    onAttachmentError?(msg)
                    showCameraCapture = false
                }
            )
            .ignoresSafeArea()
        }
        #endif
    }

    // MARK: - PhotosPicker / Video / Camera processing

    /// Process a fresh PhotosPicker selection. Distinguishes images from
    /// videos by inspecting `supportedContentTypes`. Images are loaded as
    /// raw bytes; videos go through the keyframe extractor.
    ///
    /// QB#3 — every failure path calls `onAttachmentError` so the user
    /// sees a real message instead of a silent drop.
    /// QB#10 — partial success is acceptable: if frame 3/4 fails to
    /// extract we still attach 1-2-4 and surface the count.
    @MainActor
    private func processPhotoPickerSelection(
        _ items: [PhotosPickerItem]
    ) async {
        var collected: [Data] = []
        var sawVideo = false
        for item in items {
            if itemIsVideo(item) {
                sawVideo = true
                await collectVideoKeyframes(item, into: &collected)
            } else {
                if let data = try? await item.loadTransferable(type: Data.self) {
                    collected.append(data)
                } else {
                    onAttachmentError?("Could not load one of the selected items.")
                }
            }
        }
        if !collected.isEmpty {
            appendImagesRespectingCap(collected)
        } else if sawVideo {
            // Already surfaced specific errors via onAttachmentError;
            // nothing more to do.
        } else {
            onAttachmentError?("No usable images in the selection.")
        }
    }

    /// True if PhotosPicker tagged this item as a movie/video. The check
    /// is intentionally conservative — `image/heic` etc. should NOT be
    /// treated as video even if the system gave them ambiguous types.
    private func itemIsVideo(_ item: PhotosPickerItem) -> Bool {
        for type in item.supportedContentTypes {
            if type.conforms(to: .movie) || type.conforms(to: .video) {
                return true
            }
        }
        return false
    }

    /// Run a video through the on-device keyframe extractor. Appends
    /// collected JPEG bytes to `out`. Surfaces user-visible errors on
    /// failure (QB#3).
    @MainActor
    private func collectVideoKeyframes(
        _ item: PhotosPickerItem,
        into out: inout [Data]
    ) async {
        #if canImport(UIKit)
        isExtractingVideoFrames = true
        defer { isExtractingVideoFrames = false }
        // PhotosUI hands us a Movie via SwiftUI's transferable system —
        // load it to a temp file URL so AVURLAsset can open it.
        guard let movie = try? await item.loadTransferable(type: Movie.self) else {
            onAttachmentError?("Could not load the selected video.")
            return
        }
        do {
            let bundle = try await KeyframeExtractor.extract(from: movie.url)
            // Cleanup the temp copy regardless of outcome.
            try? FileManager.default.removeItem(at: movie.url)
            for jpeg in bundle.jpegData {
                out.append(jpeg)
            }
        } catch {
            try? FileManager.default.removeItem(at: movie.url)
            onAttachmentError?(error.localizedDescription)
        }
        #else
        onAttachmentError?("Video keyframe extraction requires iOS.")
        #endif
    }

    /// Append `incoming` to the composer's set, respecting `maxAttachedImages`.
    /// Surfaces a non-fatal note if items had to be dropped.
    @MainActor
    private func appendImagesRespectingCap(_ incoming: [Data]) {
        let remaining = max(0, maxAttachedImages - attachedImagesData.count)
        if remaining == 0 {
            onAttachmentError?("Maximum of \(maxAttachedImages) images already attached.")
            return
        }
        let toForward = Array(incoming.prefix(remaining))
        if toForward.count < incoming.count {
            onAttachmentError?(
                "Only \(toForward.count) of \(incoming.count) item\(incoming.count == 1 ? "" : "s") attached (cap of \(maxAttachedImages))."
            )
        }
        onImagesAttached?(toForward)
    }

    // MARK: - Mention path sheet

    /// Lightweight sheet to capture a desktop-relative path. Tapping "Open"
    /// fires `onMentionFile` so ChatView can push EditorView. We also
    /// substitute a `@file:<path>` token into the composer text so the
    /// sent message references the file.
    private var mentionPathSheet: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("path/to/file.swift", text: $draftFilePath)
                        .font(.system(size: 14, weight: .regular, design: .monospaced))
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .submitLabel(.done)
                        .onSubmit { resolveMentionPath() }
                } header: {
                    Text("File path")
                } footer: {
                    Text("Opens the file in the editor. Use a path relative to the desktop workspace, e.g. src/foo.ts.")
                        .font(.caption)
                }
            }
            .navigationTitle("Open file")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") {
                        showFilePathSheet = false
                        draftFilePath = ""
                    }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Open") {
                        resolveMentionPath()
                    }
                    .disabled(draftFilePath.trimmingCharacters(in: .whitespaces).isEmpty)
                }
            }
        }
        .presentationDetents([.medium, .large])
    }

    private func resolveMentionPath() {
        let trimmed = draftFilePath.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        // Prepend the @file: token in the composer so the eventual message
        // references the file. This matches the desktop's `@file:` reference
        // grammar (see src/ui/context-references.ts).
        let token = "@file:\(trimmed) "
        if !text.contains(token) {
            text += (text.isEmpty ? "" : " ") + token
        }
        onMentionFile?(trimmed)
        showFilePathSheet = false
        draftFilePath = ""
    }

    // MARK: - Status Row (model chip + cost + autopilot)

    private var statusRow: some View {
        HStack(spacing: 8) {
            modelChip
            costPill
            Spacer(minLength: 4)
            autopilotToggle
        }
        .frame(height: 26)
    }

    private var modelChip: some View {
        Button {
            Haptics.shared.buttonTap()
            onModelPicker?()
        } label: {
            HStack(spacing: 4) {
                Circle()
                    .fill(WTheme.Colors.provider(currentProvider))
                    .frame(width: 6, height: 6)
                Text(currentModel.isEmpty ? "Choose model" : currentModel)
                    .font(.wotannScaled(size: 11, weight: .medium, design: .rounded))
                    .foregroundColor(WTheme.Colors.textSecondary)
                    .lineLimit(1)
                Image(systemName: "chevron.up.chevron.down")
                    .font(.wotannScaled(size: 8, weight: .bold))
                    .foregroundColor(WTheme.Colors.textTertiary)
            }
            .padding(.horizontal, 8)
            .padding(.vertical, 4)
            .background(
                Capsule(style: .continuous)
                    .fill(WTheme.Colors.surface)
            )
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Current model \(currentModel.isEmpty ? "not selected" : currentModel)")
        .accessibilityHint("Double tap to switch provider and model")
    }

    private var costPill: some View {
        HStack(spacing: 3) {
            Image(systemName: "creditcard.fill")
                .font(.wotannScaled(size: 9))
                .foregroundColor(WTheme.Colors.textTertiary)
            Text(estimatedCost == 0 ? "~$0.00" : String(format: "~$%.3f", estimatedCost))
                .font(.wotannScaled(size: 10, weight: .medium, design: .monospaced))
                .foregroundColor(WTheme.Colors.textTertiary)
        }
        .padding(.horizontal, 7)
        .padding(.vertical, 4)
        .background(
            Capsule(style: .continuous)
                .fill(WTheme.Colors.surface.opacity(0.7))
        )
    }

    private var autopilotToggle: some View {
        Button(action: onToggleAutopilot) {
            HStack(spacing: 4) {
                Image(systemName: autopilotOn ? "airplane" : "airplane.circle")
                    .font(.wotannScaled(size: 11))
                Text("Autopilot")
                    .font(.wotannScaled(size: 11, weight: .semibold, design: .rounded))
            }
            .foregroundColor(autopilotOn ? .white : WTheme.Colors.textSecondary)
            .padding(.horizontal, 9)
            .padding(.vertical, 5)
            .background(
                Capsule(style: .continuous)
                    .fill(autopilotOn ? WTheme.Colors.primary : WTheme.Colors.surface)
            )
        }
        .accessibilityLabel(autopilotOn ? "Autopilot on" : "Autopilot off")
    }

    // MARK: - Quote Card

    private func quoteCard(_ quoted: String) -> some View {
        HStack(alignment: .top, spacing: 8) {
            Rectangle()
                .fill(WTheme.Colors.primary)
                .frame(width: 2)
            VStack(alignment: .leading, spacing: 2) {
                Text("Replying to")
                    .font(.wotannScaled(size: 10, weight: .semibold, design: .rounded))
                    .foregroundColor(WTheme.Colors.primary)
                Text(quoted)
                    .font(.wotannScaled(size: 12))
                    .foregroundColor(WTheme.Colors.textSecondary)
                    .lineLimit(2)
            }
            Spacer(minLength: 4)
            if let onClearQuote {
                Button(action: onClearQuote) {
                    Image(systemName: "xmark.circle.fill")
                        .font(.wotannScaled(size: 14))
                        .foregroundColor(WTheme.Colors.textTertiary)
                }
                .accessibilityLabel("Clear reply")
            }
        }
        .padding(10)
        .background(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .fill(WTheme.Colors.surface)
        )
    }

    // MARK: - Main Pill

    private var pill: some View {
        HStack(alignment: .bottom, spacing: 8) {
            plusButton

            TextField("Message WOTANN...", text: $text, axis: .vertical)
                .textFieldStyle(.plain)
                .font(.wotannScaled(size: 16))
                .foregroundColor(WTheme.Colors.textPrimary)
                .tint(WTheme.Colors.primary)
                .focused($isFocused)
                .lineLimit(1...6)
                .submitLabel(.send)
                .onSubmit {
                    if hasText && !isStreaming { onSend() }
                }
                // T7.2 — Opt into Apple Intelligence Writing Tools with full
                // behaviour (Rewrite / Proofread / Summarize). Wrapped in a
                // helper so iOS 17 compiles cleanly.
                .wotannWritingToolsComplete()
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.vertical, 6)

            trailingControl
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 6)
        .frame(minHeight: 44)
        .frame(maxHeight: isExpanded ? 160 : 44, alignment: .top)
        .background(
            RoundedRectangle(cornerRadius: 22, style: .continuous)
                .fill(WTheme.Colors.surface)
        )
        .overlay(
            RoundedRectangle(cornerRadius: 22, style: .continuous)
                .strokeBorder(
                    isFocused ? WTheme.Colors.primary.opacity(0.45) : Color.clear,
                    lineWidth: 1
                )
        )
        .animation(.spring(duration: 0.28, bounce: 0.15), value: isExpanded)
        .animation(.spring(duration: 0.2, bounce: 0.1), value: isFocused)
    }

    private var plusButton: some View {
        // Round 63 turn-25 (Lane C) — Menu: file/path attachment, multi-
        // image PhotosPicker (`maxSelectionCount: maxAttachedImages`),
        // video PhotosPicker (extracted into keyframes on-device by
        // KeyframeExtractor), and a Camera entry that surfaces
        // CameraSheet for inline shutter capture. Daemon's chat.send
        // already accepts `images: []` of any length, so the array
        // funnels through the existing handleChatSend path.
        Menu {
            Button {
                Haptics.shared.buttonTap()
                onPlus()
            } label: {
                Label("Attachment / File", systemImage: "doc")
            }
            // PhotosPicker — multi-image. The picker shows the system
            // permission prompt the first time it's opened.
            PhotosPicker(
                selection: $photoPickerItems,
                maxSelectionCount: max(1, maxAttachedImages - attachedImagesData.count),
                matching: .images
            ) {
                Label("Photo Library", systemImage: "photo")
            }
            // PhotosPicker — single video. We cap at 1 because each
            // video produces 1-4 keyframes already, and stacking two
            // videos in one turn is more confusing than useful for a
            // chat UX. Uses a separate `videoPickerItem` selection so
            // the maxSelectionCount: 1 doesn't clash with the image
            // picker above.
            PhotosPicker(
                selection: $videoPickerItem,
                maxSelectionCount: 1,
                matching: .videos
            ) {
                Label("Video", systemImage: "film")
            }
            #if canImport(UIKit)
            // Camera capture — only show on platforms where UIImagePickerController.camera is supported.
            if UIImagePickerController.isSourceTypeAvailable(.camera) {
                Button {
                    Haptics.shared.buttonTap()
                    if attachedImagesData.count >= maxAttachedImages {
                        onAttachmentError?(
                            "Maximum of \(maxAttachedImages) images already attached."
                        )
                    } else {
                        showCameraCapture = true
                    }
                } label: {
                    Label("Camera", systemImage: "camera")
                }
            }
            #endif
        } label: {
            Image(systemName: "plus")
                .font(.wotannScaled(size: 18, weight: .medium))
                .foregroundColor(WTheme.Colors.textSecondary)
                .frame(width: 32, height: 32)
                .background(Circle().fill(WTheme.Colors.surfaceAlt.opacity(0.4)))
                .contentShape(Circle())
        }
        .accessibilityLabel("Add attachment")
    }

    /// Round 63 turn-25 (Lane C) — horizontal thumbnail strip above the
    /// pill, one cell per attached image with an individual (x) clear
    /// button. Also renders an "extracting frames..." placeholder while
    /// `KeyframeExtractor` is running so the user gets feedback on
    /// 30s+ videos.
    private var attachedImagesRow: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(Array(attachedImagesData.enumerated()), id: \.offset) { index, data in
                    attachedImageCell(index: index, data: data)
                }
                if isExtractingVideoFrames {
                    extractingPlaceholder
                }
            }
            .padding(.horizontal, 2)
        }
        .frame(height: 64)
    }

    /// One cell in the attached-images strip. Uses `UIImage(data:)` to
    /// produce a thumbnail; if decode fails we fall back to a generic
    /// glyph (QB#3 — never silently drop, always show *something*).
    @ViewBuilder
    private func attachedImageCell(index: Int, data: Data) -> some View {
        ZStack(alignment: .topTrailing) {
            #if canImport(UIKit)
            Group {
                if let ui = UIImage(data: data) {
                    Image(uiImage: ui)
                        .resizable()
                        .aspectRatio(contentMode: .fill)
                } else {
                    Image(systemName: "photo")
                        .font(.wotannScaled(size: 18, weight: .medium))
                        .foregroundColor(WTheme.Colors.textSecondary)
                }
            }
            #else
            Image(systemName: "photo")
                .font(.wotannScaled(size: 18, weight: .medium))
                .foregroundColor(WTheme.Colors.textSecondary)
            #endif
        }
        .frame(width: 56, height: 56)
        .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 10, style: .continuous)
                .strokeBorder(WTheme.Colors.border, lineWidth: 1)
        )
        .overlay(alignment: .topTrailing) {
            if let onClearAttachedImage {
                Button {
                    onClearAttachedImage(index)
                } label: {
                    Image(systemName: "xmark.circle.fill")
                        .font(.wotannScaled(size: 16))
                        .foregroundColor(.white)
                        .background(Circle().fill(Color.black.opacity(0.55)))
                }
                .padding(2)
                .accessibilityLabel("Remove attached image \(index + 1)")
            }
        }
    }

    /// In-flight placeholder rendered while a video is being decomposed
    /// into keyframes. Same 56pt cell as a real thumbnail so the row
    /// doesn't visibly jitter when the bundle arrives.
    private var extractingPlaceholder: some View {
        VStack(spacing: 4) {
            ProgressView()
                .progressViewStyle(.circular)
                .controlSize(.small)
            Text("Frames")
                .font(.wotannScaled(size: 9, weight: .medium, design: .rounded))
                .foregroundColor(WTheme.Colors.textTertiary)
        }
        .frame(width: 56, height: 56)
        .background(
            RoundedRectangle(cornerRadius: 10, style: .continuous)
                .fill(WTheme.Colors.surfaceAlt.opacity(0.6))
        )
        .overlay(
            RoundedRectangle(cornerRadius: 10, style: .continuous)
                .strokeBorder(WTheme.Colors.border, lineWidth: 1)
        )
        .accessibilityLabel("Extracting video keyframes")
    }

    @ViewBuilder
    private var trailingControl: some View {
        if isStreaming {
            Button(action: onCancel) {
                Image(systemName: "stop.fill")
                    .font(.wotannScaled(size: 14, weight: .bold))
                    .foregroundColor(.white)
                    .frame(width: 36, height: 36)
                    .background(Circle().fill(WTheme.Colors.error))
            }
            .accessibilityLabel("Stop streaming")
        } else if hasText {
            Button(action: {
                Haptics.shared.buttonTap()
                onSend()
            }) {
                Image(systemName: "arrow.up")
                    .font(.wotannScaled(size: 16, weight: .semibold))
                    .foregroundColor(.white)
                    .frame(width: 32, height: 32)
                    .background(Circle().fill(WTheme.Colors.primary))
            }
            .accessibilityLabel("Send message")
        } else {
            micButton
        }
    }

    private var micButton: some View {
        Button(action: {
            // Tap triggers voice sheet immediately (also opens on long-press).
            onVoicePressHold()
        }) {
            Image(systemName: "mic.fill")
                .font(.wotannScaled(size: 22, weight: .medium))
                .foregroundColor(.white)
                .frame(width: 56, height: 56)
                .background(Circle().fill(WTheme.Colors.primary))
                .scaleEffect(isPressingMic ? 1.08 : 1.0)
        }
        .simultaneousGesture(
            LongPressGesture(minimumDuration: 0.25)
                .onChanged { _ in
                    if !isPressingMic {
                        isPressingMic = true
                        Haptics.shared.longPressStart()
                    }
                }
                .onEnded { _ in
                    isPressingMic = false
                    onVoicePressHold()
                }
        )
        .accessibilityLabel("Voice input")
        .accessibilityHint("Tap or long-press for voice mode")
    }

    // MARK: - Accessory Row

    private var accessoryRow: some View {
        HStack(spacing: 8) {
            accessoryButton(title: "/", systemIcon: "slash.circle") {
                onSlashCommand?()
            }
            accessoryButton(title: "@", systemIcon: "at") {
                // Prefer the explicit handler when supplied; otherwise pop
                // the path sheet so the user can mention a file inline.
                if let onMention {
                    onMention()
                } else {
                    showFilePathSheet = true
                }
            }
            accessoryButton(title: "#", systemIcon: "number") {
                onSkill?()
            }
            accessoryButton(title: "Enhance", systemIcon: "sparkles") {
                onEnhance()
            }
            .opacity(hasText ? 1 : 0.5)
            .disabled(!hasText || isEnhancing)

            Spacer()

            if isStreaming {
                Button(action: onCancel) {
                    HStack(spacing: 4) {
                        Image(systemName: "stop.fill")
                            .font(.wotannScaled(size: 10))
                        Text("Stop")
                            .font(.wotannScaled(size: 11, weight: .semibold, design: .rounded))
                    }
                    .foregroundColor(WTheme.Colors.error)
                    .padding(.horizontal, 9)
                    .padding(.vertical, 5)
                    .background(
                        Capsule(style: .continuous)
                            .fill(WTheme.Colors.error.opacity(0.15))
                    )
                }
                .accessibilityLabel("Stop streaming")
            }
        }
        .frame(height: 28)
    }

    private func accessoryButton(
        title: String,
        systemIcon: String,
        action: @escaping () -> Void
    ) -> some View {
        Button(action: {
            Haptics.shared.buttonTap()
            action()
        }) {
            HStack(spacing: 3) {
                Image(systemName: systemIcon)
                    .font(.wotannScaled(size: 10, weight: .semibold))
                Text(title)
                    .font(.wotannScaled(size: 11, weight: .semibold, design: .rounded))
            }
            .foregroundColor(WTheme.Colors.textSecondary)
            .padding(.horizontal, 9)
            .padding(.vertical, 5)
            .background(
                Capsule(style: .continuous)
                    .fill(WTheme.Colors.surface.opacity(0.6))
            )
        }
        .accessibilityLabel(title)
    }
}

// MARK: - Movie Transferable
//
// Round 63 turn-25 — `Transferable` adapter for `PhotosPickerItem` so we
// can load a chosen video as a temporary file URL on disk.
// `loadTransferable(type: Movie.self)` writes the bytes into the shared
// caches directory and returns the URL; the caller is responsible for
// cleaning the temp file once the keyframe extractor has consumed it.
//
// We use `.movie` as the content type because it's the abstract umbrella
// for `.mpeg4Movie`, `.quickTimeMovie`, `.avi`, etc. — anything PhotosUI
// hands us that walks like a video.
struct Movie: Transferable {
    let url: URL

    static var transferRepresentation: some TransferRepresentation {
        FileRepresentation(contentType: .movie) { movie in
            SentTransferredFile(movie.url)
        } importing: { received in
            // Copy to a writable temp file. PhotosUI sometimes hands us
            // a URL inside a sandbox we can't outlive, so we always copy.
            let copyURL = FileManager.default
                .temporaryDirectory
                .appendingPathComponent(
                    "wotann-video-\(UUID().uuidString)-\(received.file.lastPathComponent)"
                )
            try? FileManager.default.removeItem(at: copyURL)
            try FileManager.default.copyItem(at: received.file, to: copyURL)
            return Movie(url: copyURL)
        }
    }
}

#Preview {
    VStack {
        Spacer()
        Composer(
            text: .constant(""),
            isStreaming: false,
            isEnhancing: false,
            // Preview-only — pick a non-Anthropic vendor so the
            // SwiftUI canvas doesn't bias the design preview.
            currentModel: "qwen3-coder:30b",
            currentProvider: "ollama",
            estimatedCost: 0.003,
            autopilotOn: false,
            onSend: {},
            onEnhance: {},
            onCancel: {},
            onVoicePressHold: {},
            onPlus: {},
            onToggleAutopilot: {}
        )
    }
    .background(Color.black)
    .preferredColorScheme(.dark)
}
