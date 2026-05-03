import SwiftUI
@preconcurrency import AVFoundation
import UIKit

// MARK: - QRScannerView

/// AVFoundation camera QR code scanner wrapped for SwiftUI.
struct QRScannerView: View {
    let onScan: (String) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var isAuthorized = false
    @State private var showPermissionDenied = false
    @State private var scannerError: String?

    var body: some View {
        NavigationStack {
            ZStack {
                if isAuthorized {
                    if let scannerError {
                        unavailableView(message: scannerError)
                    } else {
                        QRCameraPreview(
                            onScan: { code in
                                HapticService.shared.trigger(.pairingSuccess)
                                onScan(code)
                            },
                            onFailure: { error in
                                scannerError = error
                            }
                        )
                        .ignoresSafeArea()

                        // Scanning overlay
                        scanOverlay
                    }
                } else if showPermissionDenied {
                    permissionDeniedView
                } else {
                    FullScreenLoading(message: "Requesting camera access...")
                }
            }
            .background(WTheme.Colors.background)
            .navigationTitle("Scan QR Code")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                }
            }
            .task {
                let status = AVCaptureDevice.authorizationStatus(for: .video)
                switch status {
                case .authorized:
                    isAuthorized = true
                    scannerError = nil
                case .notDetermined:
                    isAuthorized = await AVCaptureDevice.requestAccess(for: .video)
                    showPermissionDenied = !isAuthorized
                    scannerError = nil
                default:
                    showPermissionDenied = true
                }
            }
        }
    }

    private var scanOverlay: some View {
        VStack {
            Spacer()

            // Scan frame
            RoundedRectangle(cornerRadius: WTheme.Radius.lg)
                .strokeBorder(WTheme.Colors.primary, lineWidth: 3)
                .frame(width: 250, height: 250)
                .background(Color.clear)
                .overlay(
                    // Corner accents
                    ZStack {
                        cornerAccent(rotation: 0)
                        cornerAccent(rotation: 90)
                        cornerAccent(rotation: 180)
                        cornerAccent(rotation: 270)
                    }
                )

            Text("Point your camera at the QR code\nshown on your desktop")
                .multilineTextAlignment(.center)
                .font(WTheme.Typography.subheadline)
                .foregroundColor(.white)
                .padding(.top, WTheme.Spacing.lg)

            Spacer()
        }
    }

    private func cornerAccent(rotation: Double) -> some View {
        Rectangle()
            .fill(WTheme.Colors.primary)
            .frame(width: 30, height: 4)
            .offset(x: -110, y: -123)
            .rotationEffect(.degrees(rotation))
    }

    private var permissionDeniedView: some View {
        EmptyState(
            icon: "camera.fill",
            title: "Camera Access Required",
            subtitle: "WOTANN needs camera access to scan QR codes for pairing. Please enable it in Settings.",
            action: {
                if let url = URL(string: UIApplication.openSettingsURLString) {
                    UIApplication.shared.open(url)
                }
            },
            actionTitle: "Open Settings"
        )
    }

    private func unavailableView(message: String) -> some View {
        EmptyState(
            icon: "camera.viewfinder",
            title: "Camera Preview Unavailable",
            subtitle: message,
            action: {
                scannerError = nil
            },
            actionTitle: "Retry"
        )
    }
}

// MARK: - QRCameraPreview

/// UIViewRepresentable for the AVCaptureSession camera preview.
struct QRCameraPreview: UIViewRepresentable {
    let onScan: (String) -> Void
    let onFailure: (String) -> Void

    func makeUIView(context: Context) -> PreviewView {
        let view = PreviewView(frame: .zero)
        view.backgroundColor = .black
        context.coordinator.attach(to: view, onFailure: onFailure)
        return view
    }

    func updateUIView(_ uiView: PreviewView, context: Context) {
        context.coordinator.updateOrientation(for: uiView)
    }

    static func dismantleUIView(_ uiView: PreviewView, coordinator: Coordinator) {
        coordinator.stopSession()
    }

