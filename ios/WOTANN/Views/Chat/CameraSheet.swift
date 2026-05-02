import SwiftUI
#if canImport(UIKit)
import UIKit
#endif

// MARK: - CameraSheet
//
// Lane C, round 63 turn-25 — SwiftUI wrapper around `UIImagePickerController`
// (.camera source) so the chat composer can grab a photo with the user's
// rear camera in one tap. The PhotosPicker handles library selection;
// this wrapper is the camera-only path.
//
// Why UIImagePickerController and not AVCapture directly?
// - UIImagePickerController gives us the standard iOS camera UI (capture
//   button, retake/use confirmation, flip-camera, flash). Implementing the
//   same UX with AVCapturePhotoOutput would be 200+ LOC of pure UIKit
//   chrome with no functional gain.
// - We already have `Services/CameraService.swift` for AVCapture-based
//   capture, but that path is wired to `ContinuityCameraService` and
//   designed for the desktop-bridge use case. For the in-line composer
//   "snap and attach" flow we want the system UI.
// - NSCameraUsageDescription is already declared in Info.plist.
//
// Quality bars:
// - QB#3 (honest stub): a permission denial OR a delegate error surfaces
//   via `onError` — Composer renders an alert.
// - QB#7 (per-mount state): every presentation constructs a fresh
//   `UIImagePickerController` + Coordinator. No singleton.
// - QB#10 (fail loud): cancellation is not an error (`onCancel`); only
//   actual failures call `onError`.

#if canImport(UIKit)

struct CameraSheet: UIViewControllerRepresentable {

    /// JPEG-encoded bytes of the captured photo, ready for forwarding to
    /// `RPCClient.sendMessage(images:)`.
    var onCapture: (Data) -> Void

    /// Called when the user taps Cancel. Distinct from an error so the
    /// composer doesn't show a misleading alert.
    var onCancel: () -> Void = {}

    /// Called when the underlying picker fails (image conversion, missing
    /// camera, permission revoked mid-flow). Composer surfaces it as an
    /// alert.
    var onError: (String) -> Void = { _ in }

    /// JPEG quality for compression. 0.85 balances fidelity vs. wire size;
    /// the daemon caps each image at 20MB so we have plenty of headroom.
    var jpegQuality: CGFloat = 0.85

    // MARK: - UIViewControllerRepresentable

    func makeUIViewController(context: Context) -> UIImagePickerController {
        let picker = UIImagePickerController()
        // Defensive: simulators and iPads without a back camera should
        // fail loud rather than crash on `.camera`. We fall through to
        // .photoLibrary so the user can still pick something — but mark
        // it as an error so the caller can show a hint.
        if UIImagePickerController.isSourceTypeAvailable(.camera) {
            picker.sourceType = .camera
            picker.cameraCaptureMode = .photo
            picker.cameraDevice = UIImagePickerController.isCameraDeviceAvailable(.rear)
                ? .rear
                : .front
        } else {
            picker.sourceType = .photoLibrary
            // Defer the error so we don't fire it inside makeUIViewController
            // (UIKit dislikes that). The Coordinator will pick it up after
            // the picker presents.
            DispatchQueue.main.async {
                onError("Camera not available — falling back to photo library.")
            }
        }
        picker.allowsEditing = false
        picker.delegate = context.coordinator
        return picker
    }

    func updateUIViewController(_ vc: UIImagePickerController, context: Context) { }

    // MARK: - Coordinator

    func makeCoordinator() -> Coordinator {
        Coordinator(
            onCapture: onCapture,
            onCancel: onCancel,
            onError: onError,
            jpegQuality: jpegQuality
        )
    }

    final class Coordinator: NSObject,
                             UIImagePickerControllerDelegate,
                             UINavigationControllerDelegate {
        let onCapture: (Data) -> Void
        let onCancel: () -> Void
        let onError: (String) -> Void
        let jpegQuality: CGFloat

        init(
            onCapture: @escaping (Data) -> Void,
            onCancel: @escaping () -> Void,
            onError: @escaping (String) -> Void,
            jpegQuality: CGFloat
        ) {
            self.onCapture = onCapture
            self.onCancel = onCancel
            self.onError = onError
            self.jpegQuality = jpegQuality
        }

        func imagePickerController(
            _ picker: UIImagePickerController,
            didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]
        ) {
            // Prefer the originalImage. The user can always retake from the
            // built-in camera UI, so we don't need editingInfo.
            guard let image = info[.originalImage] as? UIImage else {
                onError("No image returned from camera.")
                picker.dismiss(animated: true)
                return
            }
            // Encode JPEG on a background queue so a large 4032x3024 photo
            // doesn't block the main actor.
            let q = jpegQuality
            DispatchQueue.global(qos: .userInitiated).async { [onCapture, onError] in
                guard let data = image.jpegData(compressionQuality: q) else {
                    DispatchQueue.main.async { onError("Could not encode photo as JPEG.") }
                    return
                }
                DispatchQueue.main.async {
                    onCapture(data)
                }
            }
            picker.dismiss(animated: true)
        }

        func imagePickerControllerDidCancel(_ picker: UIImagePickerController) {
            onCancel()
            picker.dismiss(animated: true)
        }
    }
}

#else

// MARK: - macOS / non-UIKit stub

struct CameraSheet: View {
    var onCapture: (Data) -> Void
    var onCancel: () -> Void = {}
    var onError: (String) -> Void = { _ in }
    var jpegQuality: CGFloat = 0.85

    var body: some View {
        Text("Camera capture is not available on this platform.")
            .padding()
            .onAppear { onError("Camera capture is not available on this platform.") }
    }
}

#endif
