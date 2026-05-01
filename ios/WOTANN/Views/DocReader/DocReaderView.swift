import SwiftUI
import UniformTypeIdentifiers

// MARK: - DocReaderView (Round 11c finishing-touch)
//
// Closes the false-claim from Round 11c (commit 5343098): that
// session shipped iOS Models (DocReader.swift) + RPCClient methods
// (docParseDocx / docParseXlsx) but no SwiftUI surface, while the
// commit message claimed full iOS UI. The architectural audit
// flagged it as a half-finished pipeline.
//
// This view picks a DOCX or XLSX from the system file picker, hands
// the URL to the daemon via JSON-RPC, and renders the typed result
// (headings preview for DOCX, sheet/grid for XLSX).

struct DocReaderView: View {
    @EnvironmentObject var connectionManager: ConnectionManager
    @State private var presentingPicker: Bool = false
    @State private var pickedKind: PickedKind = .docx
    @State private var docxResult: DocxResult?
    @State private var xlsxResult: XlsxResult?
    @State private var selectedSheetName: String?
    @State private var errorMessage: String?
    @State private var busy: Bool = false

    enum PickedKind { case docx, xlsx }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: WTheme.Spacing.md) {
                Text("Parse Word and Excel files via the daemon. Results stay on the daemon’s machine — only the typed preview crosses the wire.")
                    .font(.callout)
                    .foregroundColor(WTheme.Colors.textSecondary)

                if let errorMessage {
                    Text(errorMessage)
                        .font(.callout)
                        .foregroundColor(WTheme.Colors.warning)
                        .padding(WTheme.Spacing.sm)
                        .background(WTheme.Colors.warning.opacity(0.1))
                        .clipShape(RoundedRectangle(cornerRadius: WTheme.Radius.sm))
                }

                pickerCard

                if let docxResult {
                    docxResultCard(docxResult)
                }
                if let xlsxResult {
                    xlsxResultCard(xlsxResult)
                }
            }
            .padding(WTheme.Spacing.md)
        }
        .navigationTitle("Doc Reader")
        .navigationBarTitleDisplayMode(.inline)
        .sheet(isPresented: $presentingPicker) {
            DocumentPicker(
                contentTypes: pickedKind == .docx
                    ? [docxContentType, .docx as UTType?].compactMap { $0 }
                    : [xlsxContentType, .xlsx as UTType?].compactMap { $0 },
                onPicked: { url in Task { await parsePicked(url) } }
            )
        }
    }

    // MARK: - Subviews

    private var pickerCard: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Pick a file").font(.headline)
            HStack {
                Button {
                    pickedKind = .docx
                    presentingPicker = true
                } label: {
                    Label("Open .docx", systemImage: "doc.text")
                }
                .buttonStyle(.borderedProminent)
                .disabled(busy)

                Button {
                    pickedKind = .xlsx
                    presentingPicker = true
                } label: {
                    Label("Open .xlsx", systemImage: "tablecells")
                }
                .buttonStyle(.bordered)
                .disabled(busy)
            }
            if busy {
                HStack(spacing: 6) {
                    ProgressView()
                    Text("Parsing on daemon…")
                        .font(.caption)
                        .foregroundColor(WTheme.Colors.textSecondary)
                }
            }
        }
        .padding(WTheme.Spacing.md)
        .background(WTheme.Colors.surface)
        .clipShape(RoundedRectangle(cornerRadius: WTheme.Radius.md))
    }

    private func docxResultCard(_ result: DocxResult) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(result.metadata.title.isEmpty ? "Document" : result.metadata.title)
                .font(.title3.weight(.semibold))
            HStack(spacing: 16) {
                metadataChip("Paragraphs", "\(result.paragraphCount)")
                metadataChip("Headings", "\(result.headings.count)")
                if result.metadata.fileSizeBytes > 0 {
                    metadataChip("Size", byteCount(result.metadata.fileSizeBytes))
                }
            }
            if !result.headings.isEmpty {
                Divider()
                Text("Outline").font(.headline)
                ForEach(result.headings) { heading in
                    HStack(alignment: .firstTextBaseline) {
                        Text(String(repeating: "  ", count: max(0, heading.level - 1)))
                            .font(.caption.monospaced())
                        Text(heading.text)
                            .font(heading.level <= 2 ? .body : .callout)
                    }
                }
            }
            if !result.text.isEmpty {
                Divider()
                Text("Preview").font(.headline)
                Text(textPreview(result.text, max: 1200))
                    .font(.callout)
                    .foregroundColor(WTheme.Colors.textSecondary)
            }
            if result.metadata.truncated {
                truncatedBanner
            }
        }
        .padding(WTheme.Spacing.md)
        .background(WTheme.Colors.surfaceAlt)
        .clipShape(RoundedRectangle(cornerRadius: WTheme.Radius.md))
    }

    private func xlsxResultCard(_ result: XlsxResult) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(result.metadata.title.isEmpty ? "Workbook" : result.metadata.title)
                .font(.title3.weight(.semibold))
            HStack(spacing: 16) {
                metadataChip("Sheets", "\(result.sheets.count)")
                if result.metadata.fileSizeBytes > 0 {
                    metadataChip("Size", byteCount(result.metadata.fileSizeBytes))
                }
            }
            if !result.sheets.isEmpty {
                Divider()
                Picker("Sheet", selection: Binding(
                    get: { selectedSheetName ?? result.sheets.first?.name ?? "" },
                    set: { selectedSheetName = $0 }
                )) {
                    ForEach(result.sheets) { sheet in
                        Text(sheet.name).tag(sheet.name)
                    }
                }
                .pickerStyle(.segmented)
                if let sheet = result.sheets.first(where: { $0.name == (selectedSheetName ?? result.sheets.first?.name) }) {
                    sheetPreview(sheet)
                }
            }
            if result.metadata.truncated {
                truncatedBanner
            }
        }
        .padding(WTheme.Spacing.md)
        .background(WTheme.Colors.surfaceAlt)
        .clipShape(RoundedRectangle(cornerRadius: WTheme.Radius.md))
    }

    private func sheetPreview(_ sheet: XlsxSheet) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text("\(sheet.rowCount) rows × \(sheet.colCount) cols")
                .font(.caption)
                .foregroundColor(WTheme.Colors.textSecondary)
            ScrollView(.horizontal, showsIndicators: true) {
                VStack(alignment: .leading, spacing: 2) {
                    ForEach(Array(sheet.rows.prefix(20).enumerated()), id: \.offset) { _, row in
                        HStack(spacing: 6) {
                            ForEach(Array(row.prefix(8).enumerated()), id: \.offset) { _, cell in
                                Text(cell.isEmpty ? "·" : cell)
                                    .font(.caption.monospaced())
                                    .frame(minWidth: 64, alignment: .leading)
                                    .padding(.vertical, 2)
                                    .padding(.horizontal, 4)
                                    .background(WTheme.Colors.surface)
                            }
                        }
                    }
                }
            }
            if sheet.rows.count > 20 || sheet.truncated {
                Text("(showing first 20 rows · 8 cols)")
                    .font(.caption2)
                    .foregroundColor(WTheme.Colors.textTertiary)
            }
        }
    }

    private func metadataChip(_ label: String, _ value: String) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(label.uppercased())
                .font(.caption2.weight(.semibold))
                .foregroundColor(WTheme.Colors.textTertiary)
            Text(value)
                .font(.callout.weight(.semibold))
        }
    }

    private var truncatedBanner: some View {
        Text("Daemon truncated this preview to keep the response small.")
            .font(.caption)
            .foregroundColor(WTheme.Colors.textTertiary)
            .padding(.top, 4)
    }

    // MARK: - Actions

    private func parsePicked(_ url: URL) async {
        guard connectionManager.isPaired else {
            errorMessage = "Pair with the daemon first."
            return
        }
        busy = true
        defer { busy = false }
        errorMessage = nil
        docxResult = nil
        xlsxResult = nil
        selectedSheetName = nil
        let path = url.path
        do {
            switch pickedKind {
            case .docx:
                let result = try await connectionManager.rpcClient.docParseDocx(path, maxChars: 4096)
                await MainActor.run { docxResult = result }
            case .xlsx:
                let result = try await connectionManager.rpcClient.docParseXlsx(
                    path,
                    maxRowsPerSheet: 200,
                    maxColsPerSheet: 32,
                    maxSheets: 10
                )
                await MainActor.run {
                    xlsxResult = result
                    selectedSheetName = result.sheets.first?.name
                }
            }
            HapticService.shared.trigger(.success)
        } catch {
            errorMessage = error.localizedDescription
            HapticService.shared.trigger(.error)
        }
    }

    // MARK: - Helpers

    private func textPreview(_ raw: String, max: Int) -> String {
        if raw.count <= max { return raw }
        let idx = raw.index(raw.startIndex, offsetBy: max)
        return String(raw[..<idx]) + "…"
    }

    private func byteCount(_ bytes: Int) -> String {
        let bcf = ByteCountFormatter()
        bcf.allowedUnits = [.useKB, .useMB]
        bcf.countStyle = .file
        return bcf.string(fromByteCount: Int64(bytes))
    }

    private var docxContentType: UTType? {
        UTType("org.openxmlformats.wordprocessingml.document")
    }
    private var xlsxContentType: UTType? {
        UTType("org.openxmlformats.spreadsheetml.sheet")
    }
}

// MARK: - DocumentPicker bridge

private struct DocumentPicker: UIViewControllerRepresentable {
    let contentTypes: [UTType]
    let onPicked: (URL) -> Void

    func makeUIViewController(context: Context) -> UIDocumentPickerViewController {
        let picker = UIDocumentPickerViewController(forOpeningContentTypes: contentTypes, asCopy: true)
        picker.delegate = context.coordinator
        picker.allowsMultipleSelection = false
        return picker
    }

    func updateUIViewController(_ uiViewController: UIDocumentPickerViewController, context: Context) {}

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    final class Coordinator: NSObject, UIDocumentPickerDelegate {
        private let parent: DocumentPicker
        init(_ parent: DocumentPicker) { self.parent = parent }

        func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
            guard let url = urls.first else { return }
            parent.onPicked(url)
        }
    }
}

private extension UTType {
    static var docx: UTType? { UTType("org.openxmlformats.wordprocessingml.document") }
    static var xlsx: UTType? { UTType("org.openxmlformats.spreadsheetml.sheet") }
}