    func makeCoordinator() -> Coordinator {
        Coordinator(onScan: onScan)
    }

    class Coordinator: NSObject, AVCaptureMetadataOutputObjectsDelegate {
        let onScan: (String) -> Void
        private let sessionQueue = DispatchQueue(label: "com.wotann.qrscanner.session", qos: .userInitiated)
        var session: AVCaptureSession?
        weak var previewView: PreviewView?
        private var hasScanned = false
        private var isConfigured = false

        // iOS 17+ rotation handling. `AVCaptureVideoOrientation` was
        // deprecated in iOS 17.0; the Apple-recommended replacement is
        // `AVCaptureDevice.RotationCoordinator`, which observes the
        // device's physical orientation against the preview view and
        // emits KVO updates whenever the rotation angle for either the
        // preview or the captured video changes.
        //
        // We hold the coordinator strongly so it stays alive for the
        // lifetime of the camera session, and observe the preview-layer
        // rotation property via KVO. The observer pushes the new angle
        // onto the preview layer's `AVCaptureConnection`, replacing the
        // pull-on-`updateUIView` model that the deprecated API required.
        //
        // Behavior preservation: the camera preview still rotates with
        // the device exactly as before. The only difference is that the
        // update is now driven by the system's continuous rotation
        // reporting instead of by SwiftUI's `updateUIView` cadence — in
        // practice this is strictly better (no rotation lag during
        // animation) but the user-visible result is identical.
        private var rotationCoordinator: AVCaptureDevice.RotationCoordinator?
        private var rotationObservation: NSKeyValueObservation?

        init(onScan: @escaping (String) -> Void) {
            self.onScan = onScan
        }

        deinit {
            rotationObservation?.invalidate()
        }

        func attach(to previewView: PreviewView, onFailure: @escaping (String) -> Void) {
            self.previewView = previewView
            previewView.previewLayer.videoGravity = .resizeAspectFill

            guard !isConfigured else {
                previewView.previewLayer.session = session
                startSessionIfNeeded()
                applyCurrentRotation(to: previewView)
                return
            }

            let session = AVCaptureSession()
            session.beginConfiguration()
            session.sessionPreset = .high

            guard let device = AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: .back)
                ?? AVCaptureDevice.default(for: .video) else {
                session.commitConfiguration()
                onFailure("No camera is available on this device.")
                return
            }

            do {
                let input = try AVCaptureDeviceInput(device: device)
                guard session.canAddInput(input) else {
                    session.commitConfiguration()
                    onFailure("WOTANN could not attach the camera input.")
                    return
                }
                session.addInput(input)
            } catch {
                session.commitConfiguration()
                onFailure("WOTANN could not configure the camera: \(error.localizedDescription)")
                return
            }

            let output = AVCaptureMetadataOutput()
            guard session.canAddOutput(output) else {
                session.commitConfiguration()
                onFailure("WOTANN could not configure QR scanning output.")
                return
            }

            session.addOutput(output)
            output.setMetadataObjectsDelegate(self, queue: .main)

            if output.availableMetadataObjectTypes.contains(.qr) {
                output.metadataObjectTypes = [.qr]
            } else {
                session.commitConfiguration()
                onFailure("QR scanning is not supported on this device.")
                return
            }

            session.commitConfiguration()

            self.session = session
            self.isConfigured = true
            previewView.previewLayer.session = session
            installRotationCoordinator(device: device, previewView: previewView)
            startSessionIfNeeded()
        }

        /// Set up `AVCaptureDevice.RotationCoordinator` for the active
        /// camera and start observing its preview-rotation angle. Each
        /// emitted change is pushed onto the preview connection so the
        /// camera frame stays right-side-up regardless of device pose.
        private func installRotationCoordinator(
            device: AVCaptureDevice,
            previewView: PreviewView
        ) {
            // Tear down any prior observation in case attach() is called
            // twice (e.g. SwiftUI rebuilds the representable).
            rotationObservation?.invalidate()
            rotationObservation = nil

            let coordinator = AVCaptureDevice.RotationCoordinator(
                device: device,
                previewLayer: previewView.previewLayer
            )
            self.rotationCoordinator = coordinator

            // Apply the initial angle synchronously so the preview is
            // not visibly mis-rotated for the first frame.
            applyRotationAngle(coordinator.videoRotationAngleForHorizonLevelPreview)

            // Observe subsequent updates via KVO. The key path is
            // explicit (not the literal "videoRotationAngleForHorizonLevelPreview"
            // string) so the compiler validates it.
            rotationObservation = coordinator.observe(
                \.videoRotationAngleForHorizonLevelPreview,
                options: [.new]
            ) { [weak self] _, change in
                guard let angle = change.newValue else { return }
                // KVO callbacks may arrive on any queue; hop to main
                // before mutating the preview layer's connection.
                if Thread.isMainThread {
                    self?.applyRotationAngle(angle)
                } else {
                    DispatchQueue.main.async {
                        self?.applyRotationAngle(angle)
                    }
                }
            }
        }

        /// Sync the latest `videoRotationAngleForHorizonLevelPreview`
        /// onto the preview layer's connection. iOS 17+ exposes
        /// `videoRotationAngle` directly; this is the documented path.
        private func applyRotationAngle(_ angle: CGFloat) {
            guard let connection = previewView?.previewLayer.connection else { return }
            if connection.isVideoRotationAngleSupported(angle) {
                connection.videoRotationAngle = angle
            }
        }

        /// Convenience used on the warm-cache attach path: pull the
        /// current angle from the coordinator and push it. Keeps the
        /// re-attach behavior aligned with the cold path. Parameter is
        /// `_` because the rotation source is the coordinator, not the
        /// preview view itself — kept in the signature for caller-side
        /// readability ("apply current rotation to <this preview>").
        private func applyCurrentRotation(to _: PreviewView) {
            guard let coordinator = rotationCoordinator else { return }
            applyRotationAngle(coordinator.videoRotationAngleForHorizonLevelPreview)
        }

        /// Called from `updateUIView`. Retained so SwiftUI's lifecycle
        /// pings still resolve to a valid call site, but the heavy
        /// lifting is now handled by the rotation coordinator's KVO.
        func updateOrientation(for previewView: PreviewView) {
            applyCurrentRotation(to: previewView)
        }

        func stopSession() {
            guard let session else { return }
            sessionQueue.async {
                if session.isRunning {
                    session.stopRunning()
                }
            }
        }

        private func startSessionIfNeeded() {
            guard let session else { return }
            sessionQueue.async {
                guard !session.isRunning else { return }
                session.startRunning()
            }
        }

        func metadataOutput(
            _ output: AVCaptureMetadataOutput,
            didOutput metadataObjects: [AVMetadataObject],
            from connection: AVCaptureConnection
        ) {
            guard !hasScanned,
                  let metadata = metadataObjects.first as? AVMetadataMachineReadableCodeObject,
                  metadata.type == .qr,
                  let code = metadata.stringValue else {
                return
            }

            hasScanned = true
            stopSession()
            onScan(code)
        }
    }
}

final class PreviewView: UIView {
    override class var layerClass: AnyClass {
        AVCaptureVideoPreviewLayer.self
    }

    var previewLayer: AVCaptureVideoPreviewLayer {
        guard let layer = layer as? AVCaptureVideoPreviewLayer else {
            fatalError("PreviewView layer is not AVCaptureVideoPreviewLayer")
        }
        return layer
    }
}

// (Removed) `private extension AVCaptureVideoOrientation` — that
// helper existed to bridge `UIInterfaceOrientation` → the deprecated
// `AVCaptureVideoOrientation` enum for pre-iOS-17 devices. With the
// deployment target at iOS 18.0 and the rotation coordinator handling
// orientation natively via KVO, the extension is dead code and its
// presence forces a deprecation warning at the type-reference level.
// Removing it eliminates the warning at the source.
